import type { PaperStream } from './paperStream'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readMinuteBars } from '../../src/shared/minuteBars'
import { exampleBook, sessionOpen, stock, validateAccount, type History, type PaperAccount, type Print, type Rates, type Tape } from '../../src/shared/paperAccount'

type FetchData = (url: string, signal: AbortSignal, referer?: string) => Promise<string>
type Instrument = ReturnType<typeof stock>
const tencent = (s: Instrument) => 'us' + s.symbol
const valid = (n: number) => Number.isFinite(n) && n > 0 && n <= 1e9

const easternHour = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' })
function timeOf(date: string, us: boolean) {
  if (!/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(date)) return
  const iso = date.replace(' ', 'T')
  if (!us) return Date.parse(iso + '+08:00') || undefined
  // Tencent timestamps for US listings use New York local time.
  const winter = Date.parse(iso + '-05:00')
  if (!Number.isFinite(winter)) return
  return easternHour.format(winter) === iso.slice(11,13) ? winter : winter - 3600000
}

export function parseTape(text: string, assets: Instrument[], from: '新浪' | '腾讯') {
  const primary = from === '新浪'
  const ids = new Map(assets.map(a => [primary ? a.sina : tencent(a), a]))
  const quotes: Record<string, Print> = {}
  const rates: Rates = {}
  for (const line of text.split(/\r?\n/)) {
    const m = /^(?:var hq_str_|v_)([\w.]+)="([^"]+)"/.exec(line.trim())
    if (!m) continue
    const fields = m[2].split(primary ? ',' : '~')
    const code = m[1]
    if (primary && code === 'fx_susdcny' && +fields[8] > 1 && +fields[8] < 20) rates.usdCny = +fields[8]
    if (primary && code === 'fx_shkdcny' && +fields[8] > .1 && +fields[8] < 3) rates.hkdCny = +fields[8]
    const a = ids.get(code)
    if (!a) continue
    const price = +fields[primary ? 1 : 3]
    const prev = +fields[primary ? 26 : 4]
    if (!valid(price) || !valid(prev)) continue
    const time = timeOf(fields[primary ? 3 : 30] ?? '', !primary)
    const name = fields[primary ? 0 : 1] || a.symbol
    quotes[a.symbol] = { symbol: a.symbol, price, prev, name: name.slice(0, 40), time, source: from }
  }
  return { rates, quotes }
}

// Only the saved list of symbols can be requested. Share counts stay local.
export class PaperService {
  private file: string
  private book?: PaperAccount
  private controller = new AbortController()
  private last?: Tape
  private next = 0
  private failures = 0
  private pollAfter = 0
  private pending?: Promise<Tape>
  private historyJob?: Promise<History>
  private historyExpiry = 0
  private fxAt = 0
  constructor(dir: string, private request: FetchData, private stream?: Pick<PaperStream, 'watch' | 'latest' | 'stop'>) {
    this.file = join(dir, 'paper-account.json')
  }
  read() {
    if (this.book) return this.book
    if (!existsSync(this.file)) return null
    try {
      this.book = validateAccount(JSON.parse(readFileSync(this.file, 'utf8')))
      return this.book
    } catch { throw Error('无法读取模拟账户，原文件已保留') }
  }
  save(input: PaperAccount) {
    const next = validateAccount(input)
    const temp = this.file + '.tmp'
    try {
      writeFileSync(temp, JSON.stringify(next), { flush: true, mode: 0o600 })
      renameSync(temp, this.file)
    } catch { throw Error('模拟账户保存失败，原持仓未更改') }
    this.stop()
    this.last = undefined
    this.fxAt = 0
    this.historyExpiry = 0
    this.book = next
    return next
  }
  stop() {
    this.stream?.stop()
    this.controller.abort()
    this.controller = new AbortController()
    this.pending = undefined
    this.historyJob = undefined
    this.next = 0
    this.failures = 0
    this.pollAfter = 0
  }
  tick(now = Date.now()): Promise<Tape> {
    if (this.pending) return this.pending
    const assets = (this.read() ?? exampleBook).positions.map(row => stock(row.symbol))
    const open = sessionOpen(now)
    if (this.last && this.last.open === open && now < this.next) return Promise.resolve(this.last)
    if (open) this.stream?.watch(assets.map(a => a.yahoo), now)
    else this.stream?.stop()
    const signal = this.controller.signal
    const pending = this.fetchQuotes(assets, now, open, signal).finally(() => {
      if (this.pending === pending) this.pending = undefined
    })
    this.pending = pending
    return pending
  }
  private async fetchQuotes(assets: Instrument[], now: number, open: boolean, signal: AbortSignal) {
    const fxDue = !this.fxAt || now - this.fxAt >= 60_000
    const streamQuotes: Record<string, Print> = {}
    for (const a of assets) {
      const tick = open && this.stream?.latest(a.yahoo, now)
      const last = this.last?.quotes[a.symbol]
      if (!tick || (last?.time && tick.time < last.time)) continue
      const prev = tick.prev ?? last?.prev
      if (prev) streamQuotes[a.symbol] = {
        symbol: a.symbol, price: tick.price, time: tick.time, name: last?.name ?? a.symbol,
        prev: last && Math.abs(last.prev - prev) < 0.001 ? last.prev : prev, source: 'Yahoo'
      }
    }
    const canPoll = now >= this.pollAfter
    const codes = canPoll ? assets.filter(a => !streamQuotes[a.symbol]).map(a => a.sina) : []
    if (fxDue && canPoll) codes.push('fx_susdcny','fx_shkdcny')
    const primary = codes.length ? await this.request('https://hq.sinajs.cn/list=' + codes.join(','), signal,
      'https://finance.sina.com.cn/').catch(() => '') : ''
    signal.throwIfAborted()
    const { rates, quotes } = parseTape(primary, assets, '新浪')
    Object.assign(quotes, streamQuotes)
    const missed = assets.filter(a => !quotes[a.symbol])
    if (missed.length && canPoll) {
      const raw = await this.request('https://qt.gtimg.cn/q=' + missed.map(tencent).join(','), signal,
        'https://gu.qq.com/').catch(() => '')
      signal.throwIfAborted()
      Object.assign(quotes, parseTape(raw, missed, '腾讯').quotes)
    }
    const missing: string[] = []
    for (const a of assets) {
      const p = this.last?.quotes[a.symbol], q = quotes[a.symbol]
      if (!q || (p?.time && q.time && q.time < p.time)) {
        missing.push(a.symbol)
        if (p) quotes[a.symbol] = p
      }
    }
    const hasRates = rates.hkdCny && rates.usdCny
    const failed = missing.length === assets.length
    if (canPoll) {
      this.failures = failed ? this.failures + 1 : 0
      this.pollAfter = failed ? now + Math.min(30000, 1000 * 2 ** this.failures) : 0
    }
    this.next = open ? now + 750 : failed ? this.pollAfter : now + (missing.length ? 10000 : 60000)
    if (hasRates) this.fxAt = now
    else if (fxDue) this.fxAt = now - 50000
    return this.last = {
      open, quotes, rates: { ...this.last?.rates, ...rates }, missing,
      cachedFx: fxDue ? !hasRates : this.last?.cachedFx,
      received: failed ? (this.last?.received ?? 0) : Date.now()
    }
  }
  history(now = Date.now()) {
    if (this.historyJob && now < this.historyExpiry) return this.historyJob
    const assets = (this.read() ?? exampleBook).positions.map(row => stock(row.symbol))
    // Larger books use the local series. Don't fan out dozens of requests.
    if (assets.length > 12) return Promise.resolve({})
    const signal = this.controller.signal
    const history: History = {}
    const worker = async () => {
      while (assets.length && !signal.aborted) {
        const a = assets.shift()!
        const url = 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(a.yahoo) + '?interval=1m&range=1d'
        try {
          const raw = JSON.parse(await this.request(url, signal))
          if (raw?.chart?.result?.[0]?.meta?.symbol?.toUpperCase() !== a.yahoo) continue
          const bars = readMinuteBars('yahoo', raw)
          if (bars.length) history[a.symbol] = bars.map(b => ({ time: b.time, value: b.close }))
        } catch { /* per-second data is independent of chart history */ }
      }
    }
    this.historyExpiry = now + 60000
    this.historyJob = Promise.all([worker(), worker(), worker()]).then(() => history)
    return this.historyJob
  }
}
