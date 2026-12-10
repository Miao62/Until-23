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
  private stopDelay?: NodeJS.Timeout
  private closed = false
  private oneShot = false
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

  warmup() {
    if (this.closed || this.child || this.state.current) return
    this.oneShot = true
    this.spawnWorker(1200)
  }

  setActive(active: boolean) {
    if (this.closed) return
    clearTimeout(this.stopDelay)
    this.state.active = active
    if (active) {
      this.oneShot = false
      if (!this.child) this.spawnWorker(1000)
      this.changed()
    } else {
      // Keep running briefly so quick tab hops stay instant, then stop to keep 0% idle CPU
      this.stopDelay = setTimeout(() => {
        if (!this.state.active && !this.closed) this.killWorker()
      }, 12_000)
      this.changed()
    }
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
        this.buffer += chunk
        let idx: number
        while ((idx = this.buffer.indexOf('\n')) >= 0) {
          const line = this.buffer.slice(0, idx).trim()
          this.buffer = this.buffer.slice(idx + 1)
          if (!line) continue
          try {
            const sample = JSON.parse(line) as TelemetrySample
            this.ingest(sample)
            if (this.oneShot && !this.state.active) {
              this.oneShot = false
              this.killWorker()
            }
          } catch { /* ignore partial line */ }
        }
      })
      child.on('exit', () => {
        if (this.child === child) this.child = null
      })
      child.on('error', err => {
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
    clearTimeout(this.stopDelay)
    this.killWorker()
  }
}
