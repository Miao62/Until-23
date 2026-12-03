import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { join } from 'node:path'

const children=new Set<ChildProcessWithoutNullStreams>()
let closing=false
function kill(p:ChildProcessWithoutNullStreams) {
  if(!p.pid || p.exitCode!==null || p.signalCode) return
  if(process.platform==='win32') spawnSync(join(process.env.SystemRoot!,'System32','taskkill.exe'), ['/PID',String(p.pid),'/T','/F'],{windowsHide:true,timeout:4000,stdio:'ignore'})
  else p.kill('SIGKILL')
}
export function shutdown(){closing=true; for(const child of children) kill(child)}
export function diagnostic(e:unknown) {
  return String(e instanceof Error ? e.message : e).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g,'').replace(/https?:\/\/\S+/g,'[链接]').split(/\r?\n/).filter(Boolean).at(-1)?.slice(0,260)||'操作失败'
}
interface Options {
  env?:NodeJS.ProcessEnv; cwd?:string; signal?:AbortSignal; timeout?:number; input?:string
  onLine?:(line:string,stderr:boolean)=>void
  protocol?:(line:string,send:(value:unknown)=>void,finish:()=>void)=>void
  start?:unknown
}
export async function run(exe:string,args:string[],o:Options={}) {
  o.signal?.throwIfAborted()
  if(closing) throw Error('应用正在退出')
  return new Promise<{out:string;err:string;code:number}>((resolve,reject)=>{
    const p=spawn(exe,args,{windowsHide:true,env:o.env,cwd:o.cwd,stdio:'pipe'})
    children.add(p)
    let out='',err='',failure:Error|undefined,finished=false
    const abort=()=>{failure=Error('任务已停止');kill(p)}
    const timer=setTimeout(()=>{failure=Error('客户端或命令执行超时');kill(p)},o.timeout??60_000)
    o.signal?.addEventListener('abort',abort,{once:true})
    const send=(v:unknown)=>{if(!p.stdin.destroyed) p.stdin.write(JSON.stringify(v)+'\n')}
    const finish=()=>{finished=true;kill(p)}
    for(const [stream,isErr] of [[p.stdout,false],[p.stderr,true]] as const){
      const reader=createInterface({input:stream,crlfDelay:Infinity})
      reader.on('line',line=>{
        if(isErr) err=(err+line+'\n').slice(-65536)
        else out=(out+line+'\n').slice(-4_000_000)
        o.onLine?.(line,isErr)
        if(!isErr && !failure && !finished) try{o.protocol?.(line,send,finish)}catch(e){failure=Error(diagnostic(e));kill(p)}
      })
    }
    p.stdin.on('error',()=>{})
    p.on('error',e=>{failure=e})
    p.on('close',code=>{
      clearTimeout(timer);children.delete(p);o.signal?.removeEventListener('abort',abort)
      if(failure) reject(failure)
      else resolve({out:out.trimEnd(),err:err.trim(),code:finished?0:code??-1})
    })
    if(o.protocol) send(o.start)
    else p.stdin.end(o.input??'')
  })
}
