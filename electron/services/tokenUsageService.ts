import { applyUsagePatch, type UsagePatch } from '../../src/shared/incremental'
import { type Dirent, lstatSync, realpathSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { needsMeter, readRollout, UsageWatch } from './usageMeter'
import { addParts, weekMs, type Sample } from '../../src/shared/tokenInsights'
import { Worker } from 'node:worker_threads'
import { homedir } from 'node:os'
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path'
import {
  aggregateLedger,
  emptyDailyBreakdown,
  emptyTokenUsageState,
  localDateKey,
  localHour,
  normalizeModelId,
  parseAgyGenMetadata,
  parseAgyStepMetadata,
  type DailyBreakdown,
  type SessionLedgerEntry,
  type TokenUsageState
} from '../../src/shared/tokenUsage'

interface SqliteStatement {
  all(...params: unknown[]): Record<string, unknown>[]
  get(...params: unknown[]): Record<string, unknown> | undefined
}

interface SqliteDatabase {
  prepare(sql: string): SqliteStatement
  close(): void
}

type SqliteConstructor = new (location: string, options?: { readOnly?: boolean }) => SqliteDatabase

let cachedSqliteCtor: SqliteConstructor | null | undefined
function getSqliteCtor(): SqliteConstructor | null {
  if (cachedSqliteCtor !== undefined) return cachedSqliteCtor
  try {
    const req = createRequire(import.meta.url)
    const mod = req('node:sqlite') as { DatabaseSync?: SqliteConstructor }
    cachedSqliteCtor = mod?.DatabaseSync ?? null
  } catch {
    cachedSqliteCtor = null
  }
  return cachedSqliteCtor
}

function openReadOnly(dbPath: string): SqliteDatabase | null {
  const Ctor = getSqliteCtor()
  if (!Ctor || !existsSync(dbPath)) return null
  try {
    return new Ctor(dbPath, { readOnly: true })
  } catch {
    return null
  }
}

function toMs(raw: unknown, fallback: number): number {
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return fallback
  if (n > 1e14) return Math.floor(n / 1000) // microseconds
  if (n < 1e12) return Math.floor(n * 1000) // seconds
  return Math.floor(n)
}

function toUint8Array(val: unknown): Uint8Array | null {
  if (val instanceof Uint8Array) return val
  if (Buffer.isBuffer(val)) return new Uint8Array(val.buffer, val.byteOffset, val.byteLength)
  return null
}

interface FileStamp {
  mtimeMs: number
  size: number
}

interface LedgerDiskFormat {
  version: 1
  zone?: string
  updatedAt: number
  entries: Record<string, SessionLedgerEntry>
  stamps: Record<string, FileStamp>
}

function normalizeFsPath(p: string): string {
  return p.replace(/^\\\\\?\\/, '').replace(/\//g, '\\').toLowerCase()
}

const UUID_SUFFIX_RE = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i

function collectJsonlFiles(dir: string, out: string[] = [], depth = 0): string[] {
  if (depth > 12) return out
  let items: Dirent[]
  try {
    items = readdirSync(dir, { withFileTypes: true })
  } catch { return out }
  for (const item of items) {
    if (item.isSymbolicLink()) continue
    const full = join(dir, item.name)
    if (item.isDirectory()) collectJsonlFiles(full, out, depth + 1)
    else if (item.isFile() && item.name.endsWith('.jsonl')) out.push(full)
  }
  return out
}

export class TokenUsageService {
  state: TokenUsageState = emptyTokenUsageState()
  private ledgerPath: string
  private entries: Record<string, SessionLedgerEntry> = {}
  private stamps: Record<string, FileStamp> = {}
  private homeDir: string
  private stopped = false
  private refreshPromise: Promise<void> | null = null
  private refreshingQuiet = false
  private worker?: Worker
  private watcher: UsageWatch
  private idle?: NodeJS.Timeout
  private zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  private dirty = false
  private lastWrite=0
  private pulseTimer?: NodeJS.Timeout

  watch(active: boolean) {
    if (this.stopped || active === !!this.pulseTimer) return
    clearInterval(this.pulseTimer)
    this.pulseTimer = undefined
    if (active) {
      void this.pulse()
      this.pulseTimer = setInterval(() => void this.pulse(), 2500)
    } else {
      this.watcher.stop()
      // A final checkpoint is performed by the same worker, without
      // blocking navigation or rereading all log files.
      this.worker?.postMessage({flush:true})
    }
  }

  constructor(
    private dataDir: string,
    private changed: () => void,
    homeDir = homedir(),
    private background = false
  ) {
    this.homeDir = homeDir
    this.watcher = new UsageWatch(homeDir)
    this.ledgerPath = join(dataDir, 'token-ledger-v6.json')
    if (!background) this.loadLedger()
  }

  // Indexing can lag behind file discovery. Keep the cache intact and
  // reconcile only Codex entries with the same exact rollout UUID.
  private distinctEntries(): SessionLedgerEntry[] {
    const sessions = new Map<string, SessionLedgerEntry>()
    for (const entry of Object.values(this.entries)) {
      const fileOnly = entry.source === 'codex' && entry.id.startsWith('file-')
      const uuid = fileOnly ? UUID_SUFFIX_RE.exec(entry.id + '.jsonl')?.[1] : undefined
      const key = entry.source === 'codex' ? 'codex:' + (uuid ?? entry.id).toLowerCase() : entry.key
      const prev = sessions.get(key)
      if (!prev || entry.totalTokens > prev.totalTokens ||
          (entry.totalTokens === prev.totalTokens &&
            (entry.hasBreakdown !== prev.hasBreakdown ? entry.hasBreakdown : !fileOnly))) {
        sessions.set(key, entry)
      }
    }
    return [...sessions.values()]
  }

  private loadLedger() {
    for (const source of [this.ledgerPath, join(this.dataDir, 'token-ledger.json')]) {
      if (!existsSync(source)) continue
      try {
        const raw = JSON.parse(readFileSync(source, 'utf-8')) as Partial<LedgerDiskFormat>
        if (raw?.version !== 1 || !raw.entries || Array.isArray(raw.entries) || typeof raw.entries !== 'object') continue
        this.entries = raw.entries
        this.stamps = raw.stamps && typeof raw.stamps === 'object' ? raw.stamps : {}
        this.zone = raw.zone || this.zone
        this.dirty = source !== this.ledgerPath
        this.state = aggregateLedger(this.distinctEntries(), raw.updatedAt || Date.now())
        return
      } catch {
        this.entries = {}
        this.stamps = {}
      }
    }
  }

  checkpoint(updatedAt = Date.now()) {
    if (!this.dirty) return
    try {
      mkdirSync(join(this.ledgerPath, '..'), { recursive: true })
      const payload: LedgerDiskFormat = {
        version: 1,
        zone: this.zone,
        updatedAt,
        entries: this.entries,
        stamps: this.stamps
      }
      const tmp = this.ledgerPath + '.tmp'
      writeFileSync(tmp, JSON.stringify(payload), { encoding: 'utf8', mode: 0o600, flush: true })
      renameSync(tmp, this.ledgerPath)
      this.dirty = false
      this.lastWrite = updatedAt
    } catch {
      // non-fatal
    }
  }

  private stampMatches(key: string, filePath: string): FileStamp | null {
    try {
      const st = statSync(filePath)
      const prev = this.stamps[key]
      if (prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size) return null
      return { mtimeMs: st.mtimeMs, size: st.size }
    } catch {
      return null
    }
  }

  private releaseWhenIdle(){
    clearTimeout(this.idle)
    this.idle=setTimeout(()=>{
      if(this.refreshPromise){this.releaseWhenIdle();return}
      const worker=this.worker
      this.worker=undefined
      void worker?.terminate()
    },8000)
  }

  async pulse() {
    if(this.stopped)return
    this.releaseWhenIdle()
    if (!this.stopped && !this.refreshPromise && this.watcher.due(Date.now())) await this.refresh(true, this.watcher.take())
  }

  async refresh(quiet = false, paths?: string[]): Promise<void> {
    if (this.stopped) return
    if (this.refreshPromise) {
      // A foreground refresh (including Project Trail's explicit sync)
      // needs a full reconciliation and a flushed checkpoint. A single
      // changed-file pulse in flight cannot satisfy that request.
      if (!quiet && this.refreshingQuiet) return this.refreshPromise.then(() => this.refresh(false))
      return this.refreshPromise
    }
    this.refreshingQuiet = quiet
    this.refreshPromise = (this.background ? this.runWorker(quiet, paths) : this.runRefresh(quiet, paths)).finally(() => {
      this.refreshPromise = null
    })
    return this.refreshPromise
  }

  private async runWorker(quiet:boolean, paths?: string[]) {
    if (!quiet || !this.state.updatedAt) {
      this.state = { ...this.state, busy: true, error: '' }
      this.changed()
    }
    try {
      const output = await new Promise<TokenUsageState>((resolve, reject) => {
        const script = join(__dirname, 'usage-worker.cjs').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1')
        const reuse=this.worker
        const worker=this.worker=reuse ?? new Worker(script,{workerData:{
          dataDir:this.dataDir,home:this.homeDir,live:quiet
        }})
        const cleanup=()=>{
          worker.off('message',onMessage)
          worker.off('exit',onExit)
          worker.off('error',onError)
        }
        const onError=(err:Error)=>{
          cleanup()
          if(this.worker===worker)this.worker=undefined
          reject(err)
        }
        const onExit=()=>onError(Error('用量统计中断，请重试'))
        const onMessage=(msg:{cached:boolean;state:TokenUsageState; patch?: UsagePatch})=>{
          if(!msg.cached){
            cleanup()
            if(!quiet && !reuse)this.worker=undefined
            resolve(msg.patch ? applyUsagePatch(this.state, msg.patch) : msg.state)
          }else if(!this.stopped && msg.state.updatedAt>this.state.updatedAt){
            this.state={...msg.state,busy:true}
            this.changed()
          }
        }
        if(!reuse) {
          // An idle worker can exit between two refreshes.
          const clear=()=>{if(this.worker===worker)this.worker=undefined}
          worker.once('exit',clear)
          worker.once('error',clear)
        }
        worker.once('error',onError)
        worker.once('exit',onExit)
        worker.on('message',onMessage)
        if(reuse)worker.postMessage({ quiet, paths })
      })
      if (!this.stopped) {
        this.state = output
        if (quiet && !this.pulseTimer) this.worker?.postMessage({flush:true})
      }
    } catch (error) {
      if (!this.stopped) this.state = { ...this.state, busy: false, error: String(error) }
    } finally {
      if (!this.stopped) this.changed()
    }
  }

  private async runRefresh(quiet:boolean, paths?: string[]): Promise<void> {
    this.state = { ...this.state, busy: true, error: '' }
    this.changed()

    try {
      const Ctor = getSqliteCtor()
      if (!Ctor) {
        throw new Error('当前运行时不支持内置 node:sqlite，无法读取本地统计数据库')
      }

      // Yield once so UI spinner / tab switch renders smoothly
      await new Promise<void>(resolve => setImmediate(resolve))
      if (this.stopped) return

      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
      if (zone !== this.zone) {
        this.zone = zone
        this.stamps = {}
        this.dirty = true
        paths = undefined
        // Daily and hourly counters are local civil time. A cursor valid
        // in the old zone cannot seed a parse in the new zone.
        for (const entry of Object.values(this.entries)) entry.cursor = undefined
      }
      if (!quiet || !paths || !this.scanChanged(paths)) {
        this.scanAntigravity()
        await new Promise<void>(resolve => setImmediate(resolve))
        if (this.stopped) return
        this.scanCodex()
      }

      const now = Date.now()
      const cutoff=now-weekMs-86400000
      for(const entry of Object.values(this.entries)){
        if (entry.meter?.some(row => row[0] < cutoff)) {
          this.dirty = true
          entry.meter = entry.meter.filter(row => row[0] >= cutoff)
        }
      }
      // The source logs remain authoritative. Checkpoint at most once per
      // minute during live viewing instead of rewriting an entire ledger per tick.
      if (!quiet || now < this.lastWrite || now-this.lastWrite >= 60000) this.checkpoint(now)
      this.state = aggregateLedger(this.distinctEntries(), now)
    } catch (e) {
      this.state = {
        ...this.state,
        busy: false,
        error: e instanceof Error ? e.message : String(e)
      }
    }
    this.changed()
  }

  private scanAntigravity() {
    const agyRoot = join(this.homeDir, '.gemini', 'antigravity')
    if (!existsSync(agyRoot)) return

    // 1. Read conversation_summaries.db for parent/subagent hierarchy
    const summaryMap = new Map<string, { isSub: boolean; lastModifiedMs: number }>()
    const sumDb = openReadOnly(join(agyRoot, 'conversation_summaries.db'))
    if (sumDb) {
      try {
        const rows = sumDb.prepare(
          'SELECT conversation_id, parent_conversation_id, nesting_depth, last_modified_time FROM conversation_summaries'
        ).all()
        for (const r of rows) {
          const cid = String(r.conversation_id || '')
          if (!cid) continue
          const isSub = Boolean(r.parent_conversation_id) || Number(r.nesting_depth || 0) > 0
          summaryMap.set(cid, { isSub, lastModifiedMs: toMs(r.last_modified_time, 0) })
        }
      } catch {
        // ignore schema differences
      } finally {
        sumDb.close()
      }
    }

    // 2. Scan conversations/*.db and conversations_archive/*.db
    const dirs = [join(agyRoot, 'conversations'), join(agyRoot, 'conversations_archive')]
    for (const dir of dirs) {
      if (!existsSync(dir)) continue
      let files: string[]
      try {
        files = readdirSync(dir).filter(f => f.endsWith('.db'))
      } catch {
        continue
      }

      for (const file of files) {
        const fullPath = join(dir, file)
        const cid = basename(file, extname(file))
        const entryKey = `agy:${cid}`
        const stampKey = `agy-db:${fullPath}`
        const newStamp = this.stampMatches(stampKey, fullPath)
        if (!newStamp && !needsMeter(this.entries[entryKey])) continue

        const db = openReadOnly(fullPath)
        if (!db) continue
        try {
          let isAutomated = summaryMap.get(cid)?.isSub ?? false
          if (!isAutomated) {
            try {
              const pr = db.prepare('SELECT COUNT(*) as c FROM parent_references').get()
              if (Number(pr?.c || 0) > 0) isAutomated = true
            } catch {
              // optional table
            }
          }

          // Collect step timestamps keyed by requestId, plus ordered fallback timestamps
          const reqTsMap = new Map<string, { createdAtMs: number; durMs: number }>()
          const orderedStepTs: number[] = []
          try {
            const stepRows = db.prepare(
              'SELECT idx, step_type, metadata FROM steps WHERE metadata IS NOT NULL ORDER BY idx ASC'
            ).all()
            for (const sr of stepRows) {
              const raw = toUint8Array(sr.metadata)
              if (!raw) continue
              const parsed = parseAgyStepMetadata(raw)
              if (parsed.createdAtMs > 0) {
                const dur = parsed.completedAtMs > parsed.createdAtMs
                  ? parsed.completedAtMs - parsed.createdAtMs
                  : 0
                if (parsed.requestId) {
                  reqTsMap.set(parsed.requestId, { createdAtMs: parsed.createdAtMs, durMs: dur })
                }
                if (Number(sr.step_type) === 15) {
                  orderedStepTs.push(parsed.createdAtMs)
                }
              }
            }
          } catch {
            // fallback to mtime
          }

          const genRows = db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx ASC').all()
          const fileFallbackMs = newStamp?.mtimeMs || summaryMap.get(cid)?.lastModifiedMs || Date.now()

          let totalTokens = 0
          let cachedInput = 0
          let freshInput = 0
          let reasoningOutput = 0
          let visibleOutput = 0
          let turns = 0
          let longestTurnMs = 0
          let minTs = Number.MAX_SAFE_INTEGER
          let maxTs = 0
          const meter:Sample[]=[]
          const cutoff=Date.now()-weekMs-86400000
          const modelTotals = new Map<string, number>()
          const daily: Record<string, DailyBreakdown> = {}

          for (let i = 0; i < genRows.length; i++) {
            const raw = toUint8Array(genRows[i].data)
            if (!raw) continue
            const g = parseAgyGenMetadata(raw)
            if (!g) continue

            const rowTotal = g.freshInput + g.cachedInput + g.totalOutput
            if (rowTotal <= 0) continue

            const stepMatch = g.requestId ? reqTsMap.get(g.requestId) : undefined
            const ts = stepMatch?.createdAtMs
              || orderedStepTs[Math.min(i, orderedStepTs.length - 1)]
              || fileFallbackMs

            if (ts < minTs) minTs = ts
            if (ts > maxTs) maxTs = ts

            const turnDur = g.durationMs > 0 ? g.durationMs : (stepMatch?.durMs || 0)
            if (turnDur > longestTurnMs && turnDur < 86_400_000) longestTurnMs = turnDur

            totalTokens += rowTotal
            cachedInput += g.cachedInput
            freshInput += g.freshInput
            reasoningOutput += g.reasoningOutput
            visibleOutput += g.visibleOutput
            turns += 1

            const modelId = normalizeModelId(g.model)
            modelTotals.set(modelId, (modelTotals.get(modelId) || 0) + rowTotal)

            const dk = localDateKey(ts)
            const hr = localHour(ts)
            const b = daily[dk] ?? (daily[dk] = emptyDailyBreakdown())
            b.total += rowTotal
            b.cached += g.cachedInput
            b.freshInput += g.freshInput
            b.reasoning += g.reasoningOutput
            b.output += g.visibleOutput
            b.turns += 1
            b.models[modelId] = (b.models[modelId] || 0) + rowTotal
            b.hourly[hr] += rowTotal
            addParts(b.priced ??= {},modelId,g.freshInput,g.cachedInput,g.totalOutput)
            // File mtime is not a generation timestamp. Don't register a burst
            // when old conversations are copied or first indexed.
            const start=stepMatch?.createdAtMs || orderedStepTs[i]
            if(start && start>=cutoff){
              const end=start+(stepMatch?.durMs || g.durationMs || 0)
              meter.push([end<=Date.now()?end:start,modelId,rowTotal,g.freshInput,g.cachedInput,g.totalOutput])
            }
          }

          if (totalTokens > 0) {
            let primaryModel = 'gemini-4-neon'
            let topModelTok = -1
            for (const [m, t] of modelTotals.entries()) {
              if (t > topModelTok) { topModelTok = t; primaryModel = m }
            }

            this.dirty = true
            this.entries[entryKey] = {
              zone: this.zone,
              key: entryKey,
              id: cid,
              source: 'agy', meter,
              model: primaryModel,
              isAutomated,
              createdAt: minTs === Number.MAX_SAFE_INTEGER ? fileFallbackMs : minTs,
              updatedAt: maxTs || fileFallbackMs,
              totalTokens,
              cachedInput,
              freshInput,
              reasoningOutput,
              visibleOutput,
              unsplitTokens: 0,
              hasBreakdown: true,
              turns,
              longestTurnMs,
              daily
            }
          }
          if (newStamp) { this.dirty = true; this.stamps[stampKey] = newStamp }
        } catch {
          // keep previous entry if momentarily locked
        } finally {
          db.close()
        }
      }
    }
  }

  // A watcher hint is not a read capability. Reopen only a path already
  // observed in a regular scan and still inside a local usage root.
  private known = new Map<string, { file: string; key: string }>()
  private roots = new Map<string, string>()

  private validLog(file: string) {
    if (!isAbsolute(file) || extname(file).toLowerCase() !== '.jsonl') return false
    const base = join(this.homeDir, '.codex')
    for (const name of ['sessions', 'archived_sessions']) {
      const root = join(base, name)
      const part = relative(root, file)
      if (!part || part.startsWith('..') || isAbsolute(part)) continue
      try {
        let actual = this.roots.get(root)
        if (!actual) {
          actual = realpathSync.native(root)
          this.roots.set(root, actual)
        }
        // No junctions or links at/below the session subdirectory.
        const path = realpathSync.native(file)
        return normalizeFsPath(path) === normalizeFsPath(resolve(actual, part)) &&
          !path.startsWith('\\\\') && lstatSync(file).isFile()
      } catch { return false }
    }
    return false
  }

  private scanChanged(paths: string[]) {
    if (!paths.length || paths.length > 64) return false
    for (const path of paths) {
      const hit = this.known.get(normalizeFsPath(path))
      if (!hit || !this.validLog(hit.file)) return false
      const entry = this.entries[hit.key]
      if (!entry?.hasBreakdown || entry.unsplitTokens || !entry.cursor) return false
      const stampKey = 'codex-jsonl:' + hit.file
      const stamp = this.stampMatches(stampKey, hit.file)
      if (!stamp) continue
      if (stamp.size <= entry.cursor.size) return false
      try {
        const next = readRollout(hit.file, entry.model, stamp.mtimeMs, entry)
        if (next.totalTokens < entry.totalTokens) return false
        this.dirty = true
        this.entries[hit.key] = {
          zone: this.zone,
          ...entry, ...next, updatedAt: stamp.mtimeMs,
          turns: Math.max(entry.turns, next.turns), model: normalizeModelId(next.model)
        }
        this.stamps[stampKey] = stamp
      } catch { return false }
    }
    return true
  }

  private scanCodex() {
    const codexRoot = join(this.homeDir, '.codex')
    if (!existsSync(codexRoot)) return

    this.known.clear()
    this.roots.clear()
    // Only the SQLite-only fallback needs each turn. Return one row per
    // thread on the common path, preserving the original duration bounds.
    const turnStats = new Map<string, { count: number; longest: number }>()
    const histDb = openReadOnly(join(codexRoot, 'thread_history_1.sqlite'))
    if (histDb) {
      try {
        const ms = (key: string) => '(CASE WHEN ' + key + ' > 1e14 THEN ' + key +
          ' / 1000 WHEN ' + key + ' < 1e12 THEN ' + key + ' * 1000 ELSE ' + key + ' END)'
        const duration = 'COALESCE(NULLIF(duration_ms, 0), ' + ms('completed_at') + ' - ' + ms('started_at') + ', 0)'
        const rows = histDb.prepare('SELECT thread_id, COUNT(*) AS count, MAX(CASE WHEN ' + duration +
          ' > 0 AND ' + duration + ' < 86400000 THEN ' + duration +
          ' ELSE 0 END) AS longest FROM thread_turns GROUP BY thread_id').all()
        for (const row of rows) {
          turnStats.set(String(row.thread_id), { count: Number(row.count) || 0, longest: Number(row.longest) || 0 })
        }
      } catch { /* history is optional */ }
    }
    let fallbackTurns: Map<string, number[]> | undefined
    const timesFor = (thread: string) => {
      if (!fallbackTurns) {
        fallbackTurns = new Map()
        try {
          const all = histDb?.prepare('SELECT thread_id, started_at, completed_at FROM thread_turns').all() ?? []
          for (const row of all) {
            const id = String(row.thread_id)
            const at = toMs(row.started_at, 0) || toMs(row.completed_at, 0)
            if (!at) continue
            const times = fallbackTurns.get(id) ?? []
            times.push(at)
            fallbackTurns.set(id, times)
          }
        } catch { /* use thread timestamp */ }
      }
      return fallbackTurns.get(thread) ?? []
    }

    // Enumerate each directory once. Dirent supplies the file type on
    // Windows. Never trust a location from SQLite that is absent from this
    // allow-list (e.g. a symlink, removed volume or external file).
    const jsonlFiles = collectJsonlFiles(join(codexRoot, 'sessions'))
    const knownLogs = new Map(jsonlFiles.map(file => [normalizeFsPath(file), file]))
    const seenRollouts = new Set<string>()
    const seenThreadIds = new Set<string>()

    // 2. Read state_5.sqlite threads table
    const stateDb = openReadOnly(join(codexRoot, 'state_5.sqlite'))
    if (stateDb) {
      try {
        const rows = stateDb.prepare(
          'SELECT id, rollout_path, created_at, updated_at, source, model, tokens_used FROM threads'
        ).all()
        for (const r of rows) {
          const tid = String(r.id || '')
          if (!tid) continue
          seenThreadIds.add(tid.toLowerCase())
          const entryKey = `codex:${tid}`
          const tokensUsed = Math.max(0, Number(r.tokens_used) || 0)
          const createdAt = toMs(r.created_at, Date.now())
          const updatedAt = toMs(r.updated_at, createdAt)
          const rawModel = typeof r.model === 'string' && r.model.trim() ? r.model.trim() : 'codex'
          const modelId = normalizeModelId(rawModel)
          const sourceStr = typeof r.source === 'string' ? r.source : ''
          const isAutomated = modelId === 'codex-auto-review' || sourceStr.includes('subagent')

          const turnCount = turnStats.get(tid)?.count ?? 0
          const longestTurnMs = turnStats.get(tid)?.longest ?? 0

          const rawRolloutPath = typeof r.rollout_path === 'string' ? r.rollout_path : ''
          const rolloutPath = rawRolloutPath.replace(/^\\\\\?\\/, '')
          const hasRollout = Boolean(rolloutPath && (knownLogs.has(normalizeFsPath(rolloutPath)) ||
            (/[/\\]archived_sessions[/\\]/i.test(rolloutPath) && this.validLog(rolloutPath))))
          if (hasRollout) seenRollouts.add(normalizeFsPath(rolloutPath))

          if (hasRollout) {
            this.known.set(normalizeFsPath(rolloutPath), { file: rolloutPath, key: entryKey })
            const stampKey = `codex-jsonl:${rolloutPath}`
            const newStamp = this.stampMatches(stampKey, rolloutPath)
            const prev = this.entries[entryKey]
            if (!newStamp && !prev && !tokensUsed) continue
            if (!newStamp && prev && !needsMeter(prev) && prev.totalTokens >= tokensUsed &&
                (prev.workspaceProof !== undefined || updatedAt < Date.now() - 8 * 86400000)) {
              // Still refresh longestTurnMs if updated in thread_turns
              if (longestTurnMs > prev.longestTurnMs) { this.dirty = true; prev.longestTurnMs = longestTurnMs }
              continue
            }

            try {
              const parsed = readRollout(rolloutPath,modelId,updatedAt,prev)
              if (prev?.hasBreakdown && prev.totalTokens > parsed.totalTokens && prev.totalTokens >= tokensUsed) continue
              const effectiveTotal = Math.max(tokensUsed, parsed.totalTokens)
              if (effectiveTotal <= 0) {
                if (newStamp) { this.dirty = true; this.stamps[stampKey] = newStamp }
                continue
              }

              const daily = parsed.daily
              let unsplitTokens = 0
              if (tokensUsed > parsed.totalTokens) {
                unsplitTokens = tokensUsed - parsed.totalTokens
                const dk = localDateKey(updatedAt)
                const hr = localHour(updatedAt)
                const b = daily[dk] ?? (daily[dk] = emptyDailyBreakdown())
                b.total += unsplitTokens
                b.unsplit += unsplitTokens
                b.models[modelId] = (b.models[modelId] || 0) + unsplitTokens
                b.hourly[hr] += unsplitTokens
              }

              this.dirty = true
              this.entries[entryKey] = {
                zone: this.zone,
                key: entryKey,
                id: tid,
                source: 'codex',
                model: normalizeModelId(parsed.model || modelId),
                isAutomated,
                createdAt,
                updatedAt,
                totalTokens: effectiveTotal, meter:parsed.meter, cursor:parsed.cursor, workspaceProof:parsed.workspaceProof, rolloutId:parsed.rolloutId,
                cachedInput: parsed.cachedInput,
                freshInput: parsed.freshInput,
                reasoningOutput: parsed.reasoningOutput,
                visibleOutput: parsed.visibleOutput,
                unsplitTokens,
                hasBreakdown: parsed.totalTokens > 0,
                turns: Math.max(parsed.turns, turnCount, 1),
                longestTurnMs,
                daily
              }
              if (newStamp) { this.dirty = true; this.stamps[stampKey] = newStamp }
              continue
            } catch {
              // fall through to sqlite-only summary
            }
          }

          if (tokensUsed <= 0) continue

          // Preserve richer ledger breakdown if rollout was later cleaned up by Codex
          const existing = this.entries[entryKey]
          if (existing && existing.totalTokens >= tokensUsed && (existing.hasBreakdown ||
              (existing.updatedAt === updatedAt && existing.zone === this.zone && existing.turns === Math.max(turnCount,1) &&
               existing.isAutomated === isAutomated && existing.model === modelId))) {
            if (longestTurnMs > existing.longestTurnMs) { this.dirty = true; existing.longestTurnMs = longestTurnMs }
            continue
          }

          // Distribute tokens across actual turn timestamps if available, else updatedAt
          const daily: Record<string, DailyBreakdown> = {}
          const validTurns = timesFor(tid)
          if (validTurns.length > 0) {
            const perTurn = tokensUsed / validTurns.length
            let assigned = 0
            for (let i = 0; i < validTurns.length; i++) {
              const tsMs = validTurns[i]
              const slice = i === validTurns.length - 1
                ? Math.max(0, tokensUsed - assigned)
                : Math.min(tokensUsed - assigned, Math.round(perTurn))
              assigned += slice
              const dk = localDateKey(tsMs)
              const hr = localHour(tsMs)
              const b = daily[dk] ?? (daily[dk] = emptyDailyBreakdown())
              b.total += slice
              b.unsplit += slice
              b.turns += 1
              b.models[modelId] = (b.models[modelId] || 0) + slice
              b.hourly[hr] += slice
            }
          } else {
            const dk = localDateKey(updatedAt)
            const hr = localHour(updatedAt)
            const b = daily[dk] ?? (daily[dk] = emptyDailyBreakdown())
            b.total += tokensUsed
            b.unsplit += tokensUsed
            b.turns += Math.max(turnCount, 1)
            b.models[modelId] = (b.models[modelId] || 0) + tokensUsed
            b.hourly[hr] += tokensUsed
          }

          this.dirty = true
          this.entries[entryKey] = {
            zone: this.zone,
            key: entryKey,
            id: tid,
            source: 'codex',
            model: modelId,
            isAutomated,
            createdAt,
            updatedAt,
            totalTokens: tokensUsed,
            cachedInput: 0,
            freshInput: 0,
            reasoningOutput: 0,
            visibleOutput: 0,
            unsplitTokens: tokensUsed,
            hasBreakdown: false,
            turns: Math.max(turnCount, 1),
            longestTurnMs,
            daily
          }
        }
      } catch {
        // ignore sqlite errors
      } finally {
        stateDb.close()
      }
    }

    histDb?.close()

    // 3. Also pick up any recent sessions/**/*.jsonl not yet indexed in state_5.sqlite
    for (const fullPath of jsonlFiles) {
      if (seenRollouts.has(normalizeFsPath(fullPath))) continue
      const uuidMatch = UUID_SUFFIX_RE.exec(fullPath)
      if (uuidMatch && seenThreadIds.has(uuidMatch[1].toLowerCase())) continue
      const stampKey = `codex-jsonl:${fullPath}`
      const newStamp = this.stampMatches(stampKey, fullPath)
      const fileId = basename(fullPath, '.jsonl')
      const entryKey = `codex:file-${fileId}`
      this.known.set(normalizeFsPath(fullPath), { file: fullPath, key: entryKey })
      if (!newStamp && !needsMeter(this.entries[entryKey])) continue

      try {
        const fallbackTs = newStamp?.mtimeMs || Date.now()
        const parsed = readRollout(fullPath,'codex',fallbackTs,this.entries[entryKey])
        if (parsed.totalTokens > 0 && parsed.totalTokens >= (this.entries[entryKey]?.totalTokens ?? 0)) {
          this.dirty = true
          this.entries[entryKey] = {
            zone: this.zone,
            key: entryKey,
            id: `file-${fileId}`,
            source: 'codex',
            model: normalizeModelId(parsed.model),
            isAutomated: parsed.model.includes('auto-review'),
            createdAt: fallbackTs,
            updatedAt: fallbackTs,
            totalTokens: parsed.totalTokens,
            cachedInput: parsed.cachedInput,
            freshInput: parsed.freshInput,
            reasoningOutput: parsed.reasoningOutput,
            visibleOutput: parsed.visibleOutput,
            unsplitTokens: 0,
            hasBreakdown: true,
            turns: Math.max(parsed.turns, 1),
            longestTurnMs: 0,
            daily: parsed.daily, meter:parsed.meter, cursor:parsed.cursor, workspaceProof:parsed.workspaceProof, rolloutId:parsed.rolloutId
          }
        }
        if (newStamp) { this.dirty = true; this.stamps[stampKey] = newStamp }
      } catch {
        // skip unreadable file
      }
    }
  }

  stop() {
    this.stopped = true
    clearInterval(this.pulseTimer)
    clearTimeout(this.idle)
    this.watcher.stop()
    void this.worker?.terminate()
  }
}
