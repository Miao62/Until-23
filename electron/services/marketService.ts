import { checkedQuote, freshQuote } from '../../src/shared/quoteQuality'
import { net, Notification } from 'electron'
import { MinuteFeed } from './minuteFeed'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { coversSixMonths, krakenDaily, recentDailyBars, sinaDaily, tencentDaily, yahooDaily, type DailyBar } from '../../src/shared/dailyBars'
import {
  isAssetMarketOpen,
  openLiveAssetIds,
  parseBinanceBtcTicker,
  parseKrakenBtcTicker
} from '../../src/shared/marketHours'
import {
  MARKET_ASSETS,
  parseKrakenBtc,
  parseSinaLines,
  parseYahooChart,
  type MarketAlert,
  type MarketAssetDef,
  type MarketAssetId,
  type MarketQuote,
  type MarketState
} from '../../src/shared/studio'

const ACTIVE_INTERVAL_MS = 60_000
const IDLE_INTERVAL_MS = 120_000
const LIVE_TICK_MS = 1_000

const BTC_ASSET = MARKET_ASSETS.find(a => a.id === 'btc')!

function initialQuote(asset: MarketAssetDef): MarketQuote {
  return {
    id: asset.id,
    symbol: asset.symbol,
    name: asset.name,
    sub: asset.sub,
    group: asset.group,
    tag: asset.tag,
    decimals: asset.decimals,
    currency: asset.currency,
    live: isAssetMarketOpen(asset.id),
    points: [],
    times: []
  }
}

async function fetchWithTimeout(url: string, headers: Record<string, string>, signal: AbortSignal, ms = 6500): Promise<Response> {
  // Keep the deadline effective while reading the response body too.
  signal.throwIfAborted()
  return net.fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(ms)]), headers, cache: 'no-store' })
}

async function fetchYahooAsset(asset: MarketAssetDef, signal: AbortSignal): Promise<MarketQuote> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(asset.symbol)}?interval=15m&range=1d`
  const res = await fetchWithTimeout(url, { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }, signal, 6000)
  if (!res.ok) throw new Error('HTTP ' + res.status)
  const quote = parseYahooChart(asset, await res.json())
  if (!Number.isFinite(quote.price) || quote.price! <= 0) throw Error('无有效报价')
  return { ...quote, source: 'yahoo' }
}

async function dailyJson(signal: AbortSignal, url: string, referer?: string) {
  const headers: Record<string, string> = { 'User-Agent': 'Mozilla/5.0' }
  if (referer) headers.Referer = referer
  const response = await fetchWithTimeout(url, headers, signal)
  if (!response.ok) throw Error('HTTP ' + response.status)
  return response.json()
}

async function fetchDailyBars(asset: MarketAssetDef, signal: AbortSignal): Promise<DailyBar[]> {
  const url = 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(asset.symbol) + '?interval=1d&range=6mo'
  const primary = await dailyJson(signal, url).then(yahooDaily).catch(() => [])
  // Some symbols return HTTP 200 with only a partial history.
  if (coversSixMonths(primary, asset.group === 'crypto')) return primary
  let secondary: DailyBar[]
  if (asset.group === 'crypto') {
    secondary = await dailyJson(signal, 'https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=1440').then(krakenDaily).catch(() => [])
  } else if (asset.group === 'asia') {
    const symbol = asset.id === 'hsi' ? 'hkHSI' : asset.sina
    secondary = await dailyJson(signal, 'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=' + symbol + ',day,,,190,qfq')
      .then(raw => tencentDaily(raw, symbol)).catch(() => [])
  } else {
    const symbol = asset.sina.slice(3)
    secondary = await dailyJson(signal, 'https://stock2.finance.sina.com.cn/futures/api/json.php/GlobalFuturesService.getGlobalFuturesDailyKLine?symbol=' + symbol,
      'https://finance.sina.com.cn/').then(sinaDaily).catch(() => [])
  }
  return secondary.length > primary.length ? secondary : primary
}

async function fetchSinaSubset(
  assets: readonly MarketAssetDef[],
  prevMap: Map<string, MarketQuote>,
  signal: AbortSignal,
  timeoutMs = 3500
): Promise<Map<MarketAssetId, MarketQuote>> {
  const codes = assets.map(a => a.sina).filter(Boolean).join(',')
  if (!codes) return new Map()
  const res = await fetchWithTimeout(
    `https://hq.sinajs.cn/list=${codes}`,
    { 'User-Agent': 'Mozilla/5.0', Referer: 'https://finance.sina.com.cn/' },
    signal, timeoutMs
  )
  if (!res.ok) throw new Error('Sina HTTP ' + res.status)
  const buf = Buffer.from(await res.arrayBuffer())
  // Sina responses are GBK/ASCII; numeric fields are pure ASCII so latin1/utf8 decodes all numbers cleanly
  const text = new TextDecoder('gbk', { fatal: false }).decode(buf)
  return parseSinaLines(text, prevMap)
}

async function fetchLiveBtcTicker(signal: AbortSignal, prev?: MarketQuote, timeoutMs = 2600): Promise<MarketQuote> {
  try {
    const res = await fetchWithTimeout(
      'https://data-api.binance.vision/api/v3/ticker/24hr?symbol=BTCUSDT',
      { 'User-Agent': 'Mozilla/5.0' },
      signal, timeoutMs
    )
    if (!res.ok) throw new Error('Binance HTTP ' + res.status)
    return parseBinanceBtcTicker(BTC_ASSET, await res.json(), prev)
  } catch {
    const res = await fetchWithTimeout(
      'https://api.kraken.com/0/public/Ticker?pair=XBTUSD',
      { 'User-Agent': 'Mozilla/5.0' },
      signal, timeoutMs
    )
    if (!res.ok) throw new Error('Kraken HTTP ' + res.status)
    return parseKrakenBtcTicker(BTC_ASSET, await res.json(), prev)
  }
}

async function fetchKrakenBtcFallback(signal: AbortSignal): Promise<MarketQuote> {
  const res = await fetchWithTimeout(
    'https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=15',
    { 'User-Agent': 'Mozilla/5.0' },
    signal, 7000
  )
  if (!res.ok) throw new Error('Kraken HTTP ' + res.status)
  return parseKrakenBtc(BTC_ASSET, await res.json())
}

function sourceDisplayName(source?: MarketQuote['source']): string | null {
  if (source === 'binance') return 'Binance'
  if (source === 'kraken') return 'Kraken'
  if (source === 'sina') return '新浪直连'
  if (source === 'yahoo') return 'Yahoo'
  return null
}

function summarizeSources(quotes: MarketQuote[]): string {
  const names = new Set<string>()
  for (const q of quotes) {
    const label = sourceDisplayName(q.source)
    if (label && !q.error) names.add(label)
  }
  return names.size ? Array.from(names).join(' + ') : '连接重试中'
}

export class MarketService {
  state: MarketState = {
    quotes: MARKET_ASSETS.map(initialQuote),
    alerts: [],
    busy: false,
    updatedAt: 0,
    next: Date.now() + ACTIVE_INTERVAL_MS,
    sourceLabel: '等待行情',
    liveIds: openLiveAssetIds(MARKET_ASSETS)
  }
  private minutes = new MinuteFeed(async (url, signal, referer) => {
    const headers: Record<string, string> = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
    if (referer) headers.Referer = referer
    const options = { headers, cache: 'no-store' as const, signal: AbortSignal.any([signal, AbortSignal.timeout(4500)]) }
    // The futures JSON endpoint is available via Node HTTPS in the main process.
    const response = url.startsWith('https://gu.sina.cn/ft/api/')
      ? await fetch(url, { ...options, redirect: 'error' })
      : await net.fetch(url, options)
    if (!response.ok) throw Error('HTTP ' + response.status)
    return response.json()
  }, view => {
    this.state.minutes = view
    if (!this.closed) this.changed()
  })

  watchMinutes(id: MarketAssetId, enabled: boolean) {
    this.minutes.watch(id, enabled)
    const retry = enabled && this.state.minutes?.id === id && this.state.minutes.failed
    this.minutes.sync(this.active && !this.closed, this.state.quotes, retry)
  }

  private alertsFile?: string
  private timer?: NodeJS.Timeout
  private liveTimer?: NodeJS.Timeout
  private generation = 0
  private requests = new AbortController()
  private cancelRequests() {
    this.generation++
    this.requests.abort()
    this.requests = new AbortController()
    this.dailyPending = undefined
    this.state.busy = false
    for (const feed of Object.values(this.feeds)) feed.busy = false
  }
  private feeds = {
    btc: { busy: false, retryAt: 0, failures: 0 },
    sina: { busy: false, retryAt: 0, failures: 0 }
  }
  private active = false
  private summary = false
  private suspended = false
  get hasAlerts() { return this.state.alerts.some(a => a.active) }
  private get scheduled() { return !this.suspended && (this.active || this.summary || this.hasAlerts) }

  recover() {
    if (!this.scheduled || this.closed) return
    if (this.active) this.liveTick()
    const age = Date.now() - this.state.updatedAt
    if (age < 0 || age > 20_000 || this.state.quotes.some(q => q.error || !q.at || q.at > Date.now() + 5000)) void this.refresh(false)
  }
  private closed = false
  private dailyNext = new Map<MarketAssetId, number>()
  private dailyPending?: Promise<void>

  private refreshDaily(force = false) {
    if (this.dailyPending) return this.dailyPending
    const due = MARKET_ASSETS.filter(asset => force || Date.now() >= (this.dailyNext.get(asset.id) ?? 0))
    if (!due.length) return
    const { signal } = this.requests
    this.dailyPending = Promise.all(due.map(async asset => {
      const bars = await fetchDailyBars(asset, signal)
      if (this.closed || signal.aborted) return
      const previous = this.state.daily?.[asset.id] ?? []
      const latest = bars.at(-1)?.day
      const fresh = latest !== undefined && latest >= (previous.at(-1)?.day ?? '')
      const complete = fresh && coversSixMonths(bars, asset.group === 'crypto')
      const history = complete ? bars : fresh ? recentDailyBars([...previous, ...bars]) : previous
      this.state.daily = { ...this.state.daily, [asset.id]: history }
      this.dailyNext.set(asset.id, Date.now() + (complete ? 300_000 : ACTIVE_INTERVAL_MS))
    })).then(() => { if (!this.closed && !signal.aborted) this.changed() }).finally(() => { if (!signal.aborted) this.dailyPending = undefined })
    return this.dailyPending
  }

  constructor(private changed: () => void, dataDir?: string) {
    if (dataDir) {
      this.alertsFile = join(dataDir, 'market-alerts.json')
      this.loadAlerts()
    }
  }

  private loadAlerts() {
    if (!this.alertsFile || !existsSync(this.alertsFile)) return
    try {
      const parsed = JSON.parse(readFileSync(this.alertsFile, 'utf8'))
      if (Array.isArray(parsed)) this.state.alerts = parsed.slice(0, 24)
    } catch { /* ignore */ }
  }

  private saveAlerts() {
    if (!this.alertsFile) return
    try {
      const tmp = this.alertsFile + '.tmp'
      writeFileSync(tmp, JSON.stringify(this.state.alerts), { flush: true })
      renameSync(tmp, this.alertsFile)
    } catch { /* ignore */ }
  }

  addAlert(assetId: MarketAssetId, direction: 'above' | 'below', target: number) {
    if (!Number.isFinite(target) || target <= 0) throw Error('请输入有效的目标价')
    if (!MARKET_ASSETS.some(a => a.id === assetId)) throw Error('未知行情标的')
    const alert: MarketAlert = { id: randomUUID(), assetId, direction, target, active: true }
    this.state.alerts = [alert, ...this.state.alerts.filter(a => !(a.assetId === assetId && a.direction === direction))].slice(0, 20)
    this.saveAlerts()
    this.schedule()
  }

  removeAlert(id: string) {
    this.state.alerts = this.state.alerts.filter(a => a.id !== id)
    this.saveAlerts()
    this.schedule()
  }

  private evaluateAlerts(quotes: MarketQuote[]) {
    let dirty = false
    for (const alert of this.state.alerts) {
      if (!alert.active) continue
      const q = quotes.find(item => item.id === alert.assetId)
      if (!q || q.price === undefined || !freshQuote(q)) continue
      const hit = alert.direction === 'above' ? q.price >= alert.target : q.price <= alert.target
      if (hit) {
        alert.active = false
        alert.triggeredAt = Date.now()
        dirty = true
        if (Notification.isSupported()) {
          const dirText = alert.direction === 'above' ? '突破上方' : '跌破下方'
          new Notification({
            title: `Until 23 · ${q.name}价格预警`,
            body: `${q.name} 现价 ${q.price.toFixed(q.decimals)}，已${dirText}目标位 ${alert.target}`,
            silent: false
          }).show()
        }
      }
    }
    if (dirty) this.saveAlerts()
  }

  // The clock never awaits I/O. Each feed owns a single in-flight request
  // and its own retry window, so an outage cannot block the other feed.
  private liveTick() {
    if (!this.active || this.closed) return
    const now = Date.now()
    const ids = openLiveAssetIds(MARKET_ASSETS, now)
    const open = new Set(ids)
    let changed = false
    this.state.quotes = this.state.quotes.map(q => {
      const live = open.has(q.id)
      const stale = q.streaming && (!freshQuote(q, now) || (q.at !== undefined && now - q.at >= 5_000))
      if (q.live === live && !stale) return q
      changed = true
      return { ...q, live, streaming: false, error: stale && live ? '行情延迟，正在重试' : q.error }
    })
    this.state.liveIds = ids
    this.minutes.sync(true, this.state.quotes)
    if (changed) this.changed()
    const traditional = MARKET_ASSETS.filter(a => a.sina && open.has(a.id))
    void this.pollFeed('btc', [BTC_ASSET])
    if (traditional.length) void this.pollFeed('sina', traditional)
  }

  private async pollFeed(key: 'btc' | 'sina', assets: readonly MarketAssetDef[]) {
    const feed = this.feeds[key]
    const started = Date.now()
    if (feed.busy || (started < feed.retryAt && feed.retryAt - started <= 8000)) return
    feed.busy = true
    const generation = this.generation
    const { signal } = this.requests
    const previous = new Map(this.state.quotes.map(q => [q.id, q]))
    const result = new Map<MarketAssetId, MarketQuote>()
    try {
      if (key === 'btc') {
        result.set('btc', await fetchLiveBtcTicker(signal, previous.get('btc'), 2300))
      } else {
        const data = await fetchSinaSubset(assets, previous, signal, 2400)
        for (const a of assets) {
          const q = data.get(a.id)
          if (q) result.set(a.id, q)
        }
      }
    } catch {
      // Missing symbols are handled individually below. Keep their last price for reference.
    } finally {
      if (generation === this.generation) feed.busy = false
    }
    if (this.closed || !this.active || generation !== this.generation) return
    const now = Date.now()
    feed.failures = result.size ? 0 : feed.failures + 1
    feed.retryAt = result.size ? 0 : now + Math.min(8_000, 1_500 * feed.failures)
    const fresh: MarketQuote[] = []
    let changed = false
    this.state.quotes = this.state.quotes.map(q => {
      if (!assets.some(a => a.id === q.id) || !isAssetMarketOpen(q.id, now)) return q
      if (q !== previous.get(q.id) && q.at !== undefined && q.at > started && !q.error) return q
      const hit = result.get(q.id)
      if (!hit) {
        if (q.error && !q.streaming) return q
        changed = true
        return { ...q, live: true, streaming: false, error: '暂未收到报价' }
      }
      changed = true
      const next = checkedQuote(q, hit, true, true, now)
      if (next.streaming) fresh.push(next)
      return next
    })
    if (!changed) return
    if (fresh.length) {
      this.minutes.record(fresh)
      this.minutes.sync(true, this.state.quotes)
      this.state.updatedAt = now
      this.evaluateAlerts(fresh)
    }
    this.state.sourceLabel = summarizeSources(this.state.quotes)
    this.changed()
  }

  setActive(active: boolean, summary = false, suspended = false) {
    if (this.closed || (this.active === active && this.summary === summary && this.suspended === suspended)) return
    active = active && !suspended
    const liveChanged = active !== this.active
    const wasSuspended = this.suspended
    const resumedSummary = summary && !this.summary
    if (liveChanged || suspended || (!summary && !this.hasAlerts)) this.cancelRequests()
    this.summary = summary
    this.suspended = suspended
    if (!liveChanged) {
      this.schedule()
      const age = Date.now() - this.state.updatedAt
      if (this.scheduled && (wasSuspended || (resumedSummary && this.state.updatedAt && (age < 0 || age > 20_000)))) this.recover()
      return
    }
    this.active = active
    if (!active) this.minutes.sync(false, this.state.quotes)
    clearInterval(this.liveTimer)
    this.liveTimer = undefined
    this.state.quotes = this.state.quotes.map(q => ({ ...q, streaming: false }))
    this.schedule()
    if (active) {
      for (const f of Object.values(this.feeds)) { f.failures = 0; f.retryAt = 0 }
      this.recover()
      this.liveTimer = setInterval(() => this.liveTick(), LIVE_TICK_MS)
      void this.refreshDaily()
    } else if (summary && this.state.updatedAt && Date.now() - this.state.updatedAt > IDLE_INTERVAL_MS) {
      this.recover()
    }
  }


  schedule() {
    const deadline = this.timer ? this.state.next : 0
    clearTimeout(this.timer)
    this.timer = undefined
    if (this.closed) return
    if (!this.scheduled) {
      if (this.state.busy) this.cancelRequests()
      this.state.next = 0
      this.changed()
      return
    }
    const ms = this.active ? ACTIVE_INTERVAL_MS : IDLE_INTERVAL_MS
    // Switching pages must never push out a background alert check.
    const now = Date.now()
    this.state.next = deadline ? Math.min(deadline, now + ms) : now + ms
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.refresh(false)
    }, Math.max(0, this.state.next - now))
    this.changed()
  }

  async refresh(manual = true) {
    if (this.closed || this.suspended) return
    if (manual && this.active) this.minutes.sync(true, this.state.quotes, true)
    const daily = (manual || this.active) ? this.refreshDaily(manual) : undefined
    if (this.state.busy) return daily
    this.state.busy = true
    this.changed()
    const generation = this.generation
    const { signal } = this.requests
    const started = Date.now()
    const previous = new Map<string, MarketQuote>(this.state.quotes.map(q => [q.id, q]))
    const open = new Set(openLiveAssetIds(MARKET_ASSETS, started))
    // Foreground ticks own open symbols. The slow pass handles closed markets,
    // background polling and fallback sources without duplicating live requests.
    const due = MARKET_ASSETS.filter(a => {
      if (!manual && !this.active && !this.summary) return this.state.alerts.some(alert => alert.active && alert.assetId === a.id)
      return !this.active || !open.has(a.id) || previous.get(a.id)?.error
    })
    const primary = due.filter(a => a.sina && open.has(a.id) && !this.active)
    const hits = new Map<MarketAssetId, MarketQuote>()
    try {
      const ticker = async () => {
        if (!this.active && due.some(a => a.id === 'btc')) {
          const q = await fetchLiveBtcTicker(signal, previous.get('btc'), 4000).catch(() => null)
          if (q) hits.set('btc', q)
        }
      }
      const sina = async (group: readonly MarketAssetDef[]) => {
        if (!group.length) return
        const quotes = await fetchSinaSubset(group, previous, signal, 4500).catch(() => null)
        for (const a of group) {
          const q = quotes?.get(a.id)
          if (q) hits.set(a.id, q)
        }
      }
      await Promise.all([ticker(), sina(primary)])
      if (this.closed || generation !== this.generation || (!manual && !this.scheduled)) return
      await Promise.all(due.filter(a => !hits.has(a.id)).map(async a => {
        const q = await fetchYahooAsset(a, signal).catch(() => null)
        if (q) hits.set(a.id, q)
      }))
      if (this.closed || generation !== this.generation || (!manual && !this.scheduled)) return
      const missing = due.filter(a => !hits.has(a.id))
      await Promise.all([
        sina(missing.filter(a => a.sina && !open.has(a.id))),
        missing.some(a => a.id === 'btc') ? fetchKrakenBtcFallback(signal).then(q => hits.set('btc', q)).catch(() => {}) : undefined
      ])
      if (this.closed || this.generation !== generation) return
      const now = Date.now()
      const fresh: MarketQuote[] = []
      const currentIds = openLiveAssetIds(MARKET_ASSETS, now)
      const currentOpen = new Set(currentIds)
      this.state.quotes = this.state.quotes.map(q => {
        if (!due.some(a => a.id === q.id)) return q
        const live = currentOpen.has(q.id)
        if (live !== open.has(q.id) || (q !== previous.get(q.id) && q.streaming)) return q
        const hit = hits.get(q.id)
        if (!hit) return { ...q, live, streaming: false, error: '连接超时' }
        const next = checkedQuote(q, hit, live, false, now)
        if (!next.error) fresh.push(next)
        return next
      })
      this.state.liveIds = currentIds
      this.minutes.sync(this.active, this.state.quotes)
      if (fresh.length) this.state.updatedAt = now
      this.state.sourceLabel = summarizeSources(this.state.quotes)
      this.evaluateAlerts(fresh.filter(q => q.live))

    } finally {
      if (!signal.aborted) this.changed()
      await daily
      if (!this.closed && generation === this.generation) {
        this.state.busy = false
        this.schedule()
      }
    }
  }

  stop() {
    this.closed = true
    this.cancelRequests()
    this.minutes.sync(false, this.state.quotes)
    clearTimeout(this.timer)
    clearInterval(this.liveTimer)
    this.liveTimer = undefined
  }
}
