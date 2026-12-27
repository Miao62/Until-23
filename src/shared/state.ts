import { type Action, type Data, type Settings, defaults } from './model'
import { atTime, dayKey, validTime } from './time'

export function validateSettings(s: Settings): void {
  if (!validTime(s.start) || !validTime(s.deadline)) throw Error('请输入有效的时间。')
  if (!['fixed', 'wake'].includes(s.startMode) || !['auto','dark','light'].includes(s.theme)
    || !['halo','blocks'].includes(s.view)) throw Error('无效的显示设置。')
  if (s.startMode === 'fixed' && atTime('2026-01-15', s.start) >= atTime('2026-01-15', s.deadline))
    throw Error('每天从 04:00 开始，固定起点须早于本日截止时间。')
  if (!Number.isFinite(s.opacity) || s.opacity < 0.65 || s.opacity > 1) throw Error('透明度应在 65% 到 100% 之间。')
  for (const value of [s.notify, s.autoStart, s.pinned]) if (typeof value !== 'boolean') throw Error('设置值无效。')
}
export function applyAction(data: Data, action: Action, now: number, newId: () => string): Data {
  if (action.type === 'settings') {
    if (Object.keys(action.patch).some(key => !Object.hasOwn(defaults, key))) throw Error('未知设置。')
    const settings = { ...data.settings, ...action.patch }
    validateSettings(settings)
    return { ...data, settings }
  }
  // A timer can expire during sleep. Attribute it to its original local
  // completion day rather than the day the renderer next receives CPU.
  const session = action.type === 'session'
  if (session && (!Number.isSafeInteger(action.start) || !Number.isSafeInteger(action.end) ||
      action.end <= action.start || action.end > now + 2000 || action.start < 0)) throw Error('专注时间无效。')
  const key = dayKey(session ? action.end : now)
  if (!session && action.key !== key) throw Error('新的一天已开始，请重新操作。')
  const day = { ...(data.days[key] ?? { wake: session ? action.end : now, goals: [] }) }
  switch (action.type) {
    case 'finish':
      day.finish ??= { at: now, deadline: atTime(key, data.settings.deadline) }
      break
    case 'add': {
      const text = action.text.trim()
      if (!text || text.length > 72) throw Error('目标需要 1 至 72 个字符。')
      if (day.goals.length >= 3) throw Error('每天最多记录三个小目标。')
      day.goals = [...day.goals, { id: newId(), text, done: false }]
      break
    }
    case 'toggle':
      day.goals = day.goals.map(g => g.id === action.id ? { ...g, done: !g.done } : g)
      break
    case 'remove':
      day.goals = day.goals.filter(g => g.id !== action.id)
      break
    case 'session': {
      const minutes = Math.round(action.minutes)
      if (!Number.isFinite(minutes) || minutes < 1 || minutes > 360) throw Error('专注时长无效。')
      const label = (action.label ?? '').trim().slice(0, 48)
      const prev = Array.isArray(day.sessions) ? day.sessions : []
      if (prev.some(row => row.start === action.start && row.end === action.end)) return data
      day.sessions = [...prev, { id: newId(), start: action.start, end: action.end, minutes, label }]
      break
    }
    default: throw Error('未知操作。')
  }
  return { ...data, days: { ...data.days, [key]: day } }
}
