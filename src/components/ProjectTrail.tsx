import { memo, useEffect, useRef, useState } from 'react'
import {
  Check, ChevronDown, ChevronLeft, ChevronRight, Clock3, Copy, FolderGit2, FolderPlus,
  GitCommitHorizontal, Link2Off, Pencil, RefreshCw, Route, Sparkles, X
} from 'lucide-react'
import { usePageVisible } from './useClock'
import { clock, dayKey } from '../shared/time'
import { linkKey, projectPeriod, shiftDay, type ProjectCommand, type ProjectReport, type ProjectRoster, type ProjectRow, type Span } from '../shared/projects'
import './projectTrail.css'

const formatNumber = new Intl.NumberFormat('zh-CN')
const firstDay = (s: string) => s.slice(5).replace('-', '/')
const clipError = (e: unknown) => String(e).replace(/^.*?Error: /, '').replace(/^.*?Error: /, '')
const status = { ok: '', failed: '读取失败', none: '非仓库', missing: '目录离线', unsupported: '不支持' }

function commitText({ commits }: ProjectRow) {
  if (!commits) return '—'
  return commits.status === 'ok' ? String(commits.count) + (commits.capped ? '+' : '') : status[commits.status]
}

function tokenText(count?: number) {
  if (count == null) return '—'
  if (count >= 1e9) return (count / 1e9).toFixed(2) + 'B'
  if (count >= 1e6) return (count / 1e6).toFixed(2) + 'M'
  if (count >= 1e4) return (count / 1e3).toFixed(1) + 'K'
  return formatNumber.format(count)
}

const ProjectOptions = ({ roster }: { roster: ProjectRoster }) => <>
  <option value="">未归类</option>
  {roster.projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
</>

type TrailProps = {
  aiEnabled: boolean
  today: string
  roster: ProjectRoster
  onRoster: (value: ProjectRoster) => void
  close: () => void
  revision: object
  inProgress?: string
}

export const ProjectTrail = memo(function ProjectTrail({ aiEnabled, today: key, roster, onRoster, close, revision, inProgress }: TrailProps) {
  const visible = usePageVisible()
  const dialog = useRef<HTMLDialogElement>(null)
  const [span, setSpan] = useState<Span>('day')
  const [date, setDate] = useState('')
  const wallDay = dayKey(Date.now())
  const today = wallDay < key ? wallDay : key
  const [expanded, setExpanded] = useState(false)
  const day = !date || date > today ? today : date
  const period = projectPeriod(day, span)
  const [report, setReport] = useState<ProjectReport>()
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [edit, setEdit] = useState('')
  const [name, setName] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [copied, setCopied] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const force = useRef(false)
  const current = roster.projects.find(p => p.id === roster.active)
  const unavailable = busy || loading

  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])

  useEffect(() => {
    if (!visible) return
    let active = true
    setLoading(true)
    setCopied(false)
    setReport(previous => previous?.period.start === period.start && previous.period.end === period.end && previous.period.span === span ? previous : undefined)
    const bypass = force.current
    force.current = false
    void window.until.trajectory(day, span, bypass).then(result => {
      if (active) { setReport(result); setError('') }
    }).catch(() => {
      if (active) { setReport(undefined); setError('本地记录暂时无法读取，请刷新。') }
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [day, span, refresh, roster, revision, visible])

  async function change(command: ProjectCommand) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const next = await window.until.project(command)
      if (command.type === 'remove') setReport(undefined)
      onRoster(next)
      setEdit('')
      setConfirm(false)
    } catch (e) { setError(command.type === 'choose' ? '未能关联。请选择可访问的本地项目原始文件夹。' : clipError(e)) }
    finally { setBusy(false) }
  }

  async function reload(syncUsage: boolean) {
    setBusy(true)
    setError('')
    try {
      if (syncUsage && aiEnabled) await window.until.command({ type: 'usageRefresh' })
      force.current = true
      setRefresh(n => n + 1)
    } catch { setError('统计暂时不可用，请稍后重试。') }
    finally { setBusy(false) }
  }

  const copy = async () => {
    if (!report) return
    try { await navigator.clipboard.writeText(report.summary); setCopied(true) }
    catch { setError('剪贴板暂不可用，可选中摘要手动复制。') }
  }

  const step = span === 'week' ? 7 : 1
  const back = () => setDate(shiftDay(period.start, -step))
  const next = () => {
    const target = shiftDay(period.start, step)
    setDate(target >= today ? '' : target)
  }

  return <dialog ref={dialog} className="project-trail" aria-labelledby="project-heading" onCancel={e => {
    e.preventDefault()
    if (edit) setEdit('')
    else close()
  }} onClick={e => { if (e.target === dialog.current) close() }}>
    <div className="trail-inner">
      <header className="trail-head">
        <div><p className="eyebrow">PROJECT TRAIL</p><h2 id="project-heading">项目轨迹</h2></div>
        <button className="subtle trail-add" disabled={busy} onClick={() => void change({ type: 'choose' })}>
          <FolderPlus size={15}/>关联文件夹
        </button>
        <button className="icon-btn" aria-label="关闭项目轨迹" onClick={close}><X size={16}/></button>
      </header>
      <div className="trail-scroll">
        {roster.warning && <p role="status">{roster.warning}</p>}
        {error && <p role="alert">{error}</p>}
        {roster.projects.length ? <section className="trail-active">
          <label><FolderGit2 size={15}/>当前项目
            <select aria-label="切换当前项目" value={roster.active} disabled={busy}
              onChange={e => void change({ type: 'activate', project: e.target.value })}>
              <ProjectOptions roster={roster}/>
            </select>
          </label>
          <span>{inProgress !== undefined ? '本次专注归入「' + (roster.projects.find(p => p.id === inProgress)?.name ?? '未归类') + '」' : '用于新目标和新专注'}</span>
        </section> : <section className="trail-empty">
          <FolderGit2 size={23}/><div><strong>把今天的工作串起来</strong>
          <p>选择项目文件夹后，新增目标和手动专注会归入当前项目。只在本机核对 Git 提交{aiEnabled ? '和已有用量统计' : ''}，随时可以解除关联。</p></div>
        </section>}
        <nav className="trail-nav" aria-label="选择回看日期">
          <div className="trail-spans">{(['day', 'week'] as const).map(value =>
            <button key={value} aria-pressed={span === value} onClick={() => setSpan(value)}>{value === 'day' ? '按日' : '按周'}</button>
          )}</div>
          <div className="trail-date">
            <button className="icon-btn" aria-label="上一段时间" onClick={back}><ChevronLeft size={15}/></button>
            <button title="回到今天" onClick={() => setDate('')}>{span === 'day' ? (day === today ? '今天 · ' : '') + day :
              period.start.slice(0,4) + ' · ' + firstDay(period.start) + ' – ' + firstDay(period.end)}</button>
            <button className="icon-btn" aria-label="下一段时间" disabled={period.end >= today} onClick={next}><ChevronRight size={15}/></button>
          </div>
          <button className="icon-btn" aria-label="刷新项目记录" disabled={unavailable} onClick={() => void reload(false)}><RefreshCw size={13}/></button>
        </nav>
        {!report ? <div className="trail-loading" role="status">{loading ? '正在核对本地记录…' : '暂时没有可显示的记录'}</div> :
          <>
            <div className="trail-table">
              <div className="trail-line trail-labels"><span>项目</span><span>专注<span className="trail-minutes">/分</span></span><span>已完成</span><span>Git 提交</span><span>AI Token</span></div>
              {report.rows.map(row => {
                const renaming = !!row.id && edit === row.id
                const recent = row.commits?.recent
                return <div key={row.id || '_'} className="trail-record">
                  <div className={'trail-line' + (row.id && row.id === current?.id ? ' selected' : '')}>
                    {row.id ? <button className="trail-project" title={row.name + ' · 修改名称或解除关联'}
                      aria-expanded={renaming} onClick={() => { setEdit(renaming ? '' : row.id); setName(row.name); setConfirm(false) }}>
                      <i/><span>{row.name}</span><Pencil size={11}/>
                    </button> : <span className="trail-unknown">未归类</span>}
                    <span title={row.sessions + ' 段手动专注'}>{row.focus}<small> 分</small></span>
                    <span title={row.goals.join('\n')}>{row.goals.length}<small> 项</small></span>
                    <span title={recent?.length ? recent.map(c => c.hash + ' · ' + new Date(c.at).toLocaleString()).join('\n') :
                      '只读所选项目当前 HEAD 可达的本地提交。外部工作树和链接目录不读取。'}>{commitText(row)}</span>
                    <span title={row.tokens == null ? '尚无用量统计' : formatNumber.format(row.tokens)}>{tokenText(row.tokens)}</span>
                  </div>
                  {renaming && <div className="trail-edit">
                    {confirm ? <><span>解除后记录回到未归类，项目文件不受影响。</span>
                      <button disabled={busy} className="subtle" onClick={() => setConfirm(false)}>取消</button>
                      <button disabled={busy} className="subtle" onClick={() => void change({ type: 'remove', project: row.id })}>确认解除</button></>
                      : <><input aria-label="项目显示名" maxLength={48} value={name} onChange={e => setName(e.target.value)}/>
                        <button className="subtle" disabled={busy || !name.trim()} onClick={() => void change({ type: 'rename', project: row.id, name })}>保存</button>
                        <button className="subtle" disabled={busy} onClick={() => setConfirm(true)}><Link2Off size={13}/>解除关联</button></>}
                  </div>}
                </div>
              })}
            </div>
            <div className="trail-note"><span>{!roster.projects.length ? '未关联时仅显示个人记录' : !aiEnabled ? '已关闭 AI 用量统计' : report.usage.status === 'available'
              ? '用量统计于 ' + new Date(report.usage.at).toLocaleString('zh-CN', { hour12: false }) :
                report.usage.status === 'failed' ? '用量统计暂不可用' : '尚未读取本地用量统计'}</span>
              {aiEnabled && !!roster.projects.length && <button disabled={unavailable} title="刷新额度页的本机用量统计，无需访问项目文件" onClick={() => void reload(true)}>更新用量</button>}
            </div>
            {!!report.records.length && <details className="trail-links" open={expanded} onToggle={e => setExpanded(e.currentTarget.open)}>
              <summary><Route size={14}/>归类专注与目标 <span>{report.records.length} 条</span><ChevronDown size={13}/></summary>
              {expanded && report.records.map(record => <label key={linkKey(record)} className="trail-entry">
                {record.kind === 'session' ? <Clock3 size={13}/> : record.done ? <Check size={13}/> : <i/>}
                <span>{span === 'week' && firstDay(record.day) + ' · '}{record.title}
                  {record.minutes ? ' · ' + record.minutes + ' 分钟' : !record.done ? ' · 未完成' : ''}</span>
                <select aria-label={'归类 ' + record.title} disabled={unavailable} value={record.project}
                  onChange={e => void change({ type: 'assign', project: e.target.value,
                    record: { day: record.day, id: record.id, kind: record.kind } })}><ProjectOptions roster={roster}/></select>
              </label>)}
            </details>}
            <section className="trail-brief">
              <div><b><Sparkles size={14}/>{report.summary.split('\n')[0]}</b>
                <button disabled={unavailable} onClick={copy}>{copied ? <Check size={13}/> : <Copy size={13}/>}{copied ? '已复制' : '复制摘要'}</button></div>
              <p>{report.summary.split('\n').slice(1).join('\n')}</p>
            </section>
          </>}
        <footer><GitCommitHorizontal size={14}/><span>以本地时间 04:00 分日，周一开始。统计当前分支可达的本地提交。仅匹配会话与目录均可核实的用量，其余列入未归类。用量和提交次数仅供参考。</span></footer>
      </div>
    </div>
  </dialog>
})

export const ProjectExcerpt = memo(function ProjectExcerpt({ day, active, open, refreshed }: {
  day: string; active: boolean; open: () => void; refreshed: boolean
}) {
  const visible = usePageVisible()
  const [brief, setBrief] = useState('')
  useEffect(() => {
    if (!visible || !active || refreshed) return
    setBrief('')
    let valid = true
    void window.until.trajectory(day, 'day').then(r => {
      if (valid) setBrief(r.summary.split('\n').slice(1).join('  /  '))
    }).catch(() => { if (valid) setBrief('可打开轨迹重新核对') })
    return () => { valid = false }
  }, [day, active, refreshed, visible])
  return <button className="trail-excerpt" title="打开项目轨迹 · 仅在本机展示" onClick={open}>
    <Route size={14}/><b>项目轨迹</b>
    <span>{active ? brief || '正在整理本地记录…' : '关联项目，回看专注与目标'}</span>
    <ChevronRight size={14}/>
  </button>
})
