import type { MarketAssetDef, MarketAssetId, MarketQuote } from './studio'

interface ZonedClock {
  weekday: number // 0 = Sun, 1 = Mon, ..., 6 = Sat
  minutes: number // minutes since midnight (0..1439)
}

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6
}

const formatters = new Map<string, Intl.DateTimeFormat>()

function clockInZone(now: number, timeZone: string): ZonedClock {
  let fmt = formatters.get(timeZone)
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    })
    formatters.set(timeZone, fmt)
  }
  const parts = fmt.formatToParts(new Date(now))
  let weekday = 0
  let hour = 0
  let minute = 0
  for (const p of parts) {
    if (p.type === 'weekday') weekday = WEEKDAY_MAP[p.value] ?? 0
    else if (p.type === 'hour') hour = Number(p.value) % 24
    else if (p.type === 'minute') minute = Number(p.value)
  }
  return { weekday, minutes: hour * 60 + minute }
}

/**
 * Returns whether the given market asset is currently inside its live trading session.
 * - BTC: 24/7 always live.
 * Regular weekly sessions, including the Asian auctions. Ends are exclusive.
 * Times are evaluated in each venue's time zone, including US DST.
 */
export function isAssetMarketOpen(id: MarketAssetId, now = Date.now()): boolean {
  if (id === 'btc') return true

  if (id === 'sse' || id === 'chinext') {
    const { weekday, minutes } = clockInZone(now, 'Asia/Shanghai')
    if (weekday === 0 || weekday === 6) return false
    return (minutes >= 9 * 60 + 15 && minutes < 9 * 60 + 25) ||
      (minutes >= 9 * 60 + 30 && minutes < 11 * 60 + 30) ||
      (minutes >= 13 * 60 && minutes < 15 * 60)
  }

  if (id === 'hsi') {
    const { weekday, minutes } = clockInZone(now, 'Asia/Hong_Kong')
    if (weekday === 0 || weekday === 6) return false
    return (minutes >= 9 * 60 && minutes < 12 * 60) ||
      (minutes >= 13 * 60 && minutes < 16 * 60 + 10)
  }

  // CME Globex / COMEX: spx (ES=F), ndx (NQ=F), gold (GC=F), silver (SI=F)
  const { weekday, minutes } = clockInZone(now, 'America/New_York')
  if (weekday === 6) return false // Saturday closed
  if (weekday === 0) return minutes >= 18 * 60 // Sunday opens 18:00 ET
  if ((id === 'spx' || id === 'ndx') && minutes >= 16 * 60 + 15 && minutes < 16 * 60 + 30) return false
  return minutes < 17 * 60 || (weekday !== 5 && minutes >= 18 * 60)
}

export function openLiveAssetIds(assets: readonly MarketAssetDef[], now = Date.now()): MarketAssetId[] {
  return assets.filter(a => isAssetMarketOpen(a.id, now)).map(a => a.id)
}

export function appendLiveSparkPoint(
  prev: MarketQuote | undefined,
  price: number,
  seed: number[],
  now: number,
  bucketMs = 30_000
): { points: number[]; times: number[] } {
  if (!prev?.points?.length) {
    const points = seed.filter(v => Number.isFinite(v) && v > 0)
    const finalPoints = points.length ? points : [price]
    const times = finalPoints.map((_, idx) => now - (finalPoints.length - 1 - idx) * 60_000)
    return { points: finalPoints, times }
  }
  const points = [...prev.points]
  const times = prev.times?.length === prev.points.length
    ? [...prev.times]
    : prev.points.map((_, idx) => now - (prev.points.length - 1 - idx) * 60_000)
  const lastTime = times[times.length - 1] ?? 0
  if (now - lastTime >= bucketMs) {
    points.push(price)
    times.push(now)
    if (points.length > 64) {
      return { points: points.slice(-64), times: times.slice(-64) }
    }
  } else {
    points[points.length - 1] = price
    // Keep the bucket start fixed. Moving it on each tick prevents a new bucket forever.
  }
  return { points, times }
}

export function parseBinanceBtcTicker(
  asset: MarketAssetDef,
  raw: unknown,
  prev?: MarketQuote,
  now = Date.now()
): MarketQuote {
  const data = raw as Record<string, unknown>
  const price = Number(data?.lastPrice)
  if (!Number.isFinite(price) || price <= 0) throw new Error('Binance BTC 无有效报价')
  const openRaw = Number(data?.openPrice)
  const prevRaw = Number(data?.prevClosePrice)
  const open = Number.isFinite(openRaw) && openRaw > 0 ? openRaw : (Number.isFinite(prevRaw) && prevRaw > 0 ? prevRaw : price)
  const prevClose = open
  const highRaw = Number(data?.highPrice)
  const lowRaw = Number(data?.lowPrice)
  const high = Number.isFinite(highRaw) && highRaw > 0 ? Math.max(highRaw, price) : Math.max(price, open)
  const low = Number.isFinite(lowRaw) && lowRaw > 0 ? Math.min(lowRaw, price) : Math.min(price, open)
  const changeRaw = Number(data?.priceChange)
  const pctRaw = Number(data?.priceChangePercent)
  const change = Number.isFinite(changeRaw) ? changeRaw : price - prevClose
  const changePct = Number.isFinite(pctRaw) ? pctRaw : (prevClose ? (change / prevClose) * 100 : 0)
  const { points, times } = appendLiveSparkPoint(prev, price, [prevClose, open, low, high, price], now)
  return {
    id: asset.id,
    symbol: 'BTCUSDT',
    name: asset.name,
    sub: '比特币 / USDT',
    group: asset.group,
    tag: asset.tag,
    decimals: asset.decimals,
    price,
    prevClose,
    open,
    high,
    low,
    change,
    changePct,
    currency: 'USDT',
    marketState: 'REGULAR',
    source: 'binance',
    tickAt: Number(data.closeTime) || undefined,
    live: true,
    points,
    times,
    at: now
  }
}

export function parseKrakenBtcTicker(
  asset: MarketAssetDef,
  raw: unknown,
  prev?: MarketQuote,
  now = Date.now()
): MarketQuote {
  const root = raw as {
    result?: {
      XXBTZUSD?: {
        c?: [string, string]
        o?: string
        h?: [string, string]
        l?: [string, string]
      }
    }
  }
  const t = root?.result?.XXBTZUSD
  const price = Number(t?.c?.[0])
  if (!Number.isFinite(price) || price <= 0) throw new Error('Kraken BTC 无有效报价')
  const openRaw = Number(t?.o)
  const open = Number.isFinite(openRaw) && openRaw > 0 ? openRaw : (prev?.open ?? price)
  const prevClose = open
  const highRaw = Number(t?.h?.[0])
  const lowRaw = Number(t?.l?.[0])
  const high = Number.isFinite(highRaw) && highRaw > 0 ? Math.max(highRaw, price) : Math.max(price, open)
  const low = Number.isFinite(lowRaw) && lowRaw > 0 ? Math.min(lowRaw, price) : Math.min(price, open)
  const change = price - prevClose
  const changePct = prevClose ? (change / prevClose) * 100 : 0
  const { points, times } = appendLiveSparkPoint(prev, price, [prevClose, open, low, high, price], now)
  return {
    id: asset.id,
    symbol: asset.symbol,
    name: asset.name,
    sub: asset.sub,
    group: asset.group,
    tag: asset.tag,
    decimals: asset.decimals,
    price,
    prevClose,
    open,
    high,
    low,
    change,
    changePct,
    currency: asset.currency,
    marketState: 'REGULAR',
    source: 'kraken',
    // This ticker has no trade time. Only stamp a newly observed price.
    tickAt: prev?.source === 'kraken' && prev.price === price ? prev.tickAt : now,
    live: true,
    points,
    times,
    at: now
  }
}
