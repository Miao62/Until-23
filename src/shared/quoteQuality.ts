import type { MarketQuote } from './studio'

// "at" measures delivery. Only the provider can supply a trading timestamp.
// An open calendar is not evidence of a current quote (holidays, outages).
export const LIVE_AGE = 15_000
export const MAX_CLOCK_LEAD = 5_000

export function freshQuote(q: MarketQuote, now = Date.now()) {
  return !!(q.live && !q.error && q.price && Number.isFinite(q.price) && q.price > 0 &&
    q.tickAt && Number.isSafeInteger(q.tickAt) && q.tickAt > 1e12 &&
    q.tickAt <= now + MAX_CLOCK_LEAD && now - q.tickAt < LIVE_AGE &&
    q.at && q.at <= now + MAX_CLOCK_LEAD && now - q.at < LIVE_AGE)
}

export function checkedQuote(prev: MarketQuote, incoming: MarketQuote, open: boolean, fast: boolean, now: number): MarketQuote {
  const t = incoming.tickAt
  const invalid = incoming.id !== prev.id || !incoming.price || !Number.isFinite(incoming.price) ||
    incoming.price <= 0 || incoming.price > 1e12 ||
    [incoming.low, incoming.high, incoming.open, incoming.prevClose].some(v => v != null && (!Number.isFinite(v) || v <= 0 || v > 1e12)) ||
    [incoming.change, incoming.changePct].some(v => v != null && !Number.isFinite(v)) ||
    (incoming.low != null && incoming.high != null && incoming.high < incoming.low) ||
    (t != null && (!Number.isSafeInteger(t) || t < 1e12 || t > now + MAX_CLOCK_LEAD))
  if (invalid) return { ...prev, live: open, streaming: false, error: '报价异常，等待更新' }
  if (prev.tickAt && prev.tickAt <= now + MAX_CLOCK_LEAD &&
      ((t && t < prev.tickAt) || (!t && now - prev.tickAt < LIVE_AGE))) {
    return { ...prev, live: open, streaming: false, error: '报价时间倒退，保留前值' }
  }
  const next = { ...incoming, live: open, streaming: false }
  next.streaming = fast && freshQuote(next, now)
  return next
}

export function quoteLabel(q: MarketQuote, now = Date.now()) {
  if (q.error) return q.price ? '缓存 · 重试中' : '重试中'
  if (!q.price) return '等待报价'
  if (!q.tickAt) return '时间未知'
  if (!q.live) return '休市 · 参考价'
  if (!freshQuote(q, now)) return '延迟报价'
  if (!q.streaming) return '快照'
  return ''
}
