import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { describeTasks, ProcessManager, type NativeTask } from '../electron/services/processManager'
import { selectTasks, isTaskId, taskKey, formatStarted } from '../src/shared/processes'

const sample: NativeTask = {
  name: 'node.exe', pid: 9234, started: '134563721001234567', cpuMs: 1200, threads: 7, memMb: 50,
  kind: 'background', image: 'C:\\test\\node.exe', reason: ''
}
const previous = { tick: 1000, cores: 4, rows: [sample] }
const next = { tick: 2000, cores: 4, rows: [{ ...sample, cpuMs: 1600 }, {
  ...sample, name: 'Code.exe', pid: 6279, memMb: 93, kind: 'app' as const
}] }

test('按 PID 和精确创建时间计算 CPU，复用 PID 时丢弃旧基准', () => {
  const [a, b] = describeTasks(next, previous)
  assert.equal(a.cpu, 10)
  assert.equal(b.cpu, null)
  assert.ok(!('image' in a))
  assert.notEqual(formatStarted(a.started), '—')
  const newer = { ...sample, started: '134563721001234568' }
  assert.notEqual(taskKey(newer), taskKey(a))
  assert.equal(describeTasks({ ...next, rows: [newer] }, previous)[0].cpu, null)
  assert.equal(describeTasks({ ...next, tick: 31000 }, previous)[0].cpu, null)
})

test('按名称、友好名称、PID 和分类过滤，数值排序且未知 CPU 始终在最后', () => {
  const all = describeTasks(next, previous)
  assert.equal(selectTasks(all, ' NoDe ', 'all', 'name', false)[0].pid, 9234)
  assert.equal(selectTasks(all, 'vs code', 'app', 'name', false)[0].pid, 6279)
  assert.equal(selectTasks(all, '9234', 'background', 'name', false).length, 1)
  assert.equal(selectTasks(all, '9234', 'app', 'name', false).length, 0)
  for (const desc of [true, false]) assert.equal(selectTasks(all, '', 'all', 'cpu', desc)[0].pid, 9234)
  assert.equal(selectTasks(all, '', 'all', 'memMb', true)[0].pid, 6279)
  assert.equal(selectTasks(all, '', 'all', 'pid', false)[0].pid, 6279)
  assert.equal(all[0].pid, 9234)
})

test('拒绝无效 PID、数值型时间戳和工作台自身，绝不调用确认框', async () => {
  for (const pid of [0, -1, 4, 2.5, '9300', NaN, Infinity, 0xffffffff]) assert.equal(isTaskId({ ...sample, pid }), false)
  for (const started of [undefined, 12, '0', '1 20', '3.4', 'abc']) assert.equal(isTaskId({ ...sample, started }), false)
  const manager = new ProcessManager('', async () => { throw Error('unexpected confirmation') })
  await assert.rejects(manager.end({ ...sample, pid: process.pid }), /保护/)
  await assert.rejects(manager.end({ ...sample, started: '0' }), /保护/)
})

const tools = join(process.cwd(), 'tools')
const windows = process.platform === 'win32' && existsSync(join(tools, 'process-manager.exe'))
test('Windows 进程管理：拒绝过期目标，取消保留，确认只结束选中的测试子进程', { skip: !windows, timeout: 30000 }, async () => {
  const children = [1, 2].map(() => spawn(process.execPath, ['-e', 'setTimeout(()=>{},25000)'], { windowsHide: true, stdio: 'ignore' }))
  const [first, second] = children
  let allow = false, count = 0
  try {
    const manager = new ProcessManager(tools, async row => {
      assert.equal(row.pid, first.pid)
      count++
      return allow
    })
    const list = await manager.list()
    const task = list.find(r => r.pid === first.pid)!
    assert.ok(task && list.some(r => r.pid === second.pid && r.name === task.name))
    assert.equal(task.reason, '')
    assert.equal(manager.iconSource(task).toLowerCase(), process.execPath.toLowerCase())
    assert.equal(manager.iconSource({ ...task, started: '1' }), '')
    assert.equal(list.find(r => r.pid === process.pid)?.reason, 'protected')
    assert.ok(list.some(r => r.reason === 'system'))
    assert.equal((await manager.location(task)).toLowerCase(), process.execPath.toLowerCase())
    await assert.rejects(manager.end({ pid: task.pid, started: String(BigInt(task.started) - 1n) }), /已退出/)
    assert.equal(count, 0)
    const target = manager.end(task)
    await assert.rejects(manager.end(task), /当前结束请求/)
    assert.equal(await target, false)
    assert.equal(first.exitCode, null)
    assert.equal(second.exitCode, null)
    allow = true
    const exit = once(first, 'exit')
    assert.equal(await manager.end(task), true)
    await exit
    assert.equal(count, 2)
    const fresh = await manager.list()
    assert.ok(!fresh.some(r => r.pid === first.pid))
    assert.ok(fresh.some(r => r.pid === second.pid))
    assert.equal(second.exitCode, null)
    await assert.rejects(manager.end(task), /已退出/)
  } finally {
    for (const p of children) if (p.exitCode === null && !p.signalCode) p.kill()
  }
})

test('端口释放复核监听者，确认时端口若已关闭，保留原测试进程', { skip: !windows, timeout: 22000 }, async () => {
  const child = spawn(process.execPath, ['-e', [
    'const s = require("node:net").createServer()',
    's.listen(0, "127.0.0.1", () => console.log(s.address().port))',
    'process.stdin.once("data", () => s.close(() => console.log("closed")))',
    'setTimeout(()=>process.exit(0), 18000)'
  ].join(';')], { windowsHide: true, stdio: 'pipe' })
  try {
    const port = Number((await once(child.stdout, 'data'))[0].toString().trim())
    const manager = new ProcessManager(tools, async (row, request) => {
      assert.equal(row.pid, child.pid)
      assert.equal(request, port)
      const done = once(child.stdout, 'data')
      child.stdin.write('close\n')
      await done
      return true
    })
    const target = (await manager.ports()).find(p => p.pid === child.pid && p.port === port)
    assert.ok(target && !target.protected && target.started)
    await assert.rejects(manager.release(target), /端口占用已变化/)
    assert.equal(child.exitCode, null)
  } finally { if (child.exitCode === null && !child.signalCode) child.kill() }
})
