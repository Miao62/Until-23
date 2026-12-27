import { usePageVisible } from './useClock'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown, ArrowDownToLine, ArrowUp, ArrowUpFromLine, Check, ChevronDown, ChevronRight, Cloud, CloudUpload,
  Download, ExternalLink, File, FileArchive, FileImage, FileMusic, FileSpreadsheet, FileText, FileVideo,
  Folder, FolderOpen, FolderPlus, HardDrive, LoaderCircle, LockKeyhole, RefreshCw, RotateCcw, Search,
  Unplug, Upload, X
} from 'lucide-react'
import type { DriveAction, DriveItem, DriveState, DriveTask } from '../shared/drive'
import './drive.css'

function size(n: number) {
  if (!Number.isFinite(n) || n < 0) return '—'
  const unit = Math.min(4, Math.floor(Math.log(Math.max(1, n)) / Math.log(1024)))
  return Number((n / 1024 ** unit).toFixed(unit ? 1 : 0)) + ' ' + ['B','KB','MB','GB','TB'][unit]
}
const dateFormat = new Intl.DateTimeFormat('zh-CN', { year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hour12:false })
const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
const progress = (done: number, total: number) => ({ width: (total > 0 ? Math.min(100, 100 * done / total) : 0) + '%' })
function glyph(row: DriveItem) {
  if (row.folder) return <Folder size={18} color="var(--accent)" fill="var(--tint)" />
  const ext = row.name.split('.').pop()?.toLowerCase() || ''
  if (/^(png|gif|jpeg|jpg|webp|avif|heic|svg)$/.test(ext)) return <FileImage size={17} color="#ac91e3" />
  if (/^(csv|xls|xlsx|ods)$/.test(ext)) return <FileSpreadsheet size={17} color="var(--pos)" />
  if (/^(mkv|mov|mp4|avi|webm)$/.test(ext)) return <FileVideo size={17} color="#df8478" />
  if (/^(zip|rar|tar|7z|gz)$/.test(ext)) return <FileArchive size={17} color="var(--accent)" />
  if (/^(mp3|wav|flac|m4a)$/.test(ext)) return <FileMusic size={17} color="#ab90ed" />
  if (/^(pdf|docx?|txt|md|pptx?)$/.test(ext)) return <FileText size={17} color={ext === 'pdf' ? '#df8478' : '#769be2'} />
  return <File size={17} />
}

function CloudArt() {
  return <svg className="gd-art" viewBox="0 0 360 300" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id="gd-paper" x1=".1" y1=".2" x2="1" y2="1">
        <stop stopColor="#ffdfb6"/><stop offset="1" stopColor="#ba885e"/>
      </linearGradient>
      <linearGradient id="gd-front" x1="0" y1="0" x2=".6" y2="1">
        <stop stopColor="#ffe1b9"/><stop offset="1" stopColor="#dca878"/>
      </linearGradient>
    </defs>
    {[93,121,148].map(r => <circle key={r} cx="180" cy="150" r={r} stroke="currentColor" opacity=".15" strokeDasharray={r===121?'3 5':undefined}/>)}
    <g transform="rotate(-8 180 150)">
      <path d="M88 104Q88 88 104 88H150L172 105H259Q272 105 272 119V209Q272 223 256 223H103Q88 223 88 208Z" fill="url(#gd-paper)"/>
      <g transform="rotate(16 182 130)"><rect x="135" y="68" width="107" height="125" rx="8" fill="#e7edf5"/>
        <path d="M153 87h46m-46 13h70m-70 13h65" stroke="#92a5c2" strokeWidth="5" strokeLinecap="round"/></g>
      <rect x="101" y="116" width="155" height="75" rx="7" fill="#fdf9f1"/>
      <path d="M83 142Q82 129 97 129H264Q278 129 277 143L272 208Q271 223 256 223H104Q89 223 88 208Z" fill="url(#gd-front)" stroke="#ffe2bc"/>
      <path d="M168 189a13 13 0 0 1-1-26 19 19 0 0 1 36 6 10 10 0 0 1-1 20Z" stroke="#86552e" strokeWidth="4" strokeLinejoin="round" opacity=".78"/>
    </g>
    <circle cx="72" cy="96" r="4" fill="#82a8ef"/><circle cx="286" cy="208" r="4" fill="#76bba0"/>
    <path d="M272 48v16m-8-8h16M93 233v12m-6-6h12" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"/>
  </svg>
}
type Send = (action: DriveAction, value?: string, files?: File[]) => void
function TransferRow({ task: t, send }: { task: DriveTask, send: Send }) {
  const down = t.direction === 'download'
  const active = t.status === 'active'
  const complete = t.status === 'complete'
  const retry = t.status === 'failed' || t.status === 'cancelled'
  const backoff = t.retry
  const reason = backoff && { rate:'请求限流', server:'服务繁忙', network:'连接中断' }[backoff.reason]
  const label = backoff ? reason + ' · ' + Math.max(1, Math.ceil((backoff.at - Date.now()) / 1000)) +
    ' 秒后重试 (' + backoff.attempt + '/' + backoff.limit + ')' : t.error || (active ? (t.size > 0 ? Math.min(100, Math.floor(t.done*100/t.size)) + '%' : '传输中') + (t.speed > 0 ? ' · ' + size(t.speed) + '/s' : '')
    : complete ? '已完成' : t.status === 'waiting' ? '等待中' : '已取消')
  return <div className="gd-task">
    {down ? <ArrowDownToLine size={15}/> : <ArrowUpFromLine size={15}/>}
    <span title={t.name}>{t.name}</span>
    {active && !backoff && <i className="gd-meter"><i style={progress(t.done, t.size)}/></i>}
    <small title={label} className={backoff ? 'gd-wait' : t.error ? 'gd-red' : ''}>{label}</small>
    {complete ? down ? <button title="在文件夹中显示" onClick={() => send('reveal', t.id)}><FolderOpen size={15}/></button> : <Check size={15} color="var(--pos)"/> :
      <button title={retry ? '重试' : '取消传输'} onClick={() => send(retry ? 'retry' : 'cancel', t.id)}>{retry ? <RotateCcw size={14}/> : <X size={15}/>}</button>}
  </div>
}

export function DrivePage() {
  const [state, setState] = useState<DriveState>()
  const [query, setQuery] = useState(''), [folder, setFolder] = useState<string|null>(null)
  const [over, setOver] = useState(false), [expanded, setExpanded] = useState(true)
  const [sort, setSort] = useState<{ key: 'name'|'modified'|'size', asc: boolean }>({ key:'name', asc:true })
  const [selected, setSelected] = useState<string[]>([])
  const [error, setError] = useState('')
  const visiblePage = usePageVisible()
  const seq = useRef(0)
  const search = useRef<HTMLInputElement>(null)
  const send = useCallback<Send>((action, value, files) => {
    const ticket = ++seq.current
    const response = files ? window.until.driveDrop(files) : window.until.drive(action, value)
    void response.then(next => {
      if (ticket !== seq.current) return
      setError('')
      setState(next)
    }).catch(() => { if (ticket === seq.current) setError('无法读取云盘状态，请刷新重试') })
  }, [])
  useEffect(() => {
    send('state')
    function onKey(e: KeyboardEvent) {
      if (e.ctrlKey && e.key.toLowerCase() === 'f') { e.preventDefault(); search.current?.select() }
    }
    window.addEventListener('keydown',onKey)
    return () => { ++seq.current; window.removeEventListener('keydown',onKey) }
  }, [send])
  const active = state?.tasks.filter(t => t.status === 'active' || t.status === 'waiting').length ?? 0
  useEffect(() => {
    if (!visiblePage || (!state?.busy && !active)) return
    const t = window.setTimeout(() => send('state'), state?.busy ? 380 : 800)
    return () => window.clearTimeout(t)
  }, [state, active, send, visiblePage])
  const path = JSON.stringify(state?.folders)
  useEffect(() => { setQuery(''); setFolder(null); setSelected([]) }, [path])
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (state?.items || []).filter(i => i.name.toLowerCase().includes(q)).sort((a,b) => {
      if (a.folder !== b.folder) return a.folder ? -1 : 1
      const diff = sort.key === 'size' ? a.size - b.size : sort.key === 'modified' ?
        Date.parse(a.modified) - Date.parse(b.modified) : collator.compare(a.name,b.name)
      return sort.asc ? diff : -diff
    })
  }, [state?.items, query, sort])
  const selectable = visible.filter(item => !item.folder && !item.ambiguous)
  const chosen = selectable.filter(item => selected.includes(item.id))
  const connected = state?.connected, space = state?.space, busy = !!state?.busy
  const disabled = busy || !state?.ready
  const auth = state?.busy === 'auth'
  const web = <button className="subtle" onClick={() => send('web')}><ExternalLink size={14}/>网页版</button>
  return <div className="page drive-page"
    onDragOver={e => { e.preventDefault(); if (!disabled && e.dataTransfer.types.includes('Files')) setOver(true) }}
    onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node|null)) setOver(false) }}
    onDrop={e => {
      e.preventDefault(); setOver(false)
      if (!disabled && e.dataTransfer.files.length) { setExpanded(true); send('pick','',Array.from(e.dataTransfer.files)) }
    }}>
    <div className="page-head">
      <div><p className="eyebrow">GOOGLE DRIVE</p><h1>云盘</h1></div>
      <div className="gd-controls">
        {connected ? <>
          <button className="subtle" title="刷新文件和容量" disabled={busy} onClick={() => send('refresh')}><RefreshCw size={14} className={state.busy==='listing'?'gd-spin':''}/></button>
          <button className="subtle" disabled={disabled} onClick={() => setFolder('')}><FolderPlus size={15}/>新建文件夹</button>
          <button className="primary gd-upload" disabled={disabled} onClick={() => { setExpanded(true); send('pick') }}><Upload size={15}/>上传文件</button>
        </> : web}
      </div>
    </div>
    {(error || state?.error) && <div className="gd-error" role="alert">{error || state?.error}
      {error && <button onClick={() => send('state')}>重试</button>}</div>}
    {!state ? <div className="gd-empty">读取云盘状态…</div> : !connected ?
      <section className="gd-start">
        <div className="gd-hero">
          <div className="gd-copy">
            <h2>{auth ? '在浏览器中完成授权' : '连接 Google Drive'}</h2>
            <p>{auth ? '选择要使用的 Google 账号，确认授权后这里会自动显示文件。' : '浏览云端文件夹，拖入文件上传，或一键下载到电脑。'}</p>
            {auth ? <button className="subtle" onClick={() => send('cancel')}><LoaderCircle size={15} className="gd-spin"/>取消连接</button> :
              <button className="primary gd-connect" disabled={busy} onClick={() => send('connect')}><Cloud size={17}/>连接 Google Drive</button>}
          </div>
          <CloudArt />
        </div>
        <div className="gd-security">
          <LockKeyhole size={16}/>
          <div>
            <p>由 rclone 在系统浏览器中请求 Google 授权，可读取云盘内容、创建文件和管理通过它打开或创建的文件。登录信息在本机加密保存。</p>
            <div className="gd-links">
              <button disabled={busy} onClick={() => send('custom')}>导入个人 OAuth 配置</button>
              <button onClick={() => send('help')}>配置指南 <ExternalLink size={11}/></button>
            </div>
          </div>
        </div>
      </section>
    : <>
      <div className="gd-bar">
        <nav aria-label="当前路径">{state.folders.map((name,i) => <span key={i}>{i > 0 && <ChevronRight size={13}/>}
          <button title={name} disabled={busy || i === state.folders.length-1} onClick={() => send('up',String(i))}>{name}</button></span>)}</nav>
        <label><Search size={14}/><input ref={search} value={query} placeholder="搜索当前文件夹" onChange={e=>setQuery(e.target.value)}/>
          {query && <button title="清空搜索" onClick={()=>setQuery('')}><X size={13}/></button>}</label>
      </div>
      {folder !== null && <form className="gd-new" onSubmit={e => { e.preventDefault(); if (folder.trim()) { send('mkdir',folder); setFolder(null); setQuery('') } }}>
        <Folder size={16}/><input autoFocus maxLength={200} placeholder="文件夹名称" value={folder} onChange={e=>setFolder(e.target.value)} onKeyDown={e=>{ if(e.key === 'Escape') setFolder(null) }}/>
        <button type="button" onClick={()=>setFolder(null)}>取消</button><button className="primary" disabled={!folder.trim() || busy}>创建</button>
      </form>}
      <div className="gd-list">
        <div className="gd-row gd-head">{(['name','modified','size'] as const).map((key,i) =>
          <div key={key}>{i === 0 && <input type="checkbox" aria-label="全选当前列表中的文件" disabled={busy || !selectable.length}
            checked={!!selectable.length && chosen.length===selectable.length}
            ref={el=>{ if (el) el.indeterminate = chosen.length>0 && chosen.length<selectable.length }}
            onChange={e=>setSelected(e.target.checked ? selectable.map(item=>item.id) : [])}/>}
          <button onClick={() => setSort({ key, asc:sort.key === key ? !sort.asc : i===0 })}>{['名称','修改时间','大小'][i]}
            {sort.key === key && (sort.asc ? <ArrowUp size={12}/> : <ArrowDown size={12}/>)}</button></div>)}<span/></div>
        <div className="gd-files" key={path}>
          {visible.map(item => <div key={item.id} className="gd-row">
            <div className="gd-cell">
              {item.folder ? <i/> : <input type="checkbox" aria-label={'选择 '+item.name} disabled={busy || item.ambiguous} checked={selected.includes(item.id)}
                onChange={e=>setSelected(e.target.checked ? [...selected,item.id] : selected.filter(id=>id!==item.id))}/>}
              <button className="gd-name" disabled={!item.folder || item.ambiguous || busy} title={item.name} onClick={()=>send('open',item.id)}>{glyph(item)}<span>{item.name}</span></button></div>
            <span>{Date.parse(item.modified) > 0 ? dateFormat.format(new Date(item.modified)) : '—'}</span>
            <span>{item.folder ? '—' : size(item.size)}</span>
            <span title={item.ambiguous ? '文件名重复或不可用，请前往网页版处理' : item.folder ? '打开文件夹' : '下载到本机'}>
              <button className="gd-action" aria-label={(item.folder ? '打开 ' : '下载 ') + item.name} disabled={item.ambiguous || busy}
                onClick={()=>{setExpanded(true);send(item.folder ? 'open' : 'download',item.id)}}>{item.folder ? <ChevronRight size={16}/> : <Download size={15}/>}</button>
            </span>
          </div>)}
          {!visible.length && <div className="gd-empty"><CloudUpload size={33}/>{busy ? '正在读取文件…' : !state.ready ? '请刷新重试' : query ? '没有匹配的文件' : '拖入文件上传到这里'}</div>}
        </div>
        <footer>{chosen.length ? <>
            <button className="gd-batch" disabled={busy || chosen.length>200} onClick={()=>{
              setExpanded(true); send('download',chosen.map(item=>item.id).join(',')); setSelected([])
            }}><Download size={14}/>{chosen.length>200 ? '最多 200 项' : '下载选中项 (' + chosen.length + ')'}</button>
            <button onClick={()=>setSelected([])}>取消选择</button>
          </> : <><span>{visible.length} 项</span><span>拖入文件即可上传</span></>}
          <button onClick={() => send('folder')} disabled={busy}><FolderOpen size={14}/>下载目录</button></footer>
      </div>
      {state.tasks.length>0 && <section className="gd-transfers">
        <header><button onClick={()=>setExpanded(!expanded)}>{expanded ? <ChevronDown size={14}/> : <ChevronRight size={14}/>}传输记录 · {active ? active + ' 项进行中' : state.tasks.length + ' 项'}</button>
          <button disabled={busy || active===state.tasks.length} onClick={()=>send('clear')}>清除已结束</button></header>
        {expanded && <div>{[...state.tasks].sort((a,b)=>Number(b.status==='active')-Number(a.status==='active')).map(t=><TransferRow key={t.id} task={t} send={send}/>)}</div>}
      </section>}
      <footer className="gd-storage">
        <div><HardDrive size={14}/>{space ? <>已用 {size(space.used)}{space.total > 0 && <> / {size(space.total)}<i className="gd-meter"><i style={progress(space.used,space.total)}/></i></>}</> : 'Google Drive'}</div>
        {web}<button className="subtle" disabled={busy || active>0} title={active ? '请先完成或取消传输' : '清除本机登录信息'} onClick={()=>send('disconnect')}><Unplug size={13}/>断开连接</button>
      </footer>
      {over && <div className="gd-overlay"><CloudUpload size={36}/>松开以上传到「{state.folders.at(-1)}」</div>}
    </>}
  </div>
}
