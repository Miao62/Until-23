import { net, Notification } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { coversSixMonths, krakenDaily, recentDailyBars, sinaDaily, tencentDaily, yahooDaily, type DailyBar } from '../../src/shared/dailyBars'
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

const ACTIVE_INTERVAL_MS = 30_000
const IDLE_INTERVAL_MS = 120_000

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
    points: [],
    times: []
  }
}

async function fetchWithTimeout(url: string, headers: Record<string, string>, ms = 6500): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ms)
  try {
    return await net.fetch(url, { signal: controller.signal, headers })
  } finally {
    clearTimeout(timer)
  }
}

async function fetchYahooAsset(asset: MarketAssetDef): Promise<MarketQuote> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(asset.symbol)}?interval=15m&range=1d`
  const res = await fetchWithTimeout(url, { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }, 6000)
  if (!res.ok) throw new Error('HTTP ' + res.status)
  return parseYahooChart(asset, await res.json())
}

async function dailyJson(url: string, referer?: string) {
  const headers: Record<string, string> = { 'User-Agent': 'Mozilla/5.0' }
  if (referer) headers.Referer = referer
  const response = await fetchWithTimeout(url, headers)
  if (!response.ok) throw Error('HTTP ' + response.status)
  return response.json()
}

async function fetchDailyBars(asset: MarketAssetDef): Promise<DailyBar[]> {
  const url = 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(asset.symbol) + '?interval=1d&range=6mo'
  const primary = await dailyJson(url).then(yahooDaily).catch(() => [])
  // Some symbols return HTTP 200 with only a partial history.
  if (coversSixMonths(primary, asset.group === 'crypto')) return primary
  let secondary: DailyBar[]
  if (asset.group === 'crypto') {
    secondary = await dailyJson('https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=1440').then(krakenDaily).catch(() => [])
  } else if (asset.group === 'asia') {
    const symbol = asset.id === 'hsi' ? 'hkHSI' : asset.sina
    secondary = await dailyJson('https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=' + symbol + ',day,,,190,qfq')
      .then(raw => tencentDaily(raw, symbol)).catch(() => [])
  } else {
    const symbol = asset.sina.slice(3)
    secondary = await dailyJson('https://stock2.finance.sina.com.cn/futures/api/json.php/GlobalFuturesService.getGlobalFuturesDailyKLine?symbol=' + symbol,
      'https://finance.sina.com.cn/').then(sinaDaily).catch(() => [])
  }
  return secondary.length > primary.length ? secondary : primary
}

async function fetchSinaFallback(prevMap: Map<string, MarketQuote>): Promise<Map<MarketAssetId, MarketQuote>> {
  const codes = MARKET_ASSETS.map(a => a.sina).filter(Boolean).join(',')
  const res = await fetchWithTimeout(
    `https://hq.sinajs.cn/list=${codes}`,
    { 'User-Agent': 'Mozilla/5.0', Referer: 'https://finance.sina.com.cn/' },
    6000
  )
  if (!res.ok) throw new Error('Sina HTTP ' + res.status)
  const buf = Buffer.from(await res.arrayBuffer())
  // Sina responses are GBK/ASCII; numeric fields are pure ASCII so latin1/utf8 decodes all numbers cleanly
  const text = new TextDecoder('gbk', { fatal: false }).decode(buf)
  return parseSinaLines(text, prevMap)
}

async function fetchKrakenBtcFallback(): Promise<MarketQuote> {
  const btcAsset = MARKET_ASSETS.find(a => a.id === 'btc')!
  const res = await fetchWithTimeout(
    'https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=15',
    { 'User-Agent': 'Mozilla/5.0' },
    7000
  )
  if (!res.ok) throw new Error('Kraken HTTP ' + res.status)
  return parseKrakenBtc(btcAsset, await res.json())
}

export class MarketService {
  state: MarketState = {
    quotes: MARKET_ASSETS.map(initialQuote),
    alerts: [],
    busy: false,
    updatedAt: 0,
    next: Date.now() + ACTIVE_INTERVAL_MS,
    sourceLabel: '双通道实时行情'
  }
  private alertsFile?: string
  private timer?: NodeJS.Timeout
  private active = false
  private closed = false
  private dailyNext = new Map<MarketAssetId, number>()
  private dailyPending?: Promise<void>

  private refreshDaily(force = false) {
    if (this.dailyPending) return this.dailyPending
    const due = MARKET_ASSETS.filter(asset => force || Date.now() >= (this.dailyNext.get(asset.id) ?? 0))
    if (!due.length) return
    this.dailyPending = Promise.all(due.map(async asset => {
      const bars = await fetchDailyBars(asset)
      if (this.closed) return
      const previous = this.state.daily?.[asset.id] ?? []
      const latest = bars.at(-1)?.day
      const fresh = latest !== undefined && latest >= (previous.at(-1)?.day ?? '')
      const complete = fresh && coversSixMonths(bars, asset.group === 'crypto')
      const history = complete ? bars : fresh ? recentDailyBars([...previous, ...bars]) : previous
      this.state.daily = { ...this.state.daily, [asset.id]: history }
      this.dailyNext.set(asset.id, Date.now() + (complete ? 300_000 : ACTIVE_INTERVAL_MS))
    })).then(() => { if (!this.closed) this.changed() }).finally(() => { this.dailyPending = undefined })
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
    this.changed()
  }

  removeAlert(id: string) {
    this.state.alerts = this.state.alerts.filter(a => a.id !== id)
    this.saveAlerts()
    this.changed()
  }

  private evaluateAlerts(quotes: MarketQuote[]) {
    let dirty = false
    for (const alert of this.state.alerts) {
      if (!alert.active) continue
      const q = quotes.find(item => item.id === alert.assetId)
      if (!q || q.price === undefined) continue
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

  setActive(active: boolean) {
    if (this.active === active) return
    this.active = active
    this.schedule()
    if (active) void this.refreshDaily()
    if (active && (!this.state.updatedAt || Date.now() - this.state.updatedAt > 20_000)) {
      void this.refresh(false)
    }
  }

  schedule() {
    clearTimeout(this.timer)
    if (this.closed) return
    const ms = this.active ? ACTIVE_INTERVAL_MS : IDLE_INTERVAL_MS
    this.state.next = Date.now() + ms
    this.timer = setTimeout(() => void this.refresh(false), ms)
    this.changed()
  }

  async refresh(manual = true) {
    if (this.closed) return
    const daily = (manual || this.active) ? this.refreshDaily(manual) : undefined
    if (this.state.busy) return daily
    this.state.busy = true
    this.changed()
    const prevMap = new Map<string, MarketQuote>(this.state.quotes.map(q => [q.id, q]))
    try {
      // 1. Try Yahoo Finance in parallel first (richest intraday sparklines when reachable)
      const yahooAttempt = await Promise.all(
        MARKET_ASSETS.map(async (asset, idx) => {
          try {
            return { ok: true as const, quote: await fetchYahooAsset(asset) }
          } catch (err) {
            return { ok: false as const, asset, idx, err: err instanceof Error ? err.message : '连接超时' }
          }
        })
      )

      const results = this.state.quotes.map((prev, i) => {
        const hit = yahooAttempt[i]
        return hit.ok ? hit.quote : prev
      })

      // 2. For any asset Yahoo couldn't reach (e.g. mainland China without proxy), automatically fall back to Sina + Kraken!
      const missingTrad = yahooAttempt.some(r => !r.ok && r.asset.sina)
      const missingBtc = yahooAttempt.some(r => !r.ok && r.asset.id === 'btc')

      const [sinaMap, krakenBtc] = await Promise.all([
        missingTrad ? fetchSinaFallback(prevMap).catch(() => new Map<MarketAssetId, MarketQuote>()) : Promise.resolve(new Map<MarketAssetId, MarketQuote>()),
        missingBtc ? fetchKrakenBtcFallback().catch(() => null) : Promise.resolve(null)
      ])

      const sources = new Set<string>()
      for (let i = 0; i < MARKET_ASSETS.length; i++) {
        const hit = yahooAttempt[i]
        const asset = MARKET_ASSETS[i]
        if (hit.ok) {
          results[i] = hit.quote
          sources.add('Yahoo')
        } else if (asset.id === 'btc' && krakenBtc) {
          results[i] = krakenBtc
          sources.add('Kraken')
        } else if (sinaMap.has(asset.id)) {
          results[i] = sinaMap.get(asset.id)!
          sources.add('新浪直连')
        } else {
          results[i] = { ...prevMap.get(asset.id)!, error: hit.err }
        }
      }

      if (!this.closed) {
        this.state.quotes = results
        this.state.updatedAt = Date.now()
        this.state.sourceLabel = sources.size ? Array.from(sources).join(' + ') : '连接重试中'
        this.evaluateAlerts(results)
      }
    } finally {
      if (!this.closed) this.changed()
      await daily
      this.state.busy = false
      if (!this.closed) this.schedule()
    }
  }

  stop() {
    this.closed = true
    clearTimeout(this.timer)
  }
}
