import { MINUTE_LIMIT, type MinuteBar } from './minuteBars'

export const ZOOM_LEVELS = [15, 30, 60, 90, 180, 360, 720, MINUTE_LIMIT] as const
export interface MinuteWindow {
  count: number
  // Omit until to keep following new trades. Otherwise anchor the view by
  // timestamp so late history and normal minute rollover don't shift it.
  until?: number
}

export function minuteRange(bars: readonly MinuteBar[], view: MinuteWindow) {
  const count = Math.min(view.count, bars.length)
  let end = bars.length
  if (view.until != null) {
    let lo = 0
    while (lo < end) {
      const mid = (lo + end) >>> 1
      if (bars[mid].time <= view.until) lo = mid + 1
      else end = mid
    }
    end = Math.max(count, end)
  }
  return { start: end - count, end, count, latest: end === bars.length }
}

export function atEnd(bars: readonly MinuteBar[], count: number, end: number): MinuteWindow {
  const index = Math.max(count, Math.round(end))
  return index >= bars.length ? {count} : {count, until: bars[index - 1].time}
}

export function zoomWindow(bars: readonly MinuteBar[], view: MinuteWindow, direction: 1 | -1, focus?: number) {
  const range = minuteRange(bars, view)
  const count = direction === 1
    ? [...ZOOM_LEVELS].reverse().find(n => n < range.count)
    : ZOOM_LEVELS.find(n => n > range.count)
  if (!count || (direction === -1 && range.count === bars.length)) return view
  const anchor = focus ?? (range.latest ? 1 : .5)
  return atEnd(bars, count, range.end + (count - range.count) * (1 - anchor))
}
