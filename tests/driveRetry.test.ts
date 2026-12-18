import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, writeFile, unlink, rmdir } from 'node:fs/promises'
import { DriveError, driveProblem, driveRetryDelay } from '../electron/services/driveErrors'
import { DriveManager, type FileActions } from '../electron/services/driveManager'

const ui: FileActions = {
  pick: async () => [], openFolder: async () => {}, reveal: () => {}, external: async () => {}, confirm: async () => true
}
const source = resolve('package.json')
const rate = 'googleapi: Error 403: User rate limit exceeded., userRateLimitExceeded'
function failure(msg: string) {
  const problem = driveProblem({level:'error',msg})
  assert.ok(problem)
  return problem
}
function client(copy: (args: string[]) => Promise<void>) {
  return {
    connected: true, stop() {}, async connect() {}, async disconnect() {},
    async execute(args: string[]) {
      if (args[0] === 'copyto') await copy(args)
      return '[]'
    }
  }
}
async function waitFor(drive: DriveManager, backoff = false) {
  for (let n = 0; n < 500; n++) {
    const s = drive.request('state')
    if (!s.busy && (backoff ? s.tasks.some(t=>t.retry) : !s.tasks.some(t=>['active','waiting'].includes(t.status)))) return s
    await delay(10)
  }
  throw Error('test drive timed out')
}
test('Drive ignores numbers in stats, log paths, hosts and filenames', () => {
  assert.equal(driveProblem({level:'notice',msg:'Transferred: 429 B / 429 B, 100%', stats:{}}),undefined)
  assert.equal(driveProblem({level:'notice',msg:'Transferred: 1.429 GiB at 403 KiB/s'}),undefined)
  assert.equal(driveProblem({level:'error',msg:'429.zip: failed to read 14293 bytes'}),undefined)
  assert.equal(driveProblem({level:'error',msg:'Get "https://example.invalid/api/429": read tcp 127.0.0.1:42917: EOF'})?.transient,'network')
  const issue = driveProblem({level:'notice',msg:'429 MiB',stats:{lastError:'immutable file modified'}})
  assert.match(issue!.message,/同名/)
  assert.equal(issue?.transient,undefined)
})
test('Drive distinguishes API limits, auth, service and network errors without exposing logs', () => {
  for (const text of [rate,'HTTP/2 429','googleapi: Error 429: Too Many Requests','Failed to copy: response status code: 429']) {
    assert.equal(failure(text).transient,'rate')
  }
  assert.equal(driveProblem({level:'notice', msg:'Failed to copyto: googleapi: Error 503: backendError'})?.transient,'server')
  for (const msg of ['unexpected EOF','connection reset by peer','dial tcp: i/o timeout']) assert.equal(failure(msg).transient,'network')
  for (const msg of ['googleapi: Error 403: Forbidden', 'googleapi: Error 403: storageQuotaExceeded', 'downloadQuotaExceeded',
    'dailyLimitExceeded','invalid_grant','immutable file modified','googleapi: Error 401: Unauthorized']) {
    assert.equal(driveRetryDelay(failure(msg),0),undefined)
    assert.doesNotMatch(failure(msg).message,/过于频繁/)
  }
  assert.equal(driveRetryDelay(failure('HTTP 429 Retry-After: 45'),0),45000)
  assert.equal(driveRetryDelay(failure('HTTP 429 Retry-After: 1200'),0),undefined)
  assert.equal(driveRetryDelay(failure(rate),3),undefined)
})
test('Drive backs off, retries once per attempt, and resumes the queued transfer in order', async () => {
  const calls:string[] = [], waits:number[] = []
  const drive = new DriveManager(client(async args=>{
    calls.push(args[2])
    if (calls.length < 3) throw failure(rate)
  }), '', ui, async ms=>{waits.push(ms)})
  await waitFor(drive)
  drive.request('pick','',[source, resolve('tsconfig.json')])
  const s = await waitFor(drive)
  assert.equal(s.tasks.length,2)
  assert.ok(s.tasks.every(t=>t.status==='complete' && !t.retry && !t.error))
  assert.deepEqual(calls,['until:package.json','until:package.json','until:package.json','until:tsconfig.json'])
  assert.ok(waits.length===2 && waits[0]>=8000 && waits[0]<9000 && waits[1]>=16000 && waits[1]<17000)
})
test('Drive prevents duplicate uploads, supports cancelling during backoff and ignores stale retries', async () => {
  let attempts=0
  const drive=new DriveManager(client(async()=>{attempts++;throw failure(rate)}),'',ui)
  await waitFor(drive)
  drive.request('pick','',[source])
  const t=(await waitFor(drive,true)).tasks[0]
  assert.equal(t.retry?.reason,'rate')
  assert.equal(t.retry?.attempt,1)
  drive.request('pick','',[source])
  assert.equal((await waitFor(drive,true)).tasks.length,1)
  drive.request('cancel',t.id)
  const result=(await waitFor(drive)).tasks[0]
  assert.equal(result.status,'cancelled')
  assert.equal(result.retry,undefined)
  assert.equal(attempts,1)
  drive.stop()
})
test('Drive caps retries and replaces an old failure when the user selects the same file again', async () => {
  let attempts=0
  const drive = new DriveManager(client(async()=>{
    attempts++
    throw failure(attempts<=4 ? rate : 'googleapi: Error 403: storageQuotaExceeded')
  }), '', ui, async ()=>{})
  await waitFor(drive)
  drive.request('pick','',[source])
  const first=await waitFor(drive)
  assert.equal(first.tasks[0].status,'failed')
  assert.equal(attempts,4)
  drive.request('pick','',[source])
  const next=await waitFor(drive)
  assert.equal(next.tasks.length,1)
  assert.match(next.tasks[0].error!,/空间不足/)
  assert.equal(attempts,5)
})
test('Drive stops a delayed retry if the original local upload has changed', async t => {
  const root=await mkdtemp(join(tmpdir(),'until-drive-retry-'))
  const path=join(root,'changed.txt')
  await writeFile(path,'original')
  t.after(async()=>{await unlink(path);await rmdir(root)})
  let calls=0
  const drive=new DriveManager(client(async()=>{calls++;throw failure('unexpected EOF')}),'',ui,async()=>{
    await writeFile(path,'replacement content')
  })
  await waitFor(drive)
  drive.request('pick','',[path])
  assert.match((await waitFor(drive)).tasks[0].error!,/更改/)
  assert.equal(calls,1)
})
