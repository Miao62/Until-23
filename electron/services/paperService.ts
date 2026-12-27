import type { PaperStream } from './paperStream'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readMinuteBars } from '../../src/shared/minuteBars'
import { exampleBook, PAPER_FULL_DAY_LIMIT, paperWindow, stock, validateAccount, type History, type PaperAccount, type Print, type Rates, type Tape, type PaperSession } from '../../src/shared/paperAccount'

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

const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')

// Sina's US feed updates the envelope timestamp even if field 1 still
// contains yesterday's close. Fields 24/25 are New York trade times.
function tradeAt(stamp: string, now: number) {
  const m = /^([A-Z][a-z]{2})\s+(\d{1,2})\s+(\d{1,2}):(\d\d)\s*(AM|PM)\s+(EST|EDT)$/.exec(stamp?.trim())
  if (!m) return
  const month = months.indexOf(m[1]), hour = Number(m[3]), minute = Number(m[4])
  if (month < 0 || hour < 1 || hour > 12 || minute > 59 || +m[2] < 1 || +m[2] > 31) return
  const offset = m[6] === 'EST' ? 5 : 4
  const year = new Date(now).getUTCFullYear()
  for (const y of [year,year-1]) {
    const day = Date.UTC(y,month,+m[2])
    if (new Date(day).getUTCMonth() !== month) continue
    const t = day + ((hour%12 + (m[5] === 'PM' ? 12 : 0) + offset)*60 + minute)*60000
    if (t <= now + 5000 && now - t < 8*86400000) return t
  }
}

function extendedPrint(base: Print, fields: string[], now: number, session: PaperSession): Print {
  const close = base.price
  const regularAt = tradeAt(fields[25],now)
  const extAt = tradeAt(fields[24],now)
  const beforeOpen = session === 'pre' || session === 'overnight'
  const prev = beforeOpen ? close : base.prev
  if (valid(+fields[21]) && extAt && regularAt && extAt > regularAt) {
    const period = paperWindow(extAt).session
    if (period !== 'regular' && period !== 'closed') {
      const stamp = base.time
      const time = stamp && stamp >= extAt && stamp < extAt+60000 && stamp <= now+5000 ? stamp : extAt
      return {...base, period, price:+fields[21], time, prev, close}
    }
  }
  return {...base, period:'regular', time:regularAt, prev, close}
}

export function parseTape(text: string, assets: Instrument[], from: '新浪' | '腾讯', now?: number) {
  const session = now == null ? 'regular' : paperWindow(now).session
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
    // The envelope may describe a different session. For the extended
    // feed validate the two actual exchange stamps in extendedPrint.
    if ((!primary || session === 'regular') && time && now != null && time > now + 5000) continue
    const base: Print = { symbol: a.symbol, price, prev, time, source: from }
    if (session === 'regular') {
      const trade = primary && now != null ? tradeAt(fields[25],now) : undefined
      // The first regular print may arrive after 09:30. Don't overwrite
      // the last pre-market print with yesterday's close in the meantime.
      if (trade && time && time - trade >= 60000) base.time = trade
      quotes[a.symbol] = {...base, period:'regular'}
    } else if (primary) {
      quotes[a.symbol] = extendedPrint(base,fields,now!,session)
    } else {
      quotes[a.symbol] = {...base, period:'regular', close:price,
        prev:session === 'pre' || session === 'overnight' ? price : prev}
    }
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
  private extendedPoll = 0
  private historySession?: PaperSession
  private chartPrices = new Map<string,Print>()
  private readyBars: History = {}
  private historyPending = false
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
    if (!this.book && existsSync(this.file)) this.read() // preserve a damaged original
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
    this.historyPending = false
    this.readyBars = {}
    this.next = 0
    this.failures = 0
    this.pollAfter = 0
    this.extendedPoll = 0
    this.chartPrices.clear()
  }
  tick(now = Date.now()): Promise<Tape> {
    if (this.pending) return this.pending
    const assets = (this.read() ?? exampleBook).positions.map(row => stock(row.symbol))
    const window = paperWindow(now)
    if ((this.last?.received ?? 0) > now + 5000 || this.next > now + 60_000) {
      // A wall-clock rollback must not lock out fresh ticks or leave a
      // future value as the price floor until the clock catches up.
      this.stop()
      this.last = undefined
      this.fxAt = this.historyExpiry = 0
    }
    if (this.last?.session !== window.session) {
      this.next = this.pollAfter = this.extendedPoll = this.failures = 0
    }
    if (this.last && now < this.next) return Promise.resolve(this.last)
    if (window.session !== 'closed') this.stream?.watch(assets.map(a => a.yahoo), now, window.session !== 'regular')
    else this.stream?.stop()
    const signal = this.controller.signal
    const pending = this.fetchQuotes(assets, now, window, signal).finally(() => {
      if (this.pending === pending) this.pending = undefined
    })
    this.pending = pending
    return pending
  }
  private async fetchQuotes(assets: Instrument[], now: number, window: ReturnType<typeof paperWindow>, signal: AbortSignal) {
    const {session,start} = window
    const open = session !== 'closed'
    const extended = open && session !== 'regular'
    const fxDue = !this.fxAt || now - this.fxAt >= 60_000
    const streamQuotes: Record<string, Print> = {}
    for (const a of assets) {
      if (!open) break
      const tick = this.stream?.latest(a.yahoo, now, extended)
      const last = this.last?.quotes[a.symbol]
      if (!tick || tick.time < start || tick.time > now+5000 || (last?.time && tick.time < last.time)) continue
      const sameSession = this.last?.session === session && !!last?.time && last.time >= start
      // Yahoo's post-market change is measured from today's closing print,
      // while the account shows the entire day's change against yesterday.
      const previousDay = this.last?.session === 'regular' || this.last?.session === 'post'
      const prev = session === 'post' ? (previousDay ? last?.prev : undefined)
        : session === 'regular' ? tick.prev ?? (sameSession ? last?.prev : undefined)
        : (sameSession ? last?.close : undefined) ?? tick.prev ?? (sameSession ? last?.prev : undefined)
      if (prev) streamQuotes[a.symbol] = {
        symbol: a.symbol, price: tick.price, time: tick.time,
        prev: last && Math.abs(last.prev - prev) < 0.001 ? last.prev : prev,
        source:'Yahoo', period:session, close:extended ? (session === 'post' ? tick.prev ?? last?.close : prev) : undefined
      }
    }
    const canPoll = now >= this.pollAfter && (!extended || now >= this.extendedPoll)
    const codes = canPoll ? assets.filter(a => !streamQuotes[a.symbol]).map(a => a.sina) : []
    if (fxDue && canPoll) codes.push('fx_susdcny','fx_shkdcny')
    if (extended && codes.length) this.extendedPoll = now + 5000
    const primary = codes.length ? await this.request('https://hq.sinajs.cn/list=' + codes.join(','), signal,
      'https://finance.sina.com.cn/').catch(() => '') : ''
    signal.throwIfAborted()
    const { rates, quotes } = parseTape(primary, assets, '新浪', now)
    Object.assign(quotes, streamQuotes)
    const missed = assets.filter(a => !quotes[a.symbol])
    if (missed.length && canPoll) {
      const raw = await this.request('https://qt.gtimg.cn/q=' + missed.map(tencent).join(','), signal,
        'https://gu.qq.com/').catch(() => '')
      signal.throwIfAborted()
      const backup = parseTape(raw, missed, '腾讯', now)
      for (const [symbol, quote] of Object.entries(backup.quotes)) quotes[symbol] ??= quote
    }
    const waiting: string[] = []
    const missing: string[] = []
    for (const a of assets) {
      const p = this.last?.quotes[a.symbol]
      let q = quotes[a.symbol]
      if (extended) {
        const chart = this.chartPrices.get(a.symbol)
        if (chart && chart.period === session && chart.time! >= start && chart.time! <= now &&
            now-chart.time! < 120000 && (!q?.time || chart.time! > q.time)) {
          q = chart
        }
      }
      // Sparse extended-hours prints can stay unchanged for minutes. Keep
      // the freshest print between polls, never re-date it as a new trade.
      if (!q || (p?.time && (!q.time || q.time < p.time))) {
        const unavailable = canPoll ? !q : this.last?.missing.includes(a.symbol)
        if (!extended || !p || unavailable) missing.push(a.symbol)
        if (p) {
          q = p
          if ((session === 'overnight' || session === 'pre') && p.close && p.time && p.time < start) {
            q = {...p, prev:p.close}
          }
        }
      }
      if (q) quotes[a.symbol] = q
      if (extended && (q?.period !== session || !q.time || q.time < start)) waiting.push(a.symbol)
    }
    const hasRates = rates.hkdCny && rates.usdCny
    const failed = missing.length === assets.length
    if (canPoll) {
      this.failures = failed ? this.failures + 1 : 0
      this.pollAfter = failed ? now + Math.min(30000, 1000 * 2 ** this.failures) : 0
    }
    this.next = open ? now + 750 : failed ? this.pollAfter : now + (missing.length ? 10000 : 60000)
    if (hasRates) this.fxAt = now
    else if (fxDue && canPoll) this.fxAt = now - 50000
    // Send the first ready bars with a tick while slow symbols are still
    // loading. The full response is returned once by history().
    const recent = this.readyBars
    this.readyBars = {}
    return this.last = {
      ...(Object.keys(recent).length ? {recent} : {}),
      open, session, waiting, quotes, rates: { ...this.last?.rates, ...rates }, missing,
      cachedFx: fxDue ? !hasRates : this.last?.cachedFx,
      received: failed ? (this.last?.received ?? 0) : now
    }
  }
  history(now = Date.now()): Promise<History> {
    const {session,start} = paperWindow(now)
    if (this.historyJob && this.historySession === session && (this.historyPending || (now < this.historyExpiry && this.historyExpiry - now <= 300000))) return this.historyJob
    this.historySession = session
    const extended = session !== 'regular' && session !== 'closed'
    const assets = (this.read() ?? exampleBook).positions.map(row => stock(row.symbol))
    // Bound concurrency even for large books. Only request the short
    // window for these, then let local samples take over.
    const short = assets.length > PAPER_FULL_DAY_LIMIT && session !== 'closed'
    const range = short ? 'period1=' + (Math.floor(now/1000)-1200) + '&period2=' + Math.ceil(now/1000) : 'range=1d'
    this.readyBars = {}
    this.historyPending = true
    const signal = this.controller.signal
    const history: History = {}
    const worker = async () => {
      while (assets.length && !signal.aborted && this.historySession === session) {
        const a = assets.shift()!
        const url = 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(a.yahoo) + '?interval=1m&' + range +
          (extended || (session === 'regular' && now - start < 300000) ? '&includePrePost=true' : '')
        try {
          let raw
          try {
            raw = JSON.parse(await this.request(url, signal))
          } catch {
            if (signal.aborted || short || this.historySession !== session) continue
            raw = JSON.parse(await this.request(url.replace('query1.', 'query2.'), signal))
          }
          const data = raw?.chart?.result?.[0]
          const meta = data?.meta
          if (signal.aborted || this.historySession !== session || meta?.symbol?.toUpperCase() !== a.yahoo) continue
          const bars = readMinuteBars('yahoo', raw, now)
          const last = bars.at(-1)
          if (!last) continue
          // Yahoo can append the latest trade with second precision.
          // The shared OHLC parser buckets it into its minute for candles.
          const times = data?.timestamp
          const ts = Array.isArray(times) ? Number(times.at(-1)) * 1000 : NaN
          const exact = ts > last.time && ts < last.time + 60000 && ts <= now &&
            Number(data?.indicators?.quote?.[0]?.close?.at(-1)) === last.close
          const points = bars.map(b => ({ time:b.time, value:b.close, open:b.open,
            ...(b === last && exact ? {tradeAt:ts} : {}) }))
          history[a.symbol] = points
          this.readyBars[a.symbol] = points.slice(-7)
          // A minute close can fill in a quiet security. Preserve minute
          // precision and reject yesterday's bars in the overnight session.
          const prev = session === 'post' ? meta.previousClose : meta.regularMarketPrice
          if (extended && last.time >= start && last.time > (this.chartPrices.get(a.symbol)?.time ?? 0)
              && valid(last.close) && valid(prev)) {
            this.chartPrices.set(a.symbol,{symbol:a.symbol,price:last.close,prev,
              time:last.time,source:'Yahoo',period:session,close:meta.regularMarketPrice})
          }
        } catch { /* per-second data is independent of chart history */ }
      }
    }
    this.historyExpiry = now + (short ? 300000 : 60000)
    // A typical five-position book can warm up in one round trip.
    const concurrency = Math.min(assets.length, short ? 3 : 5)
    this.historyJob = Promise.all(Array.from({length:concurrency}, worker)).then(() => {
      if (!signal.aborted && this.historySession === session) {
        this.historyPending = false
        this.readyBars = {}
      }
      return history
    })
    return this.historyJob
  }
}
