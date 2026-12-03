import { mkdirSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { members, type Config,type Member,type Room,type Studio,type Message } from '../../src/shared/studio'
import { candidates,makePrompt,parseReply,cleanTopic } from '../../src/shared/parsers'
import { TOPIC_RULES } from '../../src/shared/brands'
import { run,diagnostic } from './process'
import { cliEnv } from './proxyHelper'
export class RoundtableService {
  state:Room={messages:[],active:false,status:'等待你开口',errors:{},exporting:false,file:''}
  private generation=0
  private turn?:AbortController
  private queue=Promise.resolve()
  private lifetime=new AbortController()
  private deadline=0
  private count=0
  constructor(private config:()=>Config,private paths:()=>Studio['cli'],private changed:()=>void,private cwd:string){

  }
  private async call(m:Member,prompt:string,signal:AbortSignal){
    const exe=this.paths()[m.provider],model=this.config()[m.alias],agy=m.provider==='agy'
    mkdirSync(this.cwd,{recursive:true})
    writeFileSync(join(this.cwd,'reply-schema.json'),JSON.stringify({type:'object',properties:{reply:{type:'string'}},required:['reply'],additionalProperties:false}))
    if(!exe)throw Error('找不到 '+m.provider)
    const env=await cliEnv(agy,signal)
    const args=agy?['--mode','plan','--model',model,'--input-format','stream-json','--output-format','stream-json']:
      ['-a','never','exec','--ignore-user-config','--skip-git-repo-check','--sandbox','read-only','--ephemeral','-m',model,'-c','model_reasoning_effort="high"','--output-schema',join(this.cwd,'reply-schema.json'),'--json','-']
    const input=agy?JSON.stringify({event:'user',message:{content:prompt}})+'\n':prompt
    const r=await run(exe,args,{input,signal,env,cwd:this.cwd})
    const events=r.out.split(/\r?\n/).flatMap(s=>{try{return [JSON.parse(s)]}catch{return []}}).reverse()
    const result=events.find(e=>e?.event==='result')?.result
    const raw=agy?(result?.status==='SUCCESS'?result.response:undefined):events.find(e=>e?.type==='item.completed'&&e.item?.type==='agent_message')?.item.text
    if(r.code||typeof raw!=='string')throw Error(diagnostic(result?.error||events.find(e=>e?.type==='error')?.message||r.err||'模型未返回发言'))
    return parseReply(raw)
  }
  send(text:string){
    if(typeof text!=='string'||!text.trim()||[...text].length>4000)throw Error('消息需要 1 至 4000 字')
    this.state.messages.push({speaker:'你',text:text.trim(),at:Date.now()})
    this.start(!this.state.active)
  }
  start(reset=true){
    if(!this.state.messages.length)return
    this.turn?.abort(); const id=++this.generation
    this.turn=new AbortController()
    if(reset){this.deadline=Date.now()+300000;this.count=0}
    this.state.errors={};this.state.active=true;this.changed()
    this.queue=this.queue.then(()=>this.loop(id)).catch(e=>{if(id===this.generation)this.pause(diagnostic(e))})
  }
  private async loop(id:number){
    while(id===this.generation && Date.now()<this.deadline && this.count<12){
      const pool=members.filter(m=>this.paths()[m.provider])
      const list=candidates(pool,this.state.messages.at(-1)!,this.state.errors)
      let added=false
      for(const m of list){
        if(id!==this.generation || Date.now()>=this.deadline)break
        this.state.thinking=m.alias;this.state.status=m.name+' 正在思考';this.changed()
        const timeout=AbortSignal.timeout(Math.max(1,Math.min(60000,this.deadline-Date.now())))
        try{
          const reply=await this.call(m,makePrompt(m,this.state.messages,members),AbortSignal.any([timeout,this.turn!.signal]))
          if(id!==this.generation)return
          if(reply && !this.state.messages.slice(-6).some(x=>x.text===reply)){
            this.state.messages.push({speaker:m.alias,text:reply,at:Date.now()});this.count++;added=true;break
          }
        }catch(e){if(id!==this.generation)return;this.state.errors[m.alias]=timeout.aborted?'本次发言超时':diagnostic(e)}
      }
      if(!added)break
    }
    if(id===this.generation)this.pause(this.count>=12||Date.now()>=this.deadline?'本轮已结束':Object.keys(this.state.errors).length?'部分成员连接失败':'等待你开口')
  }
  pause(status='已暂停'){this.generation++;this.turn?.abort();this.state.active=false;this.state.thinking=undefined;this.state.status=status;this.changed()}
  clear(){this.pause('等待你开口');this.state.messages=[];this.state.errors={};this.state.file='';this.changed()}
  async topic(messages:Message[]){
    const local=messages.filter(m=>m.speaker==='你').map(m=>cleanTopic(m.text)).find(Boolean)||''
    const fallback=[...local].length>=4?local:cleanTopic(local+'圆桌对话')
    let size=0
    const context=messages.slice(0,20).filter(m=>(size+=m.text.length)<=8000).map(({speaker,text})=>({speaker,text}))
    try{const topic=cleanTopic(await this.call(members[0],TOPIC_RULES+'\n'+JSON.stringify(context),AbortSignal.any([this.lifetime.signal,AbortSignal.timeout(25000)])))
      return [...topic].length>=4?topic:fallback
    }catch{return fallback}
  }
  stop(){this.lifetime.abort();this.pause()}
}
