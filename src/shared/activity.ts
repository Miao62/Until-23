import type { Mode, Tab } from './studio'

export const marketViews = ['global', 'macro', 'fed', 'etf', 'paper'] as const
export type MarketView = typeof marketViews[number]
export type SystemView = 'overview' | 'processes' | 'off'

// Route switching is separate from visibility (tray, minimized, sleep).
// Timekeeping, notifications, active transfers and user-started jobs are
// intentionally not owned by a page lease.
export function activity(args: {
  visible: boolean; suspended: boolean; mode: Mode; tab: Tab
  marketView: MarketView; systemView: SystemView
}) {
  const { visible, suspended, mode, tab, marketView, systemView } = args
  const foreground = visible && !suspended
  const studio = foreground && mode === 'studio'
  const market = studio && tab === 'market'
  const system = studio && tab === 'system'
  return {
    foreground, studio,
    live: market && marketView === 'global',
    summary: studio && !market,
    macro: market && marketView === 'macro',
    fed: market && marketView === 'fed',
    portfolio: market && marketView === 'etf',
    overview: system && systemView === 'overview',
    processes: system && systemView === 'processes',
    search: studio && tab === 'search',
    quota: studio && tab === 'quota',
    room: studio && tab === 'room'
  }
}
