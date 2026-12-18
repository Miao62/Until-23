export type DriveAction = 'state' | 'connect' | 'custom' | 'disconnect' | 'refresh' | 'open' | 'up' | 'mkdir' |
  'pick' | 'download' | 'cancel' | 'retry' | 'clear' | 'folder' | 'reveal' | 'web' | 'help'
export interface DriveItem {
  id: string
  name: string
  size: number
  modified: string
  folder: boolean
  ambiguous: boolean
}
export interface DriveTask {
  id: string
  direction: 'upload' | 'download'
  name: string
  status: 'waiting' | 'active' | 'complete' | 'failed' | 'cancelled'
  done: number
  size: number
  speed: number
  retry?: { reason: 'rate' | 'server' | 'network', at: number, attempt: number, limit: number }
  error?: string
}
export interface DriveState {
  ready: boolean
  connected: boolean
  busy: '' | 'auth' | 'listing' | 'creating' | 'picking' | 'disconnecting'
  error: string
  folders: string[]
  items: DriveItem[]
  space?: { used: number, total: number }
  tasks: DriveTask[]
}
