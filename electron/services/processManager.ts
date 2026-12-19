import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { isTaskId, taskKey, type TaskId, type TaskRow } from '../../src/shared/processes'
import { listListeningPorts } from './portInspector'
import type { PortInfo } from '../../src/shared/studio'

const execute = promisify(execFile)
export type NativeTask = Omit<TaskRow, 'cpu' | 'local'> & { image: string; cpuMs: number | null }
export interface Sample { tick: number; cores: number; rows: NativeTask[]; cpu?: number | null; memory?: number | null }
type Ask = (row: NativeTask, port?: number) => Promise<boolean>
const changed = '进程已退出或 PID 已被重新使用，请刷新列表'
const locked = '系统、受保护或权限不足的进程无法结束'
const localPath = (image: string) => /^[a-z]:\\/i.test(image)

export function describeTasks(sample: Sample, before?: Sample): TaskRow[] {
  const prior = new Map(before?.rows.map(p => [taskKey(p), p.cpuMs]))
  const elapsed = before ? sample.tick - before.tick : 0
  return sample.rows.map(({ image, cpuMs, ...p }) => {
    const old = prior.get(taskKey(p))
    let cpu: number | null = null
    if (p.started !== '0' && old != null && cpuMs != null && cpuMs >= old &&
        elapsed > 0 && elapsed < 15000 && sample.cores > 0) {
      cpu = Math.min(100, Math.round((cpuMs - old) * 1000 / (elapsed * sample.cores)) / 10)
    }
    const reason = p.pid === process.pid || p.pid <= 4 ? 'protected' as const : p.reason
    return { ...p, reason, cpu, local: localPath(image) && isTaskId(p) }
  })
}

export class ProcessManager {
  private previous?: Sample
  private pending?: Promise<Sample>
  private ending = false
  private worker?: ChildProcessWithoutNullStreams
  private idle?: NodeJS.Timeout

  constructor(private tools: string, private ask: Ask, private totals?: (cpu: number | null, memory: number) => void) {}

  // Keep one read-only helper warm across one-second polls. No autonomous loop:
  // a paused/hidden table immediately stops sampling, and idle pipes are released.
  private readSnapshot() {
    clearTimeout(this.idle)
    let worker = this.worker
    if (!worker || !worker.stdin.writable || worker.exitCode !== null) {
      const child = spawn(join(this.tools, 'process-manager.exe'), ['serve'], { windowsHide: true })
      worker = this.worker = child
      child.stdout.setEncoding('utf8')
      child.stderr.resume()
      const forget = () => { if (this.worker === child) this.worker = undefined }
      child.once('exit', forget)
      child.once('error', forget)
      child.stdin.on('error', () => child.kill())
    }
    const child = worker
    return new Promise<string>((resolve, reject) => {
      let text = ''
      const timer = setTimeout(failed, 8000)
      function clear() {
        clearTimeout(timer)
        child.stdout.off('data', read)
        child.off('error', failed)
        child.off('exit', failed)
      }
      function failed() {
        clear()
        child.kill()
        reject(Error('进程管理组件暂不可用，请重试'))
      }
      function read(part: string) {
        text += part
        if (text.length > 8 * 1024 * 1024) return failed()
        if (!part.includes('\n')) return
        clear()
        resolve(text)
      }
      child.once('error', failed)
      child.once('exit', failed)
      child.stdout.on('data', read)
      child.stdin.write('list\n')
    }).finally(() => {
      if (this.worker === child) this.idle = setTimeout(() => this.stop(), 3200)
    })
  }

  stop() {
    clearTimeout(this.idle)
    const child = this.worker
    this.worker = undefined
    // The helper exits on EOF, including when the parent exits unexpectedly.
    child?.stdin.end()
  }

  private async invoke(args: string[]) {
    try {
      const res = await execute(join(this.tools, 'process-manager.exe'), args, {
        windowsHide: true, timeout: 8000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8'
      })
      return res.stdout.trim()
    } catch { throw Error('进程管理组件暂不可用，请重试') }
  }

  private sample(): Promise<Sample> {
    if (!this.pending) {
      this.pending = this.readSnapshot().then(raw => {
        const data = JSON.parse(raw) as Sample
        if (!Array.isArray(data.rows) || !data.rows.length || !Number.isFinite(data.tick)) throw Error('未能读取进程列表')
        return data
      }).finally(() => { this.pending = undefined })
    }
    return this.pending
  }

  async list() {
    const sample = await this.sample()
    const rows = describeTasks(sample, this.previous)
    this.previous = sample
    if (typeof sample.memory === 'number') this.totals?.(sample.cpu ?? null, sample.memory)
    return rows
  }

  async ports(): Promise<PortInfo[]> {
    const { rows } = await this.sample()
    const byPid = new Map(rows.map(row => [row.pid, row]))
    const ports = await listListeningPorts(new Map(rows.map(row => [row.pid, row.name])))
    return ports.map(p => {
      const task = byPid.get(p.pid)
      return { ...p, started: task?.started, protected: p.protected || !task || !!task.reason }
    })
  }

  private async current(id: TaskId) {
    if (!isTaskId(id) || id.pid === process.pid) throw Error(locked)
    const row = (await this.sample()).rows.find(r => taskKey(r) === taskKey(id))
    if (!row) throw Error(changed)
    return row
  }

  iconSource(id: TaskId) {
    if (!isTaskId(id)) return ''
    const row = this.previous?.rows.find(r => taskKey(r) === taskKey(id))
    return row && row.kind !== 'system' && localPath(row.image) && /\.exe$/i.test(row.image) ? row.image : ''
  }

  async location(id: TaskId) {
    const row = await this.current(id)
    if (!localPath(row.image)) throw Error('无法打开该进程的文件位置')
    return row.image
  }

  async release(port: PortInfo) {
    if (!port || !Number.isInteger(port.port) || !isTaskId(port)) throw Error(changed)
    return this.end(port, port.port)
  }

  async end(id: TaskId, port?: number) {
    if (this.ending) throw Error('请先处理当前结束请求')
    this.ending = true
    try {
      const row = await this.current(id)
      if (row.reason || !row.image) throw Error(locked)
      const verifyPort = async () => {
        if (port === undefined) return
        const open = await listListeningPorts(new Map([[row.pid, row.name]]))
        if (!open.some(p => p.pid === row.pid && p.port === port && !p.protected)) throw Error('端口占用已变化，请刷新列表')
      }
      await verifyPort()
      if (!await this.ask(row, port)) return false
      await verifyPort()
      // The helper verifies creation time and protection again on the very handle it ends.
      const result = await this.invoke(['end', String(row.pid), row.started])
      if (result === 'ended') return true
      if (result === 'gone') throw Error(changed)
      if (result === 'pending') throw Error('已请求结束，进程仍在退出，请稍后刷新')
      throw Error(locked)
    } finally { this.ending = false }
  }
}
