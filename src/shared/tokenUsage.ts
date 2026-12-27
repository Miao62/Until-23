import { addParts, collectInsights, weekMs, prices, priceId, type Parts, type Sample, type InsightData } from './tokenInsights'
import { formatCodexPlan } from './parsers'

export type TokenSource = 'agy' | 'codex'
export type TokenSourceFilter = 'all' | TokenSource
export type UsageRangePreset = '7d' | '30d' | 'year' | 'all'

export interface DailyBreakdown {
  priced?: Record<string,Parts>
  total: number
  cached: number
  freshInput: number
  reasoning: number
  output: number
  unsplit: number
  turns: number
  models: Record<string, number>
  hourly: number[]
}

export interface SessionLedgerEntry {
  // Only a consistently observed working directory and matching session
  // identity qualify for opt-in project attribution. "?" means ambiguous.
  workspaceProof?: string
  zone?: string
  rolloutId?: string
  meter?: Sample[]
  cursor?: {size:number;created:number;tail:string;counts:number[]}
  key: string // `${source}:${id}`
  id: string
  source: TokenSource
  model: string
  isAutomated: boolean
  createdAt: number
  updatedAt: number
  totalTokens: number
  cachedInput: number
  freshInput: number
  reasoningOutput: number
  visibleOutput: number
  unsplitTokens: number
  hasBreakdown: boolean
  turns: number
  longestTurnMs: number
  daily: Record<string, DailyBreakdown>
}

export interface LifetimeSummary {
  milestones: ReturnType<typeof personalMilestones>
  totalTokens: number
  agyTokens: number
  codexTokens: number
  peakDayTokens: number
  peakDayDate: string
  longestTurnMs: number
  longestTurnSource: TokenSource | null
  currentStreak: number
  longestStreak: number
  cacheHitRate: number | null // 0..100
  cacheCoveredSessions: number
  totalSessions: number
  activeDays: number
  totalTurns: number
}

export interface DailyUsageRecord {
  date: string // YYYY-MM-DD (local time)
  source: TokenSource
  total: number
  cached: number
  freshInput: number
  reasoning: number
  output: number
  unsplit: number
  mainTokens: number
  autoTokens: number
  turns: number
  sessionKeys: string[]
  coveredSessionKeys: string[]
  models: Record<string, number>
  hourly: number[] // length 24
}

export interface TokenUsageState {
  insights?: InsightData
  busy: boolean
  updatedAt: number
  error: string
  lifetime: Record<TokenSourceFilter, LifetimeSummary>
  days: DailyUsageRecord[]
}

export interface RangeStats {
  totalTokens: number
  agyTokens: number
  codexTokens: number
  activeDays: number
  sessions: number
  coveredSessions: number
  turns: number
  cached: number
  freshInput: number
  reasoning: number
  output: number
  unsplit: number
  cacheHitRate: number | null
  mainTokens: number
  autoTokens: number
  models: Array<{
    id: string
    label: string
    source: TokenSource
    tokens: number
    share: number
  }>
  otherModelsCount: number
  otherModelsTokens: number
  hourly: number[] // 24
}

export function emptyLifetime(): LifetimeSummary {
  return {
    milestones: personalMilestones([], ''),
    totalTokens: 0,
    agyTokens: 0,
    codexTokens: 0,
    peakDayTokens: 0,
    peakDayDate: '',
    longestTurnMs: 0,
    longestTurnSource: null,
    currentStreak: 0,
    longestStreak: 0,
    cacheHitRate: null,
    cacheCoveredSessions: 0,
    totalSessions: 0,
    activeDays: 0,
    totalTurns: 0
  }
}

export function emptyTokenUsageState(): TokenUsageState {
  return {
    busy: false,
    updatedAt: 0,
    error: '',
    lifetime: {
      all: emptyLifetime(),
      agy: emptyLifetime(),
      codex: emptyLifetime()
    },
    days: []
  }
}

export function localDateKey(ms: number): string {
  const d = new Date(ms)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function localHour(ms: number): number {
  const h = new Date(ms).getHours()
  return h >= 0 && h < 24 ? h : 0
}

export function parseDateKeyToLocalNoon(dateKey: string): Date {
  const [y, m, d] = dateKey.split('-').map(Number)
  return new Date(y, (m || 1) - 1, d || 1, 12, 0, 0, 0)
}

export function shiftDateKey(dateKey: string, deltaDays: number): string {
  const d = parseDateKeyToLocalNoon(dateKey)
  d.setDate(d.getDate() + deltaDays)
  return localDateKey(d.getTime())
}

// ---------- Minimal Protobuf Wire Decoder (for Antigravity SQLite blobs) ----------

export interface PbField {
  fn: number
  wt: number
  varint?: number
  bytes?: Uint8Array
}

function readVarint(buf: Uint8Array, start: number): { value: number; next: number } {
  let lo = 0
  let hi = 0
  let pos = start
  let shift = 0
  const len = buf.length
  while (pos < len) {
    const b = buf[pos++]
    const chunk = b & 0x7f
    if (shift < 28) {
      lo |= chunk << shift
    } else if (shift === 28) {
      lo |= (chunk & 0x0f) << 28
      hi |= chunk >>> 4
    } else {
      hi |= chunk << (shift - 32)
    }
    if ((b & 0x80) === 0) {
      const unsignedLo = lo >>> 0
      const unsignedHi = hi >>> 0
      return { value: unsignedHi * 4294967296 + unsignedLo, next: pos }
    }
    shift += 7
    if (shift > 63) break
  }
  return { value: 0, next: len }
}

export function decodeProtobuf(buf: Uint8Array): PbField[] {
  const fields: PbField[] = []
  let pos = 0
  const len = buf.length
  while (pos < len) {
    const tag = readVarint(buf, pos)
    pos = tag.next
    const fn = Math.floor(tag.value / 8)
    const wt = tag.value & 7
    if (fn <= 0 || fn > 536870911) break
    if (wt === 0) {
      const v = readVarint(buf, pos)
      pos = v.next
      fields.push({ fn, wt, varint: v.value })
    } else if (wt === 1) {
      if (pos + 8 > len) break
      fields.push({ fn, wt, bytes: buf.subarray(pos, pos + 8) })
      pos += 8
    } else if (wt === 2) {
      const ln = readVarint(buf, pos)
      pos = ln.next
      if (ln.value < 0 || pos + ln.value > len) break
      fields.push({ fn, wt, bytes: buf.subarray(pos, pos + ln.value) })
      pos += ln.value
    } else if (wt === 5) {
      if (pos + 4 > len) break
      fields.push({ fn, wt, bytes: buf.subarray(pos, pos + 4) })
      pos += 4
    } else {
      break
    }
  }
  return fields
}

const utf8Decoder = new TextDecoder('utf-8', { fatal: false })

function decodeDurationOrTimestampMs(buf: Uint8Array | undefined): number {
  if (!buf || !buf.length) return 0
  let sec = 0
  let nanos = 0
  for (const f of decodeProtobuf(buf)) {
    if (f.wt === 0 && f.varint !== undefined) {
      if (f.fn === 1) sec = f.varint
      else if (f.fn === 2) nanos = f.varint
    }
  }
  if (sec <= 0 && nanos <= 0) return 0
  return sec * 1000 + Math.floor(nanos / 1_000_000)
}

export interface ParsedAgyGen {
  requestId: string
  model: string
  freshInput: number
  cachedInput: number
  totalOutput: number
  reasoningOutput: number
  visibleOutput: number
  durationMs: number
}

export function parseAgyGenMetadata(buf: Uint8Array): ParsedAgyGen | null {
  let requestId = ''
  let model = ''
  let freshInput = 0
  let cachedInput = 0
  let totalOutput = 0
  let reasoningOutput = 0
  let visibleOutput = 0
  let durationMs = 0
  let ttftMs = 0
  let hasUsage = false

  for (const top of decodeProtobuf(buf)) {
    if (top.fn === 4 && top.wt === 2 && top.bytes) {
      requestId = utf8Decoder.decode(top.bytes).trim()
    } else if (top.fn === 1 && top.wt === 2 && top.bytes) {
      for (const f1 of decodeProtobuf(top.bytes)) {
        if (f1.fn === 19 && f1.wt === 2 && f1.bytes) {
          model = utf8Decoder.decode(f1.bytes).trim()
        } else if (f1.fn === 4 && f1.wt === 2 && f1.bytes) {
          for (const f4 of decodeProtobuf(f1.bytes)) {
            if (f4.wt !== 0 || f4.varint === undefined) continue
            if (f4.fn === 2) { freshInput = f4.varint; hasUsage = true }
            else if (f4.fn === 5) { cachedInput = f4.varint; hasUsage = true }
            else if (f4.fn === 3) { totalOutput = f4.varint; hasUsage = true }
            else if (f4.fn === 9) { reasoningOutput = f4.varint }
            else if (f4.fn === 10) { visibleOutput = f4.varint }
          }
        } else if (f1.fn === 11 && f1.wt === 2 && f1.bytes) {
          ttftMs = decodeDurationOrTimestampMs(f1.bytes)
        } else if (f1.fn === 12 && f1.wt === 2 && f1.bytes) {
          durationMs = decodeDurationOrTimestampMs(f1.bytes)
        }
      }
    }
  }

  if (!hasUsage) return null

  // Reconcile reasoning vs visible output cleanly
  if (visibleOutput === 0 && totalOutput > 0) {
    visibleOutput = Math.max(0, totalOutput - reasoningOutput)
  } else if (totalOutput === 0 && (reasoningOutput > 0 || visibleOutput > 0)) {
    totalOutput = reasoningOutput + visibleOutput
  }

  const finalDur = durationMs > 0 && durationMs < 86_400_000
    ? durationMs
    : (ttftMs > 0 && ttftMs < 86_400_000 ? ttftMs : 0)

  return {
    requestId,
    model: model || 'gemini-unknown',
    freshInput,
    cachedInput,
    totalOutput,
    reasoningOutput,
    visibleOutput,
    durationMs: finalDur
  }
}

export interface ParsedAgyStepMeta {
  requestId: string
  createdAtMs: number
  completedAtMs: number
}

export function parseAgyStepMetadata(buf: Uint8Array): ParsedAgyStepMeta {
  let requestId = ''
  let createdAtMs = 0
  let completedAtMs = 0
  for (const f of decodeProtobuf(buf)) {
    if (f.wt !== 2 || !f.bytes) continue
    if (f.fn === 1) {
      const ms = decodeDurationOrTimestampMs(f.bytes)
      if (ms > 1_577_836_800_000) createdAtMs = ms
    } else if (f.fn === 6) {
      const ms = decodeDurationOrTimestampMs(f.bytes)
      if (ms > 1_577_836_800_000) completedAtMs = ms
    } else if (f.fn === 12 && f.bytes.length >= 16 && f.bytes.length <= 64) {
      requestId = utf8Decoder.decode(f.bytes).trim()
    }
  }
  return { requestId, createdAtMs, completedAtMs }
}

// ---------- Codex Rollout JSONL Delta Parser ----------

type WindowStamp={window_minutes?:number;resets_at?:number;used_percent?:number}

export interface ParsedCodexRollout {
  uncertainTime?: boolean
  meter: Sample[]
  counts: number[]
  model: string
  totalTokens: number
  cachedInput: number
  freshInput: number
  reasoningOutput: number
  visibleOutput: number
  turns: number
  daily: Record<string, DailyBreakdown>
}

export function emptyDailyBreakdown(): DailyBreakdown {
  return {
    total: 0,
    cached: 0,
    freshInput: 0,
    reasoning: 0,
    output: 0,
    unsplit: 0,
    turns: 0,
    models: {},
    hourly: new Array(24).fill(0)
  }
}

export function parseCodexRolloutJsonl(content: string, fallbackModel = 'codex', fallbackTs = Date.now(), seed?:SessionLedgerEntry): ParsedCodexRollout {
  let uncertainTime = false
  let currentModel = seed?.model ?? fallbackModel
  let [prevInput=0,prevCached=0,prevOutput=0,prevReasoning=0,prevTotal=0] = seed?.cursor?.counts ?? []
  let totalTokens = seed?.totalTokens ?? 0
  let cachedInput = seed?.cachedInput ?? 0
  let freshInput = seed?.freshInput ?? 0
  let reasoningOutput = seed?.reasoningOutput ?? 0
  let visibleOutput = seed?.visibleOutput ?? 0
  let turns = seed?.turns ?? 0
  const daily: Record<string, DailyBreakdown> = seed ? structuredClone(seed.daily) : {}
  const cutoff=Date.now()-weekMs-86400000
  const meter:Sample[]=seed?.meter?.filter(row=>row[0]>=cutoff) ?? []

  const lines = content.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line) continue
    const hasToken = line.includes('"token_count"')
    const hasCtx = line.includes('"turn_context"')
    if (!hasToken && !hasCtx) continue

    let obj: Record<string, unknown>
    try {
      obj = JSON.parse(line) as Record<string, unknown>
    } catch {
      continue
    }

    const payload = obj.payload as Record<string, unknown> | undefined
    if (!payload) continue

    if (obj.type === 'turn_context' && typeof payload.model === 'string' && payload.model.trim()) {
      currentModel = payload.model.trim()
      continue
    }

    if (obj.type !== 'event_msg' || payload.type !== 'token_count') continue
    const info = payload.info as Record<string, unknown> | undefined
    const usage = info?.total_token_usage as Record<string, unknown> | undefined
    if (!usage) continue

    const curTotal = Number(usage.total_tokens) || 0
    const curInput = Number(usage.input_tokens) || 0
    const curCached = Number(usage.cached_input_tokens) || 0
    const curOutput = Number(usage.output_tokens) || 0
    const curReasoning = Number(usage.reasoning_output_tokens) || 0
    if (!(curTotal > 0) || [curTotal, curInput, curCached, curOutput, curReasoning]
      .some(n => !Number.isSafeInteger(n) || n < 0)) continue

    // Skip duplicate identical token_count broadcasts
    if (curTotal === prevTotal && curInput === prevInput && curOutput === prevOutput) continue

    // Compute delta (handle rare counter reset gracefully)
    const reset = curTotal < prevTotal
    const dTotal = reset ? curTotal : Math.max(0, curTotal - prevTotal)
    const dInput = reset ? curInput : Math.max(0, curInput - prevInput)
    const dCached = reset ? curCached : Math.max(0, curCached - prevCached)
    const dOutput = reset ? curOutput : Math.max(0, curOutput - prevOutput)
    const dReasoning = reset ? curReasoning : Math.max(0, curReasoning - prevReasoning)

    prevTotal = curTotal
    prevInput = curInput
    prevCached = curCached
    prevOutput = curOutput
    prevReasoning = curReasoning

    if (dTotal <= 0) continue

    const dCachedClamped = Math.min(dCached, dInput)
    const dFresh = Math.max(0, dInput - dCachedClamped)
    const dReasonClamped = Math.min(dReasoning, dOutput)
    const dVisible = Math.max(0, dOutput - dReasonClamped)
    // Ensure sum aligns with dTotal
    const accounted = dCachedClamped + dFresh + dReasonClamped + dVisible
    const extraFresh = dTotal > accounted ? dTotal - accounted : 0
    const finalFresh = dFresh + extraFresh

    totalTokens += dTotal
    cachedInput += dCachedClamped
    freshInput += finalFresh
    reasoningOutput += dReasonClamped
    visibleOutput += dVisible
    turns += 1

    const ts = typeof obj.timestamp === 'string' ? Date.parse(obj.timestamp) : NaN
    if (!Number.isFinite(ts) || ts > Date.now() + 300_000) uncertainTime = true
    const ms = Number.isFinite(ts) ? ts : fallbackTs
    const dk = localDateKey(ms)
    const hr = localHour(ms)
    const bucket = daily[dk] ?? (daily[dk] = emptyDailyBreakdown())
    bucket.total += dTotal
    bucket.cached += dCachedClamped
    bucket.freshInput += finalFresh
    bucket.reasoning += dReasonClamped
    bucket.output += dVisible
    bucket.turns += 1
    bucket.models[currentModel] = (bucket.models[currentModel] || 0) + dTotal
    bucket.hourly[hr] += dTotal
    // Never apply the long tariff to merged deltas or daily aggregates.
    const last=info?.last_token_usage as Record<string, unknown> | undefined
    const longId=priceId(currentModel)+':long'
    const tariff=dInput>272000 && last?.input_tokens===dInput && last?.output_tokens===dOutput &&
      Object.hasOwn(prices,longId) ? longId : currentModel
    addParts(bucket.priced ??= {},tariff,dFresh,dCachedClamped,dOutput)
    if(Number.isFinite(ts) && ms>=cutoff){
      const rl = payload.rate_limits as {limit_id?:string;plan_type?:string;primary?:WindowStamp;secondary?:WindowStamp}|undefined
      const week = rl && (!rl.limit_id || rl.limit_id==='codex') ?
        [rl.primary,rl.secondary].find(w=>w?.window_minutes===10080) : undefined
      const reset=Number(week?.resets_at)*1000
      const pct=week?.used_percent
      meter.push([ms,tariff,dTotal,dFresh,dCachedClamped,dOutput,Number.isFinite(reset)?reset:0,
        typeof pct==='number' && pct>=0 && pct<=100 ? pct : null,formatCodexPlan(rl?.plan_type)??''])
    }
  }

  return {
    ...(uncertainTime ? { uncertainTime: true } : {}),
    meter, counts:[prevInput,prevCached,prevOutput,prevReasoning,prevTotal],
    model: currentModel,
    totalTokens,
    cachedInput,
    freshInput,
    reasoningOutput,
    visibleOutput,
    turns,
    daily
  }
}

// ---------- Ledger Aggregation & Streak Math ----------

export function computeStreaks(sortedUniqueDates: string[], todayKey: string): { current: number; longest: number } {
  if (!sortedUniqueDates.length) return { current: 0, longest: 0 }
  let longest = 1
  let run = 1
  for (let i = 1; i < sortedUniqueDates.length; i++) {
    const expectedNext = shiftDateKey(sortedUniqueDates[i - 1], 1)
    if (sortedUniqueDates[i] === expectedNext) {
      run += 1
      if (run > longest) longest = run
    } else {
      run = 1
    }
  }

  // Current streak counts backwards from today (or yesterday if nothing recorded yet today)
  const set = new Set(sortedUniqueDates)
  let anchor = todayKey
  if (!set.has(anchor)) {
    const yesterday = shiftDateKey(todayKey, -1)
    if (!set.has(yesterday)) return { current: 0, longest }
    anchor = yesterday
  }
  let current = 0
  while (set.has(anchor)) {
    current += 1
    anchor = shiftDateKey(anchor, -1)
  }
  return { current, longest }
}

// Compute personal records in the worker without passing any new session identifiers.
export function personalMilestones(entries:SessionLedgerEntry[], today:string) {
  const dates=new Set<string>()
  let tokens=0, resumed=0
  for(const e of entries){
    if(e.isAutomated)continue
    let days=0
    for(const [date,b] of Object.entries(e.daily)){
      if(date>today || !(b.total>0))continue
      dates.add(date)
      tokens+=b.total
      days++
    }
    if(days>=2)resumed++
  }
  const weeks=new Map<string,number>()
  for(const date of dates){
    const monday=shiftDateKey(date,-((parseDateKeyToLocalNoon(date).getDay()+6)%7))
    weeks.set(monday,(weeks.get(monday)??0)+1)
  }
  const streak=computeStreaks([...dates].sort(),today)
  return {tokens,resumed,activeWeeks:[...weeks.values()].filter(n=>n>=3).length,
    current:streak.current,longest:streak.longest,days:dates.size}
}

export function aggregateLedger(entries: SessionLedgerEntry[], now = Date.now()): TokenUsageState {
  const todayKey = localDateKey(now)
  const daySourceMap = new Map<string, DailyUsageRecord>()

  // Build DailyUsageRecord per (date, source)
  for (const entry of entries) {
    if (entry.totalTokens <= 0) continue
    for (const [date, b] of Object.entries(entry.daily)) {
      if (b.total <= 0) continue
      const mapKey = `${date}|${entry.source}`
      let rec = daySourceMap.get(mapKey)
      if (!rec) {
        rec = {
          date,
          source: entry.source,
          total: 0,
          cached: 0,
          freshInput: 0,
          reasoning: 0,
          output: 0,
          unsplit: 0,
          mainTokens: 0,
          autoTokens: 0,
          turns: 0,
          sessionKeys: [],
          coveredSessionKeys: [],
          models: {},
          hourly: new Array(24).fill(0)
        }
        daySourceMap.set(mapKey, rec)
      }
      rec.total += b.total
      rec.cached += b.cached
      rec.freshInput += b.freshInput
      rec.reasoning += b.reasoning
      rec.output += b.output
      rec.unsplit += b.unsplit
      if (entry.isAutomated) rec.autoTokens += b.total
      else rec.mainTokens += b.total
      rec.turns += b.turns
      // Duplicate rollout identities have already been collapsed at the
      // ledger boundary; each entry has at most one bucket per date.
      rec.sessionKeys.push(entry.key)
      if (entry.hasBreakdown) {
        rec.coveredSessionKeys.push(entry.key)
      }
      for (const [m, t] of Object.entries(b.models)) {
        rec.models[m] = (rec.models[m] || 0) + t
      }
      for (let h = 0; h < 24; h++) {
        rec.hourly[h] += b.hourly[h] || 0
      }
    }
  }

  const days = [...daySourceMap.values()].sort((a, b) => a.date.localeCompare(b.date) || a.source.localeCompare(b.source))

  const buildLifetime = (filter: TokenSourceFilter): LifetimeSummary => {
    const filteredEntries = entries.filter(e => e.totalTokens > 0 && (filter === 'all' || e.source === filter))
    const filteredDays = days.filter(d => filter === 'all' || d.source === filter)

    let totalTokens = 0
    let agyTokens = 0
    let codexTokens = 0
    let longestTurnMs = 0
    let longestTurnSource: TokenSource | null = null
    let cachedSum = 0
    let inputSum = 0
    let cacheCoveredSessions = 0
    let totalTurns = 0

    for (const e of filteredEntries) {
      totalTokens += e.totalTokens
      if (e.source === 'agy') agyTokens += e.totalTokens
      else codexTokens += e.totalTokens
      totalTurns += e.turns
      if (e.longestTurnMs > longestTurnMs) {
        longestTurnMs = e.longestTurnMs
        longestTurnSource = e.source
      }
      if (e.hasBreakdown) {
        cacheCoveredSessions += 1
        cachedSum += e.cachedInput
        inputSum += e.cachedInput + e.freshInput
      }
    }

    // Union daily totals across sources for accurate peak day & streak
    const dailyTotals = new Map<string, number>()
    for (const d of filteredDays) {
      dailyTotals.set(d.date, (dailyTotals.get(d.date) || 0) + d.total)
    }

    let peakDayTokens = 0
    let peakDayDate = ''
    for (const [date, tot] of dailyTotals.entries()) {
      if (tot > peakDayTokens) {
        peakDayTokens = tot
        peakDayDate = date
      }
    }

    const uniqueActiveDates = [...dailyTotals.entries()]
      .filter(([, tot]) => tot > 0)
      .map(([date]) => date)
      .sort()
    const streaks = computeStreaks(uniqueActiveDates, todayKey)

    return {
      milestones: personalMilestones(filteredEntries,todayKey),
      totalTokens,
      agyTokens,
      codexTokens,
      peakDayTokens,
      peakDayDate,
      longestTurnMs,
      longestTurnSource,
      currentStreak: streaks.current,
      longestStreak: streaks.longest,
      cacheHitRate: inputSum > 0 ? (cachedSum / inputSum) * 100 : null,
      cacheCoveredSessions,
      totalSessions: filteredEntries.length,
      activeDays: uniqueActiveDates.length,
      totalTurns
    }
  }

  return {
    busy: false,
    updatedAt: now,
    insights: collectInsights(entries,now),
    error: '',
    lifetime: {
      all: buildLifetime('all'),
      agy: buildLifetime('agy'),
      codex: buildLifetime('codex')
    },
    days
  }
}

// ---------- Renderer Pure Aggregation & Visualization Helpers ----------

export function computeRangeStats(
  days: DailyUsageRecord[],
  source: TokenSourceFilter,
  startDate: string | null,
  endDate: string | null
): RangeStats {
  let totalTokens = 0
  let agyTokens = 0
  let codexTokens = 0
  let turns = 0
  let cached = 0
  let freshInput = 0
  let reasoning = 0
  let output = 0
  let unsplit = 0
  let mainTokens = 0
  let autoTokens = 0

  const activeDateSet = new Set<string>()
  const sessionSet = new Set<string>()
  const coveredSet = new Set<string>()
  const modelMap = new Map<string, { id: string; source: TokenSource; tokens: number }>()
  const hourly = new Array(24).fill(0)

  for (const d of days) {
    if (source !== 'all' && d.source !== source) continue
    if (startDate && d.date < startDate) continue
    if (endDate && d.date > endDate) continue
    if (d.total <= 0) continue

    activeDateSet.add(d.date)
    totalTokens += d.total
    if (d.source === 'agy') agyTokens += d.total
    else codexTokens += d.total
    turns += d.turns
    cached += d.cached
    freshInput += d.freshInput
    reasoning += d.reasoning
    output += d.output
    unsplit += d.unsplit
    mainTokens += d.mainTokens
    autoTokens += d.autoTokens

    for (const sk of d.sessionKeys) sessionSet.add(sk)
    for (const ck of d.coveredSessionKeys) coveredSet.add(ck)

    for (const [m, t] of Object.entries(d.models)) {
      if (t <= 0) continue
      const key = `${d.source}:${normalizeModelId(m)}`
      const prev = modelMap.get(key)
      if (prev) prev.tokens += t
      else modelMap.set(key, { id: normalizeModelId(m), source: d.source, tokens: t })
    }

    for (let h = 0; h < 24; h++) {
      hourly[h] += d.hourly[h] || 0
    }
  }

  const sortedModels = [...modelMap.values()].sort((a, b) => b.tokens - a.tokens)
  const top6 = sortedModels.slice(0, 6).map(m => ({
    id: m.id,
    label: formatModelLabel(m.id),
    source: m.source,
    tokens: m.tokens,
    share: totalTokens > 0 ? (m.tokens / totalTokens) * 100 : 0
  }))
  const rest = sortedModels.slice(6)
  const otherModelsTokens = rest.reduce((acc, m) => acc + m.tokens, 0)
  const denom = cached + freshInput

  return {
    totalTokens,
    agyTokens,
    codexTokens,
    activeDays: activeDateSet.size,
    sessions: sessionSet.size,
    coveredSessions: coveredSet.size,
    turns,
    cached,
    freshInput,
    reasoning,
    output,
    unsplit,
    cacheHitRate: denom > 0 ? (cached / denom) * 100 : null,
    mainTokens,
    autoTokens,
    models: top6,
    otherModelsCount: rest.length,
    otherModelsTokens,
    hourly
  }
}

export function computeQuantileThresholds(values: number[]): [number, number, number] {
  const positive = values.filter(v => v > 0).sort((a, b) => a - b)
  if (!positive.length) return [1, 2, 3]
  const pick = (q: number) => {
    const idx = Math.min(positive.length - 1, Math.max(0, Math.floor((positive.length - 1) * q)))
    return positive[idx]
  }
  return [pick(0.25), pick(0.55), pick(0.82)]
}

export function quantileLevel(value: number, thresholds: [number, number, number]): 0 | 1 | 2 | 3 | 4 {
  if (value <= 0) return 0
  if (value <= thresholds[0]) return 1
  if (value <= thresholds[1]) return 2
  if (value <= thresholds[2]) return 3
  return 4
}

// ---------- Display Formatters ----------

export function normalizeModelId(raw: string): string {
  const s = (raw || '').trim()
  if (!s) return 'unknown'
  return s.toLowerCase()
}

export function formatModelLabel(raw: string): string {
  const s = normalizeModelId(raw)
  const exact: Record<string, string> = {
    'gemini-4-neon': 'Gemini 4 Neon',
    'gemini-4-neon-high': 'Gemini 4 Neon (High)',
    'gemini-4-hydrogen-tiered-high': 'Gemini 4 Hydrogen (High)',
    'gemini-4-hydrogen': 'Gemini 4 Hydrogen',
    'gemini-4-carbon': 'Gemini 4 Carbon',
    'claude-opus-5-5-high': 'Claude Opus 5.5 (High)',
    'claude-opus-5-5-medium': 'Claude Opus 5.5 (Med)',
    'claude-opus-5-5': 'Claude Opus 5.5',
    'gpt-6.3-astra': 'GPT-6.3 Astra',
    'gpt-6.2-astra': 'GPT-6.2 Astra',
    'gpt-6-astra': 'GPT-6 Astra',
    'gpt-6.2-sol': 'GPT-6.2 Sol',
    'gpt-6.1-sol': 'GPT-6.1 Sol',
    'gpt-5.6-sol': 'GPT-5.6 Sol',
    'gpt-5.6-terra': 'GPT-5.6 Terra',
    'codex-auto-review': 'Codex Auto-Review',
    'gpt-oss-120b-medium': 'GPT-OSS 120B'
  }
  if (exact[s]) return exact[s]
  return s
    .replace(/^gpt-/i, 'GPT-')
    .replace(/^gemini-/i, 'Gemini ')
    .replace(/^claude-/i, 'Claude ')
    .replace(/-/g, ' ')
    .replace(/\b\w/g, ch => ch.toUpperCase())
}

export function formatTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '—'
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 100_000 ? 0 : 1)}K`
  return String(Math.round(n))
}

export function formatTokensInM(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '—'
  const millions = n / 1_000_000
  if (millions < 0.01) return '<0.01M'
  return `${millions.toFixed(millions < 1 ? 2 : 1)}M`
}

export function formatDurationCompact(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—'
  const totalSec = Math.round(ms / 1000)
  if (totalSec < 60) return `${totalSec} 秒`
  const mins = Math.floor(totalSec / 60)
  const secs = totalSec % 60
  if (mins < 60) return secs > 0 ? `${mins}分 ${secs}秒` : `${mins}分`
  const hrs = Math.floor(mins / 60)
  const remMins = mins % 60
  return remMins > 0 ? `${hrs}小时 ${remMins}分` : `${hrs}小时`
}

// Calibrated to Antigravity's benchmark (~60,710 tokens per Aesop's Fables)
export function formatBookEquivalence(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '尚无本地记录'
  const books = Math.max(1, Math.round(tokens / 60_710))
  return `≈ ${books.toLocaleString('en-US')} 本《伊索寓言》`
}
