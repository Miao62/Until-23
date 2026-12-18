import { unseal } from './relay'

// A sender and receiver meet at a fresh, single-use HTTPS URL. Only the AES-GCM
// frame is relayed. The QR secret, file name and directory never go in the URL.
export const pipeOrigin = 'https://ppng.io'
export type PipeFetch = (url:string, options:RequestInit, progress?:(loaded:number)=>void)=>Promise<Response>
export interface Ticket {
  ticket: string
  path: string
  size: number
  id?: string
  name?: string
  original?: number
}
export function readTicket(secret:string,body:Buffer):Ticket {
  const info:Ticket=JSON.parse(unseal(secret,'pipe',body).toString())
  if (typeof info?.ticket!=='string'||!/^[a-f0-9]{48}$/.test(info.ticket) ||
      typeof info.path!=='string'|| !/^\/(?:put|f\/[a-zA-Z0-9_-]{22})$/.test(info.path) ||
      !Number.isSafeInteger(info.size)||info.size<28||info.size>20*1024*1024+28) throw Error('无效的中转请求')
  if (info.path==='/put' && (typeof info.id!=='string'||!/^[a-f0-9]{32}$/.test(info.id)||
      typeof info.name!=='string'||!info.name.length||info.name.length>4096)) throw Error('无效的文件')
  if (info.original!==undefined && (info.path!=='/put'||!Number.isSafeInteger(info.original)||
      info.original<=info.size-28||info.original>20*1024*1024))throw Error('无效的文件长度')
  return info
}

export async function exchange(fetcher:PipeFetch, t:Ticket, stop:AbortSignal, outgoing?:Buffer, progress?:(loaded:number)=>void) {
  const ctrl=new AbortController()
  const cancel=()=>ctrl.abort()
  const url=pipeOrigin+'/'+t.ticket
  if (stop.aborted) throw Error('互传已停止')
  stop.addEventListener('abort',cancel,{once:true})
  let idle:NodeJS.Timeout | undefined
  const reset=(ms:number)=>{clearTimeout(idle);idle=setTimeout(cancel,ms)}
  reset(18000)
  try {
    const settings:RequestInit={redirect:'error',credentials:'omit',cache:'no-store',signal:ctrl.signal,referrerPolicy:'no-referrer'}
    if (outgoing) {
      if (outgoing.length!==t.size) throw Error('文件大小已改变')
      settings.method='POST'
      settings.body=new Uint8Array(outgoing)
      settings.headers={'Content-Type':'application/octet-stream'}
      reset(50000)
    }
    const response=await fetcher(url,settings,n=>{if(!ctrl.signal.aborted){reset(50000);progress?.(n)}})
    if (!response.ok || !response.body) throw Error('中转线路暂时不可用')
    const reader=response.body.getReader()
    if (outgoing) {
      let n=0
      for (;;) {
        reset(45000)
        const r=await reader.read()
        if (r.done) break
        n+=r.value.length
        if(n>8192) throw Error('中转响应异常')
      }
      return Buffer.alloc(0)
    }
    const expected=response.headers.get('content-length')
    if (expected!==null && Number(expected)!==t.size) throw Error('大小不符')
    const buf=Buffer.allocUnsafe(t.size)
    let offset=0
    for (;;) {
      reset(20000)
      const r=await reader.read()
      if(r.done) break
      if(offset+r.value.length>t.size) throw Error('文件超出大小')
      buf.set(r.value,offset)
      offset+=r.value.length
      progress?.(offset)
    }
    if(offset!==t.size) throw Error('文件不完整')
    return buf
  } finally {
    clearTimeout(idle)
    stop.removeEventListener('abort',cancel)
    ctrl.abort()
  }
}
