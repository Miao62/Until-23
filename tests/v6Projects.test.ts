import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { emptyData } from '../src/shared/model'
import { atTime, dayKey } from '../src/shared/time'
import { emptyUsage, linkKey, projectPeriod, reportFromRecords, shiftDay } from '../src/shared/projects'
import { cleanProjectName, ProjectService } from '../electron/services/projectService'
import { readGit } from '../electron/services/projectGit'
import { normalizeDirectory, projectForDirectory, workspaceDigest } from '../electron/services/workspaceProof'

function fixture(t:TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'u23-projects-'))
  const home = join(dir,'home'), data = join(dir, 'profile'), first = join(home,'Mockup'), second = join(home,'other','Mockup')
  for (const folder of [data,first,second]) mkdirSync(folder,{recursive:true})
  t.after(() => { if (dirname(dir) === tmpdir()) rmSync(dir,{force:true,recursive:true}) })
  return {home, data, first, second}
}

test('04:00 归日、周一起算、闰日、跨年、不允许未来和非法日期', () => {
  const now = atTime('2026-12-31','01:23')
  const week = projectPeriod(dayKey(now),'week',now)
  assert.deepEqual(week.days,['2026-12-28','2026-12-29','2026-12-30','2026-12-31'])
  assert.equal(week.until,now+1)
  assert.equal(shiftDay('2024-03-01',-1),'2024-02-29')
  assert.equal(shiftDay('2026-12-31',1),'2027-01-01')
  assert.equal(projectPeriod('2026-12-27','week',now).days.length,7)
  for (const k of ['2026-02-29','2026-02-31','2026-33-01','2027-01-01','../hidden'])
    assert.throws(()=>projectPeriod(k,'day',now))
})

test('夏令时开始和结束的工作日分别有 23 与 25 小时，边界恰好相接', t => {
  const original = process.env.TZ
  t.after(()=>{if (original) process.env.TZ = original; else delete process.env.TZ})
  process.env.TZ = 'America/New_York'
  for (const [key,hours] of [['2026-03-07',23],['2026-10-31',25]] as const) {
    const p = projectPeriod(key,'day',Date.UTC(2027,0,1))
    assert.equal((p.until-p.from)/3600000,hours)
    assert.equal(dayKey(p.until-1),key)
    assert.equal(dayKey(p.until),shiftDay(key,1))
  }
})

test('目录边界、大写盘符、同名前缀和嵌套项目按唯一最长匹配；不使用网络目录', () => {
  const roots = [{id:'a',path:'D:/work/SAMPLE'}, {id:'b',path:'D:/work/SAMPLE/chip'}]
  assert.equal(projectForDirectory('d:/work/Sample/CHIP/net', roots),'b')
  assert.equal(projectForDirectory('D:/work/SAMPLE/chip2', roots),'a')
  assert.equal(projectForDirectory('D:/work/SAMPLE-extra', roots),undefined)
  assert.equal(projectForDirectory('D:/work/SAMPLE/../personal', roots),undefined)
  assert.equal(projectForDirectory('D:/work/SAMPLE', [...roots, {...roots[0],id:'c'}]),undefined)
  assert.equal(workspaceDigest('D:/Work/SAMPLE/'),workspaceDigest('d:\\work\\sample'))
  assert.equal(workspaceDigest('\\\\?\\D:\\Work\\SAMPLE'),workspaceDigest('d:/work/sample'))
  for (const dir of ['\\\\host\\secret','//host/share','relative/path','D:/test:alternate','']) assert.equal(normalizeDirectory(dir),'')
  assert.throws(()=>cleanProjectName('未归类'))
  assert.throws(()=>cleanProjectName('../secret'))
})

test('同 ID 目标与专注分别关联，只汇总完成项，未绑定及已解除目标回到未归类', () => {
  const key = '2026-12-21', start = atTime(key,'09:00')
  const period = projectPeriod(key,'day',start+3600000)
  const days = {[key]:{wake:start,goals:[{text:'写完检查表',id:'1',done:true},{text:'未完成事项',id:'2',done:false}],
    sessions:[{start,end:start+1500000,label:'设计',minutes:25,id:'1'}]}}
  const roster = {active:'a',projects:[{id:'a',name:'Sketch'}]}
  const link = {[linkKey({day:key,kind:'goal',id:'1'})]:'a'}
  const r = reportFromRecords(period,roster,link,days,{status:'available',at:start,byProject:{'':200000}}, {a:{status:'ok',count:3}})
  assert.deepEqual(r.rows.map(row=>[row.goals.length,row.focus,row.tokens]),[[1,0,0],[0,25,200000]])
  assert.equal(r.records.length,3)
  assert.match(r.summary,/写完检查表/)
  assert.doesNotMatch(r.summary,/未完成事项|200000|排名|生产力|评分/)
  const removed = reportFromRecords(period, {projects:[],active:''},link,days,emptyUsage(),{})
  assert.deepEqual(removed.rows[0].goals,['写完检查表'])
  assert.equal(removed.rows[0].tokens, undefined)
})

test('独立项目存储，取消选择、重复选择、改名、重新归类、解除后备份也不再引用目录',async t=>{
  const {first,second,home,data} = fixture(t)
  const meta = join(data,'projects-v1.json')
  const book = emptyData(), key = dayKey(Date.now())
  const journal = join(data,'until23.json')
  writeFileSync(journal,JSON.stringify(book))
  const original = readFileSync(journal,'utf8')
  let selected:string|undefined
  const projects = new ProjectService(data,()=>book,async()=>selected,home)
  const choose = () => projects.command({type:'choose'})
  assert.equal((await choose()).projects.length,0)
  assert.equal(existsSync(meta),false)
  selected = home
  await assert.rejects(choose)
  selected = first
  const roster = await choose()
  assert.ok(roster.active)
  assert.ok(!JSON.stringify(roster).includes(home))
  assert.deepEqual(await choose(),roster)
  const previous = structuredClone(book)
  book.days[key]={wake:Date.now(),goals:[{text:'Done',id:'g',done:true}]}
  projects.recorded({type:'add',key,text:'Done'},previous)
  assert.deepEqual(Object.values(JSON.parse(readFileSync(meta,'utf8')).links),[roster.active])
  selected = second
  const updated = await choose()
  assert.deepEqual(updated.projects.map(p=>p.name), ['Mockup','Mockup (2)'])
  await assert.rejects(projects.command({type:'rename',project:updated.active,name:'Mockup'}))
  await projects.command({type:'rename',project:updated.active,name:'Mockup v2'})
  const record = {id:'g',kind:'goal' as const,day:key}
  await assert.rejects(projects.command({type:'assign',record:{...record,id:'missing'},project:updated.active}))
  await projects.command({type:'assign',record,project:updated.active})
  const reopened = new ProjectService(data,()=>book,async()=>undefined,home)
  assert.equal(reopened.list().projects[1].name,'Mockup v2')
  await reopened.command({type:'remove',project:updated.active})
  for (const path of [meta,meta+'.bak']) {
    const raw = readFileSync(path,'utf8')
    assert.deepEqual(JSON.parse(raw).links,{})
    assert.ok(!raw.includes(updated.active))
    assert.ok(!raw.includes('other'))
  }
  await reopened.command({type:'remove',project:roster.active})
  const result = await reopened.report(key,'day')
  assert.equal(result.rows[0].name,'未归类')
  assert.deepEqual(result.rows[0].goals,['Done'])
  assert.equal(readFileSync(journal,'utf8'),original)
  assert.equal(existsSync(first),true)
  reopened.stop()
  projects.stop()
})

test('损坏的关联文件从上次备份恢复，双份损坏时只读，不覆盖原件',async t=>{
  const {first,home,data} = fixture(t)
  const meta = join(data,'projects-v1.json')
  const open=()=>new ProjectService(data,emptyData,async()=>first,home)
  const project=(await open().command({type:'choose'})).active
  const corrupt='{"version":1,"roots":['
  writeFileSync(meta,corrupt)
  const recovered=open()
  assert.equal(recovered.list().active,project)
  assert.match(recovered.list().warning!,/备份/)
  await recovered.command({type:'rename',project,name:'Recovered'})
  assert.equal(open().list().projects[0].name,'Recovered')
  const old = readdirSync(data).find(x=>x.includes('.recovery-'))!
  assert.equal(readFileSync(join(data,old),'utf8'),corrupt)
  for(const p of [meta,meta+'.bak']) writeFileSync(p,corrupt)
  const broken = open()
  assert.match(broken.list().warning!,/只读/)
  await assert.rejects(broken.command({type:'choose'}))
  assert.equal(readFileSync(meta,'utf8'),corrupt)
})

test('Git 仅读当前 HEAD 可达的时间和短哈希，支持打包引用、分离头和空仓库，拒绝外部引用',async t=>{
  const {first,second,home,data}=fixture(t)
  const key='2026-05-14', period=projectPeriod(key,'day',Date.UTC(2026,6,1))
  const read=(dir=first,signal=new AbortController().signal)=>readGit(dir,period,data,signal)
  const git=(at:number,...args:string[])=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=example@example.invalid','-c','core.hooksPath='+join(home,'none'),'-c','commit.gpgSign=false',...args],{
    cwd:first,windowsHide:true,encoding:'utf8',env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,HOME:home, GIT_AUTHOR_DATE:new Date(at).toISOString(),GIT_COMMITTER_DATE:new Date(at).toISOString(),GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',GIT_ALLOW_PROTOCOL:''}})
  assert.equal((await read()).status,'none')
  assert.equal((await read(join(home,'absent'))).status,'missing')
  git(period.from,'init','-b','main')
  assert.equal((await read()).count,0)
  for (const at of [period.from-1000,period.from,period.until-1000,period.until]) git(at,'commit','--allow-empty','-m','PRIVATE MESSAGE')
  git(period.from,'pack-refs','--all')
  const head=git(period.from,'rev-parse','HEAD').trim()
  const config=join(first,'.git/config')
  writeFileSync(config,'invalid project config\n')
  const packed=await read()
  assert.deepEqual([packed.status, packed.count, packed.recent?.length],['ok',2,2])
  assert.ok(!JSON.stringify(packed).includes('PRIVATE'))
  writeFileSync(join(first,'.git/HEAD'),head+'\n')
  assert.deepEqual(await read(),packed)
  writeFileSync(join(first,'.git/objects/info/alternates'),join(second,'external'))
  assert.equal((await read()).status,'unsupported')
  writeFileSync(join(second,'.git'),'gitdir: '+join(first,'.git'))
  assert.equal((await read(second)).status,'unsupported')
  assert.equal(readFileSync(config,'utf8'),'invalid project config\n')
  assert.deepEqual(readdirSync(data),[])
})

test('项目目录联接点不越界，也不跟随项目中的 .git 联接点',async t=>{
  const {first,second,home,data} = fixture(t)
  const link=join(home,'linked')
  symlinkSync(first,link,'junction')
  const svc = new ProjectService(data,emptyData,async()=>link,home)
  await assert.rejects(svc.command({type:'choose'}))
  symlinkSync(first,join(second,'.git'),'junction')
  const period=projectPeriod(dayKey(Date.now()),'day')
  assert.equal((await readGit(second,period,data,new AbortController().signal)).status,'unsupported')
  assert.equal((await readGit(link,period,data,new AbortController().signal)).status,'unsupported')
})

test('切换项目与补录归类复用最近证据，解除关联后不返回旧目录的行',async t=>{
  const {first,home,data}=fixture(t)
  const key=dayKey(Date.now())
  const book=emptyData()
  book.days[key]={wake:Date.now(),goals:[{text:'复测',id:'g',done:true}]}
  const service=new ProjectService(data,()=>book,async()=>first,home)
  t.after(()=>service.stop())
  const project=(await service.command({type:'choose'})).active
  const firstView=await service.report(key,'day')
  assert.equal(firstView.rows[0].goals.length,0)
  await service.command({type:'assign',project,record:{day:key,kind:'goal',id:'g'}})
  const secondView=await service.report(key,'day')
  assert.equal(firstView.rows[0].commits,secondView.rows[0].commits)
  assert.deepEqual(secondView.rows[0].goals,['复测'])
  await service.command({type:'remove',project})
  const changed=await service.report(key,'day')
  assert.equal(changed.rows.length,1)
  assert.equal(changed.rows[0].name,'未归类')
  assert.deepEqual(changed.rows[0].goals,['复测'])
})

test('社区版关闭 AI 时，项目仍可读取目标和 Git，跳过用量工作线程并清除旧结果', async t => {
  const {first, home, data} = fixture(t)
  const key = dayKey(Date.now())
  const book = emptyData()
  const service = new ProjectService(data, () => book, async () => first, home)
  t.after(() => service.stop())
  const id = (await service.command({type:'choose'})).active
  book.days[key] = {wake:Date.now(), goals:[{text:'完成初稿', id:'g', done:true}]}
  await service.command({type:'assign', project:id, record:{day:key, kind:'goal', id:'g'}})
  for (const force of [false, true]) {
    const report = await service.report(key,'day',force)
    assert.deepEqual(report.usage, { status:'empty', at:0 })
    assert.equal(report.rows[0].tokens, undefined)
    assert.equal(report.rows[0].commits?.status, 'none')
    assert.deepEqual(report.rows[0].goals, ['完成初稿'])
  }
  const pending = service.report(key,'week',true)
  service.resetUsage()
  await assert.rejects(pending, /请刷新/)
  assert.deepEqual((await service.report(key,'week')).usage, { status:'empty', at:0 })
  assert.equal(existsSync(join(data,'token-ledger-v6.json')),false)
})
