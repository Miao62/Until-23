import { parseAgy,parseCodex } from '../../src/shared/parsers'
import type { Config,Quota,Studio } from '../../src/shared/studio'
import { run,diagnostic } from './process'
import { cliEnv } from './proxyHelper'
export class QuotaService {
  state:Quota={rows:[{},{},{}],busy:false,next:0}
  private stopSignal=new AbortController()
  private timer?:NodeJS.Timeout
  constructor(
    private config:()=>Config,
    private paths:()=>Promise<Studio['cli']>,
    private changed:()=>void
  ){}
  schedule(){
    clearTimeout(this.timer)
    if(this.stopSignal.signal.aborted)return
    const delay=this.config().interval*60000
    this.state.next=Date.now()+delay
    this.timer=setTimeout(()=>void this.refresh(),delay)
  }
  async refresh(){
    if(this.state.busy||this.stopSignal.signal.aborted)return
    clearTimeout(this.timer)
    this.state.busy=true; this.changed()
    const paths=await this.paths(),signal=this.stopSignal.signal
    await Promise.all((['agy','codex'] as const).map(async provider=>{
      const indices=provider==='agy'?[0,1]:[2]
      try{
        if(!paths[provider])throw Error('找不到 '+provider+'.exe，请检查设置')
        const env=await cliEnv(provider==='agy',signal)
        let rows
        if(provider==='agy'){
          const r=await run(paths.agy,['-p','/usage','--output-format','json'],{env,signal,timeout:45000})
          if(r.code)throw Error('Antigravity 查询失败，请检查登录和网络')
          rows=parseAgy(r.out)
        }else{
          let result:ReturnType<typeof parseCodex>|undefined,ready=false
          await run(paths.codex,['app-server'],{env,signal,timeout:45000,start:{id:1,method:'initialize',params:{clientInfo:{name:'until23',version:'2.0'}}},
            protocol:(line,send,finish)=>{
              if(!line.trim())return
              const m=JSON.parse(line)
              if(m.id!==1&&m.id!==2)return
              if(m.error)throw Error('Codex 查询失败，请检查账号登录和网络')
              if(m.id===1&&!ready){ready=true;send({method:'initialized'});send({id:2,method:'account/rateLimits/read'})}
              if(m.id===2&&ready){result=parseCodex(m.result);finish()}
            }})
          if(!result)throw Error('Codex 连接已关闭')
          rows=[result]
        }
        indices.forEach((index,j)=>{this.state.rows[index]={...rows[j],at:Date.now()}})
      }catch(e){
        for(const i of indices)this.state.rows[i]={...this.state.rows[i],error:diagnostic(e)}
      }
      this.changed()
    }))
    this.state.busy=false;this.schedule();this.changed()
  }
  stop(){clearTimeout(this.timer);this.stopSignal.abort()}
}
