import { defaultLocation } from './astroLocation'
import { sinaTickTime } from './minuteBars'
import { appendLiveSparkPoint } from './marketHours'
import { GEMINI_LOGO_SVG, CLAUDE_LOGO_SVG, CHATGPT_LOGO_SVG } from './brands'
import type { MacroState } from './macro'
import type { FedMacroState } from './fed'
import type { TokenUsageState } from './tokenUsage'
import type { CodexAccountsState } from './codexAccounts'

export const tabs = {
  today: '今日',
  market: '市场',
  system: '性能',
  quota: '额度',
  search: '快搜',
  clip: '剪贴',
  transfer: '互传',
  room: '圆桌',
  sky: '天象',
  drive: '云盘'
} as const
export type Tab = keyof typeof tabs
export const tabEnabled = (tab: Tab, aiEnabled: boolean) => aiEnabled || (tab !== 'quota' && tab !== 'room')
export const tabShortcut: Record<Tab, number> = { today: 1, market: 2, system: 3, quota: 4, search: 5, clip: 6, room: 7, drive: 8, sky: 9, transfer: 0 }
export type Mode = 'focus' | 'studio' | 'mini'

export const members = [
  { alias: 'Neon', name: 'Gemini 4 Neon', brand: 'Gemini', provider: 'agy', color: '#8b6bd6', svg: GEMINI_LOGO_SVG },
  { alias: 'Opus', name: 'Claude Opus 5.5', brand: 'Claude', provider: 'agy', color: '#c4784b', svg: CLAUDE_LOGO_SVG },
  { alias: 'Astra', name: 'ChatGPT 6.2 Astra', brand: 'ChatGPT', provider: 'codex', color: '#38a169', svg: CHATGPT_LOGO_SVG }
] as const
export type Member = typeof members[number]
export type Alias = Member['alias']

export const MARKET_ASSETS = [
  { id: 'spx', symbol: 'ES=F', sina: 'hf_ES', name: 'SPX 期货', sub: '标普 500 E-mini', group: 'futures', tag: 'US FUT', decimals: 2, currency: 'USD' },
  { id: 'ndx', symbol: 'NQ=F', sina: 'hf_NQ', name: 'NDX 期货', sub: '纳指 100 E-mini', group: 'futures', tag: 'US FUT', decimals: 2, currency: 'USD' },
  { id: 'gold', symbol: 'GC=F', sina: 'hf_GC', name: '黄金', sub: 'COMEX 黄金期货', group: 'commodity', tag: 'GOLD', decimals: 2, currency: 'USD' },
  { id: 'silver', symbol: 'SI=F', sina: 'hf_SI', name: '白银', sub: 'COMEX 白银期货', group: 'commodity', tag: 'SILVER', decimals: 3, currency: 'USD' },
  { id: 'btc', symbol: 'BTC-USD', sina: '', name: 'BTC', sub: '比特币 / USD', group: 'crypto', tag: 'CRYPTO', decimals: 2, currency: 'USD' },
  { id: 'sse', symbol: '000001.SS', sina: 'sh000001', name: '上证指数', sub: '上海证券综合', group: 'asia', tag: 'A股', decimals: 2, currency: 'CNY' },
  { id: 'chinext', symbol: '399006.SZ', sina: 'sz399006', name: '创业板指数', sub: '深证创业板', group: 'asia', tag: 'A股', decimals: 2, currency: 'CNY' },
  { id: 'hsi', symbol: '^HSI', sina: 'rt_hkHSI', name: '恒生指数', sub: '香港恒生基准', group: 'asia', tag: '港股', decimals: 2, currency: 'HKD' }
] as const
export type MarketAssetDef = typeof MARKET_ASSETS[number]
export type MarketAssetId = MarketAssetDef['id']

export interface MarketQuote {
  id: MarketAssetId
  symbol: string
  name: string
  sub: string
  group: MarketAssetDef['group']
  tag: string
  decimals: number
  price?: number
  prevClose?: number
  open?: number
  high?: number
  low?: number
  change?: number
  changePct?: number
  currency?: string
  marketState?: string
  source?: 'yahoo' | 'sina' | 'kraken' | 'binance'
  live?: boolean
  streaming?: boolean
  tickAt?: number
  points: number[]
  times: number[]
  at?: number
  error?: string
}

export interface MarketAlert {
  id: string
  assetId: MarketAssetId
  direction: 'above' | 'below'
  target: number
  active: boolean
  triggeredAt?: number
}

export interface MarketState {
  quotes: MarketQuote[]
  minutes?: import('./minuteBars').MinuteView
  daily?: Partial<Record<MarketAssetId, import('./dailyBars').DailyBar[]>>
  alerts: MarketAlert[]
  busy: boolean
  updatedAt: number
  next: number
  sourceLabel?: string
  liveIds?: MarketAssetId[]
}

export type PortfolioMarket = 'US' | 'HK' | 'CN' | 'CRYPTO'
export type PortfolioCurrency = 'USD' | 'HKD' | 'CNY'

export interface Holding {
  id: string
  symbol: string
  name: string
  market: PortfolioMarket
  currency: PortfolioCurrency
  shares: number
  cost: number
  note?: string
  at: number
}

export interface HoldingQuote {
  symbol: string
  name?: string
  price?: number
  prevClose?: number
  change?: number
  changePct?: number
  source?: 'yahoo' | 'sina' | 'kraken'
  at?: number
  tickAt?: number
  error?: string
  daily?: import('./dailyBars').DailyBar[]
  // Daily closing history (up to 1 year) for the simulated NAV and its benchmark.
  closes?: number[]
  times?: number[]
}

export interface PortfolioBenchmark {
  symbol: string
  name: string
  closes: number[]
  times: number[]
}

export interface PortfolioState {
  holdings: Holding[]
  quotes: Record<string, HoldingQuote>
  benchmark?: PortfolioBenchmark
  fundName: string
  cashUsd: number
  baseCurrency: PortfolioCurrency
  hideMoney: boolean
  fx: { usdCny: number; hkdCny: number; usdHkd: number }
  fxAsOf?: number
  storageWarning?: string
  busy: boolean
  updatedAt: number
  lastImportNote?: string
}

export type ClipKind = 'text' | 'code' | 'link' | 'color' | 'image'

export interface ClipItem {
  id: string
  kind: ClipKind
  text: string
  imageDataUrl?: string
  pinned: boolean
  at: number
  chars: number
}

export interface ClipState {
  items: ClipItem[]
  note: string
  noteAt: number
}

export interface FilePreview {
  path: string
  name: string
  kind: 'image' | 'text' | 'folder' | 'binary'
  size: number
  modified: number
  text?: string
  imageDataUrl?: string
  truncated?: boolean
  children?: { name: string; isFolder: boolean }[]
  error?: string
}

export interface PortInfo {
  started?: string
  port: number
  address: string
  pid: number
  process: string
  protected: boolean
}

export type AgentAction =
  | { type: 'addGoal'; text: string }
  | { type: 'toggleGoal'; index: number }
  | { type: 'finishDay' }
  | { type: 'startFocus'; minutes: number; label?: string }
  | { type: 'stopFocus' }
  | { type: 'sound'; preset: '雨夜书房' | '海岸独处' | '深夜心流' | 'off' }
  | { type: 'switchTab'; tab: Tab }
  | { type: 'mini'; enabled: boolean }
  | { type: 'search'; query: string }
  | { type: 'marketRefresh' }
  | { type: 'marketAlert'; assetId: MarketAssetId; direction: 'above' | 'below'; target: number }
  | { type: 'wrapup' }
  | { type: 'clipNote'; text: string; append?: boolean }
  | { type: 'quotaRefresh' }
  | { type: 'killPort'; port: number }
  | { type: 'copy'; text: string }
  | { type: 'askRoom'; text: string }
  | { type: 'addHolding'; symbol: string; shares: number; cost: number; name?: string }
  | { type: 'toggleHideMoney'; hide?: boolean }

export interface AgentPlanResult {
  reply: string
  actions: AgentAction[]
  executed: string[]
  model?: string
}

export interface TelemetryDrive {
  name: string
  label: string
  usedGb: number
  totalGb: number
  percent: number
}

export interface TelemetryGpu {
  name: string
  util: number
  vramUsedMb: number
  vramTotalMb: number
  tempC: number
}

export interface TelemetryProcess {
  name: string
  cpu: number
  memMb: number
  count: number
  gpuPct?: number
  vramMb?: number
}

export interface TelemetrySample {
  at: number
  uptimeSec: number
  cpu: { name: string; percent: number; ghz: number; cores: number; processes: number; threads: number; tempC?: number; temperatureAccess?: 'available' | 'pending' }
  memory: { percent: number; usedGb: number; totalGb: number; tempC?: number }
  gpu: TelemetryGpu | null
  disk: { active: number; readMb: number; writeMb: number; drives: TelemetryDrive[] }
  network: { name: string; downKb: number; upKb: number; linkMbps: number }
  top: TelemetryProcess[]
  topBy?: { cpu: TelemetryProcess[]; gpu: TelemetryProcess[]; memory: TelemetryProcess[] }
  processVramTotalMb?: number
}

export interface TelemetryState {
  totals?: { cpu: number | null; memory: number }
  active: boolean
  revision?: number
  current: TelemetrySample | null
  history: {
    cpu: number[]
    ram: number[]
    gpu: number[]
    disk: number[]
    netDown: number[]
    netUp: number[]
  }
  error: string
}

export interface SearchItem {
  name: string
  dir: string
  path: string
  isFolder: boolean
  size: number
  modified: number
}

export type SearchSort = 'modified' | 'name' | 'size'
export type SearchFilter = 'all' | 'folder' | 'doc' | 'code' | 'media' | 'archive'

export interface SearchState {
  resultRevision?: number
  query: string
  filter: SearchFilter
  sort: SearchSort
  matchCase: boolean
  regex: boolean
  matchPath: boolean
  ready: boolean
  loading: boolean
  busy: boolean
  elapsedMs: number
  total: number
  items: SearchItem[]
  error: string
  engine: 'everything' | 'builtin' | 'none'
  exePath: string
}

export const studioDefaults = {
  astroLocation: defaultLocation(),
  weatherEnabled: false,
  tray: true,
  stayStudio: true,
  redUp: true, // true = 红涨绿跌 (CN), false = 绿涨红跌 (Global)
  openingAnimations: true,
  interval: 2,
  agy: '',
  codex: '',
  everything: '',
  Neon: 'gemini-4-neon-high',
  Opus: 'claude-opus-5-5-high',
  Astra: 'gpt-6.2-astra',
  aiEnabled: false,
  shareAiContext: false,
  clipboardHistory: false,
  everythingEnabled: false
}
export type Config = typeof studioDefaults

export interface Limit { percent: number; disabled: boolean; reset?: number }
export interface Reading {
  five?: Limit
  week?: Limit
  at?: number
  error?: string
  unbound?: boolean
  plan?: string
  source?: string
  needAuth?: boolean
}
export interface Quota { rows: Reading[]; busy: boolean; next: number }
export interface Message { speaker: Alias | '你'; text: string; at: number }
export interface Room { messages: Message[]; thinking?: Alias; active: boolean; status: string; errors: Partial<Record<Alias, string>>; exporting: boolean; file: string }

export interface Studio {
  navigation: number
  tab: Tab
  mode: Mode
  config: Config
  quota: Quota
  codexAccounts: CodexAccountsState
  usage: TokenUsageState
  room: Room
  market: MarketState
  macro: MacroState
  fed: FedMacroState
  portfolio: PortfolioState
  telemetry: TelemetryState
  search: SearchState
  clip: ClipState
  cli: { agy: string; codex: string }
}

export type Command =
  | { type: 'watchUsage'; enabled: boolean; navigation: number }
  | { type: 'settingsOpen'; opened: boolean }
  | { type: 'marketView'; view: import('./activity').MarketView; navigation: number }
  | { type: 'readCpuTemperature' }
  | { type: 'tab'; tab: Tab; expand?: boolean; focus?: boolean }
  | { type: 'config'; patch: Partial<Config> }
  | { type: 'refresh' | 'usageRefresh' | 'usagePulse' | 'codexAccountsRefresh' | 'codexAccountsImport' | 'codexAccountAdd' | 'claudeLogin' | 'claudeLogout' | 'pause' | 'resume' | 'new' | 'marketRefresh' | 'macroRefresh' | 'fedRefresh' | 'searchStartEverything' | 'clipClear' | 'portfolioRefresh' | 'portfolioImportCsv' }
  | { type: 'codexAccountSwitch' | 'codexAccountRemove'; id: string }
  | { type: 'codexAutoRestart'; enabled: boolean }
  | { type: 'send'; text: string }
  | { type: 'export'; format: 'pdf' | 'md' | 'txt' }
  | { type: 'open'; target: 'export' | 'folder' }
  | { type: 'releasePaletteSearch' }
  | { type: 'searchQuery'; fromPalette?: boolean; query: string; filter?: SearchFilter; sort?: SearchSort; matchCase?: boolean; regex?: boolean; matchPath?: boolean }
  | { type: 'searchOpen'; path: string; reveal?: boolean }
  | { type: 'clipCopy' | 'clipPin' | 'clipRemove'; id: string }
  | { type: 'clipNote'; text: string }
  | { type: 'marketMinutes'; assetId: MarketAssetId; enabled: boolean }
  | { type: 'marketAlertAdd'; assetId: MarketAssetId; direction: 'above' | 'below'; target: number }
  | { type: 'marketAlertRemove'; id: string }
  | { type: 'portfolioUpsert'; id?: string; symbol: string; name?: string; shares: number; cost: number; note?: string }
  | { type: 'portfolioRemove'; id: string }
  | { type: 'portfolioPrefs'; baseCurrency?: PortfolioCurrency; hideMoney?: boolean; cashUsd?: number; fundName?: string }
  | { type: 'portfolioImportText'; text: string; replace?: boolean }
  | { type: 'portfolioClear' }

export function usable(value: Limit | undefined, now = Date.now()) {
  return value && !value.disabled && (!value.reset || value.reset > now) ? value.percent : undefined
}
export function percent(n?: number) {
  if (n === undefined) return '—'
  if (n > 0 && n < 0.1) return '<0.1%'
  if (n < 100 && n > 99.9) return '>99.9%'
  return Number(n.toFixed(1)) + '%'
}
export function summary(rows: Reading[], now: number) {
  const limits = rows.flatMap((r, i) => r.error ? [] : (['five', 'week'] as const).flatMap(k => {
    const value = usable(r[k], now)
    return value === undefined ? [] : [{ value, i, k }]
  })).sort((a, b) => a.value - b.value)
  const low = limits[0]
  return { count: limits.length, low, label: low ? members[low.i].brand + ' ' + (low.k === 'five' ? '5h' : '周额度') + (low.value === 0 ? ' 已用尽' : ' 剩 ' + percent(low.value)) : '等待有效读数' }
}
export function marketSummary(quotes: MarketQuote[]) {
  const valid = quotes.filter(q => !q.error && Number.isFinite(q.changePct))
  const up = valid.filter(q => (q.changePct ?? 0) > 0).length
  const down = valid.filter(q => (q.changePct ?? 0) < 0).length
  const top = [...valid].sort((a, b) => Math.abs(b.changePct ?? 0) - Math.abs(a.changePct ?? 0))[0]
  return { count: valid.length, up, down, top }
}

export function parseYahooChart(asset: MarketAssetDef, raw: unknown): MarketQuote {
  const root = raw as {
    chart?: {
      result?: Array<{
        meta?: Record<string, unknown>
        timestamp?: number[]
        indicators?: { quote?: Array<{ close?: Array<number | null>; open?: Array<number | null> }> }
      }>
      error?: { description?: string }
    }
  }
  const result = root?.chart?.result?.[0]
  if (!result?.meta) throw new Error(root?.chart?.error?.description || '行情源无数据')
  const meta = result.meta
  const timestamps = Array.isArray(result.timestamp) ? result.timestamp : []
  const quoteSeries = result.indicators?.quote?.[0]
  const closes = Array.isArray(quoteSeries?.close) ? quoteSeries.close : []
  const points: number[] = []
  const times: number[] = []
  for (let i = 0; i < closes.length; i++) {
    const c = closes[i]
    if (typeof c === 'number' && c > 0 && Number.isFinite(c)) {
      points.push(c)
      times.push((timestamps[i] ?? 0) * 1000)
    }
  }
  const priceRaw = Number(meta.regularMarketPrice)
  const fromMeta = Number.isFinite(priceRaw) && priceRaw > 0
  const price = fromMeta ? priceRaw : points[points.length - 1]
  const prevRaw = Number(meta.chartPreviousClose ?? meta.previousClose)
  const prevClose = Number.isFinite(prevRaw) && prevRaw > 0 ? prevRaw : points[0]
  const highRaw = Number(meta.regularMarketDayHigh)
  const lowRaw = Number(meta.regularMarketDayLow)
  const openRaw = Number(quoteSeries?.open?.find(v => typeof v === 'number' && Number.isFinite(v)))
  const high = Number.isFinite(highRaw) && highRaw > 0 ? highRaw : (points.length ? Math.max(...points) : price)
  const low = Number.isFinite(lowRaw) && lowRaw > 0 ? lowRaw : (points.length ? Math.min(...points) : price)
  const open = Number.isFinite(openRaw) ? openRaw : points[0]
  const change = Number.isFinite(price) && Number.isFinite(prevClose) ? price - prevClose : undefined
  const changePct = change !== undefined && prevClose ? (change / prevClose) * 100 : undefined

  let sampledPoints = points
  let sampledTimes = times
  if (points.length > 64) {
    sampledPoints = []
    sampledTimes = []
    const step = (points.length - 1) / 63
    for (let i = 0; i < 64; i++) {
      const idx = Math.round(i * step)
      sampledPoints.push(points[idx])
      sampledTimes.push(times[idx])
    }
  }

  return {
    id: asset.id,
    symbol: asset.symbol,
    name: asset.name,
    sub: asset.sub,
    group: asset.group,
    tag: asset.tag,
    decimals: asset.decimals,
    price,
    prevClose,
    open,
    high,
    low,
    change,
    changePct,
    currency: typeof meta.currency === 'string' ? meta.currency : 'USD',
    marketState: typeof meta.marketState === 'string' ? meta.marketState : undefined,
    points: sampledPoints,
    times: sampledTimes,
    tickAt: fromMeta && Number(meta.regularMarketTime) > 0 ? Number(meta.regularMarketTime) * 1000 : undefined,
    at: Date.now()
  }
}


export function parseSinaLines(text: string, prevMap: Map<string, MarketQuote>): Map<MarketAssetId, MarketQuote> {
  const out = new Map<MarketAssetId, MarketQuote>()
  const lines = text.split(/\r?\n/)
  const rawByCode = new Map<string, string[]>()
  for (const line of lines) {
    const m = line.match(/var\s+hq_str_([^=]+)="([^"]*)"/)
    if (m && m[2]) rawByCode.set(m[1], m[2].split(','))
  }
  const now = Date.now()
  for (const asset of MARKET_ASSETS) {
    if (!asset.sina) continue
    const parts = rawByCode.get(asset.sina)
    if (!parts || parts.length < 6) continue
    let price = NaN, prevClose = NaN, open = NaN, high = NaN, low = NaN
    if (asset.sina.startsWith('hf_')) {
      price = Number(parts[0]); high = Number(parts[4]); low = Number(parts[5]); prevClose = Number(parts[7]); open = Number(parts[8])
    } else if (asset.sina.startsWith('rt_hk')) {
      open = Number(parts[2]); prevClose = Number(parts[3]); high = Number(parts[4]); low = Number(parts[5]); price = Number(parts[6])
    } else {
      open = Number(parts[1]); prevClose = Number(parts[2]); price = Number(parts[3]); high = Number(parts[4]); low = Number(parts[5])
    }
    if (!Number.isFinite(price) || price <= 0) continue
    if (!Number.isFinite(prevClose) || prevClose <= 0) prevClose = open || price
    if (!Number.isFinite(open) || open <= 0) open = prevClose
    if (!Number.isFinite(high) || high <= 0) high = Math.max(price, open)
    if (!Number.isFinite(low) || low <= 0) low = Math.min(price, open)
    const change = price - prevClose
    const changePct = prevClose ? (change / prevClose) * 100 : 0
    const prev = prevMap.get(asset.id)
    const { points, times } = appendLiveSparkPoint(prev, price, [], now)
    out.set(asset.id, {
      id: asset.id, symbol: asset.symbol, name: asset.name, sub: asset.sub, group: asset.group,
      tag: asset.tag, decimals: asset.decimals, price, prevClose, open, high, low, change, changePct,
      currency: asset.currency, source: 'sina', points, times, at: now, tickAt: sinaTickTime(asset.sina, parts)
    })
  }
  return out
}

export function parseKrakenBtc(asset: MarketAssetDef, raw: unknown): MarketQuote {
  const root = raw as { result?: { XXBTZUSD?: Array<[number, string, string, string, string]> } }
  const rows = root?.result?.XXBTZUSD
  if (!Array.isArray(rows) || rows.length < 2) throw new Error('Kraken 无数据')
  const slice = rows.slice(-96)
  const points: number[] = [], times: number[] = []
  let high = -Infinity, low = Infinity
  for (const r of slice) {
    const c = Number(r[4]), h = Number(r[2]), l = Number(r[3])
    if (Number.isFinite(c) && c > 0 && Number.isFinite(Number(r[0]))) {
      points.push(c); times.push(Number(r[0]) * 1000)
      if (Number.isFinite(h) && h > high) high = h
      if (Number.isFinite(l) && l < low) low = l
    }
  }
  if (!points.length) throw Error('Kraken 无有效报价')
  const price = points[points.length - 1], prevClose = points[0], open = Number(slice[0][1]) || prevClose
  const change = price - prevClose, changePct = prevClose ? (change / prevClose) * 100 : 0
  let sampledPoints = points, sampledTimes = times
  if (points.length > 64) {
    sampledPoints = []; sampledTimes = []
    const step = (points.length - 1) / 63
    for (let i = 0; i < 64; i++) { const idx = Math.round(i * step); sampledPoints.push(points[idx]); sampledTimes.push(times[idx]) }
  }
  return {
    id: asset.id, symbol: asset.symbol, name: asset.name, sub: asset.sub, group: asset.group,
    tag: asset.tag, decimals: asset.decimals, price, prevClose, open,
    high: Number.isFinite(high) ? high : price, low: Number.isFinite(low) ? low : price,
    change, changePct, currency: 'USD', source: 'kraken', points: sampledPoints, times: sampledTimes, at: Date.now()
  }
}
