import { appName } from './telemetry'

export type TaskKind = 'app' | 'background' | 'system'
export type TaskSort = 'name' | 'pid' | 'cpu' | 'memMb' | 'threads' | 'started'
export interface TaskId { pid: number; started: string }
export interface TaskRow extends TaskId {
  name: string
  kind: TaskKind
  reason: '' | 'system' | 'access' | 'protected'
  cpu: number | null
  memMb: number
  threads: number
  local: boolean
}

export const kindLabel = { app: '应用', background: '后台', system: '系统' }
export const taskKey = (row: TaskId) => row.pid + ':' + row.started
export function isTaskId(value: unknown): value is TaskId {
  const row = value as TaskId
  return !!row && Number.isInteger(row.pid) && row.pid > 4 && row.pid <= 0x7fffffff &&
    typeof row.started === 'string' && /^[1-9]\d{0,18}$/.test(row.started)
}
export function formatStarted(stamp: string) {
  const ms = Number(stamp) / 10000 - 11644473600000
  if (!Number.isFinite(ms) || ms <= 0) return '—'
  const d = new Date(ms)
  const two = (n: number) => String(n).padStart(2, '0')
  return two(d.getMonth() + 1) + '/' + two(d.getDate()) + ' ' + two(d.getHours()) + ':' + two(d.getMinutes())
}

const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
export function selectTasks(tasks: TaskRow[], query: string, group: TaskKind | 'all', sort: TaskSort, desc: boolean) {
  const q = query.trim().toLowerCase()
  const result = tasks.filter(p => (group === 'all' || p.kind === group) &&
    (!q || p.name.toLowerCase().includes(q) || String(p.pid).includes(q) || appName(p.name).toLowerCase().includes(q)))
  return result.sort((a, b) => {
    if (sort === 'cpu' && (a.cpu === null || b.cpu === null)) {
      return Number(a.cpu === null) - Number(b.cpu === null) || a.pid - b.pid
    }
    const cmp = sort === 'name' ? collator.compare(a.name, b.name) :
      sort === 'started' ? a.started.length - b.started.length || a.started.localeCompare(b.started) :
        Number(a[sort]) - Number(b[sort])
    return cmp * (desc ? -1 : 1) || a.pid - b.pid
  })
}
