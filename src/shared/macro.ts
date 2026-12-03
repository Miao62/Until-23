export type MacroGroup = 'rates' | 'energy_vol' | 'fx'

export const MACRO_INDICATORS = [
  { id: 'brent', name: '布伦特原油', sub: 'ICE Brent 原油期货', group: 'energy_vol' as MacroGroup, tag: 'BRENT', unit: 'USD', isRate: false, decimals: 2, yahoo: 'BZ=F', cnbc: '@LCO.1', sina: 'hf_OIL' },
  { id: 'vix', name: 'VIX', sub: '标普 500 波动率指数', group: 'energy_vol' as MacroGroup, tag: 'VOL', unit: 'PTS', isRate: false, decimals: 2, yahoo: '^VIX', cnbc: '.VIX', sina: '' },
  { id: 'vvix', name: 'VVIX', sub: 'VIX 波动率的波动率', group: 'energy_vol' as MacroGroup, tag: 'VOL²', unit: 'PTS', isRate: false, decimals: 2, yahoo: '^VVIX', cnbc: '.VVIX', sina: '' },
  { id: 'dxy', name: 'USD Index', sub: 'ICE 美元指数 (DXY)', group: 'fx' as MacroGroup, tag: 'DXY', unit: 'IDX', isRate: false, decimals: 3, yahoo: 'DX-Y.NYB', cnbc: '.DXY', sina: 'DINIW' },
  { id: 'usdcnh', name: 'USD / CNH', sub: '美元兑离岸人民币', group: 'fx' as MacroGroup, tag: 'FX', unit: 'CNH', isRate: false, decimals: 4, yahoo: 'USDCNH=X', cnbc: 'CNH=', sina: 'fx_susdcnh' },
  { id: 'usdhkd', name: 'USD / HKD', sub: '美元兑港元', group: 'fx' as MacroGroup, tag: 'FX', unit: 'HKD', isRate: false, decimals: 4, yahoo: 'HKD=X', cnbc: 'HKD=', sina: 'fx_susdhkd' },
  { id: 'us3m', name: 'US3M', sub: '美国 3 个月国债收益率', group: 'rates' as MacroGroup, tag: '3M', unit: '%', isRate: true, decimals: 3, yahoo: '^IRX', cnbc: 'US3M', sina: '' },
  { id: 'us1y', name: 'US1Y', sub: '美国 1 年期国债收益率', group: 'rates' as MacroGroup, tag: '1Y', unit: '%', isRate: true, decimals: 3, yahoo: '', cnbc: 'US1Y', sina: '' },
  { id: 'us2y', name: 'US2Y', sub: '美国 2 年期国债收益率', group: 'rates' as MacroGroup, tag: '2Y', unit: '%', isRate: true, decimals: 3, yahoo: '2YY=F', cnbc: 'US2Y', sina: '' },
  { id: 'us10y', name: 'US10Y', sub: '美国 10 年期国债收益率', group: 'rates' as MacroGroup, tag: '10Y', unit: '%', isRate: true, decimals: 3, yahoo: '^TNX', cnbc: 'US10Y', sina: '' }
] as const

export type MacroIndicatorDef = typeof MACRO_INDICATORS[number]
export type MacroIndicatorId = MacroIndicatorDef['id']

export interface MacroQuote {
  id: MacroIndicatorId
  name: string
  sub: string
  group: MacroGroup
  tag: string
  unit: string
  isRate: boolean
  decimals: number
  price?: number
  prevClose?: number
  open?: number
  high?: number
  low?: number
  change?: number
  changePct?: number
  changeBps?: number
  source?: 'cnbc' | 'yahoo' | 'sina'
  points: number[]
  times: number[]
  at?: number
  error?: string
}

export interface MacroState {
  quotes: MacroQuote[]
  daily?: Partial<Record<MacroIndicatorId, import('./dailyBars').DailyBar[]>>
  busy: boolean
  updatedAt: number
  next: number
  sourceLabel: string
}

function cleanNum(raw: unknown): number | undefined {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : undefined
  if (typeof raw !== 'string') return undefined
  const s = raw.replace(/[%,$\s+]/g, '').trim()
  if (!s) return undefined
  const n = Number(s)
  return Number.isFinite(n) ? n : undefined
}

export function initialMacroQuote(def: MacroIndicatorDef): MacroQuote {
  return {
    id: def.id,
    name: def.name,
    sub: def.sub,
    group: def.group,
    tag: def.tag,
    unit: def.unit,
    isRate: def.isRate,
    decimals: def.decimals,
    points: [],
    times: []
  }
}

export function parseCnbcMacroQuotes(raw: unknown, prevMap: Map<string, MacroQuote>): Map<MacroIndicatorId, MacroQuote> {
  const out = new Map<MacroIndicatorId, MacroQuote>()
  const list = (raw as { FormattedQuoteResult?: { FormattedQuote?: Array<Record<string, unknown>> } })
    ?.FormattedQuoteResult?.FormattedQuote
  if (!Array.isArray(list)) return out

  const byCnbc = new Map<string, MacroIndicatorDef>(MACRO_INDICATORS.map(d => [d.cnbc, d]))
  const now = Date.now()

  for (const row of list) {
    const sym = typeof row?.symbol === 'string' ? row.symbol : ''
    const def = byCnbc.get(sym)
    if (!def) continue
    const price = cleanNum(row.last)
    if (price === undefined) continue
    const prevClose = cleanNum(row.previous_day_closing) ?? price
    const change = cleanNum(row.change) ?? (price - prevClose)
    const changePct = prevClose !== 0 ? ((price - prevClose) / prevClose) * 100 : (cleanNum(row.change_pct) ?? 0)
    const open = cleanNum(row.open)
    const high = cleanNum(row.high)
    const low = cleanNum(row.low)
    const prev = prevMap.get(def.id)

    const points = prev?.points?.length ? [...prev.points.slice(-59), price] : (prevClose !== price ? [prevClose, price] : [price, price])
    const times = prev?.times?.length ? [...prev.times.slice(-59), now] : [now - 60_000, now]

    out.set(def.id, {
      ...initialMacroQuote(def),
      price,
      prevClose,
      open,
      high,
      low,
      change,
      changePct,
      changeBps: def.isRate ? change * 100 : undefined,
      source: 'cnbc',
      points,
      times,
      at: now
    })
  }
  return out
}

export function parseSinaMacroLines(rawText: string, prevMap: Map<string, MacroQuote>): Map<MacroIndicatorId, MacroQuote> {
  const out = new Map<MacroIndicatorId, MacroQuote>()
  const bySina = new Map<string, MacroIndicatorDef>()
  for (const d of MACRO_INDICATORS) if (d.sina) bySina.set(d.sina, d)
  const now = Date.now()

  for (const line of rawText.split(/\r?\n/)) {
    const m = /^var hq_str_([^=]+)="([^"]*)";?/.exec(line.trim())
    if (!m || !m[2]) continue
    const def = bySina.get(m[1])
    if (!def) continue
    const f = m[2].split(',')
    let price = NaN, prevClose = NaN, open = NaN, high = NaN, low = NaN

    if (m[1].startsWith('hf_')) {
      price = Number(f[0]); high = Number(f[4]); low = Number(f[5]); prevClose = Number(f[7]); open = Number(f[8])
    } else if (m[1] === 'DINIW' || m[1].startsWith('fx_')) {
      // Sina FX format: [0]=time, [1]=price, [3]=prevClose, [5]=open, [6]=high, [7]=low
      price = Number(f[1]); prevClose = Number(f[3]); open = Number(f[5]); high = Number(f[6]); low = Number(f[7])
    }

    if (!Number.isFinite(price) || price <= 0) continue
    const pc = Number.isFinite(prevClose) && prevClose > 0 ? prevClose : price
    const change = price - pc
    const changePct = pc > 0 ? (change / pc) * 100 : 0
    const prev = prevMap.get(def.id)
    const points = prev?.points?.length ? [...prev.points.slice(-59), price] : [pc, price]
    const times = prev?.times?.length ? [...prev.times.slice(-59), now] : [now - 60_000, now]

    out.set(def.id, {
      ...initialMacroQuote(def),
      price,
      prevClose: pc,
      open: Number.isFinite(open) && open > 0 ? open : undefined,
      high: Number.isFinite(high) && high > 0 ? high : undefined,
      low: Number.isFinite(low) && low > 0 ? low : undefined,
      change,
      changePct,
      source: 'sina',
      points,
      times,
      at: now
    })
  }
  return out
}

export interface MacroInsights {
  spread2s10sBps?: number
  spread3m10yBps?: number
  inverted2s10s: boolean
  vixRegime?: { label: string; tone: 'calm' | 'normal' | 'elevated' | 'panic' }
}

export function computeMacroInsights(quotes: MacroQuote[]): MacroInsights {
  const byId = new Map(quotes.map(q => [q.id, q]))
  const y3m = byId.get('us3m')?.price
  const y2y = byId.get('us2y')?.price
  const y10y = byId.get('us10y')?.price
  const vix = byId.get('vix')?.price

  const spread2s10sBps = y10y !== undefined && y2y !== undefined ? (y10y - y2y) * 100 : undefined
  const spread3m10yBps = y10y !== undefined && y3m !== undefined ? (y10y - y3m) * 100 : undefined

  let vixRegime: MacroInsights['vixRegime']
  if (vix !== undefined) {
    if (vix < 15) vixRegime = { label: '平静低波', tone: 'calm' }
    else if (vix < 20) vixRegime = { label: '温和常态', tone: 'normal' }
    else if (vix < 30) vixRegime = { label: '警戒升温', tone: 'elevated' }
    else vixRegime = { label: '高度恐慌', tone: 'panic' }
  }

  return {
    spread2s10sBps,
    spread3m10yBps,
    inverted2s10s: spread2s10sBps !== undefined && spread2s10sBps < 0,
    vixRegime
  }
}
