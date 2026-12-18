import { run } from './process'
import { join } from 'node:path'
import { session } from 'electron'
import { connect } from 'node:net'
const oauth='https://oauth2.googleapis.com/token'
const skip='网络或代理未就绪，已跳过查询以避免弹出登录'
async function endpoint(target:string) {
  let value=process.env.HTTPS_PROXY || process.env.HTTP_PROXY
  if(!value){
    const route=await session.defaultSession.resolveProxy(target)
    const match=/^(PROXY|HTTPS|SOCKS5?)\s+([^;]+)/i.exec(route)
    if(match) value=(match[1]==='PROXY'?'http':match[1].toLowerCase())+'://'+match[2]
  }
  return value ? new URL(value.includes('://')?value:'http://'+value) : undefined
}
function checkPort(p:URL){
  return new Promise<void>((resolve,reject)=>{
    const s=connect(Number(p.port || (p.protocol==='https:'?443:80)),p.hostname)
    s.setTimeout(700)
    s.once('connect',()=>{s.destroy();resolve()})
    const fail=()=>{s.destroy();reject(Error(skip))}
    s.once('timeout',fail);s.once('error',fail)
  })
}
export async function cliEnv(agy:boolean|'usage',signal?:AbortSignal) {
  const env={...process.env}
  try{
    const proxy=await endpoint(agy?oauth:'https://chatgpt.com')
    if(proxy){
      if(agy===true) await checkPort(proxy)
      for(const k of ['HTTPS_PROXY','HTTP_PROXY','https_proxy','http_proxy']) env[k]=proxy.href
    }
    env.no_proxy=env.NO_PROXY=[...new Set([...(env.NO_PROXY||'').split(/[,;]/).filter(Boolean),'localhost','127.0.0.1','::1'])].join(',')
    // Keep the preflight for model prompts. The dedicated usage command
    // performs its own read and may succeed even if the OAuth probe cannot.
    if(agy===true){
      // Use the Windows TLS store and exactly the same proxy environment as the CLI.
      const curl=join(process.env.SystemRoot!,'System32/curl.exe')
      const result=await run(curl,['--disable','--silent','--show-error','--head','--max-time','5',
        '--output','NUL','--write-out','%{http_code}',...(proxy?[]:['--noproxy','*']),oauth],{env,signal,timeout:5000})
      const status=Number(result.out.trim())
      if(result.code || !status || status===407 || status>=500)throw Error(skip)
    }
    if(agy){
      // Credential names vary by CLI version and storage backend. Only the
      // client can tell whether the current session is authenticated.
      env.CI='1'
      env.ANTIGRAVITY_REMOTE_OOB_AUTH='1'
    }
    signal?.throwIfAborted()
    return env
  }catch(e){if(signal?.aborted) signal.throwIfAborted();throw agy?Error(skip):e}
}
