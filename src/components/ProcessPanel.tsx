import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import {
  ArrowDown, ArrowUp, ChevronsUpDown, CircleAlert, FolderOpen, Layers3,
  LoaderCircle, LockKeyhole, Monitor, Pause, Play, RefreshCw, Search, Shield, Square, X
} from 'lucide-react'
import { appName } from '../shared/telemetry'
import { formatStarted, kindLabel, selectTasks, taskKey, type TaskRow, type TaskSort } from '../shared/processes'
import './ProcessPanel.css'

const groups = ['all', 'app', 'background', 'system'] as const
const labels = { all: '全部', ...kindLabel }
const columns = [
  ['name', '进程名称'], ['pid', 'PID'], ['cpu', 'CPU'], ['memMb', '内存'], ['threads', '线程'], ['started', '启动时间']
] as const
const icons = { app: Monitor, background: Layers3, system: Shield }
const ROW_HEIGHT = 40
const HEAD_HEIGHT = 38
const BUFFER_ROWS = 5
const protectedText = { system: '系统进程', protected: '受保护进程', access: '权限不足', '': '' }
const errorText = (e: unknown) => String(e instanceof Error ? e.message : e).replace(/^.*?Error: /, '')
const shortSize = (n: number) => n < 1024 ? n.toFixed(1) + ' MB' : (n / 1024).toFixed(2) + ' GB'

const TaskIcon = memo(function TaskIcon({ pid, started, kind, local }: Pick<TaskRow, 'pid' | 'started' | 'kind' | 'local'>) {
  const holder = useRef<HTMLElement>(null)
  const [image, setImage] = useState('')
  const Icon = icons[kind]
  useEffect(() => {
    if (!local || kind === 'system' || !holder.current) return
    let disposed = false
    const observer = new IntersectionObserver(entries => {
      if (disposed || !entries.some(entry => entry.isIntersecting)) return
      observer.disconnect()
      void window.until.processIcon({ pid, started }).then(data => {
        if (data && !disposed) setImage(data)
      }).catch(() => {})
    })
    observer.observe(holder.current)
    return () => { disposed = true; observer.disconnect() }
  }, [pid, started, kind, local])
  return <i ref={holder} data-kind={kind} aria-hidden="true">
    {image ? <img src={image} alt="" draggable={false}/> : <Icon size={14}/>}
  </i>
})

export const ProcessPanel = memo(function ProcessPanel({ initialQuery, active, notify }: {
  initialQuery: string; active: boolean; notify?: (msg: string) => void
}) {
  const [tasks, setTasks] = useState<TaskRow[]>([])
  const [query, setQuery] = useState(initialQuery)
  const [group, setGroup] = useState<(typeof groups)[number]>('all')
  const [sort, setSort] = useState<TaskSort>('memMb')
  const [desc, setDesc] = useState(true)
  const [selected, setSelected] = useState('')
  const [paused, setPaused] = useState(false)
  const [updated, setUpdated] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [ending, setEnding] = useState(false)
  const list = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const inFlight = useRef<Promise<void> | null>(null)
  const mounted = useRef(false)
  const endingRef = useRef(false)

  const refresh = useCallback((manual = false) => {
    if (inFlight.current) return inFlight.current
    if (manual) setBusy(true)
    const result = window.until.listProcesses().then(rows => {
      if (!mounted.current) return
      setTasks(rows)
      setSelected(key => key && rows.some(p => taskKey(p) === key) ? key : '')
      setUpdated(new Date().toLocaleTimeString('en-GB'))
      setError('')
    }).catch(e => { if (mounted.current) setError(errorText(e)) }).finally(() => {
      inFlight.current = null
      if (mounted.current) setBusy(false)
    })
    inFlight.current = result
    return result
  }, [])

  useEffect(() => {
    mounted.current = true
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.ctrlKey && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        search.current?.focus()
        search.current?.select()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => { mounted.current = false; window.removeEventListener('keydown', onKey) }
  }, [])

  useEffect(() => {
    if (!active || paused || ending) return
    let timer: number | undefined
    function sync() {
      if (timer) window.clearInterval(timer)
      if (document.hidden) return
      void refresh()
      timer = window.setInterval(() => void refresh(), 1000)
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', sync) }
  }, [active, paused, ending, refresh])

  const rows = useMemo(() => selectTasks(tasks, query, group, sort, desc), [tasks, query, group, sort, desc])
  const current = selected ? rows.find(p => taskKey(p) === selected) : undefined
  const counts = useMemo(() => {
    const n = { all: tasks.length, app: 0, background: 0, system: 0 }
    for (const row of tasks) n[row.kind]++
    return n
  }, [tasks])
  const maxMemory = useMemo(() => tasks.reduce((v, p) => Math.max(v, p.memMb), 1), [tasks])
  // Render just the viewport plus overscan. Retain the selected row by task identity,
  // not by position: a CPU sort can reorder the list while a key is held down.
  const [viewport, setViewport] = useState({ first: 0, count: 16 })
  const focusNext = useRef(false)
  const measure = useCallback(() => {
    const el = list.current
    if (!el) return
    const first = Math.max(0, Math.floor(el.scrollTop / ROW_HEIGHT))
    const count = Math.max(1, Math.ceil((el.clientHeight - HEAD_HEIGHT) / ROW_HEIGHT))
    setViewport(old => old.first === first && old.count === count ? old : { first, count })
  }, [])
  useLayoutEffect(() => {
    const observer = new ResizeObserver(measure)
    observer.observe(list.current!)
    return () => observer.disconnect()
  }, [measure])
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0
    measure()
  }, [sort, desc, group, query, measure])
  const first = Math.min(viewport.first, Math.max(0, rows.length - viewport.count))
  const from = Math.max(0, first - BUFFER_ROWS)
  const to = Math.min(rows.length, first + viewport.count + BUFFER_ROWS + 1)
  const selectedIndex = current ? rows.indexOf(current) : -1
  const positions = Array.from({ length: to - from }, (_, i) => i + from)
  if (selectedIndex >= 0 && (selectedIndex < from || selectedIndex >= to)) positions.push(selectedIndex)
  useLayoutEffect(() => {
    if (!focusNext.current) return
    focusNext.current = false
    list.current?.querySelector<HTMLButtonElement>('.pm-row[aria-pressed=true]')?.focus({ preventScroll: true })
  })

  const changeQuery = (s: string) => { setQuery(s); setSelected('') }
  function order(key: TaskSort) {
    setDesc(sort === key ? !desc : key !== 'name' && key !== 'pid')
    setSort(key)
  }
  function move(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = e.key === 'ArrowDown' ? index + 1 : e.key === 'ArrowUp' ? index - 1 :
      e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : -1
    if (!rows[next]) return
    e.preventDefault()
    const el = list.current!
    const top = next * ROW_HEIGHT
    const bottom = top + ROW_HEIGHT + HEAD_HEIGHT - el.clientHeight
    el.scrollTop = Math.max(bottom, Math.min(el.scrollTop, top))
    measure()
    focusNext.current = true
    setSelected(taskKey(rows[next]))
  }
  async function finish(task: TaskRow) {
    if (task.reason || endingRef.current) return
    endingRef.current = true
    setEnding(true)
    try {
      const done = await window.until.endProcess({ pid: task.pid, started: task.started })
      if (done) {
        setSelected('')
        notify?.('已结束 ' + task.name + '（PID ' + task.pid + '）')
      }
    } catch (e) { notify?.(errorText(e)) }
    finally {
      endingRef.current = false
      if (mounted.current) {
        if (inFlight.current) await inFlight.current
        setEnding(false)
        if (paused) void refresh()
      }
    }
  }
  function reveal(task: TaskRow) {
    void window.until.revealProcess({ pid: task.pid, started: task.started }).catch(e => notify?.(errorText(e)))
  }

  return <section className="pm" aria-label="进程管理">
    <div className="pm-toolbar">
      <div className="pm-filters" aria-label="筛选进程">
        {groups.map(g => <button key={g} aria-pressed={group === g} onClick={() => { setGroup(g); setSelected('') }}>
          {labels[g]} <span>{counts[g]}</span>
        </button>)}
      </div>
      <label className="pm-search">
        <Search size={14} />
        <input ref={search} value={query} onChange={e => changeQuery(e.target.value)} onKeyDown={e => {
          if (e.key === 'Escape' && query) { e.stopPropagation(); changeQuery('') }
        }} placeholder="搜索名称或 PID" aria-label="搜索进程名称或 PID" title="搜索进程名称或 PID（Ctrl + F）" />
        {query && <button aria-label="清空搜索" onClick={() => { changeQuery(''); search.current?.focus() }}><X size={13} /></button>}
      </label>
      <button className="subtle pm-pause" disabled={ending} aria-pressed={paused} onClick={() => setPaused(!paused)}
        title={paused ? '恢复每秒刷新' : '暂停列表自动刷新'}>
        {paused ? <Play size={13}/> : <Pause size={13}/>}{paused ? '继续刷新' : '暂停刷新'}
      </button>
      <button className="subtle pm-refresh" title="刷新进程列表" aria-label="刷新进程列表" disabled={busy || ending}
        onClick={() => void refresh(true)}><RefreshCw size={14} className={busy ? 'spin' : ''}/></button>
    </div>
    {error && <p className="pm-error" role="status"><CircleAlert size={14}/>{error} {updated && '· 显示上次列表'}</p>}
    <div className="pm-table">
      <div ref={list} className="pm-scroll">
        <div className="pm-columns pm-head">
          {columns.map(([key, label]) => {
            const Icon = sort !== key ? ChevronsUpDown : desc ? ArrowDown : ArrowUp
            return <button key={key} data-col={key} aria-pressed={sort === key}
              aria-label={label + (sort === key ? desc ? '，当前降序' : '，当前升序' : '，点击排序')}
              onClick={() => order(key)}>{label}<Icon size={12}/></button>
          })}
        </div>
        <div style={{ height: rows.length * ROW_HEIGHT, position: 'relative' }}>
        {positions.map(i => {
          const p = rows[i]
          const key = taskKey(p), active = key === selected
          const lock = protectedText[p.reason]
          const friendly = appName(p.name)
          const extra = friendly.toLowerCase() !== p.name.replace(/\.exe$/i, '').toLowerCase()
          return <button key={key} className="pm-columns pm-row" aria-pressed={active}
            style={{ position: 'absolute', top: i * ROW_HEIGHT, left: 0 }}
            title={[p.name, 'PID ' + p.pid, labels[p.kind], lock].filter(Boolean).join(' · ')}
            tabIndex={active || (!current && i === first) ? 0 : -1} onKeyDown={e => move(e, i)}
            onClick={() => setSelected(key)}>
            <span className="pm-app"><TaskIcon kind={p.kind} pid={p.pid} started={p.started} local={p.local}/>
              <b>{p.name}</b>{extra && <small>{friendly}</small>}
              {lock && <LockKeyhole size={12} aria-label={lock}/>}</span>
            <span className="pm-number">{p.pid}</span>
            <span className="pm-load pm-cpu">
              <i style={{ width: (p.cpu ?? 0) + '%' }}/>{p.cpu == null ? '—' : p.cpu.toFixed(1) + '%'}
            </span>
            <span className="pm-load pm-ram"><i style={{ width: p.memMb / maxMemory * 100 + '%' }}/>{shortSize(p.memMb)}</span>
            <span data-col="threads">{p.threads}</span>
            <span data-col="started">{formatStarted(p.started)}</span>
          </button>
        })}
        </div>
        {!rows.length && <div className="pm-empty">
          {!updated && !error ? <><LoaderCircle className="spin" size={20}/>正在读取进程…</> :
            error && !tasks.length ? '暂时无法读取进程列表' : <><Search size={20}/>没有匹配的进程
              <button onClick={() => { changeQuery(''); setGroup('all') }}>清除筛选</button></>}
        </div>}
      </div>
      <div className="pm-footer">
        <div className="pm-info">
          {current ? <>
            <b>{current.name} · PID {current.pid}</b>
            <small>{kindLabel[current.kind]} · {current.reason ? protectedText[current.reason] + '，仅可查看' : formatStarted(current.started) + ' 启动'}</small>
          </> : <>
            <b>{query || group !== 'all' ? rows.length + ' / ' : ''}{tasks.length} 个进程</b>
            <small>{paused ? '已暂停刷新' : '每秒刷新'}{updated && ' · ' + updated}</small>
          </>}
        </div>
        <button className="subtle pm-locate" disabled={!current?.local || ending} onClick={() => current && reveal(current)}
          title="打开文件所在位置" aria-label="打开文件所在位置"><FolderOpen size={14}/><span>打开文件位置</span></button>
        <button className="pm-end" disabled={!current || !!current.reason || ending || !!error}
          title={current?.reason ? protectedText[current.reason] : !current ? '请先选择进程' : '确认后仅结束所选 PID'}
          onClick={() => current && void finish(current)}>{ending ? <LoaderCircle className="spin" size={13}/> : <Square size={12} fill="currentColor"/>}结束进程</button>
      </div>
    </div>
  </section>
})
