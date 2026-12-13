import type { Snapshot } from './model'
import type { Studio } from './studio'

export type Change = keyof Studio | 'window' | 'data'
export type Update = Partial<Omit<Snapshot, 'studio' | 'revision'>> & {
  revision: number
  studio?: Partial<Studio>
}

// IPC serializes immediately. Only include slices whose services actually emitted.
export function selectUpdate(full: Snapshot, dirty: ReadonlySet<Change>): Update {
  const update: Update = { revision: full.revision }
  if (dirty.has('window')) {
    update.mini = full.mini
    update.maximized = full.maximized
    update.fullscreen = full.fullscreen
    const { tab, mode, navigation } = full.studio
    update.studio = { tab, mode, navigation }
  }
  if (dirty.has('data')) update.data = full.data
  for (const key of dirty) {
    if (key === 'window' || key === 'data') continue
    update.studio ??= {}
    Object.assign(update.studio, { [key]: full.studio[key] })
  }
  return update
}

export function mergeUpdate(base: Snapshot, delta: Update): Snapshot {
  if (delta.revision <= base.revision) return base
  return {
    ...base, ...delta,
    studio: delta.studio ? { ...base.studio, ...delta.studio } : base.studio
  }
}

// Subscribe before reading. A full read supersedes earlier updates, including
// any emitted before the renderer was ready or during a reload.
export function observeState(
  api: Pick<import('./model').Desktop, 'subscribe' | 'read'>,
  onState: (s: Snapshot) => void, onError: (error: unknown) => void
) {
  let current: Snapshot | undefined, closed = false, loading = false
  let queue: Update[] = []
  function read() {
    if (loading || closed) return
    loading = true
    void api.read().then(full => {
      if (closed) return
      current = full
      for (const diff of queue) current = mergeUpdate(current, diff)
      queue = []
      loading = false
      onState(current)
    }).catch(error => { loading = false; if (!closed) onError(error) })
  }
  const unsubscribe = api.subscribe(diff => {
    if (closed) return
    if (!current || loading || diff.revision > current.revision + 1) {
      queue.push(diff)
      read()
    } else if (diff.revision > current.revision) {
      current = mergeUpdate(current, diff)
      onState(current)
    }
  })
  read()
  return () => { closed = true; queue = []; unsubscribe() }
}
