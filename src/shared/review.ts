import { quoteLabel } from './quoteQuality'
import type { Day, Settings } from './model'
import type { MarketQuote, PortfolioState } from './studio'
import { clock, dayKey, timing } from './time'
import { evaluatePortfolio } from './portfolio'

export const sections = { goals: '今日目标', focus: '专注记录', market: '行情快照', portfolio: '投资组合', note: '灵感摘录' }
export type Section = keyof typeof sections
export const defaultSections: Section[] = ['goals', 'focus']

// Capture a consistent point in time so background updates never change the text under review.
export function captureReview(now: number, settings: Settings, day: Day | undefined,
  quotes: MarketQuote[], portfolio: PortfolioState | undefined, note: string) {
  const key = dayKey(now)
  const t = timing(now, settings, day)
  const goals = day?.goals ?? []
  const doneCount = goals.filter(g => g.done).length
  const sessions = day?.sessions ?? []
  const focusMin = sessions.reduce((acc, s) => acc + s.minutes, 0)
  const awakeMin = day ? Math.max(0, Math.floor((now - day.wake) / 60_000)) : 0
  const awakeText = Math.floor(awakeMin / 60) + ' 小时 ' + awakeMin % 60 + ' 分'
  const wake = day ? clock(day.wake) : '—'
  const market = quotes.filter(q => ['spx', 'gold', 'btc', 'sse'].includes(q.id) && Number.isFinite(q.price) && !q.error)
  const etf = portfolio?.holdings?.length ? evaluatePortfolio(portfolio) : null
  const available = { goals: true, focus: true, market: !!market.length, portfolio: !!etf, note: !!note.trim() }
  const percent = (n: number) => (n > 0 ? '+' : '') + n.toFixed(2) + '%'
  function render(selected: Section[], tomorrow: string) {
    const lines = [
      '# Until 23 · 日落复盘（' + key + '）', '',
      '- 首次唤醒：' + wake + '（清醒 ' + awakeText + '）',
      '- 收工状态：' + (day?.finish ? clock(day.finish.at) + ' 已收工' : t.over ? '已超 ' + t.display : '距 ' + settings.deadline + ' 还剩 ' + t.display)
    ]
    if (selected.includes('goals')) {
      lines.push('- 今日目标：' + doneCount + ' / ' + goals.length + ' 完成')
      for (const goal of goals) lines.push('  - [' + (goal.done ? 'x' : ' ') + '] ' + goal.text)
    }
    if (selected.includes('focus')) {
      lines.push('- 心流专注：' + sessions.length + ' 段，共 ' + focusMin + ' 分钟')
      for (const s of sessions) lines.push('  - ' + clock(s.start) + ' · ' + s.minutes + ' 分钟' + (s.label ? ' · ' + s.label : ''))
    }
    if (selected.includes('market') && available.market) {
      lines.push('', '## 行情快照')
      for (const q of market) {
        const price = q.price!.toLocaleString('en-US', { minimumFractionDigits: q.decimals, maximumFractionDigits: q.decimals })
        const status = quoteLabel(q, now)
        lines.push('- ' + q.name + '：' + price + (q.changePct === undefined ? '' : '（' + percent(q.changePct) + '）') +
          (status ? ' · ' + status : '') + (q.tickAt ? ' · ' + new Date(q.tickAt).toLocaleString('zh-CN') : ''))
      }
    }
    if (selected.includes('portfolio') && etf) {
      const cached = etf.rows.some(row => row.quote?.error || !row.quote?.tickAt ||
        now - row.quote.tickAt > 90_000 || row.quote.tickAt > now + 5000)
      lines.push('', '## ' + portfolio!.fundName + (cached ? '（含缓存或参考价）' : ''), '- 今日涨跌：' + percent(etf.dayPnlPct) + ' · 累计浮盈：' + percent(etf.totalPnlPct) + '（共 ' + etf.rows.length + ' 只）')
    }
    if (selected.includes('note') && available.note) lines.push('', '## 灵感摘录', note.trim())
    if (tomorrow.trim()) lines.push('', '## 明日第一件事', tomorrow.trim())
    return lines.join('\n')
  }
  return { render, available, key, wake, awakeText, doneCount, goalCount: goals.length, focusMin, sessionCount: sessions.length }
}
