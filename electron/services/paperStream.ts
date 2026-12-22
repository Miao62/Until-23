import { paperWindow } from '../../src/shared/paperAccount'

// Read only the small subset of Yahoo's PricingData message used for an equity tick.
// Bound all lengths and field reads. Unknown or malformed events never change a price.
export function readPrice(raw: unknown, now: number) {
  if (typeof raw !== 'string' || raw.length > 8192) return
  try {
    const event = JSON.parse(raw)
    if (event?.type !== 'pricing' || typeof event.message !== 'string') return
    const data = Buffer.from(event.message, 'base64')
    let offset = 0, id = '', time = 0, price = 0, change = NaN, session = -1, kind = -1
    function integer() {
      let n = 0
      for (let i = 0; i < 8; i++) {
        const byte = data.readUInt8(offset++)
        n += (byte & 127) * 128 ** i
        if (byte < 128 && Number.isSafeInteger(n)) return n
      }
      throw Error('invalid varint')
    }
    while (offset < data.length) {
      const tag = integer(), field = Math.floor(tag / 8)
      switch (tag % 8) {
        case 0: {
          const n = integer()
          if (field === 3) time = n / 2 // positive sint64, in ms
          if (field === 6) kind = n
          if (field === 7) session = n
          break
        }
        case 1: offset += 8; break
        case 2: {
          const n = integer()
          if (n > data.length - offset) return
          if (field === 1 && n <= 16) id = data.toString('utf8', offset, offset + n)
          offset += n
          break
        }
        case 5: {
          const n = data.readFloatLE(offset)
          if (field === 2) price = n
          if (field === 12) change = n
          offset += 4
          break
        }
        default: return
      }
    }
    if (offset !== data.length || !id || !Number.isSafeInteger(time) || time < now - 15000 || time > now + 5000 ||
        kind !== 8 && kind !== 20 || !Number.isFinite(price) || price <= 0 || price > 1e9) return
    const { session: period, start } = paperWindow(now)
    // An overnight feed can use the extended or adjacent pre/post flags.
    // Never accept a delayed regular tick as a new extended-hours trade.
    if (period === 'closed' || time < start || session < 0 || session > 3) return
    if (period === 'regular' ? session !== 1 :
        session === 1 || (period === 'pre' && session === 2) || (period === 'post' && session === 0)) return
    const prev = Number((price - change).toFixed(4))
    return { id, time, price: Number(price.toFixed(4)), prev: Number.isFinite(prev) && prev > 0 ? prev : undefined }
  } catch { return }
}
type EventPrice = NonNullable<ReturnType<typeof readPrice>>

export class PaperStream {
  private ws?: WebSocket
  private active = new Map<string, EventPrice>()
  private last = 0
  private retry = 0
  private idle?: NodeJS.Timeout

  stop() {
    clearTimeout(this.idle)
    this.retry = 0
    this.active.clear()
    const ws = this.ws
    this.ws = undefined
    try { ws?.close() } catch { /* already closed */ }
  }

  watch(ids: string[], now: number, extended = false) {
    // Sparse prints are normal outside regular hours. Avoid reconnecting every 22s.
    if (this.ws && now - this.last > (extended ? 180000 : 22000)) this.stop()
    clearTimeout(this.idle)
    this.idle = setTimeout(() => this.stop(), 12000)
    if (this.ws || now < this.retry || typeof WebSocket === 'undefined') return
    this.last = now
    this.retry = now + 30000
    try {
      const ws = new WebSocket('wss://streamer.finance.yahoo.com/?version=2')
      this.ws = ws
      const subscribed = new Set(ids)
      ws.onopen = () => {
        if (this.ws === ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ subscribe: ids }))
      }
      ws.onmessage = ({ data }) => {
        if (this.ws !== ws) return
        const tick = readPrice(data, Date.now())
        if (!tick || !subscribed.has(tick.id) || tick.price <= 0) return
        const p = this.active.get(tick.id)
        if (!p || p.time <= tick.time) this.active.set(tick.id, tick)
        this.last = Date.now()
      }
      ws.onerror = ws.onclose = () => {
        if (this.ws === ws) {
          this.ws = undefined
          this.retry = Date.now() + 15000
        }
      }
    } catch { /* continue polling the HTTP feed */ }
  }

  latest(id: string, now: number, extended = false) {
    const tick = this.active.get(id)
    return tick && now - tick.time < (extended ? 15000 : 6000) ? tick : undefined
  }
}
