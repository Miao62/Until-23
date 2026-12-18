export interface TransferFile {
  id: string
  name: string
  size: number
  sent?: boolean
}
export interface TransferState {
  remote: boolean
  link?: 'connecting' | 'ready' | 'offline'
  attempt?: number
  congested?: boolean
  fastRelay?: boolean
  pairing?: boolean
  renewed?: boolean
  via?: 'direct' | 'pipe' | 'relay'
  direct: boolean
  address: string
  key: string
  pin: string
  online: boolean
  active: number
  progress?: number
  outgoing: TransferFile[]
  incoming: TransferFile[]
  networks: string[]
  error?: string
}
export type TransferAction = 'status' | 'renew' | 'start' | 'stop' | 'pick' | 'remove' | 'folder'
