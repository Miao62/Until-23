import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { readRollout, UsageWatch } from '../electron/services/usageMeter'
import { TokenUsageService } from '../electron/services/tokenUsageService'
import { duringPeriod, matchUsage, readProjectUsage } from '../electron/services/projectUsage'
import { workspaceDigest } from '../electron/services/workspaceProof'
import { projectPeriod } from '../src/shared/projects'
import { atTime } from '../src/shared/time'
import type { SessionLedgerEntry } from '../src/shared/tokenUsage'
import { BuiltinIndex, runBuiltinSearch } from '../electron/services/searchService'

const id='abcde000-1111-2222-bbbb-000000000000'
const day='2026-05-10'
const at=atTime(day,'14:12')
const period=projectPeriod(day,'day',at+86400000)
function fixture(t: TestContext) {
  const home=mkdtempSync(join(tmpdir(),'u23-log-'))
  const codex=join(home,'.codex'),logs=join(codex,'sessions','nested'),dataDir=join(home,'prefs'),cwd=join(home,'work','Globe')
  for (const dir of [logs,dataDir,cwd]) mkdirSync(dir,{recursive:true})
  const file=join(logs,'rollout-'+id+'.jsonl')
  const roots=[{id:'p',path:cwd}]
  const meta=JSON.stringify({type:'session_meta',payload:{id,cwd}})+'\n'+JSON.stringify({type:'turn_context',payload:{cwd,model:'codex'}})+'\n'
  t.after(()=>{if (dirname(home)===tmpdir()) rmSync(home,{recursive:true,force:true})})
  return {home,codex,file,dataDir,cwd,logs,meta,roots}
}
const token=(n:number, timestamp:string | Date =new Date(at))=>JSON.stringify({
  type:'event_msg',timestamp,payload:{type:'token_count',info:{total_token_usage:{total_tokens:n,input_tokens:n}}}
})+'\n'
const entry=(file:string):SessionLedgerEntry=>({
  id,key:'codex:'+id,source:'codex',hasBreakdown:true,isAutomated:false,unsplitTokens:0,createdAt:at,updatedAt:at,longestTurnMs:0,
  ...readRollout(file,'codex',at)
})

test('多兆跨块记录与半行追加，无关内容和目录原文不会进入统计数据',t=>{
  const {meta,file,cwd}=fixture(t)
  const lines = Array.from({length:24000},(_,i)=>token(i+1)).join('')
  const big=JSON.stringify({type:'response_item',payload:{text:'sentinel'.repeat(220000)}})
  writeFileSync(file,meta+big+'\n'+lines+lines.slice(-1))
  const first=entry(file)
  assert.equal(first.totalTokens,24000)
  assert.equal(first.workspaceProof,workspaceDigest(cwd))
  assert.ok(first.cursor)
  assert.equal(first.rolloutId,id)
  const tail=token(24100)
  appendFileSync(file,tail.slice(0,-9))
  const half=readRollout(file,'codex',at,first)
  assert.equal(half.totalTokens,24000)
  assert.equal(half.cursor,undefined)
  appendFileSync(file,tail.slice(-9))
  const result=readRollout(file,'codex',at,first)
  assert.equal(result.totalTokens,24100)
  assert.equal(result.daily[day].total,24100)
  assert.equal(result.workspaceProof,workspaceDigest(cwd))
  assert.ok(!JSON.stringify(result).includes('Globe'))
  assert.ok(!JSON.stringify(result).includes('sentinel'))
})

test('跨午夜及 04:00 用量切分，子代理、冲突目录、缺时间和不确定样本都回到未归类',t=>{
  const {meta,file,cwd,roots}=fixture(t)
  const stamp=(h:string)=>new Date(atTime(day,h))
  writeFileSync(file,meta+token(10,stamp('22:15'))+token(33,stamp('02:00'))+token(78,new Date(period.until)))
  const good=entry(file)
  assert.deepEqual(duringPeriod(good,period),{total:33,uncertain:false})
  const use=(entries: SessionLedgerEntry[],source='vscode',dir=cwd)=>matchUsage(entries,period,roots,()=>({cwd:dir,source}))
  assert.deepEqual(use([good]),{p:33})
  assert.deepEqual(use([good,good]),{p:33})
  assert.deepEqual(use([good],'vscode',cwd+'-extra'),{'':33})
  assert.deepEqual(use([good],'subagent'),{'':33})
  assert.deepEqual(use([good],'unknown'),{'':33})
  const twin={...good,key:'a-duplicate',id:'file-rollout-'+id}
  assert.deepEqual(use([twin,good]),{p:33})
  assert.deepEqual(use([twin,{...good,workspaceProof:'?'}]),{'':33})
  for(const override of [{rolloutId:'?'},{isAutomated:true},{workspaceProof:undefined},{hasBreakdown:false},{unsplitTokens:2},{zone:'Other/Zone'}])
    assert.deepEqual(use([{...good,...override}]),{'':33})
  appendFileSync(file,JSON.stringify({type:'turn_context',payload:{cwd:cwd+'-extra'}})+'\n'+token(80,new Date(period.until+1)))
  assert.equal(readRollout(file,'codex',at,good).workspaceProof,'?')
  writeFileSync(file,meta+token(202,'bad-date'))
  assert.deepEqual(use([entry(file)]),{'':202})
  writeFileSync(file,meta+JSON.stringify({type:'turn_context',payload:{}})+'\n'+token(24))
  assert.deepEqual(use([entry(file)]),{'':24})
  writeFileSync(file,meta+token(14))
  const damaged=entry(file)
  damaged.daily[day].hourly=[]
  assert.deepEqual(use([damaged]),{'':14})
})

test('工作线程证据仅读取匹配行，不可用及重复证据均不推断，缓存不存在与损坏状态不同', t=>{
  const {meta,file,cwd,roots,codex,dataDir,home}=fixture(t)
  const ledger=join(dataDir,'token-ledger-v6.json')
  const read=()=>readProjectUsage({home,dataDir,period,roots})
  assert.equal(read().status,'empty')
  writeFileSync(ledger,'{')
  assert.equal(read().status,'failed')
  writeFileSync(file,meta+token(512))
  const row=entry(file)
  writeFileSync(ledger,JSON.stringify({version:1,entries:{[row.key]:row},updatedAt:at}))
  assert.deepEqual(read().byProject,{'':512})
  const db=new DatabaseSync(join(codex,'state_5.sqlite'))
  try{
    db.exec('CREATE TABLE threads (id TEXT,cwd TEXT,source TEXT)')
    const add=db.prepare('INSERT INTO threads VALUES(?,?,?)')
    add.run(id,cwd,'cli')
    assert.deepEqual(read().byProject,{p:512})
    add.run(id,cwd,'cli')
    assert.deepEqual(read().byProject,{'':512})
  }finally{db.close()}
})

test('历史统计 v5 原件保持逐字节一致，v6 可增量恢复，外部路径和目录联接点不会被索引',async t=>{
  const {meta,file,cwd,roots,codex,logs,dataDir,home}=fixture(t)
  const legacy=join(dataDir,'token-ledger.json'), ledger=join(dataDir,'token-ledger-v6.json')
  const original=JSON.stringify({version:1,updatedAt:at,entries:{},stamps:{}})+'\n'
  writeFileSync(legacy,original)
  const external=join(cwd,'unrelated.jsonl')
  writeFileSync(external,meta+token(990001))
  writeFileSync(file,meta+token(220))
  symlinkSync(cwd,join(logs,'linked'),'junction')
  const db=new DatabaseSync(join(codex,'state_5.sqlite'))
  try {
    db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY,cwd TEXT,source TEXT,model TEXT,created_at INTEGER,updated_at INTEGER,rollout_path TEXT,tokens_used INTEGER)')
    const stmt=db.prepare('INSERT INTO threads VALUES(?,?,?,?,?,?,?,?)')
    stmt.run(id,cwd,'vscode','codex',at,at,file,220)
    stmt.run('other',cwd,'vscode','codex',at,at,external,0)
  } finally { db.close() }
  const usage=new TokenUsageService(dataDir,()=>{},home)
  await usage.refresh()
  assert.equal(usage.state.error,'')
  assert.equal(usage.state.lifetime.all.totalTokens,220)
  assert.ok(existsSync(ledger))
  const frozen=readFileSync(ledger,'utf8')
  await usage.refresh()
  assert.equal(readFileSync(ledger,'utf8'),frozen)
  appendFileSync(file,token(236))
  await usage.refresh(true,[file])
  assert.equal(usage.state.lifetime.all.totalTokens,236)
  usage.checkpoint()
  assert.deepEqual(readProjectUsage({dataDir,roots,home,period}).byProject,{p:236})
  usage.stop()
  const restored=new TokenUsageService(dataDir,()=>{},home)
  assert.equal(restored.state.lifetime.all.totalTokens,236)
  await restored.refresh(true,[external])
  assert.equal(restored.state.lifetime.all.totalTokens,236)
  restored.stop()
  assert.equal(readFileSync(legacy,'utf8'),original)
})

test('从一个时区切换到另一时区，刷新会重建小时桶，已归档的 v5 文件不变',async t=>{
  const {meta,file,dataDir,home}=fixture(t)
  const original=process.env.TZ
  t.after(()=>{if(original) process.env.TZ=original; else delete process.env.TZ})
  process.env.TZ='UTC'
  writeFileSync(file,meta+token(70,'2026-04-04T18:30:00Z'))
  const service=new TokenUsageService(dataDir,()=>{},home)
  await service.refresh()
  assert.equal(service.state.days[0].date,'2026-04-04')
  process.env.TZ='Asia/Shanghai'
  appendFileSync(file,token(90,'2026-04-04T18:45:00Z'))
  await service.refresh(true,[file])
  assert.equal(service.state.days.length,1)
  assert.deepEqual([service.state.days[0].date,service.state.days[0].hourly[2]],['2026-04-05',90])
  service.stop()
})

test('监听器回拨、定期兜底和重新进入不会丢掉首次同步', t=>{
  const {home}=fixture(t)
  const watcher=new UsageWatch(home)
  assert.equal(watcher.due(at),true)
  assert.equal(watcher.due(at+100),false)
  assert.equal(watcher.due(at+30000),true)
  assert.equal(watcher.due(at-10),true)
  watcher.stop()
  assert.equal(watcher.due(at-9),true)
  watcher.stop()
})

test('快搜只用选定根目录文件名，停止后清缓存和在途匹配，不进入链接',async t=>{
  const {cwd,home}=fixture(t)
  writeFileSync(join(cwd,'radio.txt'),'unrelated-file-contents')
  writeFileSync(join(home,'private.txt'),'text')
  symlinkSync(home,join(cwd,'link'),'junction')
  const index=new BuiltinIndex()
  const find=(q:string,regex=false)=>runBuiltinSearch(q,{filter:'all',sort:'name',regex,matchCase:false,matchPath:false},[cwd],()=>false,index)
  assert.equal((await find('radio')).total,1)
  assert.equal((await find('unrelated-file-contents')).total,0)
  assert.equal((await find('private')).total,0)
  assert.equal((await find('^rad.*txt$',true)).total,1)
  assert.equal((await find('[',true)).total,0)
  const entries=await index.names([cwd],()=>false)
  assert.equal(await index.names([cwd],()=>false),entries)
  const pending=index.matchRegex(entries,'.*',{filter:'all',sort:'name',regex:true,matchCase:false,matchPath:false})
  index.stop()
  assert.equal((await pending).length,0)
  writeFileSync(join(cwd,'radio-2.txt'),'demo')
  assert.equal((await find('radio')).total,2)
  index.stop()
})
