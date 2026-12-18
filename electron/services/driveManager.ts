import { setTimeout as sleep } from 'node:timers/promises'
import { driveRetryDelay, maxDriveRetries } from './driveErrors'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, link, mkdir, mkdtemp, rmdir, stat, unlink } from 'node:fs/promises'
import { basename, extname, isAbsolute, join } from 'node:path'
import type { DriveAction, DriveItem, DriveState, DriveTask } from '../../src/shared/drive'
import { DriveError, type DriveClient } from './driveClient'

type Folder = { name: string, id: string }
type Entry = { row: DriveItem, remoteId: string }
type Job = { task: DriveTask, local: string, folder: string, original: string, remoteId?: string, modified?: number }
type DrivePort = Pick<DriveClient,'connect'|'disconnect'|'connected'|'execute'|'stop'>
export interface FileActions {
  pick: (custom: boolean) => Promise<string[]>
  openFolder: (path: string) => Promise<void>
  reveal: (path: string) => void
  external: (url: string) => Promise<void>
  confirm: () => Promise<boolean>
}

const fail = (message: string) => new DriveError(message)
const errorText = (err: unknown) => err instanceof DriveError ? err.message : '操作未完成，请检查文件和访问权限'
const running = (job: Job) => ['waiting','active'].includes(job.task.status)
const fold = (name: string) => name.normalize('NFC').toLowerCase()
const safeSegment = (name: string) => !!name && name !== '.' && name !== '..' && !/[/\\\0]/.test(name)
const devices = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\s*\.|$)/i
export function localName(name: string) {
  let s = name.replace(/[<>:"/\\|?*\x00-\x1f\u202a-\u202e\u2066-\u2069]/g,'_').replace(/[ .]+$/, '')
  if (devices.test(s)) s = '_' + s
  if (s.length > 200) s = s.slice(0, 178) + extname(s).slice(0, 20)
  return s || '下载文件'
}
function numbered(name: string, i: number) {
  if (!i) return name
  const ext = extname(name)
  return name.slice(0, name.length - ext.length) + ' (' + i + ')' + ext
}

// Publish a complete download without ever replacing an existing local file.
async function publish(tmp: string, dir: string, name: string) {
  for (let i = 0; i < 10000; i++) {
    const path = join(dir, numbered(localName(name), i))
    try {
      try { await link(tmp, path) }
      catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue
        await copyFile(tmp, path, constants.COPYFILE_EXCL)
      }
      return path
    } catch(e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
  }
  throw fail('下载目录中同名文件过多')
}

export class DriveManager {
  private folders: Folder[] = [{ name: '我的云端硬盘', id: '' }]
  private entries: Entry[] = []
  private jobs: Job[] = []
  private busy: DriveState['busy'] = ''
  private error = ''
  private space?: DriveState['space']
  private auth?: AbortController
  private transfer?: AbortController
  private stopped = false
  private dirty = false
  private initialized = false
  private ready = false
  constructor(private client: DrivePort, private dir: string, private ui: FileActions,
    private wait = (ms: number, signal: AbortSignal) => sleep(ms, undefined, { signal })) {}
  private get current() { return this.folders[this.folders.length - 1].id }
  private state(): DriveState {
    return { ready: this.ready, connected: this.client.connected, busy: this.busy, error: this.error, space: this.space,
      folders: this.folders.map(f => f.name), items: this.entries.map(e => e.row), tasks: this.jobs.map(j => ({ ...j.task })) }
  }
  stop() {
    this.stopped = true
    this.auth?.abort()
    this.transfer?.abort()
    this.client.stop()
  }
  private async list(folder: string, signal?: AbortSignal) {
    const raw: {ID?: string, Name: string, Size: number, ModTime: string, IsDir: boolean}[] =
      JSON.parse(await this.client.execute(['lsjson','until:','--no-mimetype'], folder, { signal }))
    const counts = new Map<string, number>()
    for (const file of raw) counts.set(file.Name, (counts.get(file.Name) || 0) + 1)
    return raw.map(file => ({
      remoteId: file.ID || '',
      row: {
        id: randomUUID(), name: file.Name, folder: file.IsDir, size: file.Size, modified: file.ModTime,
        ambiguous: file.IsDir ? !file.ID : !safeSegment(file.Name) || counts.get(file.Name)! > 1
      } satisfies DriveItem
    }))
  }
  private async refresh(folders = this.folders, space = false) {
    this.busy = 'listing'
    const entries = await this.list(folders[folders.length - 1].id)
    this.folders = folders
    this.entries = entries
    this.ready = true
    if (space) {
      try {
        const { used, total } = JSON.parse(await this.client.execute(['about','until:','--json'], '', { timeout: 15000 }))
        this.space = Number.isFinite(used) ? { used, total: Number(total) || 0 } : undefined
      } catch { this.space = undefined } // A quota lookup never hides an otherwise usable directory.
    }
  }
  private async run(busy: DriveState['busy'], fn: () => Promise<void>) {
    this.busy = busy
    this.error = ''
    try { await fn() }
    catch (e) { this.error = errorText(e) }
    finally { this.busy = ''; this.pump() }
  }
  private async login(custom: boolean) {
    const path = custom ? (await this.ui.pick(true))[0] : undefined
    if (custom && !path) return
    this.busy = 'auth'
    this.auth = new AbortController()
    try { await this.client.connect(this.auth.signal, path) }
    catch (e) { if (!this.auth.signal.aborted) throw e; return }
    finally { this.auth = undefined }
    this.initialized = true
    await this.refresh(this.folders, true)
  }
  private async enqueue(paths: string[]) {
    if (!paths.length) return
    if (paths.length > 200) throw fail('一次最多排队 200 个文件')
    const sameSource = (job: Job, path: string) => job.task.direction === 'upload' &&
      job.folder === this.current && job.local.toLowerCase() === path.toLowerCase()
    const occupied = new Set(this.entries.map(e => fold(e.row.name)))
    for (const job of this.jobs) if (job.folder === this.current && job.task.direction === 'upload' &&
      (running(job) || job.task.status === 'complete')) occupied.add(fold(job.task.name))
    const files: Job[] = []
    for (const path of new Set(paths)) {
      const info = typeof path === 'string' && isAbsolute(path) ? await stat(path) : undefined
      if (!info?.isFile()) throw fail('仅支持上传文件，请选择文件夹内的文件')
      if (this.jobs.some(j => running(j) && sameSource(j, path)) || files.some(j => sameSource(j, path))) continue
      const original = basename(path)
      let name = original, i = 0
      while (occupied.has(fold(name))) name = numbered(original, ++i)
      occupied.add(fold(name))
      files.push({ local: path, original, modified: info.mtimeMs, folder: this.current, task: { id: randomUUID(), direction: 'upload',
        name, status: 'waiting', done: 0, size: info.size, speed: 0 } })
    }
    if (files.length + this.jobs.filter(running).length > 200) throw fail('一次最多排队 200 个文件')
    // Re-selecting a failed file replaces its old error, never an in-flight or completed transfer.
    this.jobs = this.jobs.filter(j => !['cancelled','failed'].includes(j.task.status) || !files.some(f => sameSource(j, f.local)))
    this.jobs.push(...files)
  }
  private pump() {
    if (this.stopped || this.transfer || this.busy) return
    const job = this.jobs.find(j => j.task.status === 'waiting')
    if (!job) {
      if (this.dirty) {
        this.dirty = false
        void this.run('listing', () => this.refresh(this.folders, true))
      }
      return
    }
    const abort = this.transfer = new AbortController()
    job.task.status = 'active'
    void this.transferWithRetry(job, abort.signal).then(() => {
      job.task.status = 'complete'
      if (job.task.direction === 'upload') this.dirty = true
      job.task.done = Math.max(job.task.size, job.task.done)
    }).catch(err => {
      job.task.status = abort.signal.aborted ? 'cancelled' : 'failed'
      if (!abort.signal.aborted) job.task.error = errorText(err)
    }).finally(() => {
      job.task.retry = undefined
      job.task.speed = 0
      this.transfer = undefined
      this.pump()
    })
  }
  private async transferWithRetry(job: Job, signal: AbortSignal) {
    const t = job.task
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted()
      if (t.direction === 'upload') {
        const current = await stat(job.local).catch(() => undefined)
        if (!current?.isFile() || current.size !== t.size || current.mtimeMs !== job.modified)
          throw fail('本机文件已更改或移走，请重新选择文件')
      }
      try {
        return await this.copy(job, signal, attempt)
      } catch (err) {
        const ms = driveRetryDelay(err, attempt)
        if (signal.aborted || ms === undefined || !(err instanceof DriveError) || !err.transient) throw err
        t.speed = 0
        t.retry = { reason: err.transient, at: Date.now() + ms, attempt: attempt + 1, limit: maxDriveRetries }
        // Keep this job active while waiting so queued jobs cannot flood a throttled account.
        await this.wait(ms, signal)
        t.retry = undefined
        t.done = 0
      }
    }
  }
  private async copy(job: Job, signal: AbortSignal, attempt: number) {
    const t = job.task
    const options = { signal, timeout: 0, progress: (done: number, total: number, speed: number) => {
      t.done = done
      if (total > 0 && t.direction === 'download') t.size = total
      t.speed = speed
    } }
    if (t.direction === 'upload') {
      // Large files need fewer requests. On unstable links fall back to smaller chunks.
      const chunk = t.size >= 256 * 1024 ** 2 ? [32,16,8,8][attempt] ?? 8 : 8
      await this.client.execute(['copyto', job.local, 'until:' + t.name, '--immutable', '--drive-chunk-size=' + chunk + 'Mi'], job.folder, options)
      return
    }
    // Recheck the selected Drive ID before resolving the name used by copyto.
    const latest = (await this.list(job.folder, signal)).find(e => e.row.name === job.original)
    if (!latest || latest.row.folder || latest.row.ambiguous || latest.remoteId !== job.remoteId)
      throw fail('云端文件已变更或存在同名文件，请刷新后重新选择')
    signal.throwIfAborted()
    await mkdir(this.dir, { recursive: true })
    const staging = await mkdtemp(join(this.dir, '.until-'))
    const tmp = join(staging, localName(job.original))
    try {
      await this.client.execute(['copyto', 'until:' + job.original, tmp, '--immutable'], job.folder, options)
      signal.throwIfAborted()
      job.local = await publish(tmp, this.dir, job.original)
      t.name = basename(job.local)
    } finally {
      await unlink(tmp).catch(() => {})
      await rmdir(staging).catch(() => {})
    }
  }
  request(action: DriveAction, value = '', paths?: string[]): DriveState {
    if (this.stopped) return this.state()
    if (action === 'state' && this.client.connected && !this.initialized && !this.busy) {
      this.initialized = true
      void this.run('listing', () => this.refresh(this.folders, true))
    }
    if (action === 'state') return this.state()
    if (action === 'web' || action === 'help') {
      void this.ui.external(action === 'web' ? 'https://drive.google.com/drive/my-drive' :
        'https://rclone.org/drive/#making-your-own-client-id').catch(() => { this.error = '无法打开浏览器' })
      return this.state()
    }
    const job = this.jobs.find(j => j.task.id === value)
    if (action === 'cancel') {
      if (this.auth && !value) this.auth.abort()
      if (job?.task.status === 'active') this.transfer?.abort()
      else if (job?.task.status === 'waiting') job.task.status = 'cancelled'
      return this.state()
    }
    if (this.busy) return this.state()
    this.error = ''
    if (!this.client.connected) {
      if (action === 'connect' || action === 'custom') void this.run('picking', () => this.login(action === 'custom'))
      return this.state()
    }
    if (action === 'disconnect' && !this.jobs.some(running)) {
      void this.run('disconnecting', async () => {
        if (!await this.ui.confirm()) return
        await this.client.disconnect()
        this.entries = []; this.jobs = []; this.folders.length = 1
        this.space = undefined; this.initialized = false; this.ready = false
      })
    } else if (action === 'refresh') void this.run('listing', () => this.refresh(this.folders, true))
    else if (action === 'folder') {
      void this.run('picking', async () => { await mkdir(this.dir, { recursive: true }); await this.ui.openFolder(this.dir) })
    } else if (this.ready) {
      const entry = this.entries.find(e => e.row.id === value)
      if (action === 'open' && entry?.row.folder && !entry.row.ambiguous) {
        void this.run('listing', () => this.refresh([...this.folders, { name: entry.row.name, id: entry.remoteId }]))
      } else if (action === 'up' && Number.isInteger(+value) && +value >= 0 && +value < this.folders.length - 1) {
        void this.run('listing', () => this.refresh(this.folders.slice(0, +value + 1)))
      } else if (action === 'mkdir') {
        const name = value.trim()
        if (!safeSegment(name) || name.length > 200 || /[\x00-\x1f]/.test(name)) this.error = '请输入有效的文件夹名称'
        else if (this.entries.some(e => fold(e.row.name) === fold(name))) this.error = '已存在同名文件或文件夹'
        else void this.run('creating', async () => {
          await this.client.execute(['mkdir', 'until:' + name], this.current)
          await this.refresh()
        })
      } else if (action === 'pick') {
        void this.run('picking', async () => this.enqueue(paths ?? await this.ui.pick(false)))
      } else if (action === 'download') {
        const ids = new Set(value.split(','))
        const queued = new Set(this.jobs.filter(j => running(j) && j.task.direction === 'download' &&
          j.folder === this.current).map(j => j.original))
        const selected = this.entries.filter(e => ids.has(e.row.id) && !e.row.folder && !e.row.ambiguous && !queued.has(e.row.name))
        if (selected.length + this.jobs.filter(running).length > 200) this.error = '一次最多排队 200 个文件'
        else {
          for (const entry of selected) {
            this.jobs.push({ local: '', original: entry.row.name, folder: this.current, remoteId: entry.remoteId,
              task: { id: randomUUID(), direction: 'download', name: entry.row.name, size: entry.row.size, done: 0, speed: 0, status: 'waiting' } })
          }
          this.pump()
        }
      } else if (action === 'clear') this.jobs = this.jobs.filter(running)
      else if (job && action === 'retry' && ['cancelled','failed'].includes(job.task.status)) {
        Object.assign(job.task, { status: 'waiting', error: undefined, speed: 0, done: 0 })
        this.pump()
      } else if (action === 'reveal' && job?.task.status === 'complete' && job.task.direction === 'download') this.ui.reveal(job.local)
    }
    return this.state()
  }
}
