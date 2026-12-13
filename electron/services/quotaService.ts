import { parseAgy } from '../../src/shared/parsers'
import type { Config, Quota, Reading, Studio } from '../../src/shared/studio'
import type { CodexAccountService } from './codexAccountService'
import { run, diagnostic } from './process'
import { cliEnv } from './proxyHelper'

export class QuotaService {
  private agy: Reading[] = [{}, {}]
  private pending?: Promise<void>
  private next = 0
  private stopSignal = new AbortController()
  private timer?: NodeJS.Timeout

  constructor(
    private config: () => Config,
    private paths: () => Promise<Studio['cli']>,
    private changed: () => void,
    private codex: Pick<CodexAccountService, 'reading' | 'refresh'>
  ) {}

  get state(): Quota {
    return { rows: [...this.agy, this.codex.reading], busy: !!this.pending, next: this.next }
  }

  schedule() {
    clearTimeout(this.timer)
    if (!this.config().aiEnabled || this.stopSignal.signal.aborted) return
    const delay = this.config().interval * 60_000
    this.next = Date.now() + delay
    this.timer = setTimeout(() => void this.refresh(), delay)
    this.changed()
  }

  refresh(): Promise<void> {
    if (!this.config().aiEnabled || this.stopSignal.signal.aborted) return Promise.resolve()
    if (this.pending) return this.pending
    clearTimeout(this.timer)
    // Startup, manual, tray, resume and timer all run the same collection.
    this.pending = Promise.resolve().then(async () => {
      await Promise.all([this.refreshAgy(), this.codex.refresh(false)])
    }).finally(() => {
      this.pending = undefined
      this.schedule()
    })
    this.changed()
    return this.pending
  }

  private async refreshAgy() {
    const signal = this.stopSignal.signal
    try {
      const { agy } = await this.paths()
      if (!agy) throw Error('找不到 agy.exe，请检查设置')
      const env = await cliEnv(true, signal)
      const r = await run(agy, ['-p', '/usage', '--output-format', 'json'], { env, signal, timeout: 45_000 })
      if (r.code) throw Error('Antigravity 查询失败，请检查登录和网络')
      const at = Date.now()
      this.agy = parseAgy(r.out).map(row => ({ ...row, at }))
    } catch (e) {
      this.agy = this.agy.map(row => ({ ...row, error: diagnostic(e) }))
    }
    if (!signal.aborted) this.changed()
  }

  stop() { clearTimeout(this.timer); this.stopSignal.abort() }
}
