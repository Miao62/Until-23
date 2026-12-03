export type FedIndicatorId = 'core_pce' | 'pce' | 'core_cpi' | 'cpi' | 'nfp' | 'unrate'

export interface FedDataPoint {
  date: string         // YYYY-MM-DD release or period date
  period: string       // e.g. "2026-10" or "10月"
  actual?: number
  forecast?: number
  previous?: number
  surprise?: number    // actual - forecast
}

export interface FedIndicator {
  id: FedIndicatorId
  name: string
  en: string
  tag: string
  unit: '%' | '万人'
  decimals: number
  target?: number      // 2.0% Fed inflation target for CPI / PCE
  latest?: FedDataPoint
  nextRelease?: { date: string; time: string; period: string; forecast?: number; previous?: number }
  history: FedDataPoint[] // oldest -> newest
}

export interface FomcMeeting {
  id: string           // e.g. "2026-12"
  year: number
  month: number        // 1..12
  label: string        // e.g. "2026年12月 8-9日"
  decisionDate: string // YYYY-MM-DD (second day of meeting)
  hasSep: boolean      // Dot Plot / Summary of Economic Projections (*)
  impliedRate?: number // 100 - ZQ futures price
  changeBps?: number   // impliedRate - currentEffr (in bps)
  odds?: { cut: number; hold: number; hike: number }
}

export interface UpcomingFedEvent {
  id: string
  timestamp: number
  date: string
  time: string
  title: string
  forecast?: string
  previous?: string
  actual?: string
  importance: 'high' | 'medium'
}

export interface FedMacroState {
  effr?: number
  targetLow?: number
  targetHigh?: number
  effrDate?: string
  meetings: FomcMeeting[]
  indicators: FedIndicator[]
  upcoming: UpcomingFedEvent[]
  busy: boolean
  updatedAt: number
  sourceLabel: string
}

export const FED_INDICATOR_DEFS: Array<Omit<FedIndicator, 'history'>> = [
  { id: 'core_pce', name: '核心 PCE 同比', en: 'Core PCE YoY', tag: '联储首选', unit: '%', decimals: 2, target: 2.0 },
  { id: 'pce', name: 'PCE 物价同比', en: 'Headline PCE YoY', tag: 'PCE', unit: '%', decimals: 2, target: 2.0 },
  { id: 'core_cpi', name: '核心 CPI 同比', en: 'Core CPI YoY', tag: '核心通胀', unit: '%', decimals: 2, target: 2.0 },
  { id: 'cpi', name: 'CPI 同比', en: 'Headline CPI YoY', tag: 'CPI', unit: '%', decimals: 2, target: 2.0 },
  { id: 'nfp', name: '非农就业变动', en: 'Nonfarm Payrolls', tag: '就业', unit: '万人', decimals: 1 },
  { id: 'unrate', name: '美国失业率', en: 'Unemployment Rate', tag: '就业', unit: '%', decimals: 1 }
]

export function initialFedState(): FedMacroState {
  return {
    meetings: [],
    indicators: FED_INDICATOR_DEFS.map(d => ({ ...d, history: [] })),
    upcoming: [],
    busy: false,
    updatedAt: 0,
    sourceLabel: 'Federal Reserve + ZQ Futures + 华尔街见闻'
  }
}

const MONTH_MAP: Record<string, number> = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
  july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
  jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12
}

// Parse official federalreserve.gov/monetarypolicy/fomccalendars.htm for 2026 & 2027 FOMC meeting dates
export function parseFomcCalendarHtml(html: string): FomcMeeting[] {
  const meetings: FomcMeeting[] = []
  const panelRe = /panel-heading[^>]*>[\s\S]*?<h\d[^>]*>(?:<[^>]+>|\s)*(202\d)\s+FOMC Meetings[\s\S]*?(?=<div class="panel panel-default"|<\/div>\s*<\/div>\s*<div class="row">|$)/gi
  let panelMatch: RegExpExecArray | null

  while ((panelMatch = panelRe.exec(html)) !== null) {
    const year = Number(panelMatch[1])
    if (year < 2025 || year > 2028) continue
    const block = panelMatch[0]
    const rowRe = /fomc-meeting__month[^>]*>\s*<strong>([^<]+)<\/strong>[\s\S]*?fomc-meeting__date[^>]*>\s*([^<]+)/gi
    let m: RegExpExecArray | null
    while ((m = rowRe.exec(block)) !== null) {
      const monthRaw = m[1].trim()
      const dateRaw = m[2].trim()
      const hasSep = dateRaw.includes('*')
      // Handle cross-month like "Jan/Feb" or "Apr/May"
      const monthParts = monthRaw.split('/').map(s => s.trim().toLowerCase())
      const endMonthName = monthParts[monthParts.length - 1]
      const month = MONTH_MAP[endMonthName]
      if (!month) continue
      const dayNums = dateRaw.match(/\d+/g)
      const endDay = dayNums ? Number(dayNums[dayNums.length - 1]) : 15
      const cleanDate = dateRaw.replace(/\*/g, '').trim()
      const decisionDate = `${year}-${String(month).padStart(2, '0')}-${String(endDay).padStart(2, '0')}`
      meetings.push({
        id: `${year}-${String(month).padStart(2, '0')}`,
        year,
        month,
        label: `${year}年${month}月 ${cleanDate}日`,
        decisionDate,
        hasSep
      })
    }
  }

  // Dedupe & sort chronologically
  const seen = new Set<string>()
  return meetings
    .filter(x => !seen.has(x.decisionDate) && (seen.add(x.decisionDate), true))
    .sort((a, b) => a.decisionDate.localeCompare(b.decisionDate))
}

// Parse official federalreserve.gov/releases/h15/ Effective Federal Funds Rate (EFFR)
export function parseFedH15Effr(html: string): { effr?: number; targetLow?: number; targetHigh?: number } {
  const m = /Federal funds \(effective\)[\s\S]*?<\/tr>/i.exec(html)
  if (!m) return {}
  const cells = Array.from(m[0].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi))
    .map(x => Number(x[1].replace(/&nbsp;|<[^>]+>/g, '').trim()))
    .filter(n => Number.isFinite(n) && n > 0 && n < 20)
  if (!cells.length) return {}
  const effr = cells[cells.length - 1]
  // Federal Reserve target range is a 25bp band bracketing EFFR (typically EFFR sits ~12-13bp above lower bound)
  const targetLow = Math.floor(effr * 4) / 4
  const targetHigh = Number((targetLow + 0.25).toFixed(2))
  return { effr, targetLow, targetHigh }
}

// Compute CME FedWatch-style Cut / Hold / Hike probabilities from Fed Funds Futures implied rate vs current EFFR
export function computeRateOdds(impliedRate: number, currentEffr: number): {
  changeBps: number
  odds: { cut: number; hold: number; hike: number }
} {
  const diffBps = (impliedRate - currentEffr) * 100
  if (Math.abs(diffBps) < 1) {
    return { changeBps: Number(diffBps.toFixed(1)), odds: { cut: 0, hold: 100, hike: 0 } }
  }
  if (diffBps < 0) {
    const pCut = Math.min(100, Math.max(0, Math.round((Math.abs(diffBps) / 25) * 100)))
    return { changeBps: Number(diffBps.toFixed(1)), odds: { cut: pCut, hold: 100 - pCut, hike: 0 } }
  }
  const pHike = Math.min(100, Math.max(0, Math.round((diffBps / 25) * 100)))
  return { changeBps: Number(diffBps.toFixed(1)), odds: { cut: 0, hold: 100 - pHike, hike: pHike } }
}

// Map year/month -> CME 30-Day Fed Funds Futures Yahoo symbol (ZQ + month code + YY + .CBT)
const FUTURES_MONTH_CODE = ['', 'F', 'G', 'H', 'J', 'K', 'M', 'N', 'Q', 'U', 'V', 'X', 'Z']
export function zqSymbolForMonth(year: number, month: number): string {
  const code = FUTURES_MONTH_CODE[month] || 'Z'
  return `ZQ${code}${String(year).slice(-2)}.CBT`
}

// Parse official BLS v2 series data into YoY% (for CPI/Core CPI), raw% (UNRATE), or MoM delta in 万人 (PAYEMS/CES)
export function parseBlsSeries(
  seriesId: string,
  rows: Array<{ year: string; period: string; value: string }>,
  mode: 'yoy' | 'raw' | 'delta10k'
): FedDataPoint[] {
  const clean = rows
    .filter(r => /^M(0[1-9]|1[0-2])$/.test(r.period))
    .map(r => ({
      ym: `${r.year}-${r.period.slice(1)}`,
      year: Number(r.year),
      month: Number(r.period.slice(1)),
      val: Number(r.value)
    }))
    .filter(r => Number.isFinite(r.val))
    .sort((a, b) => a.ym.localeCompare(b.ym))

  const byYm = new Map(clean.map(r => [r.ym, r.val]))
  const out: FedDataPoint[] = []

  for (let i = 0; i < clean.length; i++) {
    const cur = clean[i]
    if (mode === 'raw') {
      const prev = i > 0 ? clean[i - 1].val : undefined
      out.push({ date: `${cur.ym}-01`, period: cur.ym, actual: cur.val, previous: prev })
    } else if (mode === 'delta10k') {
      if (i === 0) continue
      // BLS CES0000000001 is in thousands; divide by 10 -> 万人 (matching WSCN unit!)
      const delta10k = Number(((cur.val - clean[i - 1].val) / 10).toFixed(1))
      out.push({ date: `${cur.ym}-01`, period: cur.ym, actual: delta10k })
    } else if (mode === 'yoy') {
      const prevYearYm = `${cur.year - 1}-${String(cur.month).padStart(2, '0')}`
      const base = byYm.get(prevYearYm)
      if (base && base > 0) {
        const yoy = Number((((cur.val - base) / base) * 100).toFixed(2))
        out.push({ date: `${cur.ym}-01`, period: cur.ym, actual: yoy })
      }
    }
  }
  void seriesId
  return out.slice(-14)
}

export function classifyWscnUsTitle(title: string): FedIndicatorId | null {
  const t = title.trim()
  if (/核心PCE物价指数同比|核心个人消费支出.*同比/.test(t) && !/季/.test(t)) return 'core_pce'
  if (/^.*PCE物价指数同比/.test(t) && !/核心|季/.test(t)) return 'pce'
  if (/核心CPI同比/.test(t) && !/未季调|季调后/.test(t)) return 'core_cpi'
  if (/核心CPI同比/.test(t)) return 'core_cpi'
  if (/CPI同比/.test(t) && !/核心|调和/.test(t)) return 'cpi'
  if (/非农就业人口变动/.test(t) && !/ADP|小非农|私营|制造业/.test(t)) return 'nfp'
  if (/失业率/.test(t) && !/U6|劳动参与/.test(t)) return 'unrate'
  return null
}
