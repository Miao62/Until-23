import type { Action } from './model'
import { dayKey } from './time'

export type FocusCommand =
  | { type: 'start'; minutes: number; label: string }
  | { type: 'toggle' | 'pause'; label: string }
  | { type: 'label'; label: string }
  | { type: 'reset' }

export interface FocusTimerState {
  running: boolean
  totalSec: number
  remainingSec: number
  startedAt: number
  endAt?: number
  pausedMs?: number
  label: string
  projectId?: string
  completion?: { at: number; text: string }
}

export function idleFocus(totalSec = 25 * 60, label = ''): FocusTimerState {
  return { running: false, totalSec, remainingSec: totalSec, startedAt: 0, label }
}

export function focusAt(state: FocusTimerState, now: number) {
  if (!state.running || !state.endAt) return state
  const remainingSec = Math.max(0, Math.min(state.totalSec, Math.ceil((state.endAt - now) / 1000)))
  return remainingSec === state.remainingSec ? state : { ...state, remainingSec }
}

export function updateFocus(state: FocusTimerState, command: FocusCommand, now: number, project: string): FocusTimerState {
  if (command.type === 'reset') return idleFocus(state.totalSec, state.label)
  const label = command.label.slice(0, 48)
  if (command.type === 'label') return { ...state, label }
  if (command.type === 'start') {
    const minutes = Math.round(command.minutes)
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 360) throw Error('专注时长应为 1 至 360 分钟')
    return { ...idleFocus(minutes * 60, label), running: true, startedAt: now, endAt: now + minutes * 60000, projectId: project }
  }
  if (command.type !== 'toggle' && command.type !== 'pause') throw Error('未知计时操作')
  if (state.running && state.endAt) {
    if (state.endAt <= now) return state
    const pausedMs = Math.min(state.totalSec * 1000, state.endAt - now)
    return { ...state, label, running: false, endAt: undefined, pausedMs, remainingSec: Math.ceil(pausedMs / 1000) }
  }
  if (command.type === 'pause') return state
  const resume = state.pausedMs !== undefined
  return {
    ...state, label, running: true, startedAt: resume ? state.startedAt : now,
    projectId: resume ? state.projectId : project,
    endAt: now + (state.pausedMs ?? state.totalSec * 1000), pausedMs: undefined, completion: undefined
  }
}

// Completion runs in the main process, including when the renderer is
// throttled in the tray or recovering from a reload.
export function dueFocus(state: FocusTimerState, now: number): Extract<Action, { type: 'session' }> | undefined {
  if (!state.running || !state.endAt || now < state.endAt) return
  return {
    type: 'session', key: dayKey(state.endAt), start: state.startedAt, end: state.endAt,
    minutes: Math.round(state.totalSec / 60), label: state.label, projectId: state.projectId
  }
}
