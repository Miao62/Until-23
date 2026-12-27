import { net } from 'electron'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  FED_INDICATOR_DEFS,
  classifyWscnUsTitle,
  computeRateOdds,
  initialFedState,
  parseBlsSeries,
  parseFedH15Effr,
  parseFomcCalendarHtml,
  zqSymbolForMonth,
  type FedDataPoint,
  type FedIndicatorId,
  type FedMacroState,
  type UpcomingFedEvent
} from '../../src/shared/fed'

const REFRESH_MS = 10 * 60_000 // Macro/Fed updates every 10 minutes (or on manual refresh)

async function fetchText(url: string, opts?: { method?: string; body?: string; headers?: Record<string, string>; ms?: number; signal?: AbortSignal }): Promise<string> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), opts?.ms ?? 8000)
  try {
    const res = await net.fetch(url, {
      method: opts?.method ?? 'GET',
      body: opts?.body,
      signal: opts?.signal ? AbortSignal.any([opts.signal, controller.signal]) : controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        ...(opts?.headers ?? {})
      }
    })
    if (!res.ok) throw Error(`HTTP ${res.status}`)
    return await res.text()
  } finally {
    clearTimeout(timer)
  }
}

async function fetchZqImpliedRate(symbol: string, signal: AbortSignal): Promise<number | undefined> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=5d`
  const raw = await fetchText(url, { ms: 6000, signal })
  const json = JSON.parse(raw) as { chart?: { result?: Array<{ meta?: { regularMarketPrice?: number } }> } }
  const price = json.chart?.result?.[0]?.meta?.regularMarketPrice
  if (typeof price === 'number' && Number.isFinite(price) && price > 80 && price < 101) {
    return Number((100 - price).toFixed(3))
  }
  return undefined
}

interface WscnItem {
  id?: number
  country?: string
  title?: string
  public_date?: number
  actual?: string
  forecast?: string
  previous?: string
  importance?: number
  unit?: string
}

function parseMaybeNum(raw?: string): number | undefined {
  if (!raw || typeof raw !== 'string') return undefined
  const s = raw.replace(/[%,万\s]/g, '').trim()
  if (!s) return undefined
  const n = Number(s)
  return Number.isFinite(n) ? n : undefined
}

function fmtDate(tsSec: number) {
  const d = new Date(tsSec * 1000)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function fmtTime(tsSec: number) {
  const d = new Date(tsSec * 1000)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export class FedMacroService {
  state: FedMacroState = initialFedState()
  private cacheFile?: string
  private timer?: NodeJS.Timeout
  private active = false
  private job?: AbortController
  private closed = false

  constructor(private changed: () => void, dataDir?: string) {
    if (dataDir) {
      this.cacheFile = join(dataDir, 'fed-macro-cache.json')
      this.loadCache()
    }
  }

  private loadCache() {
    if (!this.cacheFile || !existsSync(this.cacheFile)) return
    try {
      const parsed = JSON.parse(readFileSync(this.cacheFile, 'utf8')) as Partial<FedMacroState>
      if (parsed && Array.isArray(parsed.indicators) && parsed.indicators.length === FED_INDICATOR_DEFS.length) {
        this.state = { ...initialFedState(), ...parsed, busy: false }
      }
    } catch { /* ignore */ }
  }

  private saveCache() {
    if (!this.cacheFile) return
    try {
      const tmp = this.cacheFile + '.tmp'
      writeFileSync(tmp, JSON.stringify({ ...this.state, busy: false }), { flush: true })
      renameSync(tmp, this.cacheFile)
    } catch { /* ignore */ }
  }

  setActive(active: boolean) {
    if (this.closed || active === this.active) return
    this.active = active
    clearTimeout(this.timer)
    if (!active) {
      this.job?.abort()
      return
    }
    const age = Date.now() - this.state.updatedAt
    if (age < 0 || age >= REFRESH_MS) void this.refresh()
    else this.timer = setTimeout(() => void this.refresh(), REFRESH_MS - age)
  }

  async refresh() {
    if (this.state.busy || this.closed) return
    clearTimeout(this.timer)
    const { signal } = this.job = new AbortController()
    this.state.busy = true
    this.changed()

    const sources = new Set<string>()
    try {
      const nowSec = Math.floor(Date.now() / 1000)
      const nowYear = new Date().getFullYear()

      // 1. Fetch official Federal Reserve FOMC Calendar + H.15 EFFR + BLS 2Y history + WSCN 7-day windows (past 5 months + next 4 weeks) in parallel!
      const wscnWeeks: Array<{ s0: number; s1: number }> = []
      // Past 24 weeks (~6 months) + next 5 weeks for exact historical Actual vs Forecast & upcoming releases
      for (let w = -24; w <= 5; w++) {
        const s0 = nowSec + w * 7 * 86400
        wscnWeeks.push({ s0, s1: s0 + 6 * 86400 })
      }

      const [fomcHtml, h15Html, blsRaw, wscnBatches] = await Promise.all([
        fetchText('https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm', { ms: 9000, signal }).catch(() => ''),
        fetchText('https://www.federalreserve.gov/releases/h15/', { ms: 9000, signal }).catch(() => ''),
        fetchText('https://api.bls.gov/publicAPI/v2/timeseries/data/', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            seriesid: ['CUSR0000SA0', 'CUSR0000SA0L1E', 'LNS14000000', 'CES0000000001'],
            startyear: String(nowYear - 2),
            endyear: String(nowYear)
          }),
          ms: 9000, signal
        }).catch(() => ''),
        // Run WSCN in modest concurrent chunks so we don't overload socket pool
        (async () => {
          const collected: WscnItem[] = []
          const chunkSize = 8
          for (let i = 0; i < wscnWeeks.length; i += chunkSize) {
            if (signal.aborted) break
            const chunk = wscnWeeks.slice(i, i + chunkSize)
            const res = await Promise.all(chunk.map(async ({ s0, s1 }) => {
              try {
                const txt = await fetchText(`https://api-one-wscn.awtmt.com/apiv1/finance/macrodatas?start=${s0}&end=${s1}`, { ms: 7000, signal })
                const parsed = JSON.parse(txt) as { data?: { items?: WscnItem[] } }
                return parsed.data?.items ?? []
              } catch { return [] as WscnItem[] }
            }))
            for (const arr of res) collected.push(...arr)
          }
          return collected
        })()
      ])

      // 2. Parse EFFR & FOMC meetings
      if (signal.aborted) return
      let effr = this.state.effr
      let targetLow = this.state.targetLow
      let targetHigh = this.state.targetHigh
      if (h15Html) {
        const parsedRate = parseFedH15Effr(h15Html)
        if (parsedRate.effr !== undefined) {
          effr = parsedRate.effr
          targetLow = parsedRate.targetLow
          targetHigh = parsedRate.targetHigh
          sources.add('美联储 H.15')
        }
      }

      const todayStr = fmtDate(nowSec)
      let meetings = fomcHtml ? parseFomcCalendarHtml(fomcHtml) : this.state.meetings
      if (fomcHtml && meetings.length) sources.add('FOMC 官网')
      const upcomingMeetings = meetings.filter(m => m.decisionDate >= todayStr).slice(0, 8)

      // 3. Fetch live Fed Funds Futures (ZQ) for upcoming FOMC meeting months (CME FedWatch math!)
      if (upcomingMeetings.length) {
        const zqMap = new Map<string, number>()
        await Promise.all(upcomingMeetings.map(async m => {
          // Use the month AFTER a late-month meeting or same month for full pricing; ZQ contract for meeting month + next month gives cleaner rate
          const sym = zqSymbolForMonth(m.year, m.month)
          try {
            const rate = await fetchZqImpliedRate(sym, signal)
            if (rate !== undefined) zqMap.set(m.id, rate)
          } catch { /* ignore missing far contract */ }
        }))
        if (zqMap.size > 0) sources.add('ZQ 联邦基金期货')
        const baseEffr = effr ?? 3.88
        for (const m of upcomingMeetings) {
          const imp = zqMap.get(m.id)
          if (imp !== undefined) {
            m.impliedRate = imp
            const calc = computeRateOdds(imp, baseEffr)
            m.changeBps = calc.changeBps
            m.odds = calc.odds
          }
        }
      }

      // 4. Parse BLS official 12M+ history for CPI, Core CPI, Unemployment, Nonfarm Payrolls
      const historyById = new Map<FedIndicatorId, Map<string, FedDataPoint>>()
      for (const def of FED_INDICATOR_DEFS) historyById.set(def.id, new Map())

      if (blsRaw) {
        try {
          const blsJson = JSON.parse(blsRaw) as { Results?: { series?: Array<{ seriesID: string; data: Array<{ year: string; period: string; value: string }> }> } }
          const seriesList = blsJson.Results?.series ?? []
          if (seriesList.length) sources.add('美国劳工部 BLS')
          for (const s of seriesList) {
            let id: FedIndicatorId | null = null
            let mode: 'yoy' | 'raw' | 'delta10k' = 'yoy'
            if (s.seriesID === 'CUSR0000SA0') { id = 'cpi'; mode = 'yoy' }
            else if (s.seriesID === 'CUSR0000SA0L1E') { id = 'core_cpi'; mode = 'yoy' }
            else if (s.seriesID === 'LNS14000000') { id = 'unrate'; mode = 'raw' }
            else if (s.seriesID === 'CES0000000001') { id = 'nfp'; mode = 'delta10k' }
            if (!id) continue
            const pts = parseBlsSeries(s.seriesID, s.data ?? [], mode)
            const map = historyById.get(id)!
            for (const p of pts) map.set(p.period, p)
          }
        } catch { /* ignore */ }
      }

      // 5. Overlay Wallstreetcn US macro releases (gives exact PCE / Core PCE history + Consensus Forecast vs Actual + Upcoming Events!)
      const nextReleaseMap = new Map<FedIndicatorId, { date: string; time: string; period: string; forecast?: number; previous?: number; ts: number }>()
      const upcomingEvents: UpcomingFedEvent[] = []
      const seenEvent = new Set<string>()

      if (wscnBatches.length) sources.add('华尔街见闻预期')
      for (const item of wscnBatches) {
        if (item.country !== '美国' || !item.title || !item.public_date) continue
        const ts = item.public_date
        const date = fmtDate(ts)
        const timeStr = fmtTime(ts)
        const title = item.title.trim()

        // Track upcoming important US macro/Fed events in next 35 days
        if (ts >= nowSec - 3600 && ts <= nowSec + 35 * 86400) {
          const isKey = /CPI|PCE|非农|失业率|利率决议|美联储|鲍威尔|FOMC|纪要/.test(title)
          if (isKey && !seenEvent.has(`${ts}:${title}`)) {
            seenEvent.add(`${ts}:${title}`)
            upcomingEvents.push({
              id: `${ts}-${item.id ?? title.slice(0, 12)}`,
              timestamp: ts * 1000,
              date,
              time: timeStr,
              title,
              forecast: item.forecast || undefined,
              previous: item.previous || undefined,
              actual: item.actual || undefined,
              importance: /CPI|PCE|非农|失业率|利率决议|鲍威尔/.test(title) ? 'high' : 'medium'
            })
          }
        }

        const indId = classifyWscnUsTitle(title)
        if (!indId) continue
        const actual = parseMaybeNum(item.actual)
        const forecast = parseMaybeNum(item.forecast)
        const previous = parseMaybeNum(item.previous)

        // Extract reference month (e.g. "10月核心PCE物价指数同比")
        const moMatch = /(\d{1,2})月/.exec(title)
        const relDate = new Date(ts * 1000)
        let refYear = relDate.getFullYear()
        let refMonth = moMatch ? Number(moMatch[1]) : (relDate.getMonth() === 0 ? 12 : relDate.getMonth())
        if (moMatch && refMonth > relDate.getMonth() + 2) refYear -= 1
        const period = `${refYear}-${String(refMonth).padStart(2, '0')}`

        if (actual !== undefined) {
          const map = historyById.get(indId)!
          const existing = map.get(period)
          const surprise = forecast !== undefined ? Number((actual - forecast).toFixed(2)) : undefined
          map.set(period, {
            date,
            period,
            actual,
            forecast: forecast ?? existing?.forecast,
            previous: previous ?? existing?.previous,
            surprise: surprise ?? existing?.surprise
          })
        } else if (ts >= nowSec - 86400) {
          const prevNext = nextReleaseMap.get(indId)
          if (!prevNext || ts < prevNext.ts) {
            nextReleaseMap.set(indId, { date, time: timeStr, period, forecast, previous, ts })
          }
        }
      }

      // Build final indicator array (preserving cached history if any source had a transient hiccup)
      const prevIndMap = new Map(this.state.indicators.map(i => [i.id, i]))
      const indicators = FED_INDICATOR_DEFS.map(def => {
        const mergedMap = new Map<string, FedDataPoint>()
        // Keep cached points first
        for (const p of prevIndMap.get(def.id)?.history ?? []) mergedMap.set(p.period, p)
        // Overlay freshly fetched points
        for (const [k, v] of historyById.get(def.id) ?? []) mergedMap.set(k, v)
        const history = Array.from(mergedMap.values())
          .filter(p => p.actual !== undefined)
          .sort((a, b) => a.period.localeCompare(b.period))
          .slice(-12)
        const nr = nextReleaseMap.get(def.id)
        return {
          ...def,
          latest: history[history.length - 1],
          nextRelease: nr ? { date: nr.date, time: nr.time, period: nr.period, forecast: nr.forecast, previous: nr.previous } : prevIndMap.get(def.id)?.nextRelease,
          history
        }
      })

      upcomingEvents.sort((a, b) => a.timestamp - b.timestamp)

      if (!this.closed && !signal.aborted && sources.size) {
        this.state.effr = effr
        this.state.targetLow = targetLow
        this.state.targetHigh = targetHigh
        this.state.meetings = upcomingMeetings.length ? upcomingMeetings : this.state.meetings
        this.state.indicators = indicators
        this.state.upcoming = upcomingEvents.slice(0, 14)
        this.state.updatedAt = Date.now()
        this.state.sourceLabel = sources.size ? Array.from(sources).join(' + ') : this.state.sourceLabel
        this.saveCache()
      }
    } finally {
      this.job = undefined
      this.state.busy = false
      if (!this.closed) {
        if (this.active) this.timer = setTimeout(() => void this.refresh(), signal.aborted ? 0 : REFRESH_MS)
        this.changed()
      }
    }
  }

  stop() {
    this.closed = true
    clearTimeout(this.timer)
    this.job?.abort()
  }
}
