import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { join, dirname, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdir, mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { DriveManager, localName, type FileActions } from '../electron/services/driveManager'
import { DriveClient } from '../electron/services/driveClient'

const ui: FileActions = {
  pick: async () => [], openFolder: async () => {}, reveal: () => {}, external: async () => {}, confirm: async () => true
}
async function idle(manager: DriveManager) {
  for (let i = 0; i < 600; i++) {
    const s = manager.request('state')
    if (!s.busy && !s.tasks.some(j => j.status === 'active' || j.status === 'waiting')) return s
    await delay(40)
  }
  throw Error('drive timeout')
}
test('Drive names cannot escape the downloads directory or address Windows devices', () => {
  assert.equal(localName('CON.txt'), '_CON.txt')
  assert.equal(localName('a\\b/x:y?* '), 'a_b_x_y__')
  assert.equal(localName('..'), '下载文件')
  assert.equal(localName('测试 (2).mp4'), '测试 (2).mp4')
})
test('Drive resolves folder IDs internally, rejects ambiguous downloads and invalid names', async () => {
  const calls: string[][] = []
  const client = {
    connected: true, stop() {}, async connect() {}, async disconnect() {},
    async execute(args: string[], id = '') {
      calls.push([...args, id])
      if (args[0] === 'about') return '{"used":10,"total":90}'
      if (id) return '[]'
      return JSON.stringify([{ID:'folder1',Name:'资料',IsDir:true}, {ID:'f1',Name:'报告.txt',IsDir:false}, {ID:'f2',Name:'报告.txt',IsDir:false}])
    }
  }
  const drive = new DriveManager(client, '', ui)
  const state = await idle(drive)
  assert.equal(state.space?.total, 90)
  assert.equal(state.items[1].ambiguous, true)
  assert.equal(drive.request('download', state.items[1].id).tasks.length, 0)
  assert.equal(drive.request('download', '../private').tasks.length, 0)
  assert.ok(drive.request('mkdir','../etc').error)
  drive.request('open',state.items[0].id)
  assert.equal((await idle(drive)).folders.length, 2)
  assert.equal(calls.at(-1)?.at(-1),'folder1')
  drive.request('up','0')
  assert.equal((await idle(drive)).folders.length,1)
})
test('Drive handles cancellation, blocks disconnect in flight, and permits retry', async () => {
  let attempts = 0
  const client = {
    connected: true, stop() {}, async connect() {}, async disconnect() { this.connected = false },
    async execute(args: string[], id?: string, options?: {signal?:AbortSignal}) {
      if (args[0] === 'copyto') {
        attempts++
        if (attempts === 1) await delay(5000, null, { signal: options?.signal })
      }
      return '[]'
    }
  }
  const drive = new DriveManager(client, '', ui)
  await idle(drive)
  drive.request('pick','',[resolve('package.json')])
  await delay(80)
  const key = drive.request('state').tasks[0].id
  assert.equal(drive.request('disconnect').connected,true)
  drive.request('cancel',key)
  assert.equal((await idle(drive)).tasks[0].status,'cancelled')
  drive.request('retry',key)
  assert.equal((await idle(drive)).tasks[0].status,'complete')
  assert.equal(drive.request('clear').tasks.length,0)
})
test('Drive encrypted isolated config with actual rclone, Unicode transfers, collision handling and cleanup',
  {skip:process.platform !== 'win32'}, async t => {
  const root = await mkdtemp(join(tmpdir(),'until-drive-'))
  const remote = join(root,'cloud'), downloads = join(root,'downloads')
  await mkdir(remote); await mkdir(downloads)
  const exe = resolve('tools/rclone.exe')
  const password = randomBytes(32).toString('hex')
  const file = join(root,'google.conf')
  const host = {
    encrypt: (s:string) => Buffer.from(s), decrypt: (v:Buffer) => v.toString(),
    browser: async () => { throw Error('test must not open a browser') }, proxy: async () => undefined
  }
  const client = new DriveClient(exe,root,host)
  const drive = new DriveManager(client,downloads,ui)
  t.after(async () => {
    drive.stop()
    if (dirname(resolve(root)) === resolve(tmpdir()) && root.startsWith(join(tmpdir(),'until-drive-'))) await rm(root,{recursive:true,force:true})
  })
  const run = (args:string[], env:NodeJS.ProcessEnv) => execFileSync(exe,[...args,'--config',file,'--ask-password=false'],{env,windowsHide:true,stdio:'ignore'})
  run(['config','encryption','set','--password-command',join(process.env.SystemRoot!,'System32','cmd.exe')+' /d /c echo %UNTIL_DRIVE_KEY%'],{...process.env, UNTIL_DRIVE_KEY:password})
  run(['config','create','until','alias','remote',remote,'--no-output'],{...process.env,RCLONE_CONFIG_PASS:password})
  await writeFile(join(root,'google.key'),JSON.stringify({password}))
  assert.match(await readFile(file,'utf8'),/RCLONE_ENCRYPT_V0:/)
  const name = '随手记 1.txt', other = '随手记 1 (1).txt'
  await writeFile(join(remote,name),'keep')
  await writeFile(join(root,name),'你好，Drive')
  await writeFile(join(downloads,other),'original')
  const s = await idle(drive)
  assert.equal(s.items.length,1,s.error)
  drive.request('pick','',[join(root,name)])
  const sent = await idle(drive)
  assert.equal(sent.tasks[0].status,'complete',sent.tasks[0].error)
  assert.equal(await readFile(join(remote,name),'utf8'),'keep')
  assert.equal(await readFile(join(remote,other),'utf8'),'你好，Drive')
  drive.request('download',sent.items.find(i=>i.name===other)!.id)
  const got = await idle(drive)
  assert.equal(got.tasks[1].status,'complete',got.tasks[1].error)
  assert.equal(await readFile(join(downloads,other),'utf8'),'original')
  assert.equal(await readFile(join(downloads,got.tasks[1].name),'utf8'),'你好，Drive')
  assert.equal((await readdir(downloads)).length,2)
  const batch = sent.items.map(i=>i.id).join(',')
  drive.request('download',batch)
  drive.request('download',batch)
  const received = await idle(drive)
  assert.equal(received.tasks.length,4)
  assert.ok(received.tasks.every(t=>t.status==='complete'))
  assert.equal(await readFile(join(downloads,name),'utf8'),'keep')
  drive.request('mkdir','新建文件夹')
  assert.ok((await idle(drive)).items.some(i=>i.name==='新建文件夹'))
  drive.request('disconnect')
  assert.equal((await idle(drive)).connected,false)
})
