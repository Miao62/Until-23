import type { Reading } from './studio'
import { formatCodexPlan } from './parsers'
import type { SessionLedgerEntry, TokenSource, TokenSourceFilter } from './tokenUsage'

// Standard text USD per 1M tokens. Input, cache read, output (including reasoning).
// https://developers.openai.com/api/docs/pricing
// https://aistudio.google.com/docs/pricing
// https://platform.claude.com/docs/en/about-claude/pricing
export const prices: Record<string,readonly [number,number,number]> = {
  'gpt-6.3-astra':[8,.4,40], 'gpt-6.2-astra':[8,.4,40], 'gpt-6-astra':[10,1,50],
  'gpt-6.2-sol':[2,.1,10], 'gpt-6.1-sol':[2,.1,10], 'gpt-6.1-terra':[1,.05,5],
  'gpt-6.3-astra:long':[16,.8,60], 'gpt-6.2-astra:long':[16,.8,60],
  'gpt-6.2-sol:long':[4,.2,15], 'gpt-6.1-terra:long':[2,.1,7.5],
  'gpt-6-luna':[.1,.01,.5], 'gpt-6-luna:long':[.2,.02,.75],
  'gpt-5.6-sol':[5,.5,30], 'gpt-5.6-terra':[2,.2,12],
  'gemini-4-neon':[3,.15,15], 'gemini-4-hydrogen':[1.5,.075,7.5], 'gemini-4-carbon':[4,.2,20],
  'claude-opus-5-5':[4,.2,20], 'claude-opus-5-6':[4,.2,20]
}
export function priceId(model:string) {
  return model.toLowerCase().trim().replace(/-(?:tiered-)?(?:high|medium|low|control)$/,'')
}
export type Group = 'codex'|'gemini'|'claude'
export type Parts = [input:number, cache:number, output:number]
export type Sample = [time:number, model:string, tokens:number, input:number, cache:number, output:number, reset?:number, usedPct?:number|null, plan?:string]
export type LivePoint = [at:number, tokens:number, output:number]
export type PriceRow = {source:TokenSource; day:string; model:string; parts:Parts}
export type WindowUsage = {at:number;group:Group;reset:number;tokens:number;covered:number;usd:number;usedPct?:number|null;plan?:string;model?:string}
export type InsightData = {bills:PriceRow[]; recent:Record<TokenSource,LivePoint[]>; windows:WindowUsage[]}
export const weekMs = 7*86400000

export function equivalent(model:string,parts:Parts) {
  const id=priceId(model)
  if (!Object.hasOwn(prices,id) || parts.some(n=>!Number.isFinite(n)||n<0)) return
  const [a,b,c]=prices[id]
  return (parts[0]*a + parts[1]*b + parts[2]*c)/1e6
}

export function addParts(dict:Record<string,Parts>,model:string,input:number,cache:number,output:number) {
  const id=priceId(model)
  if (!Object.hasOwn(prices,id)) return
  const p=dict[id] ??= [0,0,0]
  p[0]+=input; p[1]+=cache; p[2]+=output
}

export function groupOf(source:TokenSource,model:string):Group|undefined {
  if(source==='codex') return 'codex'
  if(/^gemini-/i.test(model))return 'gemini'
  if(/^(claude-|3p-)/i.test(model))return 'claude'
}

// The renderer receives only anonymous aggregates, never prompts or rollout paths.
export function collectInsights(entries:SessionLedgerEntry[],now:number):InsightData {
  const bills=new Map<string,PriceRow>(), windows=new Map<string,WindowUsage>()
  const recent:InsightData['recent']={agy:[],codex:[]}
  for(const entry of entries){
    const {source}=entry
    for(const [day,record] of Object.entries(entry.daily)){
      const models=Object.keys(record.models)
      // Legacy single-model sessions need no re-index. Never allocate a mixed
      // day's cached tokens to the largest model when the breakdown is missing.
      const parts:Record<string,Parts>=record.priced ?? {}
      if(!record.priced && models.length===1) {
        addParts(parts,models[0],record.freshInput,record.cached,record.reasoning+record.output)
      }
      for(const [model,p] of Object.entries(parts)){
        const key=source+'|'+day+'|'+model
        let b=bills.get(key)
        if(!b){b={day,source,model,parts:[0,0,0]};bills.set(key,b)}
        for(let i=0;i<3;i++)b.parts[i]+=p[i]
      }
    }
    for(const [time,model,tokens,input,cache,output,reset=0,usedPct,plan] of entry.meter??[]){
      if(time>now || time<now-weekMs || tokens<=0)continue
      if(time>=now-300000)recent[source].push([time,tokens,output])
      const group=groupOf(source,model)
      if(!group)continue
      const minute=Math.floor(time/60000)
      const key=[group,reset,minute,plan,usedPct].join('|')
      let w=windows.get(key)
      if(!w){w={at:time,group,reset,usedPct,plan,tokens:0,covered:0,usd:0};windows.set(key,w)}
      w.at=Math.min(w.at,time)
      w.tokens+=tokens
      const amount=equivalent(model,[input,cache,output])
      if(amount!=null){
        w.usd+=amount;w.covered+=input+cache+output
        const id=priceId(model).split(':')[0]
        w.model=w.model && w.model!==id ? 'mixed' : id
      }
    }
  }
  return {bills:[...bills.values()],recent,windows:[...windows.values()].sort((a,b)=>a.at-b.at)}
}

export function priceSummary(data:InsightData|undefined,source:TokenSourceFilter,from='',until='9999') {
  const models=new Map<string,{model:string;usd:number;parts:Parts}>()
  let usd=0,covered=0,discount=0
  for(const b of data?.bills??[]){
    if((source!=='all' && b.source!==source) || b.day<from || b.day>until)continue
    const value=equivalent(b.model,b.parts)
    if(value==null)continue
    const [a,c]=prices[priceId(b.model)]
    usd+=value
    covered+=b.parts[0]+b.parts[1]+b.parts[2]
    discount+=(a-c)*b.parts[1]/1e6
    const row=models.get(b.model)??{model:b.model,usd:0,parts:[0,0,0] as Parts}
    row.usd+=value
    for(let i=0;i<3;i++)row.parts[i]+=b.parts[i]
    models.set(b.model,row)
  }
  return {usd,covered,discount,models:[...models.values()].sort((a,b)=>b.usd-a.usd)}
}

export function speed(data:InsightData|undefined,source:TokenSourceFilter,now:number,seconds:60|300) {
  const bars:number[]=Array(60).fill(0)
  let tokens=0,output=0,last=0
  const end=Math.floor(now/1000)*1000+1000
  for(const src of ['codex','agy'] as const){
    if(source!=='all' && src!==source)continue
    for(const [at,total,out] of data?.recent[src]??[]){
      if(at>now)continue
      last=Math.max(last,at)
      const slot=59-Math.floor((end-1-at)/(seconds*1000/60))
      if(slot<0 || slot>59)continue
      bars[slot]+=total; tokens+=total;output+=out
    }
  }
  return {bars,burn:tokens*60/seconds,tps:output/seconds,last,output,tokens}
}

// Use a high-water mark for this reset. Concurrent sessions can briefly report
// e.g. 20, 21, 20, 21. The second 21 is not another percentage point.
function measuredUsage(rows:WindowUsage[]){
  let high=-1, last=0, advancedAt=0, tracking=false
  let anchor:WindowUsage|undefined
  let points=0,tokens=0,usd=0,covered=0,model=''
  const sample={points:0,tokens:0,usd:0,covered:0,rates:[] as {usd:number;model:string}[]}
  for(const row of rows){
    if(!anchor || anchor.plan!==row.plan || Math.abs(anchor.reset-row.reset)>5000){
      high=-1
      anchor=row
    }
    const pct=row.usedPct
    if(pct==null || !Number.isFinite(pct) || pct<0 || pct>100){tracking=false;continue}
    const step=pct-high
    if(high<0 || row.at-last>30*60000 || step>1.000001 ||
        step< -1.000001 || (step<0 && row.at-advancedAt>120000)){
      tracking=false
    }else if(step>0){
      if(tracking)points+=step
      // Fractional readings must also span a full point to avoid amplifying noise.
      if(!tracking || points>=1-1e-6){
        if(tracking && tokens>0){
          sample.points+=points
          sample.tokens+=tokens
          sample.usd+=usd
          sample.covered+=covered
          if(covered>0)sample.rates.push({usd:usd/points,model})
        }
        tracking=true
        points=tokens=usd=covered=0
        model=''
      }
    }
    if(tracking){
      tokens+=row.tokens
      usd+=row.usd
      covered+=row.covered
      if(row.model)model=model && row.model!==model ? 'mixed' : row.model
    }
    if(step>0){high=pct;advancedAt=row.at}
    last=row.at
  }
  return sample
}

function quantile(sorted:number[],fraction:number){
  const i=(sorted.length-1)*fraction, lo=Math.floor(i)
  return sorted[lo]+(sorted[Math.ceil(i)]-sorted[lo])*(i-lo)
}

// Reference only. Never use a different reset's samples to assign usage or
// predict a balance. Split the timeline before finding complete intervals.
export function weeklyReference(windows:WindowUsage[],plan:string,model:string,now:number){
  if(!plan || !model || model==='mixed')return
  const groups=new Map<number,WindowUsage[]>()
  for(const row of windows){
    if(row.group!=='codex'||row.plan!==plan||!row.reset||row.at<now-weekMs||row.at>now||
       row.at>=row.reset||row.at<row.reset-weekMs)continue
    const reset=[...groups.keys()].find(r=>Math.abs(r-row.reset)<=5000)??row.reset
    const group=groups.get(reset)??[]
    group.push(row)
    groups.set(reset,group)
  }
  const values=[...groups.values()].flatMap(rows=>measuredUsage(rows.sort((a,b)=>a.at-b.at)).rates)
    .filter(r=>r.model===model).map(r=>r.usd*100).sort((a,b)=>a-b)
  if(values.length<8)return
  return {n:values.length,low:quantile(values,.25),median:quantile(values,.5),high:quantile(values,.75)}
}

export function projectWeek(windows:WindowUsage[],group:Group,reading:Reading,now:number,multiple=false,ambiguous=false) {
  const week=reading.week, reset=week?.reset, left=week?.percent
  if(reading.error || reading.unbound || !week || week.disabled || left==null ||
     !Number.isFinite(left) || left<0 || left>100 || (reset!=null && (!Number.isFinite(reset)||reset<=now)))return
  const result={left,reset,tokens:undefined as number|undefined,usd:undefined as number|undefined,
    usdRate:undefined as number|undefined,model:'',
    used:0,amount:0,covered:0,reason:'',unmatched:0,sample:undefined as ReturnType<typeof measuredUsage>|undefined}
  if(!reset || reset>now+weekMs+120000){result.reason='缺少有效周期';return result}
  if(ambiguous){result.reason='重置时间重叠';return result}
  const plan=formatCodexPlan(reading.plan)
  const matched:WindowUsage[]=[]
  for(const p of windows){
    if(p.group!==group || p.at<reset-weekMs || p.at>=reset || p.at>now) continue
    if(group==='codex'){
      if((p.reset ? Math.abs(p.reset-reset)>120000 : multiple) || (plan && p.plan && p.plan!==plan)){
        result.unmatched+=p.tokens
        continue
      }
      if(p.reset && (!plan || plan===p.plan))matched.push(p)
    }
    result.used+=p.tokens;result.amount+=p.usd;result.covered+=p.covered
  }
  if(left===0){result.tokens=0;result.usd=0;return result}
  if(reading.at && now-reading.at>15*60000){result.reason='请刷新额度';return result}
  if(100-left<1 || !result.used){result.reason=100-left<1?'待用满 1%':'等待本期样本';return result}
  if(group==='codex'){
    const sample=result.sample=measuredUsage(matched.sort((a,b)=>a.at-b.at))
    if(sample.points<2-1e-6){result.reason='等待连续读数';return result}
    result.tokens=sample.tokens*left/sample.points
    if(sample.rates.length>=2){
      result.usdRate=quantile(sample.rates.map(r=>r.usd).sort((a,b)=>a-b),.5)
      result.usd=result.usdRate*left
      const model=sample.rates[0].model
      if(sample.rates.every(r=>r.model===model))result.model=model
    }
    return result
  }
  const ratio=left/(100-left)
  result.tokens=result.used*ratio
  if(result.covered)result.usd=result.amount*ratio
  return result
}
