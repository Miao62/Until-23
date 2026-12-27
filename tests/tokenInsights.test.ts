import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { collectInsights, equivalent, priceSummary, projectWeek, speed, weekMs, weeklyReference, type WindowUsage } from '../src/shared/tokenInsights'
import { aggregateLedger, emptyDailyBreakdown, parseCodexRolloutJsonl, type SessionLedgerEntry } from '../src/shared/tokenUsage'
import { needsMeter, readRollout } from '../electron/services/usageMeter'

const now=Math.floor(Date.now()/1000)*1000
const reset=now+86400000
const key='gpt-6.3-astra'
function line(total:number,at=now-2000,end=reset){
  return JSON.stringify({type:'event_msg',timestamp:new Date(at),payload:{type:'token_count',
    rate_limits:{limit_id:'codex',primary:{window_minutes:10080,resets_at:end/1000}},
    info:{total_token_usage:{total_tokens:total,input_tokens:total*.8,cached_input_tokens:total*.5,output_tokens:total*.2,reasoning_output_tokens:total*.1}}}})+'\n'
}
function entry(parsed:ReturnType<typeof parseCodexRolloutJsonl>):SessionLedgerEntry{
  return {...parsed,key:'codex:x',id:'x',source:'codex',isAutomated:false,createdAt:now-90000,updatedAt:now,
    hasBreakdown:true,longestTurnMs:1000,unsplitTokens:0}
}
test('API 等值按模型拆分读缓存、净输入、输出，推理不重复计费',()=>{
  assert.equal(equivalent(key,[1e6,1e6,1e6]),48.4)
  assert.equal(equivalent('gemini-4-hydrogen-tiered-high',[1e6,0,0]),1.5)
  assert.equal(equivalent('claude-opus-5-5-medium',[0,0,1e6]),20)
  assert.equal(equivalent('unknown',[0,1,1]),undefined)
  assert.equal(equivalent('__proto__',[1,1,1]),undefined)
  assert.equal(equivalent(key,[-1,1,0]),undefined)
  const switchModel=JSON.stringify({type:'turn_context',payload:{model:'gpt-6.2-sol'}})+'\n'
  const parsed=parseCodexRolloutJsonl(line(1000)+switchModel+line(2000)+line(2000),key)
  const state=aggregateLedger([entry(parsed)],now)
  const bill=priceSummary(state.insights,'all')
  assert.equal(bill.models.length,2)
  assert.equal(bill.covered,2000)
  assert.ok(Math.abs(bill.usd-(300*10+500*.5+200*50)/1e6)<1e-10)
  assert.equal(priceSummary(state.insights,'agy').usd,0)
  assert.equal(priceSummary(state.insights,'codex','2099').usd,0)
})
test('速度按 60 秒和 300 秒滚动，空闲归零，重复广播及未来记录不计入',()=>{
  const data=collectInsights([entry(parseCodexRolloutJsonl(line(900,now-66000)+line(1500)+line(1500)+line(2000,now+36000),key))],now)
  const one=speed(data,'all',now,60)
  assert.deepEqual([one.burn,one.tps,one.bars.reduce((a,b)=>a+b,0)],[600,2,600])
  assert.equal(speed(data,'codex',now,300).burn,300)
  assert.equal(speed(data,'agy',now,300).burn,0)
  assert.equal(speed(data,'all',now+61000,60).burn,0)
  assert.equal(data.windows[0].reset,reset)
})
test('旧账本只折算拆分明确的输入和输出，不用未知单价填补',()=>{
  const row=entry(parseCodexRolloutJsonl('',key))
  row.daily={'2026-12-01':{...emptyDailyBreakdown(),total:500,freshInput:200,unsplit:300,models:{[key]:500}},
    '2026-12-02':{...emptyDailyBreakdown(),total:200,freshInput:200,models:{[key]:100,'another':100}}}
  const data=collectInsights([row],now)
  assert.equal(priceSummary(data,'all').covered,200)
  assert.equal(priceSummary(data,'all').usd,.0016)
})
const read=(percent:number,end=reset)=>({week:{percent,disabled:false,reset:end},at:now})
const w:WindowUsage={at:now-120000,reset,group:'codex',tokens:1200,covered:900,usd:2}
function snapshots(plan:string,values:number[],tokens=1200,usd=2,end=reset):WindowUsage[]{
  return values.map((usedPct,i)=>({...w,at:now-(values.length-i)*60000,plan,usedPct,
    tokens,covered:tokens,usd,reset:end}))
}
test('Pro 100 和 Plus 按各自连续区间独立推算，跳变和未完成的尾段不压低预测',()=>{
  const later=reset+900000
  const proRows=snapshots('Pro 100',[1,2,3,4,5,6,7,19,35,36],12000,8)
  const rows=[...proRows,...snapshots('Plus',[42,43,44,45,46],2400,1,later),
    ...snapshots('Plus',[1,2,3,4],2000000,100)].reverse()
  const pro=projectWeek(rows,'codex',{...read(63),plan:'Pro 100'},now,true)!
  const plus=projectWeek(rows,'codex',{...read(54,later),plan:'Plus'},now,true)!
  assert.deepEqual([pro.used,pro.sample?.points,pro.tokens,pro.usd],[120000,5,756000,504])
  assert.deepEqual([plus.used,plus.tokens,plus.usd],[12000,129600,54])
  assert.equal(pro.tokens,projectWeek(proRows.slice(0,7),'codex',{...read(63),plan:'Prolite'},now,true)?.tokens)
})
test('周额度需要完整区间，遇到断档、读数回退和不明套餐不借用数据',()=>{
  const plan='Pro 100'
  const readPro=(rows:WindowUsage[])=>projectWeek(rows,'codex',{...read(40),plan},now,true)!
  const rows=snapshots(plan,[1,2,3,4])
  assert.equal(readPro(rows.slice(0,3)).reason,'等待连续读数')
  assert.equal(readPro(rows.map((p,i)=>i<2 ? {...p,at:p.at-3600000} : p)).tokens,undefined)
  assert.equal(readPro(snapshots(plan,[10,11,12,10,11])).tokens,undefined)
  assert.equal(readPro(snapshots('',[1,2,3,4])).tokens,undefined)
  const unpriced=readPro(rows.map(p=>({...p,covered:0,usd:0})))
  assert.equal(unpriced.tokens,48000)
  assert.equal(unpriced.usd,undefined)
  const incomplete=readPro(rows.map((p,i)=>i===2?{...p,tokens:3600,covered:1800,usd:4}:p))
  assert.deepEqual([incomplete.sample?.covered,incomplete.tokens,incomplete.usd],[3000,96000,120])
})
test('同一分钟多个百分点保留顺序，旧记录一次性补读且不重复记账',t=>{
  const dir=mkdtempSync(join(tmpdir(),'until-week-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const file=join(dir,'rollout.jsonl')
  const event=(i:number)=>line((i+1)*1000,now-8000+i*1000)
    .replace('"primary":{','"plan_type":"prolite","secondary":{"used_percent":'+i+',')
  writeFileSync(file,event(0)+event(1)+event(2))
  const old=entry(readRollout(file,key,now))
  old.meter=old.meter!.map(([t,m,n,i,c,o,r])=>[t,m,n,i,c,o,r])
  assert.equal(needsMeter(old),true)
  appendFileSync(file,event(3))
  const updated=entry(readRollout(file,key,now,old))
  assert.equal(needsMeter(updated),false)
  assert.equal(updated.totalTokens,4000)
  const data=collectInsights([updated],now)
  assert.deepEqual(data.windows.map(p=>p.usedPct),[0,1,2,3])
  assert.ok(data.windows.every(p=>p.plan==='Pro 100'))
  const p=projectWeek(data.windows,'codex',{...read(97),plan:'Pro 100'},now,true)!
  assert.equal(p.tokens,97000)
  assert.ok(Math.abs(p.usd!-equivalent(key,[29100,48500,19400])!)<1e-9)
  assert.equal(speed(data,'codex',now,60).burn,4000)
})
test('多账号只使用本周且重置时间匹配的样本，不串账号，不混入共享组',()=>{
  const rows=[w,{...w,at:reset-weekMs-1000},{...w,reset:0},{...w,reset:reset+86400000},{...w,at:now+5}]
  const p=projectWeek(rows,'codex',read(60),now,true)!
  assert.deepEqual([p.used,p.tokens,p.amount,p.usd,p.covered],[1200,undefined,2,undefined,900])
  assert.equal(p.reason,'等待连续读数')
  const agy=projectWeek([{...w,group:'gemini'}],'gemini',read(60),now)!
  assert.deepEqual([agy.tokens,agy.usd],[1800,3])
  assert.equal(projectWeek(rows,'gemini',read(60),now)?.tokens,undefined)
  assert.equal(projectWeek(rows,'codex',read(60),now,true,true)?.tokens,undefined)
  assert.equal(projectWeek([{...w,reset:0}],'codex',read(50),now,false)?.used,1200)
  assert.equal(projectWeek([{...w,covered:0,usd:0}],'codex',read(50),now)?.usd,undefined)
})
test('已重置、读数异常和样本不足不外推，额度耗尽显示零',()=>{
  assert.equal(projectWeek([w],'codex',read(80,now),now),undefined)
  assert.equal(projectWeek([w],'codex',{...read(50),error:'error'},now),undefined)
  assert.equal(projectWeek([w],'codex',{week:{disabled:true,percent:60}},now),undefined)
  assert.equal(projectWeek([w],'codex',read(101),now),undefined)
  for(const n of [99.9,100])assert.equal(projectWeek([w],'codex',read(n),now)?.tokens,undefined)
  assert.equal(projectWeek([w],'codex',{...read(70),at:now-3600000},now)?.tokens,undefined)
  assert.equal(projectWeek([w],'codex',read(0),now)?.usd,0)
  assert.equal(projectWeek([w],'codex',read(0),now)?.tokens,0)
})
test('增量读跨块长行、追加、截断、替换和半行，不存对话文本',t=>{
  const dir=mkdtempSync(join(tmpdir(),'until-meter-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const file=join(dir,'usage.jsonl')
  const ignore=JSON.stringify({type:'response_item',payload:'private-example'+'a'.repeat(1400000)})+'\n'
  writeFileSync(file,ignore+line(1000))
  const a=readRollout(file,key,now)
  assert.equal(a.totalTokens,1000)
  assert.ok(a.cursor)
  assert.ok(!JSON.stringify(a).includes('private-example'))
  appendFileSync(file,line(1000)+line(1300))
  const b=readRollout(file,key,now,entry(a))
  assert.equal(b.totalTokens,1300)
  assert.equal(b.turns,2)
  assert.deepEqual(b.meter.map(v=>v[2]),[1000,300])
  const part=line(1400)
  appendFileSync(file,part.slice(0,30))
  const c=readRollout(file,key,now,entry(b))
  assert.equal(c.totalTokens,1300)
  assert.equal(c.cursor,undefined)
  appendFileSync(file,part.slice(30))
  assert.equal(readRollout(file,key,now,entry(c)).totalTokens,1400)
  writeFileSync(file,line(50))
  assert.equal(readRollout(file,key,now,entry(b)).totalTokens,50)
  writeFileSync(file,ignore+line(960)+line(980)+ignore)
  assert.equal(readRollout(file,key,now,entry(a)).totalTokens,980)
})

test('并行上报的小幅回退只合并当前样本，不重复计数，离群费用不抬高中位数',()=>{
  const plan='Pro 100'
  const rows=snapshots(plan,[0,1,2,1,2,3,4,5,6],100,11)
  const costs=[1,10,3,4,4,90,11,9,500]
  const data=rows.map((p,i)=>({...p,usd:costs[i],model:key,reset:reset+(i%2)*1000}))
  const r=projectWeek(data,'codex',{...read(50),plan},now,true)!
  assert.equal(r.sample?.points,5)
  assert.equal(r.sample?.tokens,700)
  assert.equal(r.usdRate,11)
  assert.equal(r.usd,550)
  assert.equal(r.model,key)
})
test('不完整的计价段不当成零美元，1% 以内的小数读数合并后再算',()=>{
  const plan='Pro 100'
  const rows=snapshots(plan,[0,.5,1,1.5,2,2.5,3],100,3)
  const r=projectWeek(rows,'codex',{...read(80),plan},now)!
  assert.equal(r.sample?.points,2)
  assert.equal(r.usd,480)
  const partly=rows.map((p,i)=>i===1||i===2?{...p,covered:0,usd:0}:p)
  assert.equal(projectWeek(partly,'codex',{...read(80),plan},now)?.usd,undefined)
})
test('同套餐同模型七日参考逐期独立采样，不跨周期接续，也不参与当前余额',()=>{
  const plan='Pro 100', old=now-3600000
  const range=(length:number,end:number,amount:number,model=key,tier=plan)=>
    snapshots(tier,Array.from({length},(_,i)=>i),200,amount,end).map(p=>({...p,model,at:p.at-(end===reset?0:7200000)}))
  const recent=range(6,reset,6)
  const rows=[...range(6,old,12),...recent,...range(12,old-100000,80,'gpt-6.2-sol'),
    ...range(12,old-200000,1,key,'Plus'),...range(12,old-300000,2).map(r=>({...r,at:r.at-weekMs}))]
  assert.equal(weeklyReference(recent,plan,key,now),undefined)
  assert.deepEqual(weeklyReference(rows.reverse(),plan,key,now),{n:8,low:600,median:900,high:1200})
  assert.equal(projectWeek(rows,'codex',{...read(25),plan},now,true)?.usd,150)
  assert.equal(weeklyReference(rows,plan,'mixed',now),undefined)
})
test('长上下文按含缓存的单次输入严格大于 272000 判定，累计与区间使用相同价目',()=>{
  const call=(input:number,prev=0,lastInput=input)=>JSON.stringify({type:'event_msg',timestamp:new Date(now-1000),payload:{
    type:'token_count',info:{total_token_usage:{input_tokens:input+prev,cached_input_tokens:200000,output_tokens:1000,total_tokens:input+prev+1000},
      last_token_usage:{input_tokens:lastInput,output_tokens:1000}}}})
  for(const [input,last,isLong] of [[272000,272000,false],[272001,272001,true],[500000,10000,false]] as const){
    const parsed=parseCodexRolloutJsonl(call(input,0,last),key)
    const d=collectInsights([entry(parsed)],now)
    const expected=((input-200000)*(isLong?16:8)+200000*(isLong ? .8 : .4)+1000*(isLong?60:40))/1e6
    assert.equal(priceSummary(d,'codex').usd,expected)
    assert.equal(d.windows[0].usd,expected)
    assert.equal(d.windows[0].model,key)
  }
})
test('个人里程碑按本地日期，跨天续聊只记一次，周一分周，自动任务和未来日期不计',()=>{
  const session=(dates:string[],isAutomated=false,source:'agy'|'codex'='codex')=>({
    ...entry(parseCodexRolloutJsonl('',key)),source,totalTokens:dates.length*100,isAutomated,
    daily:Object.fromEntries(dates.map(d=>[d,{...emptyDailyBreakdown(),total:100}]))
  })
  const entries=[session(['2026-12-18','2026-12-19','2026-12-20','2026-12-21']),
    session(['2026-12-21','2026-12-22'],false,'agy'),session(['2026-12-17','2026-12-23'],true),session(['2026-12-25'])]
  const stats=aggregateLedger(entries,new Date(2026,11,23,12).getTime()).lifetime
  assert.deepEqual(stats.all.milestones,{tokens:600,resumed:2,activeWeeks:1,current:5,longest:5,days:5})
  assert.equal(stats.codex.milestones.resumed,1)
  assert.equal(stats.agy.milestones.activeWeeks,0)
  assert.equal(stats.all.totalTokens,900)
})
test('重置时间明显不同或套餐不一致不能拼出完整样本',()=>{
  const rows=snapshots('Pro 100',[1,2,3,4])
  const byPlan=rows.map((r,i)=>i%2?{...r,plan:'Plus'}:r)
  const byTime=rows.map((r,i)=>i%2?{...r,reset:r.reset+50000}:r)
  for(const records of [byPlan,byTime])assert.equal(projectWeek(records,'codex',read(55),now)?.usd,undefined)
})
