import type { Data, Day, Settings } from './model'

export const MINUTE = 60_000
const pad = (n: number) => String(n).padStart(2, '0')
export const validTime = (v: unknown): v is string => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v)
const localKey = (d: Date) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())

// Use calendar arithmetic: a local day can contain 23 or 25 hours.
export function dayKey(now: number): string {
  const d = new Date(now)
  if (d.getHours() < 4) d.setDate(d.getDate() - 1)
  return localKey(d)
}
export function atTime(key: string, time: string): number {
  const [year, month, date] = key.split('-').map(Number)
  const [hour, minute] = time.split(':').map(Number)
  return new Date(year, month - 1, date + Number(hour < 4), hour, minute).getTime()
}
export function recentKeys(key: string): string[] {
  const d = new Date(atTime(key, '12:00'))
  d.setDate(d.getDate() - 13)
  return Array.from({ length: 14 }, () => {
    const next = localKey(d)
    d.setDate(d.getDate() + 1)
    return next
  })
}
export function clock(at: number): string {
  const d = new Date(at)
  return pad(d.getHours()) + ':' + pad(d.getMinutes())
}
export function duration(ms: number): string {
  const s = Math.floor(Math.max(0, ms) / 1000)
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map(pad).join(':')
}
export function timing(now: number, settings: Settings, day?: Day) {
  const key = dayKey(now)
  const end = atTime(key, settings.deadline)
  const start = settings.startMode === 'wake' ? (day?.wake ?? now) : atTime(key, settings.start)
  const over = now >= end
  const elapsed = over ? 1 : Math.max(0, Math.min(1, (now - start) / Math.max(1, end - start)))
  const millis = over ? now - end : Math.ceil((end - now) / 1000) * 1000
  return { key, start, end, over, elapsed, remaining: Math.round((1 - elapsed) * 100),
    display: (over ? '+' : '') + duration(millis) }
}
export type Timing = ReturnType<typeof timing>
export function blocks(start: number, end: number) {
  const count = Math.max(0, Math.ceil((end - start) / (30 * MINUTE)))
  return Array.from({ length: count }, (_, i) => {
    const from = start + i * 30 * MINUTE
    return { from, to: Math.min(end, from + 30 * MINUTE) }
  })
}
export function phase(now: number, over: boolean) {
  if (over) return 'rest'
  const d = new Date(now), m = d.getHours() * 60 + d.getMinutes()
  if (m < 300 || m >= 1200) return 'night'
  if (m < 720) return 'morning'
  return m < 1050 ? 'day' : 'dusk'
}
export function dueReminder(now: number, end: number, sent: string[]) {
  // A one-minute delivery window handles timer jitter and avoids a burst after sleep.
  for (const minutes of [0, 30, 120]) {
    const at = end - minutes * MINUTE
    const id = String(at)
    if (now >= at && now < at + MINUTE && !sent.includes(id)) return { id, minutes }
  }
  return undefined
}

export function pendingReminder(now: number, data: Data) {
  if (!data.settings.notify) return
  // A 05:00 deadline has a 03:00 reminder, in the preceding logical day.
  const candidates = new Set([dayKey(now), dayKey(now + 120 * MINUTE)])
  for (const key of candidates) {
    if (data.days[key]?.finish) continue
    const due = dueReminder(now, atTime(key, data.settings.deadline), data.reminders[key] ?? [])
    if (due) return { ...due, key }
  }
}
