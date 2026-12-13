import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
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

function matchesBuiltinQuery(
  name: string,
  fullPath: string,
  rawQuery: string,
  opts: { matchCase: boolean; regex: boolean; matchPath: boolean }
): boolean {
  const q = rawQuery.trim()
  if (!q) return true
  const hay = opts.matchPath ? fullPath : name
  if (opts.regex) {
    try { return new RegExp(q, opts.matchCase ? '' : 'i').test(hay) } catch { return false }
  }
  const target = opts.matchCase ? hay : hay.toLowerCase()
  const tokens = q.split(/\s+/).filter(Boolean)
  for (const rawTok of tokens) {
    const tok = opts.matchCase ? rawTok : rawTok.toLowerCase()
    if (tok.startsWith('*.') && tok.length > 2) {
      if (!target.endsWith(tok.slice(1))) return false
    } else if (tok.startsWith('ext:')) {
      const exts = tok.slice(4).split(';').filter(Boolean).map(e => '.' + e.replace(/^\./, ''))
      const ext = extname(name).toLowerCase()
      if (!exts.includes(ext)) return false
    } else if (!target.includes(tok)) {
      return false
    }
  }
  return true
}

export async function runBuiltinSearch(
  rawQuery: string,
  opts: { filter: SearchFilter; sort: SearchSort; matchCase: boolean; regex: boolean; matchPath: boolean },
  roots = defaultLocalRoots(),
  isStale: () => boolean = () => false
): Promise<{ total: number; items: SearchItem[] }> {
  const found: SearchItem[] = []
  let total = 0
  const maxDepth = 4
  const maxVisited = 6500
  let visited = 0

  async function walk(dir: string, depth: number) {
    if (isStale() || depth > maxDepth || visited >= maxVisited) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch { return }

    const subdirs: string[] = []
    for (const ent of entries) {
      if (isStale() || visited >= maxVisited) return
      visited++
      const name = ent.name
      const isFolder = ent.isDirectory()
      if (isFolder && IGNORED_DIRS.has(name.toLowerCase())) continue
      const fullPath = join(dir, name)
      if (matchesBuiltinFilter(name, isFolder, opts.filter) && matchesBuiltinQuery(name, fullPath, rawQuery, opts)) {
        total++
        if (found.length < 180) {
          try {
            const st = await stat(fullPath)
            found.push({
              name,
              dir,
              path: fullPath,
              isFolder,
              size: isFolder ? -1 : st.size,
              modified: Math.round(st.mtimeMs)
            })
          } catch {
            found.push({ name, dir, path: fullPath, isFolder, size: -1, modified: 0 })
          }
        }
      }
      if (isFolder && depth < maxDepth) subdirs.push(fullPath)
    }

    for (const sub of subdirs) {
      if (isStale() || visited >= maxVisited) return
      await walk(sub, depth + 1)
    }
  }

  await Promise.all(roots.map(r => walk(r, 0)))

  found.sort((a, b) => {
    if (opts.sort === 'name') return a.name.localeCompare(b.name, 'zh-CN')
    if (opts.sort === 'size') return b.size - a.size
    return b.modified - a.modified
  })

  return { total, items: found.slice(0, 80) }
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
  private reqId = 0
  private pendingAt = new Map<number, number>()
  private retryTimer?: NodeJS.Timeout
  private autoStarted = false
  private closed = false

  constructor(private toolsDir: string, private config: () => Config, private changed: () => void) {}

  private helperPath() {
    return join(this.toolsDir, 'everything-ipc.exe')
  }

  ensureReady() {
    this.state.exePath = this.config().everythingEnabled ? findEverythingExe(this.config().everything) : ''
    if (this.state.exePath && existsSync(this.helperPath())) {
      this.ensureWorker()
      if (this.state.engine !== 'everything' && !this.state.busy) {
        void this.query(this.state.query)
      }
    } else {
      if (this.child || this.pendingAt.size || this.state.engine === 'everything') {
        this.releaseWorker()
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
        if (child !== this.child) return
        this.buffer += chunk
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
    if (id && id < this.reqId) return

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
      () => this.closed || id < this.reqId
    )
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
      const flags = (this.state.matchCase ? 1 : 0) | (this.state.matchPath ? 4 : 0) | (this.state.regex ? 8 : 0)
      const composed = buildEverythingQuery(this.state.query, this.state.filter)
      try {
        this.child.stdin.write(JSON.stringify({ id, q: composed, max: 80, flags, sort: SORT_CODE[this.state.sort] }) + '\n')
        return
      } catch { /* fall through to builtin */ }
    }

    void this.executeBuiltin(id)
  }

  stop() {
    this.closed = true
    this.releaseWorker()
  }

  private releaseWorker() {
    clearTimeout(this.retryTimer)
    this.pendingAt.clear()
    this.autoStarted = false
    this.reqId++
    if (this.child) {
      try { this.child.kill() } catch { /* ignore */ }
      this.child = null
    }
  }
}
