import { useSyncExternalStore } from 'react'

// One aligned wall-clock per cadence regardless of how many countdowns
// are on screen. No display timers run while hidden. Reminders and focus
// deadlines are independent of this renderer store.
function clock(period: number) {
  const listeners = new Set<() => void>()
  let timestamp = Date.now()
  let timer: number | undefined
  function sync() {
    window.clearTimeout(timer)
    if (!listeners.size || document.hidden) return
    timestamp = Date.now()
    timer = window.setTimeout(sync, period - (timestamp % period) + 4)
    listeners.forEach(fn => fn())
  }
  const subscribe = (fn: () => void) => {
    listeners.add(fn)
    if (listeners.size === 1) {
      window.addEventListener('focus', sync)
      document.addEventListener('visibilitychange', sync)
      sync()
    }
    return () => {
      listeners.delete(fn)
      if (!listeners.size) {
        window.clearTimeout(timer)
        window.removeEventListener('focus', sync)
        document.removeEventListener('visibilitychange', sync)
      }
    }
  }
  const read = () => timestamp
  const idle = () => () => {}
  const zero = () => 0
  return function useClock(enabled = true) {
    return useSyncExternalStore(enabled ? subscribe : idle, enabled ? read : zero)
  }
}
export const useSecondClock = clock(1000)
export const useCoarseClock = clock(15000)

export function RefreshCountdown({ next, seconds = 30 }: { next: number; seconds?: number }) {
  const now = useSecondClock(!!next)
  return next ? '每 ' + seconds + ' 秒刷新 · ' + Math.max(0, Math.ceil((next - now) / 1000)) + 's' : '等待刷新'
}

function subscribeVisibility(listener: () => void) {
  document.addEventListener('visibilitychange', listener)
  return () => document.removeEventListener('visibilitychange', listener)
}
const isVisible = () => !document.hidden
export function usePageVisible() {
  return useSyncExternalStore(subscribeVisibility, isVisible)
}
