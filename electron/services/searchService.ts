import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { opendir, lstat } from 'node:fs/promises'
import { Worker } from 'node:worker_threads'
import { homedir } from 'node:os'
import { extname, join } from 'node:path'
import type { Config, SearchFilter, SearchItem, SearchSort, SearchState } from '../../src/shared/studio'

const FILTER_PREFIX: Record<SearchFilter, string> = {
  all: '',
  folder: 'folder: ',
  doc: 'ext:pdf;doc;docx;xls;xlsx;ppt;pptx;md;txt;csv;epub ',
  code: 'ext:ts;tsx;js;jsx;py;cs;cpp;c;h;java;go;rs;json;yaml;yml;html;css;sql;sh;ps1 ',
  media: 'ext:png;jpg;jpeg;webp;gif;svg;mp4;mkv;mov;mp3;flac;wav ',
  archive: 'ext:zip;rar;7z;tar;gz;iso '
}

const FILTER_EXTS: Record<Exclude<SearchFilter, 'all' | 'folder'>, Set<string>> = {
  doc: new Set(['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.md', '.txt', '.csv', '.epub']),
  code: new Set(['.ts', '.tsx', '.js', '.jsx', '.py', '.cs', '.cpp', '.c', '.h', '.java', '.go', '.rs', '.json', '.yaml', '.yml', '.html', '.css', '.sql', '.sh', '.ps1']),
  media: new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.mp4', '.mkv', '.mov', '.mp3', '.flac', '.wav']),
  archive: new Set(['.zip', '.rar', '.7z', '.tar', '.gz', '.iso'])
}

const SORT_CODE: Record<SearchSort, number> = {
  modified: 14,
  name: 1,
  size: 6
}

const IGNORED_DIRS = new Set([
  'node_modules', '.git', '.svn', '$recycle.bin', 'system volume information',
  'windows', 'programdata', 'appdata', 'obj', 'bin', '__pycache__', '.cache'
])

export function buildEverythingQuery(raw: string, filter: SearchFilter): string {
  const trimmed = raw.trim()
  const prefix = FILTER_PREFIX[filter] || ''
  return (prefix + trimmed).trim()
}

export function findEverythingExe(configured?: string): string {
  const candidates = [
    configured,
    'C:\\Program Files\\Everything\\Everything.exe',
    'C:\\Program Files (x86)\\Everything\\Everything.exe',
    join(process.env.LOCALAPPDATA || '', 'Programs', 'Everything', 'Everything.exe')
  ]
  for (const c of candidates) {
    if (c && existsSync(c)) return c
  }
  return ''
}

function defaultLocalRoots(): string[] {
  const home = homedir()
  const roots = [
    join(home, 'Desktop'),
    join(home, 'Documents'),
    join(home, 'Downloads'),
    join(home, 'Pictures')
  ]
  return roots.filter(r => existsSync(r))
}

function matchesBuiltinFilter(name: string, isFolder: boolean, filter: SearchFilter): boolean {
  if (filter === 'all') return true
  if (filter === 'folder') return isFolder
  if (isFolder) return false
  return FILTER_EXTS[filter].has(extname(name).toLowerCase())
}

type SearchOptions = Pick<SearchState, 'filter' | 'sort' | 'matchCase' | 'regex' | 'matchPath'>
type Candidate = Pick<SearchItem, 'name' | 'dir' | 'path' | 'isFolder'>
const limit = 6500

function matcher(rawQuery: string, opts: SearchOptions) {
  const raw = rawQuery.trim()
  const tokens = (opts.matchCase ? raw : raw.toLowerCase()).split(/\s+/).filter(Boolean)
  const rules = tokens.map(tok => {
    if (tok.startsWith('*.') && tok.length > 2) return (text: string) => text.endsWith(tok.slice(1))
    if (tok.startsWith('ext:')) {
      const extensions = new Set(tok.slice(4).split(';').filter(Boolean).map(e => '.' + e.replace(/^\./, '')))
      return (_: string, name: string) => extensions.has(extname(name).toLowerCase())
    }
    return (text: string) => text.includes(tok)
  })
  return (entry: Candidate) => {
    const hay = opts.matchPath ? entry.path : entry.name
    const target = opts.matchCase ? hay : hay.toLowerCase()
    return rules.every(rule => rule(target, entry.name))
  }
}

// Search is opt-in and bounded. Keep only names from the last completed walk
// while the user types. Refresh metadata independently and never read content.
export class BuiltinIndex {
  private snapshot?: { key: string; entries: Candidate[]; expires: number }
  private details = new Map<string, { item: SearchItem; expires: number }>()
  private expires?: NodeJS.Timeout
  private cancel?: () => void
  private generation = 0

  async names(roots: string[], stale: () => boolean) {
    const key = JSON.stringify(roots)
    const now = Date.now()
    if (this.snapshot?.key === key && now < this.snapshot.expires && this.snapshot.expires - now <= 3000) return this.snapshot.entries
    const generation = this.generation
    const entries: Candidate[] = []
    let visited = 0
    const done = () => generation !== this.generation || stale() || visited >= limit
    const walk = async (dir: string, depth: number) => {
      if (done()) return
      const subdirs: string[] = []
      try {
        const stream = await opendir(dir, { bufferSize: 128 })
        for await (const ent of stream) {
          if (done()) break
          visited++
          const name = ent.name, isFolder = ent.isDirectory()
          if (ent.isSymbolicLink() || (isFolder && IGNORED_DIRS.has(name.toLowerCase()))) continue
          const path = join(dir, name)
          entries.push({ name, dir, path, isFolder })
          if (isFolder && depth < 4) subdirs.push(path)
        }
      } catch { /* Access denied or volume removed while searching. */ }
      for (const sub of subdirs) {
        if (done()) return
        await walk(sub, depth + 1)
      }
    }
    await Promise.all(roots.map(async root => {
      try {
        if ((await lstat(root)).isDirectory()) await walk(root, 0)
      } catch { /* unavailable root */ }
    }))
    if (generation !== this.generation || stale()) return []
    this.snapshot = { key, entries, expires: Date.now() + 3000 }
    this.details.clear()
    clearTimeout(this.expires)
    this.expires = setTimeout(() => {
      this.snapshot = undefined
      this.details.clear()
    }, 4500)
    this.expires.unref()
    return entries
  }

  // A user-supplied regular expression can backtrack for seconds. Keep that
  // work off the window thread. The worker receives names, never file contents.
  async matchRegex(entries: Candidate[], raw: string, opts: SearchOptions) {
    this.cancel?.()
    const worker = new Worker(
      "const { parentPort, workerData: d } = require('node:worker_threads');" +
      "try { const re = new RegExp(d.raw,d.flags); parentPort.postMessage(d.values.map(s=>re.test(s))) }" +
      "catch { parentPort.postMessage([]) }",
      { eval: true, workerData: { values: entries.map(e => opts.matchPath ? e.path : e.name), raw, flags: opts.matchCase ? '' : 'i' } }
    )
    return new Promise<Candidate[]>(resolve => {
      const finish = (hits: boolean[] = []) => {
        if (this.cancel !== cancel) return
        clearTimeout(timeout)
        this.cancel = undefined
        void worker.terminate()
        resolve(entries.filter((_, i) => hits[i]))
      }
      const cancel = this.cancel = () => finish()
      const timeout = setTimeout(cancel, 1000)
      worker.once('message', finish)
      worker.once('error', cancel)
      worker.once('exit', cancel)
    })
  }

  async item(entry: Candidate): Promise<SearchItem> {
    const cached = this.details.get(entry.path)
    if (cached && cached.expires > Date.now() && cached.expires - Date.now() <= 1000) return cached.item
    const generation = this.generation
    try {
      const st = await lstat(entry.path)
      const item = { ...entry, size: entry.isFolder ? -1 : st.size, modified: Math.round(st.mtimeMs) }
      if (generation === this.generation && this.details.size < limit)
        this.details.set(entry.path, { item, expires: Date.now() + 1000 })
      return item
    } catch { return { ...entry, size: -1, modified: 0 } }
  }

  stop() {
    this.generation++
    clearTimeout(this.expires)
    this.cancel?.()
    this.snapshot = undefined
    this.details.clear()
  }
}

export async function runBuiltinSearch(
  rawQuery: string, opts: SearchOptions, roots = defaultLocalRoots(),
  isStale: () => boolean = () => false, index = new BuiltinIndex()
): Promise<{ total: number; items: SearchItem[] }> {
  const names = await index.names(roots, isStale)
  if (isStale()) return { total: 0, items: [] }
  const candidates = names.filter(e => matchesBuiltinFilter(e.name, e.isFolder, opts.filter))
  const hits = opts.regex && rawQuery.trim()
    ? await index.matchRegex(candidates, rawQuery.trim(), opts)
    : candidates.filter(matcher(rawQuery, opts))
  const found: SearchItem[] = []
  for (let i = 0; i < Math.min(180, hits.length); i += 12) {
    if (isStale()) return { total: 0, items: [] }
    found.push(...await Promise.all(hits.slice(i, i + 12).map(entry => index.item(entry))))
  }
  found.sort((a, b) => {
    if (opts.sort === 'name') return a.name.localeCompare(b.name, 'zh-CN')
    if (opts.sort === 'size') return b.size - a.size
    return b.modified - a.modified
  })
  return { total: hits.length, items: found.slice(0, 80) }
}

export class SearchService {
  state: SearchState = {
    query: '',
    filter: 'all',
    sort: 'modified',
    matchCase: false,
    regex: false,
    matchPath: false,
    ready: true,
    loading: false,
    busy: false,
    elapsedMs: 0,
    total: 0,
    items: [],
    error: '',
    engine: 'builtin',
    exePath: ''
  }
  private child: ChildProcessWithoutNullStreams | null = null
  private buffer = ''
  private index = new BuiltinIndex()
  private watchdog?: NodeJS.Timeout
  private reqId = 0
  private pendingAt = new Map<number, number>()
  private retryTimer?: NodeJS.Timeout
  private autoStarted = false
  private interrupted = false
  private closed = false

  constructor(private toolsDir: string, private config: () => Config, private changed: () => void) {}

  private helperPath() {
    return join(this.toolsDir, 'everything-ipc.exe')
  }

  ensureReady() {
    if (this.interrupted) {
      this.interrupted = false
      this.query(this.state.query)
      return
    }
    this.state.exePath = this.config().everythingEnabled ? findEverythingExe(this.config().everything) : ''
    if (this.state.exePath && existsSync(this.helperPath())) {
      this.ensureWorker()
      if (this.state.engine !== 'everything' && !this.state.busy) {
        void this.query(this.state.query)
      }
    } else {
      if (this.child || this.pendingAt.size || this.state.engine === 'everything') {
        this.autoStarted = false
        this.suspend()
        void this.query(this.state.query)
      }
      this.state.engine = 'builtin'
      this.state.ready = true
      this.state.loading = false
      this.state.error = ''
      this.changed()
    }
  }

  startEverything() {
    const exe = this.config().everythingEnabled ? findEverythingExe(this.config().everything) : ''
    this.state.exePath = exe
    if (!exe) return false
    try {
      const p = spawn(exe, ['-startup'], { detached: true, stdio: 'ignore', windowsHide: true })
      p.once('error', () => {
        if (this.closed) return
        this.state.loading = false
        this.state.error = 'Everything 启动失败，继续使用内置快搜'
        this.changed()
      })
      p.unref()
      this.state.loading = true
      this.scheduleRetry(1500)
      this.changed()
      return true
    } catch {
      return false
    }
  }

  private ensureWorker() {
    if (this.closed) return false
    if (this.child) return true
    const helper = this.helperPath()
    if (!existsSync(helper)) return false
    try {
      const child = spawn(helper, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
      this.child = child
      this.buffer = ''
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        if (child !== this.child || this.closed) return
        this.buffer += chunk
        if (this.buffer.length > 2_000_000) { this.discardChild(); return }
        let idx: number
        while ((idx = this.buffer.indexOf('\n')) >= 0) {
          const line = this.buffer.slice(0, idx).trim()
          this.buffer = this.buffer.slice(idx + 1)
          if (!line) continue
          try {
            this.handleEverythingResponse(JSON.parse(line))
          } catch { /* ignore */ }
        }
      })
      child.stderr.resume()
      child.stdin.on('error', () => { if (this.child === child) this.discardChild() })
      child.on('exit', () => { if (this.child === child) this.child = null })
      child.on('error', () => { if (this.child === child) this.child = null })
      return true
    } catch {
      return false
    }
  }

  private scheduleRetry(ms: number) {
    clearTimeout(this.retryTimer)
    if (this.closed) return
    this.retryTimer = setTimeout(() => {
      if (!this.closed && this.state.engine !== 'everything') void this.query(this.state.query)
    }, ms)
  }

  private handleEverythingResponse(resp: {
    id?: number
    ok?: boolean
    ready?: boolean
    loading?: boolean
    total?: number
    items?: SearchItem[]
  }) {
    const id = Number(resp.id ?? 0)
    const started = this.pendingAt.get(id)
    if (started) this.pendingAt.delete(id)
    if (id !== this.reqId || this.closed) return
    clearTimeout(this.watchdog)

    if (resp.ok) {
      this.state.busy = false
      this.state.ready = true
      this.state.loading = false
      this.state.engine = 'everything'
      this.state.error = ''
      this.state.elapsedMs = started ? Math.max(1, Date.now() - started) : 0
      this.state.total = Number(resp.total ?? 0)
      this.state.resultRevision = id
      this.state.items = Array.isArray(resp.items) ? resp.items : []
      clearTimeout(this.retryTimer)
      this.changed()
      return
    }

    // Everything installed but not running yet -> silently start once AND serve instant builtin search in the meantime!
    if (this.state.exePath && !this.autoStarted) {
      this.autoStarted = true
      this.startEverything()
    }
    void this.executeBuiltin(id)
  }

  private async executeBuiltin(id: number) {
    const started = Date.now()
    const res = await runBuiltinSearch(
      this.state.query,
      {
        filter: this.state.filter,
        sort: this.state.sort,
        matchCase: this.state.matchCase,
        regex: this.state.regex,
        matchPath: this.state.matchPath
      },
      defaultLocalRoots(),
      () => this.closed || id < this.reqId, this.index
    ).catch(() => ({ total: 0, items: [] }))
    if (this.closed || id < this.reqId) return
    this.state.busy = false
    this.state.ready = true
    this.state.loading = false
    this.state.engine = 'builtin'
    this.state.error = ''
    this.state.elapsedMs = Math.max(1, Date.now() - started)
    this.state.total = res.total
    this.state.resultRevision = id
    this.state.items = res.items
    this.changed()
  }

  query(
    rawQuery: string,
    opts?: { filter?: SearchFilter; sort?: SearchSort; matchCase?: boolean; regex?: boolean; matchPath?: boolean }
  ) {
    if (this.closed) return
    clearTimeout(this.watchdog)
    this.pendingAt.clear()
    this.interrupted = false
    this.state.query = rawQuery
    if (opts?.filter) this.state.filter = opts.filter
    if (opts?.sort) this.state.sort = opts.sort
    if (opts?.matchCase !== undefined) this.state.matchCase = opts.matchCase
    if (opts?.regex !== undefined) this.state.regex = opts.regex
    if (opts?.matchPath !== undefined) this.state.matchPath = opts.matchPath
    this.state.exePath = this.config().everythingEnabled ? findEverythingExe(this.config().everything) : ''

    const id = ++this.reqId
    this.state.busy = true
    this.changed()

    if (this.state.exePath && existsSync(this.helperPath()) && this.ensureWorker() && this.child?.stdin.writable) {
      this.pendingAt.set(id, Date.now())
      this.watchdog = setTimeout(() => {
        if (this.closed || id !== this.reqId) return
        this.discardChild()
        void this.executeBuiltin(id)
      }, 2500)
      const flags = (this.state.matchCase ? 1 : 0) | (this.state.matchPath ? 4 : 0) | (this.state.regex ? 8 : 0)
      const composed = buildEverythingQuery(this.state.query, this.state.filter)
      try {
        this.child.stdin.write(JSON.stringify({ id, q: composed, max: 80, flags, sort: SORT_CODE[this.state.sort] }) + '\n')
        return
      } catch { clearTimeout(this.watchdog) }
    }

    void this.executeBuiltin(id)
  }

  private discardChild() {
    if (this.child) {
      try { this.child.kill() } catch { /* already exited */ }
      this.child = null
    }
    this.buffer = ''
  }

  suspend() {
    clearTimeout(this.retryTimer)
    clearTimeout(this.watchdog)
    this.reqId++
    this.pendingAt.clear()
    this.index.stop()
    this.discardChild()
    if (this.state.busy || this.state.loading) {
      if (this.state.busy) this.interrupted = true
      this.state.busy = this.state.loading = false
      if (!this.closed) this.changed()
    }
  }

  stop() {
    this.closed = true
    this.suspend()
  }
}
