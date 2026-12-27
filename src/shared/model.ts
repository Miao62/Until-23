export type Theme = 'auto' | 'dark' | 'light'
export interface Settings {
  deadline: string
  start: string
  startMode: 'fixed' | 'wake'
  theme: Theme
  view: 'halo' | 'blocks'
  pinned: boolean
  notify: boolean
  autoStart: boolean
  opacity: number
}
export interface Goal { id: string; text: string; done: boolean }
export interface FocusSession { id: string; start: number; end: number; minutes: number; label: string }
export interface Day {
  wake: number
  goals: Goal[]
  sessions?: FocusSession[]
  finish?: { at: number; deadline: number }
}
export interface Data {
  version: 1
  settings: Settings
  days: Record<string, Day>
  reminders: Record<string, string[]>
}
export const defaults: Settings = {
  deadline: '23:00', start: '07:00', startMode: 'fixed', theme: 'auto', view: 'halo',
  pinned: false, notify: true, autoStart: false, opacity: 1
}
export function emptyData(): Data {
  return { version: 1, settings: { ...defaults }, days: {}, reminders: {} }
}
export type Action =
  | { type: 'settings'; patch: Partial<Settings> }
  | { type: 'add'; key: string; text: string }
  | { type: 'toggle' | 'remove'; key: string; id: string }
  | { type: 'finish'; key: string }
  | { type: 'session'; key: string; start: number; end: number; minutes: number; label?: string; projectId?: string }
import type { Studio, Command, FilePreview, PortInfo, AgentPlanResult } from "./studio"
export interface Snapshot { storageWarning?: string; focusTimer?: import('./focus').FocusTimerState; revision: number; version: string; studio: Studio; data: Data; mini: boolean; platform: string; maximized?: boolean; fullscreen?: boolean }
export interface Desktop {
  focus(command: import('./focus').FocusCommand): Promise<void>
  project(action: import('./projects').ProjectCommand): Promise<import('./projects').ProjectRoster>
  trajectory(day: string, span: import('./projects').Span, force?: boolean): Promise<import('./projects').ProjectReport>
  paperRead(): Promise<import('./paperAccount').PaperAccount | null>
  paperSave(book: import('./paperAccount').PaperAccount): Promise<import('./paperAccount').PaperAccount>
  paperTick(): Promise<import('./paperAccount').Tape>
  paperHistory(): Promise<import('./paperAccount').History>
  paperStop(): void
  weather(force?: boolean): Promise<import('./weather').WeatherReport>
  weatherSource(): Promise<void>
  drive(action: import('./drive').DriveAction, value?: string): Promise<import('./drive').DriveState>
  driveDrop(files: File[]): Promise<import('./drive').DriveState>
  transfer(action: import('./transfer').TransferAction, value?: string): Promise<import('./transfer').TransferState>
  transferDrop(files: File[]): Promise<import('./transfer').TransferState>
  onSharing(cb: (active: boolean) => void): () => void
  command(command: Command): Promise<void>
  read(): Promise<Snapshot>
  act(action: Action): Promise<void>
  mini(value: boolean): Promise<void>
  minimize(): Promise<void>
  maximize(): Promise<void>
  fullscreen(): Promise<void>
  close(): Promise<void>
  drag(stage: 'start' | 'move' | 'end'): void
  subscribe(listener: (update: import('./updates').Update) => void): () => void
  onPalette(listener: () => void): () => void
  previewFile(path: string): Promise<FilePreview>
  listPorts(): Promise<PortInfo[]>
  processIcon(id: import('./processes').TaskId): Promise<string>
  listProcesses(): Promise<import('./processes').TaskRow[]>
  systemView(view: 'overview' | 'processes' | 'off'): void
  endProcess(id: import('./processes').TaskId): Promise<boolean>
  revealProcess(id: import('./processes').TaskId): Promise<void>
  releasePort(port: PortInfo): Promise<boolean>
  askGemini?: (prompt: string) => Promise<AgentPlanResult>
}
declare global { interface Window { until: Desktop } }
