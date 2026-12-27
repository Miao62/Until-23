import type { DailyUsageRecord, TokenUsageState } from './tokenUsage'
import type { MarketState } from './studio'
import type { Snapshot } from './model'
import type { MinuteBar } from './minuteBars'

// The receiving window has exactly one ordered subscription. Baselines are
// invalidated on a full read. Never infer that an absent series means "clear".
export interface MarketPatch {
  value: MarketState
  reuseDaily: boolean
  reuseQuotes: number[]
  bars?: { skip: number; keep: number }
}
export interface DayPatch {
  days: Snapshot['data']['days']
  removed: string[]
  settings?: Snapshot['data']['settings']
  reminders: Snapshot['data']['reminders']
}
type UsageMeta = Omit<TokenUsageState, 'days'>
export type UsagePatch = { value: UsageMeta; days: DailyUsageRecord[]; keep: number }

export function marketPatch(prev: MarketState, market: MarketState): MarketPatch {
  const reuseDaily = prev.daily === market.daily
  const reuseQuotes: number[] = []
  const quotes = market.quotes.map((q, i) => {
    if (q !== prev.quotes[i]) return q
    reuseQuotes.push(i)
    // An unchanged quote still has a well-formed shape on the wire. Its
    // potentially long intraday arrays stay in the previous snapshot.
    return { ...q, points: [], times: [] }
  })
  const patch: MarketPatch = { value: { ...market, quotes, daily: reuseDaily ? undefined : market.daily }, reuseDaily, reuseQuotes }
  const current = market.minutes, old = prev.minutes
  if (current && old && current.id === old.id && current.bars.length && old.bars.length) {
    const bars = current.bars
    const skip = old.bars[0] === bars[0] ? 0 : old.bars.indexOf(bars[0])
    if (skip >= 0) {
      let keep = 0
      while (keep < bars.length && old.bars[skip + keep] === bars[keep]) keep++
      if (keep > 0) {
        patch.bars = { skip, keep }
        patch.value.minutes = { ...current, bars: bars.slice(keep) }
      }
    }
  }
  return patch
}

function rebuild<T>(old: T[], skip: number, keep: number, tail: T[]) {
  if (!skip && keep === old.length && !tail.length) return old
  return old.slice(skip, skip + keep).concat(tail)
}
export function applyMarketPatch(prev: MarketState, patch: MarketPatch): MarketState {
  const next = { ...patch.value, quotes: patch.value.quotes.slice() }
  for (const i of patch.reuseQuotes) next.quotes[i] = prev.quotes[i]
  if (patch.reuseDaily) next.daily = prev.daily
  if (patch.bars && next.minutes && prev.minutes) {
    const { skip, keep } = patch.bars
    next.minutes = { ...next.minutes, bars: rebuild<MinuteBar>(prev.minutes.bars, skip, keep, next.minutes.bars) }
  }
  return next
}

// Keep references to the previously transmitted immutable histories only.
// Services can mutate the outer MarketState and MinuteView in place.
export function marketBase(state: MarketState): MarketState {
  return { ...state, minutes: state.minutes && { ...state.minutes } }
}

export function dayPatch(prev: Snapshot['data'], data: Snapshot['data']): DayPatch {
  const days: DayPatch['days'] = {}
  for (const key of Object.keys(data.days)) if (data.days[key] !== prev.days[key]) days[key] = data.days[key]
  return {
    days, removed: Object.keys(prev.days).filter(k => !Object.hasOwn(data.days, k)),
    settings: prev.settings === data.settings ? undefined : data.settings, reminders: data.reminders
  }
}
export function applyDayPatch(prev: Snapshot['data'], patch: DayPatch): Snapshot['data'] {
  const days = { ...prev.days, ...patch.days }
  for (const key of patch.removed) delete days[key]
  return { ...prev, days, reminders: patch.reminders, settings: patch.settings ?? prev.settings }
}

export function usagePatch(prev: TokenUsageState, state: TokenUsageState): UsagePatch {
  const { days, ...value } = state
  let keep = 0
  while (keep < days.length && prev.days[keep] === days[keep]) keep++
  return { value, days: days.slice(keep), keep }
}
export function applyUsagePatch(prev: TokenUsageState, patch: UsagePatch): TokenUsageState {
  return { ...patch.value, days: rebuild(prev.days, 0, patch.keep, patch.days) }
}
