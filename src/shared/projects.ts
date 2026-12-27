import type { Data } from './model'
import { atTime, clock, dayKey } from './time'

export type Span = 'day' | 'week'
export type Project = { id: string; name: string }
export type ProjectRoster = { projects: Project[]; active: string; warning?: string }
export type LinkKind = 'goal' | 'session'
export type RecordLink = { kind: LinkKind; id: string; day: string }
export type ProjectCommand =
  | { type: 'list' | 'choose' }
  | { type: 'activate' | 'remove'; project: string }
  | { type: 'rename'; project: string; name: string }
  | { type: 'assign'; record: RecordLink; project: string }

export interface ProjectPeriod {
  span: Span
  start: string
  end: string
  days: string[]
  from: number
  until: number
}
export type CommitSummary = { status: 'ok' | 'none' | 'missing' | 'unsupported' | 'failed'; count: number; capped?: boolean; recent?: { hash: string; at: number }[] }
export type UsageSummary = { status: 'available' | 'empty' | 'failed'; at: number; byProject: Record<string, number> }
export type ProjectEntry = RecordLink & { title: string; done: boolean; minutes: number; project: string }
export interface ProjectRow extends Project {
  focus: number
  sessions: number
  goals: string[]
  commits?: CommitSummary
  tokens?: number
}
export interface ProjectReport {
  period: ProjectPeriod
  rows: ProjectRow[]
  records: ProjectEntry[]
  usage: Pick<UsageSummary, 'status' | 'at'>
  summary: string
}
export const emptyRoster = (): ProjectRoster => ({ projects: [], active: '' })
export const emptyUsage = (): UsageSummary => ({ status: 'empty', at: 0, byProject: {} })

export function shiftDay(key: string, count: number) {
  const date = new Date(atTime(key, '12:00'))
  date.setDate(date.getDate() + count)
  return dayKey(date.getTime())
}

export function projectPeriod(key: string, span: Span, now = Date.now()): ProjectPeriod {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key) || shiftDay(key, 0) !== key || key > dayKey(now) ||
      (span !== 'day' && span !== 'week')) throw Error('请选择有效的复盘日期')
  const mondayOffset = (new Date(atTime(key, '12:00')).getDay() + 6) % 7
  const start = span === 'week' ? shiftDay(key, -mondayOffset) : key
  const days = Array.from({ length: span === 'day' ? 1 : 7 }, (_, i) => shiftDay(start, i)).filter(k => k <= dayKey(now))
  const end = days[days.length - 1]
  return { start, end, span, days, from: atTime(start, '04:00'), until: Math.min(now + 1, atTime(shiftDay(end, 1), '04:00')) }
}

export function linkKey(r: RecordLink): string {
  return JSON.stringify([r.day, r.kind, r.id])
}

export function reportFromRecords(
  period: ProjectPeriod, roster: ProjectRoster, links: Record<string, string>, days: Data['days'],
  usage: UsageSummary, git: Record<string, CommitSummary>
): ProjectReport {
  const records: ProjectEntry[] = []
  const rows = new Map<string, ProjectRow>()
  for (const project of [...roster.projects, { id: '', name: '未归类' }]) {
    rows.set(project.id, {
      ...project, focus: 0, sessions: 0, goals: [], commits: git[project.id],
      tokens: usage.status === 'available' ? usage.byProject[project.id] ?? 0 : undefined
    })
  }
  function rowFor(record: RecordLink) {
    return rows.get(links[linkKey(record)]) ?? rows.get('')!
  }
  for (const day of period.days) {
    const daily = days[day]
    if (!daily) continue
    for (const session of daily.sessions ?? []) {
      if (!Number.isFinite(session.minutes) || session.minutes <= 0 || !session.id) continue
      const link = { day, id: session.id, kind: 'session' } as const
      const target = rowFor(link)
      target.focus += session.minutes
      target.sessions++
      const label = session.label || '手动专注'
      records.push({ ...link, project: target.id, title: clock(session.start) + ' · ' + label, minutes: session.minutes, done: true })
    }
    for (const goal of daily.goals) {
      const link = { day, id: goal.id, kind: 'goal' } as const
      const target = rowFor(link)
      if (goal.done) target.goals.push(goal.text)
      records.push({ ...link, project: target.id, title: goal.text, minutes: 0, done: goal.done })
    }
  }
  const list = [...rows.values()]
  const summary = summarizeProjects(list, period)
  return { period, rows: list, records, usage: { status: usage.status, at: usage.at }, summary }
}

// Highlight actual completed goals and manual focus. Statistics are context,
// not a leaderboard, and must never substitute for a description of work.
export function summarizeProjects(rows: ProjectRow[], period: ProjectPeriod) {
  const heading = period.start === period.end ? period.start : period.start + ' 至 ' + period.end
  const lines: string[] = []
  for (const row of rows) {
    const details = []
    if (row.goals.length) {
      const first = row.goals[0].replace(/\s+/g, ' ').trim()
      details.push('完成「' + first + '」' + (row.goals.length > 1 ? '等 ' + row.goals.length + ' 项目标' : ''))
    }
    if (row.focus) details.push('专注 ' + row.focus + ' 分钟')
    if (row.commits?.count) details.push('记录 ' + (row.commits.capped ? '至少 ' : '') + row.commits.count + ' 次提交')
    if (details.length) lines.push(row.name + ' · ' + details.join('，'))
  }
  return [heading + ' · ' + (period.span === 'week' ? '按周回顾' : '收工摘要'),
    ...(lines.length ? lines : ['还没有专注、完成目标或提交记录。'])].join('\n')
}
