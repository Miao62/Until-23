import { memo, useEffect, useRef, useState, type CSSProperties, Fragment } from 'react'
import { motion } from 'framer-motion'
import { Activity, ArrowDownToLine, ArrowUpRight, Clipboard, Copy, ExternalLink, FolderOpen, GitBranch, GitCommitHorizontal, Globe2, LoaderCircle, MessageCircle, Pause, Play, Plus, RefreshCw, Send, ShieldCheck, Square, Terminal, Trash2, UploadCloud } from 'lucide-react'
import { quotaBrands } from '../shared/brands'
import { members, percent, summary, usable, type Command, type Limit, type Studio, type Member, type Message } from '../shared/studio'
import { duration } from '../shared/time'

export type Dispatch = (c: Command) => Promise<boolean>

const EASE_OUT = [0.22, 1, 0.36, 1] as const

// Precompute SVG data URIs once at module load instead of calling btoa() every second
const memberAvatarUris: Record<string, string> = Object.fromEntries(
  members.map(m => [m.alias, 'data:image/svg+xml;base64,' + btoa(m.svg)])
)
const brandAvatarUris: Record<string, string> = Object.fromEntries(
  Object.entries(quotaBrands).map(([k, v]) => [k, 'data:image/svg+xml;base64,' + btoa(v.svg)])
)

// Persist unsent drafts across tab switches without hoisting keystroke state to root App
let savedRoomDraft = ''
let savedBlogNote = ''

export function useSecondClock() {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const sync = () => {
      clearTimeout(timer)
      const current = Date.now()
      setNow(current)
      timer = setTimeout(sync, 1005 - (current % 1000))
    }
    sync()
    window.addEventListener('focus', sync)
    document.addEventListener('visibilitychange', sync)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('focus', sync)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [])
  return now
}

export const ink = (m: Member) => ({ '--brand-ink': m.color } as CSSProperties)

export const Avatar = memo(function Avatar({ m }: { m: Member }) {
  return <span className="avatar" style={ink(m)}><img alt="" src={memberAvatarUris[m.alias]} /></span>
})

function Mark({ color = 'ok', pulse = false }: { color?: string; pulse?: boolean }) {
  return <i className={'signal ' + color + (pulse ? ' breathe' : '')} />
}

export const QuotaPage = memo(function QuotaPage({ studio: s, send }: { studio: Studio; send: Dispatch }) {
  const now = useSecondClock()
  const q = s.quota, total = summary(q.rows, now)
  const lowWarn = !!(total.low && total.low.value < 20)
  return <div className="page quota-page">
    <div className="page-head">
      <div><p className="eyebrow">QUOTA WATCH</p><h1>模型余量</h1></div>
      <motion.button whileTap={{ scale: 0.96 }} className="subtle" disabled={q.busy} onClick={() => void send({ type: 'refresh' })}>
        <RefreshCw size={14} className={q.busy ? 'spin' : ''} />{q.busy ? '刷新中' : '立即刷新'}
      </motion.button>
    </div>
    <motion.section className={'quota-hero' + (lowWarn ? ' is-warn' : '') + (q.busy ? ' is-busy' : '')} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.22, ease: EASE_OUT }}>
      <div><span className="hero-kicker"><Activity size={14} />额度总览</span><h2>{total.label}</h2></div>
      <div className="hero-count"><small>已同步窗口</small><b>{total.count}<em> / 6</em></b></div>
    </motion.section>
    <div className="quota-grid">{members.map((m, i) => {
      const r = q.rows[i], brand = quotaBrands[m.brand]
      const subLabel = ['Antigravity', 'Antigravity · 共享组', 'Codex'][i]
      return <motion.section
        className={'quota-card brand-' + m.brand}
        key={m.alias}
        style={{ '--brand-ink': brand.color } as CSSProperties}
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.22, delay: 0.03 + i * 0.035, ease: EASE_OUT }}
      >
        <header>
          <span className="avatar"><img alt="" src={brandAvatarUris[m.brand]} /></span>
          <div className="quota-title">
            <h2>{m.brand}</h2>
            <p>{subLabel}</p>
          </div>
        </header>
        <Metric empty={r.at ? undefined : r.error ? '暂无读数' : '等待读取'} label="5 小时剩余" limit={r.five} now={now} />
        <Metric empty={r.at ? undefined : r.error ? '暂无读数' : '等待读取'} label="周额度剩余" limit={r.week} now={now} />
        <footer title={r.error || '客户端连接状态'}>
          <Mark color={r.error ? 'warning' : r.at ? 'ok' : 'quiet'} />
          {r.at ? (r.error ? '上次读数 ' : '采集于 ') + new Date(r.at).toLocaleTimeString('en-GB') : r.error ? '查询失败' : '正在连接'}
        </footer>
        {r.error && <div className="inline-error">{r.error}</div>}
      </motion.section>
    })}</div>
    <div className="page-foot">
      <span><Mark color="quiet" />每 {s.config.interval} 分钟采集</span>
      <span>{q.busy ? '正在读取客户端' : '下次刷新 ' + duration(q.next - now).slice(3)}</span>
    </div>
  </div>
})

function Metric({ label, limit, now, empty }: { empty?: string; label: string; limit?: Limit; now: number }) {
  const value = usable(limit, now), delta = (limit?.reset ?? 0) - now
  let reset = empty || '客户端未提供此窗口'
  if (limit) reset = limit.disabled ? '此窗口已停用' : limit.reset ? (delta <= 0 ? '重置已到，等待读取' : (delta >= 86400000 ? Math.floor(delta / 86400000) + ' 天 ' : '') + duration(delta % 86400000) + ' 后重置') : limit.percent === 100 ? '满额，使用后开始计时' : '未提供重置时间'
  const stateCls = value !== undefined && value <= 10 ? 'state-low' : ''
  const pct = Math.max(0, Math.min(100, value ?? 0))
  return <div className={'metric ' + stateCls}>
    <span>{label}</span>
    <strong>{percent(value)}</strong>
    <div className="meter">
      <i className={pct > 0 ? 'has-tip' : ''} style={{ width: pct + '%' }} />
    </div>
    <small title={limit?.reset ? new Date(limit.reset).toLocaleString() : undefined}>{reset}</small>
  </div>
}

export const Inline = memo(function Inline({ text }: { text: string }) {
  return <>{text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g).map((chunk, i) => chunk.startsWith('`') && chunk.endsWith('`') ? <code key={i}>{chunk.slice(1, -1)}</code> : chunk.startsWith('**') && chunk.endsWith('**') ? <strong key={i}>{chunk.slice(2, -2)}</strong> : <Fragment key={i}>{chunk}</Fragment>)}</>
})

const ChatLine = memo(function ChatLine({ msg, copy }: { msg: Message; copy: (v: string) => void }) {
  const m = members.find(member => member.alias === msg.speaker)
  return <motion.article className="chat-line" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2, ease: EASE_OUT }}>
    {m ? <Avatar m={m} /> : <span className="avatar user-avatar">我</span>}
    <div>
      <header>
        <b>{m?.name || '你'}</b>
        <time>{new Date(msg.at).toLocaleTimeString('en-GB')}</time>
        <button title="复制消息" aria-label="复制消息" onClick={() => copy(msg.text)}><Copy size={13} /></button>
      </header>
      <p><Inline text={msg.text} /></p>
    </div>
  </motion.article>
})

export const RoomPage = memo(function RoomPage({ studio: s, send, copy }: { studio: Studio; send: Dispatch; copy: (s: string) => void }) {
  const r = s.room, input = useRef<HTMLTextAreaElement>(null), flow = useRef<HTMLDivElement>(null), stick = useRef(true)
  const [draft, setDraftState] = useState(savedRoomDraft)
  const [format, setFormat] = useState<'pdf' | 'md' | 'txt'>('pdf')

  const setDraft = (v: string) => { savedRoomDraft = v; setDraftState(v) }

  useEffect(() => { if (flow.current && stick.current) flow.current.scrollTop = flow.current.scrollHeight }, [r.messages.length])

  const submit = async () => {
    if (!draft.trim()) return
    const text = draft
    setDraft('')
    stick.current = true
    if (!await send({ type: 'send', text })) setDraft(text)
  }

  return <div className="page room-page">
    <div className="page-head">
      <div><p className="eyebrow">ROUNDTABLE</p><h1>圆桌对话</h1></div>
      <div className="actions">
        <motion.button whileTap={{ scale: 0.96 }} className="subtle" disabled={!r.messages.length} onClick={() => void send({ type: r.active ? 'pause' : 'resume' })}>
          {r.active ? <Pause size={13} /> : <Play size={13} />} {r.active ? '暂停' : '继续'}
        </motion.button>
        <motion.button whileTap={{ scale: 0.96 }} className="subtle" disabled={r.exporting || !r.messages.length} onClick={() => { if (window.confirm('新建对话将清空当前消息。继续吗？')) void send({ type: 'new' }) }}>
          <Plus size={14} />新建
        </motion.button>
      </div>
    </div>
    <div className="members">{members.map(m => {
      const thinking = r.thinking === m.alias
      return <motion.button
        whileTap={{ scale: 0.98 }}
        className={'member-chip' + (thinking ? ' thinking' : '')}
        key={m.alias}
        style={ink(m)}
        title={r.errors[m.alias] || s.cli[m.provider] || '未找到 CLI'}
        onClick={() => {
          const a = input.current?.selectionStart ?? draft.length, b = input.current?.selectionEnd ?? a, mention = '@' + m.alias + ' '
          setDraft((draft.slice(0, a) + mention + draft.slice(b)).slice(0, 4000))
          requestAnimationFrame(() => { input.current?.focus(); input.current?.setSelectionRange(a + mention.length, a + mention.length) })
        }}
      >
        <Avatar m={m} />
        <b>{m.name}</b>
        <span className="member-state">
          <Mark color={r.errors[m.alias] ? 'warning' : s.cli[m.provider] ? 'ok' : 'quiet'} pulse={thinking} />
          {thinking ? '思考中' : r.errors[m.alias] ? '离线' : s.cli[m.provider] ? '就绪' : '未连接'}
        </span>
      </motion.button>
    })}</div>
    <div className="conversation" ref={flow} onScroll={() => { const f = flow.current!; stick.current = f.scrollHeight - f.scrollTop - f.clientHeight < 64 }}>
      {r.messages.length ? r.messages.map((msg, i) => <ChatLine key={i} msg={msg} copy={copy} />) : <div className="empty-chat">
        <div className="orbit"><MessageCircle size={30} strokeWidth={1} />{members.map(m => <span key={m.alias} style={ink(m)}><Avatar m={m} /></span>)}</div>
        <h2>从一个问题开始</h2><p>自由发言，或点选一位成员接话。</p>
      </div>}
    </div>
    {Object.entries(r.errors).map(([k, v]) => <p className="inline-error" key={k}>{k} · {v}</p>)}
    <div className="composer">
      <textarea ref={input} aria-label="圆桌消息" value={draft} maxLength={4000} placeholder="说点什么，或 @ 一位成员…" onChange={e => setDraft(e.target.value)} onKeyDown={e => { if (e.ctrlKey && e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void submit() } }} />
      <div>
        <span><Mark color={r.active ? 'ok' : 'quiet'} pulse={r.active} />{r.status}</span>
        <motion.button whileTap={{ scale: 0.96 }} className="primary" disabled={!draft.trim()} onClick={() => void submit()}><Send size={13} />发送 <kbd>Ctrl ↵</kbd></motion.button>
      </div>
    </div>
    <footer className="export-foot">
      <span>{r.messages.length} 条消息</span>
      <div className="actions">
        <select aria-label="导出格式" value={format} onChange={e => setFormat(e.target.value as typeof format)}>{['pdf', 'md', 'txt'].map(x => <option key={x} value={x}>{x.toUpperCase()}</option>)}</select>
        <button disabled={r.exporting || !r.messages.length} onClick={() => void send({ type: 'export', format })}><ArrowDownToLine size={13} />{r.exporting ? '正在导出' : '导出对话'}</button>
      </div>
    </footer>
    {r.file && <div className="file-result"><span title={r.file}>{r.file}</span><button onClick={() => void send({ type: 'open', target: 'export' })}>打开文件</button><button onClick={() => void send({ type: 'open', target: 'folder' })}>所在文件夹</button></div>}
  </div>
})
