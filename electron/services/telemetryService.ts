import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { TelemetrySample, TelemetryState } from '../../src/shared/studio'

const MAX_POINTS = 60

function pushPoint(arr: number[], value: number) {
  const next = arr.length >= MAX_POINTS ? arr.slice(arr.length - MAX_POINTS + 1) : [...arr]
  next.push(Number.isFinite(value) ? value : 0)
  return next
}

export class TelemetryService {
  state: TelemetryState = {
    revision: 0,
    active: false,
    current: null,
    history: { cpu: [], ram: [], gpu: [], disk: [], netDown: [], netUp: [] },
    error: ''
  }
  private child: ChildProcessWithoutNullStreams | null = null
  private overview = false
  private closed = false
  private buffer = ''

  constructor(private toolsDir: string, private changed: () => void) {}

  private helperPath() {
    return join(this.toolsDir, 'sys-telemetry.exe')
  }

  requestTemperature() {
    if (this.state.active && this.state.current?.cpu.temperatureAccess === 'available' && this.child?.stdin.writable) {
      this.child.stdin.write('read-cpu-temperature\n')
    }
  }

  ingestTotals(cpu: number | null, memory: number) {
    if (this.closed || !this.state.active || this.overview) return
    this.state.totals = { cpu: cpu ?? this.state.totals?.cpu ?? null, memory }
    this.state.revision = (this.state.revision ?? 0) + 1
    this.changed()
  }

  setActive(active: boolean, overview = true) {
    if (this.closed) return
    const collect = active && overview
    if (this.state.active === active && this.overview === collect && (!collect || this.child)) return
    this.state.active = active
    this.overview = collect
    this.state.revision = (this.state.revision ?? 0) + 1
    this.state.totals = undefined
    if (!collect) this.killWorker()
    else if (!this.child) this.spawnWorker(1000)
    this.changed()
  }

  private spawnWorker(intervalMs: number) {
    const exe = this.helperPath()
    if (!existsSync(exe)) {
      this.state.error = '缺少系统遥测组件 sys-telemetry.exe'
      this.changed()
      return
    }
    this.state.error = ''
    this.buffer = ''
    try {
      const child = spawn(exe, [String(intervalMs)], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
      this.child = child
      child.stdin.on('error', () => { /* worker may exit during a tab change */ })
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        if (child !== this.child || !this.overview) return
        this.buffer += chunk
        let idx: number
        while ((idx = this.buffer.indexOf('\n')) >= 0) {
          const line = this.buffer.slice(0, idx).trim()
          this.buffer = this.buffer.slice(idx + 1)
          if (!line) continue
          try {
            const sample = JSON.parse(line) as TelemetrySample
            this.ingest(sample)
          } catch { /* ignore partial line */ }
        }
      })
      child.on('exit', () => {
        if (this.child === child) this.child = null
      })
      child.on('error', err => {
        if (child !== this.child) return
        this.state.error = err.message
        if (this.child === child) this.child = null
        this.changed()
      })
    } catch (err) {
      this.state.error = err instanceof Error ? err.message : String(err)
      this.changed()
    }
  }

  private ingest(sample: TelemetrySample) {
    this.state.revision = (this.state.revision ?? 0) + 1
    this.state.current = sample
    this.state.error = ''
    this.state.history = {
      cpu: pushPoint(this.state.history.cpu, sample.cpu.percent),
      ram: pushPoint(this.state.history.ram, sample.memory.percent),
      gpu: pushPoint(this.state.history.gpu, sample.gpu?.util ?? 0),
      disk: pushPoint(this.state.history.disk, sample.disk.active),
      netDown: pushPoint(this.state.history.netDown, sample.network.downKb),
      netUp: pushPoint(this.state.history.netUp, sample.network.upKb)
    }
    this.changed()
  }

  private killWorker() {
    if (!this.child) return
    const p = this.child
    this.child = null
    try { p.kill() } catch { /* ignore */ }
  }

  stop() {
    this.closed = true
    this.killWorker()
  }
}
