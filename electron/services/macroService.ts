import { net } from 'electron'
import { cnbcDaily, coversSixMonths, recentDailyBars, yahooDaily } from '../../src/shared/dailyBars'
import {
  MACRO_INDICATORS,
  initialMacroQuote,
  parseCnbcMacroQuotes,
  parseSinaMacroLines,
  type MacroIndicatorDef,
  type MacroIndicatorId,
  type MacroQuote,
  type MacroState
} from '../../src/shared/macro'

const ACTIVE_MS = 30_000

function fetchWithTimeout(signal: AbortSignal, url: string, headers: Record<string, string>, ms = 6500): Promise<Response> {
  signal.throwIfAborted()
  return net.fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(ms)]), headers })
}

async function fetchCnbcBatch(signal: AbortSignal, prevMap: Map<string, MacroQuote>): Promise<Map<MacroIndicatorId, MacroQuote>> {
  const symbols = MACRO_INDICATORS.map(d => d.cnbc).join('|')
  const url = `https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol?symbols=${encodeURIComponent(symbols)}&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json`
  const res = await fetchWithTimeout(signal, url, { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }, 6500)
  if (!res.ok) throw Error('CNBC HTTP ' + res.status)
  return parseCnbcMacroQuotes(await res.json(), prevMap)
}

async function fetchYahooSpark(signal: AbortSignal, def: MacroIndicatorDef): Promise<{
  price?: number
  prevClose?: number
  open?: number
  high?: number
  low?: number
  points: number[]
  times: number[]
}> {
  const range = def.isRate ? '5d' : '1d'
  const interval = def.isRate ? '60m' : '15m'
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(def.yahoo)}?interval=${interval}&range=${range}`
  const res = await fetchWithTimeout(signal, url, { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }, 6000)
  if (!res.ok) throw Error('Yahoo HTTP ' + res.status)
  const json = (await res.json()) as {
    chart?: {
      result?: Array<{
        meta?: Record<string, unknown>
        timestamp?: number[]
        indicators?: { quote?: Array<{ close?: Array<number | null>; open?: Array<number | null> }> }
      }>
    }
  }
  const r = json.chart?.result?.[0]
  if (!r?.meta) throw Error('No meta')
  const ts = Array.isArray(r.timestamp) ? r.timestamp : []
  const cl = Array.isArray(r.indicators?.quote?.[0]?.close) ? r.indicators!.quote![0].close! : []
  const points: number[] = []
  const times: number[] = []
  const len = Math.min(ts.length, cl.length)
  for (let i = 0; i < len; i++) {
    const c = cl[i]
    if (typeof c === 'number' && Number.isFinite(c) && typeof ts[i] === 'number') {
      points.push(c)
      times.push(ts[i] * 1000)
    }
  }
  const meta = r.meta
  const num = (k: string) => typeof meta[k] === 'number' && Number.isFinite(meta[k]) ? meta[k] as number : undefined
  return {
    price: num('regularMarketPrice') ?? points[points.length - 1],
    prevClose: num('chartPreviousClose') ?? num('previousClose'),
    open: Array.isArray(r.indicators?.quote?.[0]?.open) ? r.indicators!.quote![0].open!.find((v): v is number => typeof v === 'number' && Number.isFinite(v)) : undefined,
    high: num('regularMarketDayHigh'),
    low: num('regularMarketDayLow'),
    points: points.slice(-64),
    times: times.slice(-64)
  }
}

async function fetchSinaMacroFallback(signal: AbortSignal, prevMap: Map<string, MacroQuote>): Promise<Map<MacroIndicatorId, MacroQuote>> {
  const codes = MACRO_INDICATORS.map(d => d.sina).filter(Boolean).join(',')
  const res = await fetchWithTimeout(signal,
    `https://hq.sinajs.cn/list=${codes}`,
    { 'User-Agent': 'Mozilla/5.0', Referer: 'https://finance.sina.com.cn/' },
    6000
  )
  if (!res.ok) throw Error('Sina HTTP ' + res.status)
  const buf = Buffer.from(await res.arrayBuffer())
  const text = new TextDecoder('gbk', { fatal: false }).decode(buf)
  return parseSinaMacroLines(text, prevMap)
}

export class MacroService {
  state: MacroState = {
    quotes: MACRO_INDICATORS.map(initialMacroQuote),
    busy: false,
    updatedAt: 0,
    next: Date.now() + ACTIVE_MS,
    sourceLabel: 'CNBC + Yahoo 宏观直连'
  }
  private timer?: NodeJS.Timeout
  private active = false
  private job?: AbortController
  private closed = false
  private nextHistory = new Map<string, number>()

  private async refreshHistory(signal: AbortSignal, force: boolean) {
    const due = MACRO_INDICATORS.filter(d => force || Date.now() >= (this.nextHistory.get(d.id) ?? 0))
    await Promise.all(due.map(async def => {
      const headers = { 'User-Agent': 'Mozilla/5.0', Referer: 'https://www.cnbc.com/' }
      const json = async (url: string) => {
        const res = await fetchWithTimeout(signal, url, headers)
        if (!res.ok) throw Error('HTTP ' + res.status)
        return res.json()
      }
      const url = 'https://ts-api.cnbc.com/harmony/app/charts/1Y.json?symbol=' + encodeURIComponent(def.cnbc)
      let rows = await json(url).then(cnbcDaily).catch(() => [])
      // The cash yield and the yield futures contract are different instruments.
      if (!coversSixMonths(rows, false) && def.yahoo && !def.isRate) {
        const alt = await json('https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(def.yahoo) + '?interval=1d&range=6mo')
          .then(yahooDaily).catch(() => [])
        if (alt.length > rows.length) rows = alt
      }
      if (signal.aborted) return
      const previous = this.state.daily?.[def.id] ?? []
      const fresh = rows.length && (!previous.length || rows[rows.length - 1].day >= previous[previous.length - 1].day)
      const full = fresh && coversSixMonths(rows, false)
      const history = full ? rows : fresh ? recentDailyBars([...previous, ...rows]) : previous
      this.state.daily = { ...this.state.daily, [def.id]: history }
      this.nextHistory.set(def.id, Date.now() + (full ? 300_000 : ACTIVE_MS))
    }))
  }

  constructor(private changed: () => void) {}

  setActive(active: boolean) {
    if (this.active === active) return
    this.active = active
    if (!active) this.job?.abort()
    this.schedule()
    if (active && (!this.state.updatedAt || Date.now() < this.state.updatedAt || Date.now() - this.state.updatedAt > 20_000)) {
      void this.refresh(false)
    }
  }

  private schedule() {
    clearTimeout(this.timer)
    if (this.closed) return
    if (!this.active) {
      this.state.next = 0
      this.changed()
      return
    }
    const ms = ACTIVE_MS
    this.state.next = Date.now() + ms
    this.timer = setTimeout(() => void this.refresh(false), ms)
    this.changed()
  }

  async refresh(manual = true) {
    if (this.state.busy || this.closed) return
    const { signal } = this.job = new AbortController()
    this.state.busy = true
    this.changed()

    const history = (manual || this.active || !this.state.daily) ? this.refreshHistory(signal, manual) : undefined
    const prevMap = new Map<string, MacroQuote>(this.state.quotes.map(q => [q.id, q]))
    try {
      // 1. Run CNBC real-time batch (covers ALL 10 including US1Y/US2Y/US3M/US10Y/VIX/VVIX) & Yahoo sparklines in parallel!
      const [cnbcMap, yahooSparks] = await Promise.all([
        fetchCnbcBatch(signal, prevMap).catch(() => new Map<MacroIndicatorId, MacroQuote>()),
        Promise.all(MACRO_INDICATORS.map(async def => {
          if (!def.yahoo) return { id: def.id, data: null }
          try { return { id: def.id, data: await fetchYahooSpark(signal, def) } }
          catch { return { id: def.id, data: null } }
        }))
      ])

      if (signal.aborted) return
      const yahooMap = new Map(yahooSparks.map(x => [x.id, x.data]))
      const needSina = MACRO_INDICATORS.some(d => d.sina && !cnbcMap.has(d.id) && !yahooMap.get(d.id)?.price)
      const sinaMap = needSina
        ? await fetchSinaMacroFallback(signal, prevMap).catch(() => new Map<MacroIndicatorId, MacroQuote>())
        : new Map<MacroIndicatorId, MacroQuote>()

      const sources = new Set<string>()
      const now = Date.now()
      const nextQuotes: MacroQuote[] = MACRO_INDICATORS.map(def => {
        const cnbc = cnbcMap.get(def.id)
        const yh = yahooMap.get(def.id)
        const sina = sinaMap.get(def.id)
        const prev = prevMap.get(def.id) ?? initialMacroQuote(def)

        // For Brent front-month futures, prefer Yahoo BZ=F when available (exact ICE front-month), else CNBC/Sina
        if (def.id === 'brent' && yh?.price !== undefined) {
          sources.add('Yahoo')
          const pc = yh.prevClose ?? yh.price
          const chg = yh.price - pc
          return {
            ...initialMacroQuote(def),
            price: yh.price,
            prevClose: pc,
            open: yh.open,
            high: yh.high,
            low: yh.low,
            change: chg,
            changePct: pc > 0 ? (chg / pc) * 100 : 0,
            source: 'yahoo',
            points: yh.points.length >= 2 ? yh.points : [pc, yh.price],
            times: yh.times.length >= 2 ? yh.times : [now - 60_000, now],
            at: now
          }
        }

        // For all other 9 indicators (especially US3M/US1Y/US2Y/US10Y/VIX/VVIX/DXY/FX), CNBC gives exact live quotes; attach Yahoo sparkline when available!
        if (cnbc && cnbc.price !== undefined) {
          sources.add('CNBC')
          const useYhSpark = yh && yh.points.length >= 4 && Math.abs(yh.points[yh.points.length - 1] - cnbc.price) / Math.max(1e-6, cnbc.price) < 0.08
          return {
            ...cnbc,
            points: useYhSpark ? [...yh!.points.slice(0, -1), cnbc.price] : cnbc.points,
            times: useYhSpark ? [...yh!.times.slice(0, -1), now] : cnbc.times,
            high: cnbc.high ?? yh?.high,
            low: cnbc.low ?? yh?.low,
            open: cnbc.open ?? yh?.open
          }
        }

        if (yh && yh.price !== undefined) {
          sources.add('Yahoo')
          const pc = yh.prevClose ?? yh.price
          const chg = yh.price - pc
          return {
            ...initialMacroQuote(def),
            price: yh.price,
            prevClose: pc,
            open: yh.open,
            high: yh.high,
            low: yh.low,
            change: chg,
            changePct: pc > 0 ? (chg / pc) * 100 : 0,
            changeBps: def.isRate ? chg * 100 : undefined,
            source: 'yahoo',
            points: yh.points.length >= 2 ? yh.points : [pc, yh.price],
            times: yh.times.length >= 2 ? yh.times : [now - 60_000, now],
            at: now
          }
        }

        if (sina && sina.price !== undefined) {
          sources.add('新浪直连')
          return sina
        }

        return { ...prev, error: '连接重试中' }
      })

      if (!signal.aborted) {
        this.state.quotes = nextQuotes
        if (sources.size) this.state.updatedAt = now
        this.state.sourceLabel = sources.size ? Array.from(sources).join(' + ') : '连接重试中'
      }
    } finally {
      await history
      this.state.busy = false
      this.job = undefined
      if (!this.closed) {
        this.schedule()
        if (signal.aborted && this.active) void this.refresh(false)
      }
    }
  }

  stop() {
    this.closed = true
    this.job?.abort()
    clearTimeout(this.timer)
  }
}
