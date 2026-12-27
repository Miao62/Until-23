import { applyDayPatch, applyMarketPatch, applyUsagePatch, dayPatch, marketBase, marketPatch, usagePatch, type DayPatch, type MarketPatch, type UsagePatch } from './incremental'
import type { Snapshot } from './model'
import type { Studio } from './studio'

export type Change = keyof Studio | 'window' | 'data' | 'focusTimer'
export type Update = Partial<Omit<Snapshot, 'studio' | 'revision'>> & {
  revision: number
  studio?: Partial<Studio>
  marketPatch?: MarketPatch
  dayPatch?: DayPatch
  usagePatch?: UsagePatch
}

// IPC serializes immediately. Only include slices whose services actually emitted.
export function selectUpdate(full: Snapshot, dirty: ReadonlySet<Change>): Update {
  const update: Update = { revision: full.revision }
  if (dirty.has('window')) {
    if (full.storageWarning) update.storageWarning = full.storageWarning
    update.mini = full.mini
    update.maximized = full.maximized
    update.fullscreen = full.fullscreen
    const { tab, mode, navigation } = full.studio
    update.studio = { tab, mode, navigation }
  }
  if (dirty.has('focusTimer')) update.focusTimer = full.focusTimer
  if (dirty.has('data')) update.data = full.data
  for (const key of dirty) {
    if (key === 'window' || key === 'data' || key === 'focusTimer') continue
    update.studio ??= {}
    Object.assign(update.studio, { [key]: full.studio[key] })
  }
  return update
}

// Select by service first. A second pass can then reuse large immutable
// arrays in the subscriber's last acknowledged snapshot.
export class UpdateEncoder {
  private market?: Studio['market']
  private data?: Snapshot['data']
  private usage?: Studio['usage']

  reset() {
    this.data = this.market = this.usage = undefined
  }

  encode(full: Snapshot, dirty: ReadonlySet<Change>): Update {
    const update = selectUpdate(full, dirty)
    const studio = update.studio
    if (studio?.market) {
      const market = studio.market
      if (this.market) {
        update.marketPatch = marketPatch(this.market, market)
        delete studio.market
      }
      this.market = marketBase(market)
    }
    if (studio?.usage) {
      const usage = studio.usage
      if (this.usage) {
        update.usagePatch = usagePatch(this.usage, usage)
        delete studio.usage
      }
      this.usage = usage
    }
    if (update.data) {
      const data = update.data
      if (this.data) {
        update.dayPatch = dayPatch(this.data, data)
        delete update.data
      }
      this.data = data
    }
    return update
  }
}

export function mergeUpdate(base: Snapshot, delta: Update): Snapshot {
  if (delta.revision <= base.revision) return base
  const { studio: slices, marketPatch, dayPatch, usagePatch, ...other } = delta
  const studio = slices || marketPatch || usagePatch ? { ...base.studio, ...slices } : base.studio
  if (marketPatch) studio.market = applyMarketPatch(base.studio.market, marketPatch)
  if (usagePatch) studio.usage = applyUsagePatch(base.studio.usage, usagePatch)
  const next = { ...base, ...other, studio }
  if (dayPatch) next.data = applyDayPatch(base.data, dayPatch)
  return next
}

// Subscribe before reading. A full read supersedes earlier updates, including
// any emitted before the renderer was ready or during a reload.
export function observeState(
  api: Pick<import('./model').Desktop, 'subscribe' | 'read'>,
  onState: (s: Snapshot) => void, onError: (error: unknown) => void
) {
  let current: Snapshot | undefined, closed = false, loading = false
  let queue: Update[] = [], retry: ReturnType<typeof setTimeout> | undefined
  let invalid = false, delay = 250
  function scheduleRead() {
    if (retry || closed) return
    retry = setTimeout(() => { retry = undefined; read() }, delay)
    delay = Math.min(delay * 2, 5000)
  }
  function read() {
    if (loading || closed || retry) return
    loading = true
    invalid = false
    // Every outstanding revision is already in the full snapshot. Buffer
    // only arrivals that race this read, never an unbounded outage.
    queue = []
    void api.read().then(full => {
      if (closed) return
      let next = full
      for (const diff of queue) {
        if (diff.revision > next.revision + 1) { invalid = true; break }
        next = mergeUpdate(next, diff)
      }
      queue = []
      loading = false
      if (invalid) { scheduleRead(); return }
      delay = 250
      current = next
      onState(current)
    }).catch(error => {
      loading = false
      if (!closed) { scheduleRead(); onError(error) }
    })
  }
  const unsubscribe = api.subscribe(diff => {
    if (closed || retry) return
    if (loading) {
      if (queue.length >= 128) invalid = true
      else queue.push(diff)
    } else if (!current || diff.revision > current.revision + 1) {
      read()
    } else if (diff.revision > current.revision) {
      current = mergeUpdate(current, diff)
      onState(current)
    }
  })
  read()
  return () => { closed = true; clearTimeout(retry); queue = []; unsubscribe() }
}
