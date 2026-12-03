import { MARKET_ASSETS, tabs, type AgentAction, type MarketAssetId, type Tab } from './studio'

const VALID_TABS = new Set<string>(Object.keys(tabs))
const VALID_ASSETS = new Set<string>(MARKET_ASSETS.map(a => a.id))
const VALID_PRESETS = new Set(['雨夜书房', '海岸独处', '深夜心流', 'off'])

function sanitizeAction(raw: unknown): AgentAction | null {
  if (!raw || typeof raw !== 'object') return null
  const a = raw as Record<string, unknown>
  switch (a.type) {
    case 'addGoal':
      return typeof a.text === 'string' && a.text.trim()
        ? { type: 'addGoal', text: a.text.trim().slice(0, 72) }
        : null
    case 'toggleGoal':
      return typeof a.index === 'number' && Number.isInteger(a.index) && a.index >= 0 && a.index < 10
        ? { type: 'toggleGoal', index: a.index }
        : null
    case 'finishDay':
      return { type: 'finishDay' }
    case 'startFocus': {
      const m = Number(a.minutes ?? 25)
      if (!Number.isFinite(m)) return null
      const minutes = Math.max(1, Math.min(180, Math.round(m)))
      const label = typeof a.label === 'string' ? a.label.trim().slice(0, 40) : undefined
      return { type: 'startFocus', minutes, label }
    }
    case 'stopFocus':
      return { type: 'stopFocus' }
    case 'sound': {
      const preset = typeof a.preset === 'string' && VALID_PRESETS.has(a.preset) ? a.preset : null
      return preset ? { type: 'sound', preset: preset as '雨夜书房' | '海岸独处' | '深夜心流' | 'off' } : null
    }
    case 'switchTab':
      return typeof a.tab === 'string' && VALID_TABS.has(a.tab)
        ? { type: 'switchTab', tab: a.tab as Tab }
        : null
    case 'mini':
      return { type: 'mini', enabled: a.enabled !== false }
    case 'search':
      return typeof a.query === 'string' && a.query.trim()
        ? { type: 'search', query: a.query.trim().slice(0, 120) }
        : null
    case 'marketRefresh':
      return { type: 'marketRefresh' }
    case 'marketAlert': {
      const assetId = typeof a.assetId === 'string' && VALID_ASSETS.has(a.assetId) ? a.assetId as MarketAssetId : null
      const direction = a.direction === 'above' || a.direction === 'below' ? a.direction : null
      const target = Number(a.target)
      return assetId && direction && Number.isFinite(target) && target > 0
        ? { type: 'marketAlert', assetId, direction, target }
        : null
    }
    case 'wrapup':
      return { type: 'wrapup' }
    case 'clipNote':
      return typeof a.text === 'string' && a.text.trim()
        ? { type: 'clipNote', text: a.text.trim().slice(0, 4000), append: a.append !== false }
        : null
    case 'quotaRefresh':
      return { type: 'quotaRefresh' }
    case 'killPort': {
      const port = Number(a.port)
      return Number.isInteger(port) && port > 0 && port <= 65535
        ? { type: 'killPort', port }
        : null
    }
    case 'copy':
      return typeof a.text === 'string' && a.text.trim()
        ? { type: 'copy', text: a.text }
        : null
    case 'askRoom':
      return typeof a.text === 'string' && a.text.trim()
        ? { type: 'askRoom', text: a.text.trim().slice(0, 1000) }
        : null
    case 'addHolding': {
      const shares = Number(a.shares)
      const cost = Number(a.cost)
      return typeof a.symbol === 'string' && a.symbol.trim() && Number.isFinite(shares) && shares > 0 && Number.isFinite(cost) && cost > 0
        ? { type: 'addHolding', symbol: a.symbol.trim().slice(0, 20), shares, cost, name: typeof a.name === 'string' ? a.name.trim().slice(0, 40) : undefined }
        : null
    }
    case 'toggleHideMoney':
      return { type: 'toggleHideMoney', hide: typeof a.hide === 'boolean' ? a.hide : undefined }
    default:
      return null
  }
}

export function parseAgentPlan(raw: string): { reply: string; actions: AgentAction[] } {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim()
  const candidates: string[] = [cleaned]
  const firstBrace = cleaned.indexOf('{')
  const lastBrace = cleaned.lastIndexOf('}')
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(cleaned.slice(firstBrace, lastBrace + 1))
  }

  for (const text of candidates) {
    try {
      const parsed = JSON.parse(text) as { reply?: unknown; actions?: unknown }
      if (parsed && typeof parsed === 'object') {
        const reply = typeof parsed.reply === 'string' && parsed.reply.trim() ? parsed.reply.trim() : '已为你处理完成。'
        const actions = Array.isArray(parsed.actions)
          ? parsed.actions.map(sanitizeAction).filter((x): x is AgentAction => x !== null).slice(0, 6)
          : []
        return { reply, actions }
      }
    } catch { /* try next candidate */ }
  }

  return { reply: cleaned.slice(0, 400) || '已收到你的指令。', actions: [] }
}
