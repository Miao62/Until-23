import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { LocalStore } from '../electron/storage'
import { Preferences } from '../electron/services/preferences'
import { emptyData } from '../src/shared/model'
import { studioDefaults } from '../src/shared/studio'

function dir(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), 'u23-storage-'))
  t.after(()=>{ if (dirname(path) === tmpdir()) rmSync(path,{recursive:true,force:true}) })
  return path
}

test('v1 日记与设置首次改动前留存原件，损坏恢复及回退均保留旧目标、提醒、专注、收工', t => {
  const path = dir(t)
  const file = join(path,'until23.json')
  const journal=emptyData()
  journal.days['2026-12-21']={wake:10,goals:[{id:'g',text:'演示',done:true}],finish:{at:51,deadline:50},sessions:[{id:'s',label:'a',start:11,end:49,minutes:30}]}
  journal.reminders['2026-12-21']=['12','50']
  const original=JSON.stringify(journal,null,2)
  writeFileSync(file,original)
  const service=new LocalStore(path)
  assert.deepEqual(service.data,journal)
  assert.equal(existsSync(file+'.pre-v6.bak'),false)
  const once={...journal,settings:{...journal.settings,pinned:true}}
  service.save(once)
  assert.equal(readFileSync(file+'.pre-v6.bak','utf8'),original)
  assert.deepEqual(new LocalStore(path).data,once)
  service.save({...once,settings:{...once.settings,autoStart:true}})
  assert.equal(readFileSync(file+'.pre-v6.bak','utf8'),original)
  writeFileSync(file,'{"version":1,"days":')
  const restored=new LocalStore(path)
  assert.deepEqual(restored.data,once)
  assert.match(restored.warning,/备份/)
  restored.save(once)
  assert.ok(readdirSync(path).some(n=>n.includes('.recovery-')))
  assert.deepEqual(new LocalStore(path).data,once)
  writeFileSync(file,readFileSync(file+'.pre-v6.bak'))
  assert.deepEqual(new LocalStore(path).data,journal)
})

test('配置兼容旧字段但不就地改写，个人与独立社区目录互不影响，保持所有非目标文件',t=>{
  const path=dir(t), other=dir(t)
  const file=join(path,'studio.json')
  const saved=JSON.stringify({config:{tray:false,Sol:'gpt-6.2-sol'},bounds:{studio:{x:4,y:6,width:840,height:530}}})
  writeFileSync(file,saved)
  const protectedFiles=['portfolio.json','paper-account.json','account-sentinel','drive-sentinel']
  for(const name of protectedFiles)writeFileSync(join(path,name),'untouched')
  const settings=new Preferences(path)
  assert.equal(settings.config.Astra,studioDefaults.Astra)
  assert.equal(settings.config.tray,false)
  assert.equal(settings.bounds.studio?.width,840)
  assert.equal(readFileSync(file,'utf8'),saved)
  settings.write()
  assert.equal(readFileSync(file+'.pre-v6.bak','utf8'),saved)
  const community=new Preferences(other)
  assert.equal(community.config.tray,studioDefaults.tray)
  assert.equal(community.bounds.studio,undefined)
  writeFileSync(file,'{}broken')
  const readBack=new Preferences(path)
  assert.equal(readBack.config.tray,false)
  assert.equal(readBack.bounds.studio?.height,530)
  for(const name of protectedFiles)assert.equal(readFileSync(join(path,name),'utf8'),'untouched')
})

test('没有可用备份的损坏文件只读，拒绝把空默认值写回',t=>{
  const path=dir(t)
  for(const name of ['until23.json','studio.json'])writeFileSync(join(path,name),'malformed')
  const journal=new LocalStore(path)
  assert.throws(()=>journal.save(emptyData()),/只读/)
  assert.throws(()=>new Preferences(path).write(),/只读/)
  for(const name of ['until23.json','studio.json'])assert.equal(readFileSync(join(path,name),'utf8'),'malformed')
})

test('主文件不可读时仍能打开备份，不覆盖被占用的原件',t=>{
  const path=dir(t),file=join(path,'until23.json')
  mkdirSync(file)
  const snapshot=emptyData()
  snapshot.settings.deadline='22:30'
  writeFileSync(file+'.bak',JSON.stringify(snapshot))
  const journal=new LocalStore(path)
  assert.equal(journal.data.settings.deadline,'22:30')
  assert.match(journal.warning,/只读/)
  assert.throws(()=>journal.save(emptyData()),/只读/)
  assert.equal(readFileSync(file+'.bak','utf8'),JSON.stringify(snapshot))
})
