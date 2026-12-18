import { Agent, request, type AgentOptions } from 'node:https'
import { pipeOrigin, type PipeFetch } from './transferPipe'

// Chromium can send much more slowly over distant HTTP/2 uplinks. Prefer a
// dedicated HTTP/1.1 client for the outgoing ciphertext, without changing the
// app's global HTTP agent or overriding the user's configured proxy.
export function proxyOptions(route:string,version=process.versions.node):AgentOptions|undefined {
  const current=route.split(';')[0].trim()
  if(current==='DIRECT')return {keepAlive:false}
  const [major,minor]=version.split('.').map(Number)
  const supported=major>24 || major===24&&minor>=5 || major===22&&minor>=21
  const match=/^(PROXY|HTTPS)\s+([a-z0-9.-]+|\[[a-f0-9:]+\]):(\d{1,5})$/i.exec(current)
  if(!supported || !match || Number(match[3])<1 || Number(match[3])>65535)return
  const scheme=match[1].toUpperCase()==='HTTPS'?'https':'http'
  const options={keepAlive:false,proxyEnv:{HTTPS_PROXY:scheme+'://'+match[2]+':'+match[3]}}
  return options
}

function send(url:string,body:Uint8Array,options:AgentOptions,signal:AbortSignal,pulse:(n:number)=>void) {
  return new Promise<Response>((resolve,reject)=>{
    const req=request(url,{
      method:'POST',agent:new Agent(options),signal,headers:{
        'Content-Type':'application/octet-stream','Content-Length':body.length
      }
    },response=>{
      const status=response.statusCode||0
      if (status<200||status>=300) {
        response.destroy()
        reject(Error('中转发送失败'))
        return
      }
      let length=0
      response.on('data',chunk=>{
        length+=chunk.length
        if(length>8192)response.destroy(Error('中转响应异常'))
      })
      response.on('error',reject)
      response.once('end',()=>resolve(new Response('OK')))
      response.once('aborted',()=>reject(Error('中转连接已断开')))
    })
    req.on('error',reject)
    let offset=0
    const pump=()=>{
      if(signal.aborted||req.destroyed)return
      pulse(offset)
      while(offset<body.length){
        const chunk=body.subarray(offset,offset+65536)
        offset+=chunk.length
        if(!req.write(chunk)){req.once('drain',pump);return}
      }
      req.end()
    }
    pump()
  })
}

export function pipeClient(resolveProxy:(target:string)=>Promise<string>,web:PipeFetch):PipeFetch {
  return async(url,init,pulse=()=>{})=>{
    if(!url.startsWith(pipeOrigin+'/') || !/^[a-f0-9]{48}$/.test(url.slice(pipeOrigin.length+1)))throw Error('中转地址无效')
    if(init.method==='POST' && init.body instanceof Uint8Array && init.signal){
      const route=await resolveProxy(pipeOrigin).catch(()=>'')
      const options=proxyOptions(route)
      if(options){
        init.signal.throwIfAborted()
        return send(url,init.body,options,init.signal,pulse)
      }
    }
    return web(url,init)
  }
}
