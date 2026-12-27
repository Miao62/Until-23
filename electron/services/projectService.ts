import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, parse } from 'node:path'
import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { lstat, realpath } from 'node:fs/promises'
import { Worker } from 'node:worker_threads'
import type { Action, Data } from '../../src/shared/model'
import { dayKey } from '../../src/shared/time'
import {
  emptyUsage, linkKey, projectPeriod, reportFromRecords, type CommitSummary, type Project,
  type ProjectCommand, type ProjectPeriod, type ProjectReport, type ProjectRoster,
  type RecordLink, type Span, type UsageSummary
} from '../../src/shared/projects'
import { readGit } from './projectGit'
import { normalizeDirectory } from './workspaceProof'

type Root = Project & { path: string }
type Registry = { version: 1; roots: Root[]; active: string; links: Record<string, string> }
const blank = (): Registry => ({ version: 1, roots: [], active: '', links: {} })
const MAX_ROOTS = 32

export function cleanProjectName(raw: string) {
  const name = String(raw ?? '').trim().replace(/\s+/g, ' ')
  if (!name || name.length > 48 || /[\x00-\x1f/\\]/.test(name) || name === '未归类') throw Error('项目名需为 1 至 48 个字符')
  return name
}

function decode(raw: string): Registry {
  const value = JSON.parse(raw)
  if (value?.version !== 1 || !Array.isArray(value.roots) || value.roots.length > MAX_ROOTS ||
      !value.links || Array.isArray(value.links) || typeof value.links !== 'object') throw Error()
  const ids = new Set<string>()
  for (const root of value.roots) {
    if (!root || !/^[\da-f-]{36}$/i.test(root.id) || !isAbsolute(root.path) ||
        !normalizeDirectory(root.path) || parse(root.path).root === root.path || ids.has(root.id) ||
        cleanProjectName(root.name) !== root.name) throw Error()
    ids.add(root.id)
  }
  if (value.active !== '' && !ids.has(value.active)) throw Error()
  if (Object.values(value.links).some(id => typeof id !== 'string' || !ids.has(id))) throw Error()
  return value
}

// A small sidecar, scoped to this installation's userData. Nothing is
// inserted into the v1 journal, settings, clipboard or model prompts.
export class ProjectService {
  private readonly file: string
  private registry: Registry = blank()
  private warning = ''
  private readOnly = false
  private closed = false
  private job?: { key: string; stop: AbortController; pending: Promise<ProjectReport> }
  // Only local evidence is cached. Manual changes are reflected immediately
  // without respawning Git and the ledger worker for each assignment.
  private cache?: { key: string; at: number; usage: UsageSummary; git: Record<string, CommitSummary> }
  private picking = false

  constructor(private dataDir: string, private journal: () => Data,
    private pick: () => Promise<string | undefined>, private home = homedir(),
    private allowUsage: () => boolean = () => false) {
    this.file = join(dataDir, 'projects-v1.json')
    if (!existsSync(this.file) && !existsSync(this.file + '.bak')) return
    try { this.registry = decode(readFileSync(this.file, 'utf8')) }
    catch {
      this.readOnly = true
      this.warning = '关联文件损坏，已保留原件，暂时只读。'
      try {
        this.registry = decode(readFileSync(this.file + '.bak', 'utf8'))
        this.readOnly = false
        this.warning = '已从上次备份读取关联，下次修改时将恢复。'
      } catch { /* never overwrite the only copy of a malformed registry */ }
    }
  }

  list(): ProjectRoster {
    return { projects: this.registry.roots.map(({ id, name }) => ({ id, name })), active: this.registry.active,
      warning: this.warning || undefined }
  }

  resetUsage() {
    this.cancelRead()
    this.cache = undefined
  }

  cancelRead() {
    this.job?.stop.abort()
    this.job = undefined
  }

  private save(next: Registry, remove = false) {
    if (this.closed) throw Error('项目轨迹已关闭')
    const payload = JSON.stringify(next)
    decode(payload)
    const write = (file: string, content: string) => {
      const temp = file + '.tmp'
      writeFileSync(temp, content, { mode: 0o600, flush: true })
      if (readFileSync(temp, 'utf8') !== content) throw Error('未能验证本地写入')
      renameSync(temp, file)
    }
    if (this.readOnly) throw Error(this.warning)
    // Save a damaged original without creating a window where neither
    // the registry nor the previous good version can be opened.
    if (this.warning && existsSync(this.file)) copyFileSync(this.file, this.file + '.recovery-' + Date.now())
    // Backup contains no removed directory after a deliberate unlink.
    write(this.file + '.bak', remove || !this.registry.roots.length ? payload : JSON.stringify(this.registry))
    write(this.file, payload)
    if (remove || this.registry.roots.length !== next.roots.length) this.cache = undefined
    this.registry = next
    this.warning = ''
    this.cancelRead()
  }

  private async add() {
    if (this.picking) return
    this.picking = true
    try {
      const selected = await this.pick()
      if (!selected || this.closed) return
      if (!isAbsolute(selected) || !normalizeDirectory(selected) || selected.startsWith('\\\\') ||
          parse(selected).root === selected || normalizeDirectory(selected) === normalizeDirectory(this.home))
        throw Error('请选择具体的本地项目文件夹')
      const path = await realpath(selected)
      if (normalizeDirectory(selected) !== normalizeDirectory(path) || !(await lstat(path)).isDirectory())
        throw Error('请直接选择原始文件夹，不能使用链接或联接点')
      const old = this.registry.roots.find(r => normalizeDirectory(r.path) === normalizeDirectory(path))
      if (old) { this.save({ ...this.registry, active: old.id }); return }
      if (this.registry.roots.length >= MAX_ROOTS) throw Error('已关联 32 个项目，请先解除不再使用的关联')
      const title = basename(path).slice(0, 40)
      const base = title === '未归类' ? '我的项目' : cleanProjectName(title)
      let name = base
      let n = 2
      while (this.registry.roots.some(r => r.name === name)) name = base + ' (' + n++ + ')'
      const root = { id: randomUUID(), name, path }
      this.save({ ...this.registry, roots: [...this.registry.roots, root], active: root.id })
    } finally { this.picking = false }
  }

  async command(command: ProjectCommand) {
    if (this.closed || !command) throw Error('项目操作无效')
    if (command.type === 'list') return this.list()
    if (command.type === 'choose') {
      await this.add()
      return this.list()
    }
    if (!('project' in command) || typeof command.project !== 'string') throw Error('未知项目')
    const id = command.project
    const { roots, links, active } = this.registry
    if (!roots.some(r => r.id === id) && (id || !['activate', 'assign'].includes(command.type))) throw Error('项目未关联')
    switch (command.type) {
      case 'activate':
        if (active !== id) this.save({ ...this.registry, active: id })
        break
      case 'remove': {
        const clean = Object.fromEntries(Object.entries(links).filter(([, value]) => value !== id))
        this.save({ ...this.registry, active: active === id ? '' : active, roots: roots.filter(r => r.id !== id), links: clean }, true)
        break
      }
      case 'rename': {
        const name = cleanProjectName(command.name)
        if (roots.some(r => r.id !== id && r.name === name)) throw Error('请换个名字以区分项目')
        this.save({ ...this.registry, roots: roots.map(r => r.id === id ? { ...r, name } : r) })
        break
      }
      case 'assign': this.assign(command.record, id); break
      default: throw Error('未知项目操作')
    }
    return this.list()
  }

  private assign(record: RecordLink, id: string) {
    const day = this.journal().days[record.day]
    const records = record.kind === 'goal' ? day?.goals : record.kind === 'session' ? day?.sessions : undefined
    if (!record.id || !records?.some(row => row.id === record.id)) throw Error('这条记录已不存在')
    const key = linkKey(record)
    const links = { ...this.registry.links }
    if (id) links[key] = id
    else delete links[key]
    this.save({ ...this.registry, links })
  }

  // Called only after a successful journal commit. A sidecar failure must
  // neither roll it back nor cause the same focus session to be recorded twice.
  recorded(action: Action, previous: Data) {
    if (action.type === 'remove') {
      const key = linkKey({ day: action.key, id: action.id, kind: 'goal' })
      if (Object.hasOwn(this.registry.links, key)) {
        const links = { ...this.registry.links }
        delete links[key]
        this.save({ ...this.registry, links })
      }
      return
    }
    if (action.type !== 'add' && action.type !== 'session') return
    const session = action.type === 'session'
    const project = session ? action.projectId : this.registry.active
    if (!project || !this.registry.roots.some(r => r.id === project)) return
    const day = session ? dayKey(action.end) : action.key
    const kind = session ? 'session' : 'goal'
    const key = session ? 'sessions' : 'goals'
    const entries = this.journal().days[day]?.[key]
    if (!entries || entries.length <= (previous.days[day]?.[key]?.length ?? 0)) return
    this.assign({ day, kind, id: entries[entries.length - 1].id }, project)
  }

  private usage(period: ProjectPeriod, roots: Root[], signal: AbortSignal): Promise<UsageSummary> {
    if (!this.allowUsage() || !roots.length || signal.aborted) return Promise.resolve(emptyUsage())
    const script = join(__dirname, 'usage-worker.cjs').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1')
    return new Promise(resolve => {
      const failed: UsageSummary = { status: 'failed', at: 0, byProject: {} }
      let worker: Worker
      try {
        worker = new Worker(script, { workerData: { projectEvidence: { period, roots, dataDir: this.dataDir, home: this.home } } })
      } catch { resolve(failed); return }
      let done = false
      const cancel = () => finish(failed)
      const finish = (value: UsageSummary) => {
        if (done) return
        done = true
        clearTimeout(timer)
        signal.removeEventListener('abort', cancel)
        void worker.terminate()
        resolve(value)
      }
      const timer = setTimeout(cancel, 10000)
      worker.once('message', finish)
      worker.once('error', cancel)
      worker.once('exit', cancel)
      signal.addEventListener('abort', cancel, { once: true })
    })
  }

  report(day: string, span: Span, force = false) {
    if (this.closed) throw Error('项目轨迹已关闭')
    const period = projectPeriod(day, span)
    const key = [this.allowUsage(), period.start, period.end, span, period.from, new Date().getTimezoneOffset(),
      ...this.registry.roots.map(r => r.id)].join('|')
    if (this.job?.key === key && !force) return this.job.pending
    this.cancelRead()
    const cached = this.cache
    if (!force && cached?.key === key && Date.now() >= cached.at && Date.now() - cached.at < 30000)
      return Promise.resolve(reportFromRecords(period, this.list(), this.registry.links, this.journal().days, cached.usage, cached.git))
    const stop = new AbortController()
    const pending = this.collect(period, stop.signal, key)
      .finally(() => { if (this.job?.stop === stop) this.job = undefined })
    this.job = { key, stop, pending }
    return pending
  }

  private async collect(period: ProjectPeriod, signal: AbortSignal, key: string) {
    const { roots, links } = this.registry
    const roster = this.list()
    const git: Record<string, CommitSummary> = {}
    const todo = [...roots]
    const runner = async () => {
      while (todo.length && !signal.aborted) {
        const root = todo.shift()!
        git[root.id] = await readGit(root.path, period, this.dataDir, signal)
      }
    }
    const [usage] = await Promise.all([this.usage(period, roots, signal), runner(), runner()])
    if (signal.aborted) throw Error('项目记录已更新，请刷新')
    this.cache = { key, at: Date.now(), usage, git }
    return reportFromRecords(period, roster, links, this.journal().days, usage, git)
  }

  stop() {
    this.closed = true
    this.cancelRead()
    this.cache = undefined
  }
}
