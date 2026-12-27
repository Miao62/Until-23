import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { SessionLedgerEntry } from '../../src/shared/tokenUsage'
import { emptyUsage, shiftDay, type ProjectPeriod, type UsageSummary } from '../../src/shared/projects'
import { projectForDirectory, workspaceDigest } from './workspaceProof'

export type LinkedRoot = { id: string; path: string }
export type EvidenceJob = { period: ProjectPeriod; roots: LinkedRoot[]; dataDir: string; home: string }

const identity = /(?:^|[-_])([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i
function sessionId(entry: SessionLedgerEntry) {
  return entry.source === 'codex' ? identity.exec(entry.id)?.[1].toLowerCase() : undefined
}

// Ledger dates begin at local midnight, Until 23 days at 04:00. Split on
// the saved hour rather than shifting a timestamp by a fixed number of ms.
export function duringPeriod(entry: SessionLedgerEntry, period: ProjectPeriod) {
  let total = 0, uncertain = false
  for (const day of period.days) {
    for (const [date, early] of [[day, false], [shiftDay(day, 1), true]] as const) {
      const part = entry.daily?.[date]
      if (!part || !(part.total > 0) || !Number.isSafeInteger(part.total)) continue
      if (!Array.isArray(part.hourly) || part.hourly.length !== 24 ||
          !part.hourly.every(v => v >= 0 && Number.isSafeInteger(v)) ||
          part.hourly.reduce((sum, v) => sum + v, 0) !== part.total) {
        if (!early) total += part.total
        uncertain = true
        continue
      }
      const dawn = part.hourly[0] + part.hourly[1] + part.hourly[2] + part.hourly[3]
      total += early ? dawn : part.total - dawn
    }
  }
  return { total, uncertain }
}

export function matchUsage(entries: SessionLedgerEntry[], period: ProjectPeriod, roots: LinkedRoot[],
  lookup: (id: string) => { cwd?: unknown; source?: unknown } | undefined) {
  const byProject: Record<string, number> = {}
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const conflicts = new Set<string>()
  const unique = new Map<string, SessionLedgerEntry>()
  for (const entry of entries) {
    if (!entry?.key || !entry.id || !entry.daily) continue
    const id = sessionId(entry)
    const key = id ? 'codex:' + id : entry.key
    const previous = unique.get(key)
    if (previous?.workspaceProof && entry.workspaceProof && previous.workspaceProof !== entry.workspaceProof) conflicts.add(key)
    if (!previous || entry.totalTokens > previous.totalTokens ||
        (entry.totalTokens === previous.totalTokens && entry.hasBreakdown && !previous.hasBreakdown) ||
        (entry.totalTokens === previous.totalTokens && entry.hasBreakdown === previous.hasBreakdown && entry.id === id)) {
      unique.set(key, entry)
    }
  }
  for (const [key, entry] of unique) {
    const { total, uncertain } = duringPeriod(entry, period)
    if (!total) continue
    const id = sessionId(entry)
    let target = ''
    if (id && !conflicts.has(key) && (!entry.zone || entry.zone === zone) && !uncertain && !entry.isAutomated && entry.hasBreakdown && !entry.unsplitTokens &&
        entry.workspaceProof && entry.workspaceProof !== '?' && id === entry.rolloutId &&
        (entry.id.toLowerCase() === id || entry.id.startsWith('file-'))) {
      const evidence = lookup(id)
      if (typeof evidence?.cwd === 'string' && typeof evidence.source === 'string' &&
          /^(?:cli|vscode|appServer|app_server|desktop|exec)$/i.test(evidence.source) &&
          workspaceDigest(evidence.cwd) === entry.workspaceProof) {
        target = projectForDirectory(evidence.cwd, roots) ?? ''
      }
    }
    byProject[target] = (byProject[target] ?? 0) + total
  }
  return byProject
}

// Runs in the existing usage worker bundle, never the UI or main event loop.
// Open only the local aggregate cache and the two named columns of the
// matching thread. Do not open conversation transcripts or account files.
export function readProjectUsage(job: EvidenceJob): UsageSummary {
  const cache = ['token-ledger-v6.json', 'token-ledger.json'].map(n => join(job.dataDir, n)).find(existsSync)
  if (!cache) return emptyUsage()
  let db: DatabaseSync | undefined
  try {
    const ledger = JSON.parse(readFileSync(cache, 'utf8'))
    if (ledger?.version !== 1 || !ledger.entries || !Number.isFinite(ledger.updatedAt)) throw Error()
    const file = join(job.home, '.codex', 'state_5.sqlite')
    let lookup: Parameters<typeof matchUsage>[3] = () => undefined
    if (existsSync(file)) {
      try {
        db = new DatabaseSync(file, { readOnly: true })
        const stmt = db.prepare('SELECT cwd, source FROM threads WHERE id = ? LIMIT 2')
        lookup = id => {
          try {
            const rows = stmt.all(id)
            return rows.length === 1 ? rows[0] : undefined
          } catch { return undefined }
        }
      } catch { /* All usage stays unclassified when metadata is missing. */ }
    }
    const byProject = matchUsage(Object.values(ledger.entries), job.period, job.roots, lookup)
    return { status: 'available', at: ledger.updatedAt, byProject }
  } catch { return { status: 'failed', at: 0, byProject: {} } }
  finally { db?.close() }
}
