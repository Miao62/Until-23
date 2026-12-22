import type { Reading, Message, Member, Alias } from './studio'
import { RULES } from './brands'
function number(v:unknown){
  if(typeof v!=='number' && (typeof v!=='string' || !v.trim())) return undefined
  const n=Number(v)
  return Number.isFinite(n)?n:undefined
}
export function parseAgy(json:string):Reading[] {
  const root=JSON.parse(json), groups=root?.command?.data?.groups
  if(root?.status!=='SUCCESS'||!Array.isArray(groups)) throw Error('Antigravity 未返回额度，请检查 CLI 登录和网络')
  const rows:Reading[]=[{},{}]
  for(const group of groups){
    if(!Array.isArray(group?.buckets)) continue
    for(const b of group.buckets){
      if(!b || typeof b!=='object') continue
      const id=String(b.id??'').toLowerCase(), label=String(group.name||'')
      const index=id.startsWith('gemini-')?0:/^(3p|claude)-/.test(id)?1:/gemini/i.test(label)?0:/claude/i.test(label)?1:-1
      const n=number(b.remaining_fraction),disabled=b.disabled===true
      if(index<0 || (!disabled && (n===undefined || n<0 || n>1))) continue
      const reset=typeof b.reset_time==='string'?Date.parse(b.reset_time):NaN
      const limit={percent:(n??0)*100,disabled,reset:reset>=Date.UTC(2000,0)?reset:undefined}
      if(b.window==='5h'||id.endsWith('-5h')) rows[index].five=limit
      if(b.window==='weekly'||id.endsWith('-weekly')) rows[index].week=limit
    }
  }
  return rows
}
// The desktop client uses prolite for the personal Pro 100 tier. Never infer
// a tier from usage, a missing 5h window, or the position of a profile.
const codexPlans:Record<string,string>={
  plus:'Plus', pro:'Pro', prolite:'Pro 100', pro100:'Pro 100',
  pro200:'Pro 200', pro500:'Pro 500', team:'Team', enterprise:'Enterprise',
  edu:'Edu', go:'Go', free:'Free', business:'Business'
}
export function formatCodexPlan(raw:unknown):string|undefined {
  if(typeof raw!=='string')return
  const key=raw.trim().toLowerCase().replace(/[ _-]+/g,'')
  return Object.hasOwn(codexPlans,key) ? codexPlans[key] : undefined
}
export function resolveCodexPlan(live:unknown,metadata:unknown):string|undefined {
  const plan=formatCodexPlan(live), fallback=formatCodexPlan(metadata)
  if(plan==='Pro' && fallback?.startsWith('Pro '))return fallback
  return plan ?? fallback
}
export function parseCodex(result:any):Reading {
  const b=result?.rateLimitsByLimitId?.codex??result?.rateLimits
  if(!b || (b.limitId && b.limitId!=='codex')) throw Error('Codex 未返回主账号额度')
  const row:Reading={}
  for(const w of [b.primary,b.secondary]){
    const used=number(w?.usedPercent), mins=number(w?.windowDurationMins), ts=number(w?.resetsAt)
    if(used===undefined||used<0||used>100||(mins!==300&&mins!==10080)) continue
    row[mins===300?'five':'week']={percent:100-used,disabled:false,reset:ts && ts>0 && ts<253402300800?ts*1000:undefined}
  }
  const plan=resolveCodexPlan(b.planType ?? b.plan_type,
    resolveCodexPlan(result?.rateLimits?.planType ?? result?.rateLimits?.plan_type, result?.planType ?? result?.plan_type))
  if(plan) row.plan=plan
  return row
}
function parseResetTimestamp(raw:unknown):number|undefined {
  if(typeof raw==='number' && Number.isFinite(raw) && raw>0){
    const ms=raw<1e12?raw*1000:raw
    return ms>=Date.UTC(2000,0) && ms<253402300800000 ? ms : undefined
  }
  if(typeof raw==='string' && raw.trim()){
    const num=Number(raw)
    if(Number.isFinite(num) && num>0) return parseResetTimestamp(num)
    const parsed=Date.parse(raw)
    return Number.isFinite(parsed) && parsed>=Date.UTC(2000,0) ? parsed : undefined
  }
  return undefined
}
export function inferClaudePlan(org:any):string|undefined {
  if(!org || typeof org!=='object') return undefined
  const tier=String(org.rate_limit_tier ?? org.billing_type ?? '').toLowerCase()
  const caps=Array.isArray(org.capabilities)?org.capabilities.map((c:unknown)=>String(c).toLowerCase()):[]
  if(tier.includes('max_20x') || tier.includes('max_20')) return 'Max 20x'
  if(tier.includes('max_5x') || tier.includes('max_5')) return 'Max 5x'
  if(tier.includes('max') || caps.some((c:string)=>c.includes('claude_max'))) return 'Max'
  if(tier.includes('enterprise') || caps.includes('enterprise')) return 'Enterprise'
  if(tier.includes('team') || caps.includes('raven') || caps.includes('team')) return 'Team'
  if(tier.includes('pro') || caps.includes('claude_pro')) return 'Pro'
  if(caps.includes('chat')) return 'Free'
  return undefined
}
function parseClaudeWindow(w:any):{percent:number;disabled:boolean;reset?:number}|undefined {
  if(!w || typeof w!=='object') return undefined
  const used=number(w.utilization ?? w.used_percentage ?? w.usedPercent)
  if(used===undefined || used<0 || used>100) return undefined
  return {
    percent: Math.max(0, Math.min(100, 100 - used)),
    disabled: false,
    reset: parseResetTimestamp(w.resets_at ?? w.resetsAt)
  }
}
export function parseClaudeUsage(raw:any, org?:any):Reading {
  if(!raw || typeof raw!=='object') throw Error('Claude 未返回有效额度数据')
  const five=parseClaudeWindow(raw.five_hour ?? raw.rate_limits?.five_hour)
  const week=parseClaudeWindow(raw.seven_day ?? raw.rate_limits?.seven_day ?? raw.seven_day_sonnet)
  const plan=inferClaudePlan(org)
  if(!five && !week) {
    if(plan==='Free') return { plan, source: 'Claude 账号' }
    throw Error('Claude 未返回 5 小时或周额度窗口')
  }
  return {
    ...(five ? { five } : {}),
    ...(week ? { week } : {}),
    ...(plan ? { plan } : {}),
    source: 'Claude Code'
  }
}
export function candidates(pool:readonly Member[], last:Message, errors:Partial<Record<Alias,string>>,random=Math.random) {
  const list=pool.filter(m=>m.alias!==last.speaker && !errors[m.alias])
  for(let i=list.length-1;i>0;i--){const j=Math.floor(random()*(i+1));[list[i],list[j]]=[list[j],list[i]]}
  const mentioned=(m:Member)=>Number(new RegExp('@'+m.alias+'(?![a-z0-9_])','i').test(last.text))
  return list.sort((a,b)=>mentioned(b)-mentioned(a))
}
export function parseReply(raw:string){
  const s=raw.trim().replace(/^```[^\n]*\n([\s\S]*)```$/,'$1')
  try{const o=JSON.parse(s);if(typeof o?.reply==='string' && Object.keys(o).length===1 && [...o.reply].length<=1400) return o.reply.trim() as string}catch{}
  throw Error('模型没有返回有效的聊天消息')
}
export function cleanTopic(s:string){return [...s.replace(/[\p{P}\p{Z}\p{C}<>|*~$^+=\s]/gu,'')].slice(0,10).join('')}
export function makePrompt(m:Member,messages:Message[],pool:readonly Member[]){
  const recent:{speaker:string;text:string}[]=[]
  let size=0
  for(const x of messages.slice(-30).reverse()){
    size+=[...x.text].length
    if(size>18000) break
    recent.unshift({speaker:pool.find(p=>p.alias===x.speaker)?.name??x.speaker,text:x.text})
  }
  return RULES+'\n\nYour name: '+m.name+'\nMention handle: @'+m.alias+'\nMessages oldest first:\n'+JSON.stringify(recent)
}
