import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import {
  BookOpen, Calculator, Check, Clipboard, Clock3, Code2, Command as CmdIcon, Copy,
  Cpu, ExternalLink, FileText, Flame, Folder, Gauge, Headphones, Image as ImageIcon,
  Link2, MessagesSquare, Minimize2, Pause, PenLine, Pin, Play, Plus, RotateCcw,
  Search, Sparkles, Sunset, Trash2, TrendingUp, Volume2, VolumeX, X, Zap
} from 'lucide-react'
import { evaluateQuickCalc } from '../shared/calc'
import { evaluatePortfolio } from '../shared/portfolio'
import { BRAINWAVES, SOUND_PRESETS, SOUNDS, soundscape, type BrainwaveId, type BrainwaveMeta, type SoundId, type SoundPreset } from '../shared/soundscape'
import { tabs, tabShortcut, type AgentAction, type ClipItem, type ClipKind, type Command, type MarketQuote, type PortfolioState, type SearchItem, type Studio, type Tab } from '../shared/studio'
import type { Action, Day, Settings } from '../shared/model'
import { atTime, clock, dayKey, timing } from '../shared/time'

export type Dispatch = (command: Command) => Promise<boolean>

const EASE = [0.22, 1, 0.36, 1] as const

export interface FocusTimerState {
  running: boolean
  totalSec: number
  remainingSec: number
  startedAt: number
  label: string
}

export function fmtTimer(sec: number) {
  const s = Math.max(0, Math.floor(sec))
  const m = Math.floor(s / 60)
  const r = s % 60
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
}

function fmtRelTime(ms: number) {
  const diff = Math.max(0, Math.floor((Date.now() - ms) / 1000))
  if (diff < 60) return '刚刚'
  if (diff < 3600) return Math.floor(diff / 60) + ' 分钟前'
  if (diff < 86400) return Math.floor(diff / 3600) + ' 小时前'
  const d = new Date(ms)
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/* ================= 1. Focus Flow + Soundscape Dock (in TodayView) ================= */

export const FocusSoundDock = memo(function FocusSoundDock({
  day,
  settings,
  timer,
  soundPlaying,
  soundLevels,
  soundBrainwave,
  soundBrainwaveLevel,
  onStartFocus,
  onToggleFocus,
  onResetFocus,
  onLabelChange,
  onToggleSound,
  onSoundLevel,
  onApplyPreset,
  onBrainwave,
  onBrainwaveLevel,
  onOpenWrapup
}: {
  day?: Day
  settings: Settings
  timer: FocusTimerState
  soundPlaying: boolean
  soundLevels: Record<SoundId, number>
  soundBrainwave: BrainwaveId
  soundBrainwaveLevel: number
  onStartFocus: (minutes: number, label?: string) => void
  onToggleFocus: () => void
  onResetFocus: () => void
  onLabelChange: (label: string) => void
  onToggleSound: () => void
  onSoundLevel: (id: SoundId, val: number) => void
  onApplyPreset: (preset: SoundPreset) => void
  onBrainwave: (id: BrainwaveId) => void
  onBrainwaveLevel: (val: number) => void
  onOpenWrapup: () => void
}) {
  const [drawer, setDrawer] = useState<'none' | 'focus' | 'sound'>('none')
  const [hoveredBw, setHoveredBw] = useState<BrainwaveMeta | null>(null)
  const lastTrackVol = useRef<Partial<Record<SoundId, number>>>({})
  const sessions = day?.sessions ?? []
  const focusedMin = sessions.reduce((acc, s) => acc + s.minutes, 0)
  const activeProg = timer.totalSec > 0 ? 1 - timer.remainingSec / timer.totalSec : 0
  const activeBwMeta = BRAINWAVES.find(b => b.id === soundBrainwave) ?? null

  const activePresetName = useMemo(() => {
    for (const p of SOUND_PRESETS) {
      const bwMatch = (p.brainwave ?? 'off') === soundBrainwave
      if (!bwMatch) continue
      const tracksMatch = SOUNDS.every(s => Math.abs((soundLevels[s.id] ?? 0) - (p.levels[s.id] ?? 0)) < 0.025)
      if (tracksMatch) return p.name
    }
    return null
  }, [soundLevels, soundBrainwave])

  const toggleChannel = (id: SoundId) => {
    const cur = soundLevels[id] ?? 0
    if (cur > 0.01) {
      lastTrackVol.current[id] = cur
      onSoundLevel(id, 0)
    } else {
      onSoundLevel(id, lastTrackVol.current[id] ?? 0.45)
    }
  }

  // Compute day timeline ribbon (wake -> 23:00)
  const key = dayKey(Date.now())
  const startMs = settings.startMode === 'wake' && day ? day.wake : atTime(key, settings.start)
  const endMs = atTime(key, settings.deadline)
  const spanMs = Math.max(60_000, endMs - startMs)
  const nowPct = Math.max(0, Math.min(100, ((Date.now() - startMs) / spanMs) * 100))

  const hr = new Date().getHours()
  const isEvening = hr >= 21 || hr < 4

  return <div className="flow-dock">
    <div className="flow-strip">
      <button
        type="button"
        className={'flow-pill' + (timer.running || drawer === 'focus' ? ' on' : '')}
        onClick={() => setDrawer(d => d === 'focus' ? 'none' : 'focus')}
        title="展开心流专注计时"
      >
        <Flame size={12} />
        <span>{timer.running ? `专注 ${fmtTimer(timer.remainingSec)}` : focusedMin > 0 ? `今日专注 ${focusedMin}m` : '心流专注'}</span>
      </button>

      <button
        type="button"
        className={'flow-pill' + (soundPlaying || drawer === 'sound' ? ' on' : '')}
        onClick={() => setDrawer(d => d === 'sound' ? 'none' : 'sound')}
        title="展开本地白噪音与环境声景"
      >
        {soundPlaying ? <span className="eq-bars" aria-hidden="true"><i /><i /><i /></span> : <Headphones size={12} />}
        <span>{soundPlaying ? (activeBwMeta ? `声景中 · ${activeBwMeta.symbol}` : '声景中') : '白噪音'}</span>
      </button>

      <button
        type="button"
        className={'flow-pill' + (isEvening ? ' wrap-highlight' : '')}
        onClick={onOpenWrapup}
        title="生成今日日落复盘卡片"
      >
        <Sunset size={12} />
        <span>日落复盘</span>
      </button>
    </div>

    <AnimatePresence initial={false}>
      {drawer === 'focus' && (
        <motion.div
          key="focus-panel"
          className="flow-panel"
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: 'auto' }}
          exit={{ opacity: 0, height: 0 }}
          transition={{ duration: 0.18, ease: EASE }}
        >
          <div className="focus-timer-head">
            <div className="focus-digits">
              <strong>{fmtTimer(timer.remainingSec)}</strong>
              <small>{timer.running ? '心流计时中 · 结束后自动记入时间带' : '选择时长开启一段免打扰专注'}</small>
            </div>
            <div className="focus-ctrls">
              <button className="primary compact-btn" onClick={onToggleFocus}>
                {timer.running ? <><Pause size={12} />暂停</> : <><Play size={12} />{timer.remainingSec < timer.totalSec ? '继续' : '开始'}</>}
              </button>
              <button className="icon-btn" title="重置计时" onClick={onResetFocus}><RotateCcw size={13} /></button>
            </div>
          </div>
          <div className="focus-progress"><i style={{ transform: `scaleX(${Math.max(0, Math.min(1, activeProg))})` }} /></div>
          <div className="focus-presets">
            {[15, 25, 45, 60].map(m => (
              <button
                key={m}
                className={Math.round(timer.totalSec / 60) === m ? 'on' : ''}
                onClick={() => onStartFocus(m, timer.label)}
              >
                {m} 分钟
              </button>
            ))}
            <input
              value={timer.label}
              placeholder="专注主题（可选）"
              maxLength={40}
              onChange={e => onLabelChange(e.target.value)}
            />
          </div>
        </motion.div>
      )}

      {drawer === 'sound' && (
        <motion.div
          key="sound-panel"
          className="flow-panel sound-panel"
          style={hoveredBw ? { overflow: 'visible' } : undefined}
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: 'auto' }}
          exit={{ opacity: 0, height: 0 }}
          transition={{ duration: 0.18, ease: EASE }}
        >
          <div className="sound-head">
            <div className="sound-presets">
              {SOUND_PRESETS.map(p => (
                <button
                  key={p.name}
                  type="button"
                  className={soundPlaying && activePresetName === p.name ? 'on' : ''}
                  onClick={() => onApplyPreset(p)}
                >
                  {p.name}
                </button>
              ))}
            </div>
            <button type="button" className="subtle compact-btn" onClick={onToggleSound}>
              {soundPlaying ? <><VolumeX size={12} />静音</> : <><Volume2 size={12} />播放</>}
            </button>
          </div>
          <div className="sound-grid">
            {SOUNDS.map(s => {
              const pct = Math.round((soundLevels[s.id] ?? 0) * 100)
              return (
                <div key={s.id} className={'sound-row' + (pct > 0 ? ' is-on' : '')}>
                  <button
                    type="button"
                    className="sound-ch-btn"
                    title={pct > 0 ? `静音「${s.name}」` : `开启「${s.name}」`}
                    onClick={() => toggleChannel(s.id)}
                  >
                    <b>{s.name}</b><small>{s.sub}</small>
                  </button>
                  <input
                    type="range"
                    className="sound-slider"
                    aria-label={s.name}
                    min={0}
                    max={100}
                    value={pct}
                    style={{ '--pct': pct + '%' } as CSSProperties}
                    onChange={e => onSoundLevel(s.id, Number(e.target.value) / 100)}
                  />
                  <em className="sound-pct">{pct}%</em>
                </div>
              )
            })}
          </div>

          <div className="bw-section" onMouseLeave={() => setHoveredBw(null)}>
            <div className="bw-head">
              <span className="bw-title">
                <b>脑波节拍</b>
                <small>{activeBwMeta ? `${activeBwMeta.name} ${activeBwMeta.beatHz}Hz · ${activeBwMeta.useCase}` : '悬停查看各波段用途'}</small>
              </span>
              {soundBrainwave !== 'off' && (
                <div className="bw-vol">
                  <input
                    type="range"
                    className="sound-slider"
                    aria-label="脑波强度"
                    min={0}
                    max={100}
                    value={Math.round(soundBrainwaveLevel * 100)}
                    style={{ '--pct': Math.round(soundBrainwaveLevel * 100) + '%' } as CSSProperties}
                    onChange={e => onBrainwaveLevel(Number(e.target.value) / 100)}
                  />
                  <em className="sound-pct">{Math.round(soundBrainwaveLevel * 100)}%</em>
                </div>
              )}
            </div>

            <div className="bw-pills-wrap">
              <AnimatePresence>
                {hoveredBw && (
                  <motion.div
                    key={hoveredBw.id}
                    className="bw-tooltip"
                    role="tooltip"
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: 4 }}
                    transition={{ duration: 0.14, ease: EASE }}
                  >
                    <div className="bw-tip-head">
                      <strong>{hoveredBw.symbol} {hoveredBw.name} 波 · {hoveredBw.beatHz} Hz</strong>
                      <span className="bw-tip-tag">{hoveredBw.useCase}</span>
                    </div>
                    <p>{hoveredBw.detail}</p>
                    <small>{hoveredBw.bandLabel} · 双耳差频，建议佩戴耳机获得最佳立体声体验</small>
                  </motion.div>
                )}
              </AnimatePresence>

              <div className="bw-pills" role="radiogroup" aria-label="脑波频段">
                <button
                  type="button"
                  role="radio"
                  aria-checked={soundBrainwave === 'off'}
                  className={soundBrainwave === 'off' ? 'on' : ''}
                  onMouseEnter={() => setHoveredBw(null)}
                  onFocus={() => setHoveredBw(null)}
                  onClick={() => onBrainwave('off')}
                >
                  关闭
                </button>
                {BRAINWAVES.map(bw => (
                  <button
                    key={bw.id}
                    type="button"
                    role="radio"
                    aria-checked={soundBrainwave === bw.id}
                    className={soundBrainwave === bw.id ? 'on' : ''}
                    onMouseEnter={() => setHoveredBw(bw)}
                    onFocus={() => setHoveredBw(bw)}
                    onBlur={() => setHoveredBw(prev => prev?.id === bw.id ? null : prev)}
                    onClick={() => onBrainwave(soundBrainwave === bw.id ? 'off' : bw.id)}
                  >
                    <i>{bw.symbol}</i>{bw.name}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>

    {sessions.length > 0 && (
      <div className="ribbon-wrap" title={`今日已完成 ${sessions.length} 段心流专注，共 ${focusedMin} 分钟`}>
        <div className="ribbon-bar">
          {sessions.map(s => {
            const left = Math.max(0, Math.min(98, ((s.start - startMs) / spanMs) * 100))
            const width = Math.max(2.2, Math.min(100 - left, ((s.end - s.start) / spanMs) * 100))
            return <span key={s.id} className="ribbon-seg" style={{ left: left + '%', width: width + '%' }} title={`${s.label || '专注'} · ${s.minutes} 分钟`} />
          })}
          <i className="ribbon-now" style={{ left: nowPct + '%' }} />
        </div>
        <div className="ribbon-foot">
          <span>心流时间带 · {sessions.length} 段 ({focusedMin}m)</span>
          <span>{settings.deadline}</span>
        </div>
      </div>
    )}
  </div>
})

/* ================= 2. Clipboard Time Machine & Scratchpad Page ================= */

const CLIP_FILTERS: { id: 'all' | 'pinned' | ClipKind; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'pinned', label: '已置顶' },
  { id: 'code', label: '代码' },
  { id: 'link', label: '链接' },
  { id: 'image', label: '截图' }
]

function clipMeta(kind: ClipKind) {
  switch (kind) {
    case 'code': return { Icon: Code2, label: '代码' }
    case 'link': return { Icon: Link2, label: '链接' }
    case 'image': return { Icon: ImageIcon, label: '图片' }
    case 'color': return { Icon: Sparkles, label: '色值' }
    default: return { Icon: FileText, label: '文本' }
  }
}

export const ClipPage = memo(function ClipPage({
  studio: s,
  send,
  addGoal,
  notify,
}: {
  studio: Studio
  send: Dispatch
  addGoal: (text: string) => Promise<void>
  notify: (msg: string) => void
}) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'all' | 'pinned' | ClipKind>('all')
  const [note, setNote] = useState(s.clip.note)
  const noteTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    setNote(prev => prev === s.clip.note ? prev : s.clip.note)
  }, [s.clip.note])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return s.clip.items.filter(it => {
      if (filter === 'pinned' && !it.pinned) return false
      if (filter !== 'all' && filter !== 'pinned' && it.kind !== filter) return false
      if (q && !it.text.toLowerCase().includes(q)) return false
      return true
    })
  }, [s.clip.items, filter, query])

  const onNoteChange = (val: string) => {
    setNote(val)
    clearTimeout(noteTimerRef.current)
    noteTimerRef.current = setTimeout(() => {
      void send({ type: 'clipNote', text: val })
    }, 350)
  }

  const copyClip = async (it: ClipItem) => {
    if (await send({ type: 'clipCopy', id: it.id })) notify('已写入系统剪贴板')
  }

  const copyFullNote = async () => {
    if (!note.trim()) return
    try { await navigator.clipboard.writeText(note); notify('已复制暂存箱全文') } catch { notify('无法复制') }
  }

  const sendLineToGoal = () => {
    const first = note.split(/\r?\n/).map(l => l.replace(/^[-*•\s]+/, '').trim()).find(Boolean)
    if (!first) return notify('请先在暂存箱写下一点内容')
    void addGoal(first.slice(0, 72))
  }

  return <div className="page clip-page">
    <div className="page-head">
      <div><p className="eyebrow">CLIPBOARD & SCRATCHPAD</p><h1>剪贴与灵感</h1></div>
      <div className="actions">
        <button className="subtle" role="switch" aria-checked={s.config.clipboardHistory}
          onClick={() => void send({ type: 'config', patch: { clipboardHistory: !s.config.clipboardHistory } })}>
          {s.config.clipboardHistory ? '暂停记录剪贴板' : '开启剪贴板历史'}
        </button>
        <span className="sys-badge"><Clipboard size={12} />已记录 {s.clip.items.length} 条</span>
        <button className="subtle" onClick={() => void send({ type: 'clipClear' })} title="清空未置顶记录">
          <Trash2 size={13} />清空未置顶
        </button>
      </div>
    </div>

    <div className="clip-layout">
      <section className="clip-left">
        <div className="clip-controls">
          <div className="clip-search">
            <Search size={14} />
            <input value={query} placeholder="模糊搜索历史复制内容…" onChange={e => setQuery(e.target.value)} />
            {query && <button className="icon-btn" onClick={() => setQuery('')}><X size={13} /></button>}
          </div>
          <div className="search-filters">
            {CLIP_FILTERS.map(f => (
              <button key={f.id} className={filter === f.id ? 'on' : ''} onClick={() => setFilter(f.id)}>{f.label}</button>
            ))}
          </div>
        </div>

        <div className="clip-list">
          {filtered.map(it => {
            const { Icon, label } = clipMeta(it.kind)
            return <article key={it.id} className={'clip-card' + (it.pinned ? ' pinned' : '')} onClick={() => void copyClip(it)}>
              <header>
                <span className={'clip-kind kind-' + it.kind}><Icon size={11} />{label}</span>
                {it.kind === 'color' && <i className="color-dot" style={{ background: it.text.trim() }} />}
                <time>{fmtRelTime(it.at)}</time>
                <div className="clip-ops" onClick={e => e.stopPropagation()}>
                  <button title="复制到剪贴板" onClick={() => void copyClip(it)}><Copy size={12} /></button>
                  {it.kind !== 'image' && (
                    <button title="转为今日小目标" onClick={() => void addGoal(it.text.trim().split(/\r?\n/)[0].slice(0, 72))}><Plus size={12} /></button>
                  )}
                  <button className={it.pinned ? 'on' : ''} title={it.pinned ? '取消置顶' : '置顶常驻'} onClick={() => void send({ type: 'clipPin', id: it.id })}><Pin size={12} /></button>
                  <button title="删除" onClick={() => void send({ type: 'clipRemove', id: it.id })}><Trash2 size={12} /></button>
                </div>
              </header>
              {it.kind === 'image' && it.imageDataUrl ? (
                <div className="clip-img-wrap">
                  <img src={it.imageDataUrl} alt={it.text} />
                  <span>{it.text}</span>
                </div>
              ) : (
                <p className={it.kind === 'code' ? 'clip-code' : 'clip-text'}>{it.text}</p>
              )}
            </article>
          })}
          {!filtered.length && (
            <div className="empty-state">
              <span className="empty-state-ico"><Clipboard size={18} /></span>
              <p>{query ? '没有匹配的剪贴板记录。' : s.config.clipboardHistory ? '复制文字、链接或截图后可在这里查看。' : '剪贴板历史已关闭。开启后，新的复制内容会保存在本机。'}</p>
              {!query && s.config.clipboardHistory && <kbd>Ctrl C</kbd>}
            </div>
          )}
        </div>
      </section>

      <section className="clip-right">
        <header>
          <div>
            <strong>灵感暂存箱</strong>
            <small>{note.length} 字 · 自动本地保存</small>
          </div>
          <div className="clip-note-ops">
            <button className="icon-btn" title="复制全文" onClick={() => void copyFullNote()}><Copy size={13} /></button>
            <button className="icon-btn" title="将第一行设为今日目标" onClick={sendLineToGoal}><Plus size={13} /></button>
          </div>
        </header>
        <div className="scratchpad-wrap">
          <textarea
            className="scratchpad"
            value={note}
            placeholder="随手记下想法、待办草稿或摘录"
            onChange={e => onNoteChange(e.target.value)}
          />
          {!note.trim() && (
            <div className="scratchpad-empty" aria-hidden="true">
              <span className="empty-state-ico"><PenLine size={18} /></span>
              <p>随时记下灵光一闪的想法或草稿，23:00 日落复盘可直接引用。</p>
              <kbd>自动保存</kbd>
            </div>
          )}
        </div>
        <footer>
          <span>纯本地隐私存储</span>
        </footer>
      </section>
    </div>
  </div>
})

/* ================= 3. Global Spotlight / Command Palette (Alt+Space / Ctrl+K) ================= */

interface PaletteEntry {
  id: string
  group: string
  title: string
  sub?: string
  badge?: string
  badgeKbd?: boolean
  tone?: string
  tabId?: Tab
  kind: 'calc' | 'action' | 'market' | 'clip' | 'file' | 'tab' | 'gemini'
  run: (ctrl?: boolean) => void
}

function PaletteRowIcon({ item }: { item: PaletteEntry }) {
  if (item.kind === 'calc') return <Calculator size={14} />
  if (item.kind === 'market') return <TrendingUp size={14} />
  if (item.kind === 'clip') return <Clipboard size={14} />
  if (item.kind === 'file') return <Folder size={14} />
  if (item.kind === 'gemini') return <Sparkles size={14} />
  if (item.kind === 'tab') {
    switch (item.tabId) {
      case 'today': return <Clock3 size={14} />
      case 'market': return <TrendingUp size={14} />
      case 'system': return <Cpu size={14} />
      case 'quota': return <Gauge size={14} />
      case 'search': return <Search size={14} />
      case 'clip': return <Clipboard size={14} />
      case 'room': return <MessagesSquare size={14} />
    }
  }
  if (item.id === 'act-wrap') return <Sunset size={14} />
  if (item.id === 'act-rain') return <Headphones size={14} />
  if (item.id === 'act-focus25' || item.id === 'start-focus') return <Flame size={14} />
  if (item.id === 'act-mini') return <Minimize2 size={14} />
  if (item.id === 'add-goal') return <Plus size={14} />
  return <Zap size={14} />
}

export const CommandPalette = memo(function CommandPalette({
  open,
  studio,
  tabList,
  soundPlaying,
  onClose,
  onGoTab,
  onAddGoal,
  onStartFocus,
  onToggleSound,
  onToggleMini,
  onOpenWrapup,
  onAgentActions,
  send,
  copy
}: {
  open: boolean
  studio: Studio
  tabList: Tab[]
  soundPlaying: boolean
  onClose: () => void
  onGoTab: (tab: Tab, expand?: boolean) => void
  onAddGoal: (text: string) => Promise<void>
  onStartFocus: (minutes: number) => void
  onToggleSound: () => void
  onToggleMini: () => void
  onOpenWrapup: () => void
  onAgentActions?: (actions: AgentAction[]) => Promise<string[]>
  send: Dispatch
  copy: (text: string) => void
}) {
  const [query, setQuery] = useState('')
  const [idx, setIdx] = useState(0)
  const [aiBusy, setAiBusy] = useState(false)
  const [aiReply, setAiReply] = useState('')
  const [aiSteps, setAiSteps] = useState<string[]>([])
  const [aiError, setAiError] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const searchDebounce = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const hasGemini = studio.config.aiEnabled && !!studio.cli.agy && typeof window.until.askGemini === 'function'

  useEffect(() => {
    if (!open) return
    setQuery('')
    setIdx(0)
    setAiError('')
    const t = setTimeout(() => inputRef.current?.focus(), 20)
    return () => clearTimeout(t)
  }, [open])

  const invokeGemini = async (rawPrompt: string) => {
    if (!hasGemini || aiBusy) return
    const cleaned = rawPrompt.trim().replace(/^(?:[?？/]|(?:ai|gemini|g)\s+)/i, '').trim()
    if (!cleaned) return
    setAiBusy(true)
    setAiError('')
    setAiReply('')
    setAiSteps([])
    try {
      const res = await window.until.askGemini!(cleaned)
      const clientSteps = onAgentActions ? await onAgentActions(res.actions) : []
      setAiReply(res.reply)
      setAiSteps([...res.executed, ...clientSteps])
      // If Gemini opened wrapup or switched to mini mode, dismiss palette cleanly
      if (res.actions.some(a => a.type === 'wrapup' || (a.type === 'mini' && a.enabled))) {
        onClose()
      }
    } catch (e) {
      setAiError((e as Error).message.replace(/^.*?Error: /, ''))
    } finally {
      setAiBusy(false)
    }
  }

  // Trigger live Everything/builtin file search when user types >= 2 chars (and not a special prefix command)
  useEffect(() => {
    if (!open) return
    const q = query.trim()
    clearTimeout(searchDebounce.current)
    if (q.length >= 2 && !/^(t\s|\+\s|f\s|focus\s|[?？/]|ai\s|g\s)/i.test(q) && !evaluateQuickCalc(q)) {
      searchDebounce.current = setTimeout(() => {
        void send({ type: 'searchQuery', query: q, filter: 'all' })
      }, 90)
    }
    return () => clearTimeout(searchDebounce.current)
  }, [open, query, send])

  const entries = useMemo<PaletteEntry[]>(() => {
    const q = query.trim()
    const ql = q.toLowerCase()
    const list: PaletteEntry[] = []
    const explicitAi = /^(?:[?？/]|(?:ai|gemini|g)\s+)/i.test(q)
    const aiText = q.replace(/^(?:[?？/]|(?:ai|gemini|g)\s+)/i, '').trim()

    // 0. Explicit Gemini invocation at very top
    if (hasGemini && explicitAi && aiText) {
      list.push({
        id: 'gemini-explicit',
        group: 'Gemini 副驾',
        title: `让 Gemini 执行：「${aiText}」`,
        sub: '理解自然语言并联动操作工作台（目标 / 专注 / 白噪音 / 行情预警 / 端口）',
        badge: aiBusy ? '思考中…' : 'Enter 执行',
        kind: 'gemini',
        run: () => { void invokeGemini(aiText) }
      })
    }

    // 1. Live Calculator / Unit Conversion
    const calc = evaluateQuickCalc(q)
    if (calc) {
      list.push({
        id: 'calc',
        group: '实时计算',
        title: calc.value,
        sub: calc.detail,
        badge: '回车复制',
        kind: 'calc',
        run: () => { copy(calc.value); onClose() }
      })
    }

    // 2. Quick Add Goal: `t xxx` or `+ xxx`
    const goalMatch = /^(?:t|\+)\s+(.+)$/i.exec(q)
    if (goalMatch) {
      const text = goalMatch[1].trim()
      list.push({
        id: 'add-goal',
        group: '快捷指令',
        title: `添加今日目标：${text}`,
        sub: '直接记入今日清单',
        badge: '回车添加',
        kind: 'action',
        run: () => { void onAddGoal(text); onClose() }
      })
    }

    // 3. Quick Focus Timer: `f 25` / `focus 45`
    const focusMatch = /^(?:f|focus|专注)\s*(\d{1,3})?$/i.exec(q)
    if (focusMatch && q.length > 0) {
      const mins = Math.max(1, Math.min(180, Number(focusMatch[1] || 25)))
      list.push({
        id: 'start-focus',
        group: '快捷指令',
        title: `开启 ${mins} 分钟心流专注`,
        sub: '开始倒计时，完成后记入今日时间带',
        badge: `${mins}m`,
        kind: 'action',
        run: () => { onStartFocus(mins); onGoTab('today', false); onClose() }
      })
    }

    // 4. Live Market Quotes & Macro Indicators match
    if (q && !explicitAi) {
      const mktHits = studio.market.quotes.filter(m =>
        m.name.toLowerCase().includes(ql) || m.symbol.toLowerCase().includes(ql) || m.id.includes(ql) || m.tag.toLowerCase().includes(ql)
      )
      for (const m of mktHits.slice(0, 3)) {
        const pct = m.changePct !== undefined ? `${m.changePct > 0 ? '+' : ''}${m.changePct.toFixed(2)}%` : '—'
        list.push({
          id: 'mkt-' + m.id,
          group: '实时行情',
          title: `${m.name}  ${m.price !== undefined ? m.price.toLocaleString('en-US', { minimumFractionDigits: m.decimals, maximumFractionDigits: m.decimals }) : '—'}`,
          sub: `${m.symbol} · ${m.sub}`,
          badge: pct,
          tone: m.changePct === undefined ? '' : (m.changePct >= 0 ? (studio.config.redUp ? 'tone-red' : 'tone-green') : (studio.config.redUp ? 'tone-green' : 'tone-red')),
          kind: 'market',
          run: () => { onGoTab('market', true); onClose() }
        })
      }
      const macroHits = (studio.macro?.quotes ?? []).filter(m =>
        m.name.toLowerCase().includes(ql) || m.id.includes(ql) || m.sub.toLowerCase().includes(ql) || m.tag.toLowerCase().includes(ql)
      )
      for (const m of macroHits.slice(0, 3)) {
        const val = m.price !== undefined ? m.price.toFixed(m.decimals) + (m.isRate ? '%' : '') : '—'
        const badge = m.isRate
          ? (m.changeBps !== undefined ? `${m.changeBps > 0 ? '+' : ''}${m.changeBps.toFixed(1)} bp` : '—')
          : (m.changePct !== undefined ? `${m.changePct > 0 ? '+' : ''}${m.changePct.toFixed(2)}%` : '—')
        list.push({
          id: 'macro-' + m.id,
          group: '市场指标',
          title: `${m.name}  ${val}`,
          sub: m.sub,
          badge,
          tone: m.change === undefined ? '' : (m.change >= 0 ? (studio.config.redUp ? 'tone-red' : 'tone-green') : (studio.config.redUp ? 'tone-green' : 'tone-red')),
          kind: 'market',
          run: () => { onGoTab('market', true); onClose() }
        })
      }
    }

    // 5. Built-in quick actions
    if (!explicitAi) {
      const actions: { id: string; keys: string; title: string; sub: string; badge: string; run: () => void }[] = [
        { id: 'act-wrap', keys: 'wrap 复盘 日报 sunset 23', title: '打开 23:00 日落复盘卡片', sub: '汇总今日完成度、专注与市场快照', badge: '复盘', run: () => { onOpenWrapup(); onClose() } },
        { id: 'act-rain', keys: 'rain sound 白噪音 夜雨 声景', title: soundPlaying ? '暂停环境白噪音' : '开启夜雨白噪音', sub: '本地合成零延迟声景', badge: soundPlaying ? '播放中' : '声景', run: () => { onToggleSound(); onClose() } },
        { id: 'act-focus25', keys: 'focus 专注 番茄 25', title: '开始 25 分钟心流专注', sub: '可随时在今日或迷你胶囊查看', badge: '25 分钟', run: () => { onStartFocus(25); onClose() } },
        { id: 'act-mini', keys: 'mini 迷你 胶囊 悬浮', title: '切换迷你悬浮胶囊', sub: '轻巧悬停于桌面角落', badge: '悬浮', run: () => { onToggleMini(); onClose() } }
      ]
      for (const a of actions) {
        if (!q || a.keys.includes(ql) || a.title.toLowerCase().includes(ql)) {
          list.push({ id: a.id, group: '快捷动作', title: a.title, sub: a.sub, badge: a.badge, kind: 'action', run: a.run })
        }
      }
    }

    // 6. Module Navigation
    if (!explicitAi) {
      tabList.forEach((tab) => {
        const label = tabs[tab]
        const skyMatch = tab === 'sky' && ['天象', '月相', '日落', '节气', '观星', '天象仪', 'observatory'].some(word => word.includes(ql))
        if (!q || label.includes(q) || tab.includes(ql) || skyMatch) {
          list.push({
            id: 'tab-' + tab,
            group: '工作台模块',
            title: `前往「${label}」`,
            sub: tab === 'search' ? '本地文件快搜与预览' : tab === 'clip' ? '剪贴板时光机与灵感暂存箱' : `切换至 ${label} 面板`,
            badge: `Ctrl ${tabShortcut[tab]}`,
            badgeKbd: true,
            tabId: tab,
            kind: 'tab',
            run: () => { onGoTab(tab, tab !== 'today'); onClose() }
          })
        }
      })
    }

    // 7. Clipboard history hits (when typing)
    if (q && !explicitAi) {
      const clips = studio.clip.items
        .filter(c => c.kind !== 'image' && c.text.toLowerCase().includes(ql))
        .slice(0, 3)
      for (const c of clips) {
        list.push({
          id: 'clip-' + c.id,
          group: '剪贴板历史',
          title: c.text.replace(/\s+/g, ' ').slice(0, 62),
          sub: fmtRelTime(c.at) + (c.pinned ? ' · 已置顶' : ''),
          badge: '回车复制',
          kind: 'clip',
          run: () => { void send({ type: 'clipCopy', id: c.id }); copy(c.text); onClose() }
        })
      }
    }

    // 8. Live Everything / Local File search hits
    if (q.length >= 2 && !explicitAi && studio.search.query.trim().toLowerCase() === ql && studio.search.items.length > 0) {
      for (const item of studio.search.items.slice(0, 5)) {
        list.push({
          id: 'file-' + item.path,
          group: studio.search.engine === 'everything' ? 'Everything 全盘文件' : '本地文件',
          title: item.name,
          sub: item.dir,
          badge: item.isFolder ? '文件夹' : '回车打开',
          kind: 'file',
          run: (ctrl) => { void send({ type: 'searchOpen', path: item.path, reveal: !!ctrl }); onClose() }
        })
      }
    }

    // 9. Smart Gemini entry for any natural-language query (placed first if nothing else matched!)
    if (hasGemini && q.length >= 2 && !explicitAi && !calc && !goalMatch && !focusMatch) {
      const geminiEntry: PaletteEntry = {
        id: 'gemini-auto',
        group: 'Gemini 副驾',
        title: `交给 Gemini 执行：「${q}」`,
        sub: '自动理解需求并编排多个软件操作（Tab 随时直达）',
        badge: aiBusy ? '思考中…' : 'Tab / Enter',
        kind: 'gemini',
        run: () => { void invokeGemini(q) }
      }
      if (list.length === 0 || q.length >= 5) list.unshift(geminiEntry)
      else list.push(geminiEntry)
    }

    return list.slice(0, 14)
  }, [query, studio.market.quotes, studio.config.redUp, studio.clip.items, studio.search, tabList, soundPlaying, hasGemini, aiBusy, copy, onAddGoal, onClose, onGoTab, onOpenWrapup, onStartFocus, onToggleMini, onToggleSound, send])

  useEffect(() => {
    setIdx(0)
  }, [entries.length, query])

  return <AnimatePresence>
    {open && (
      <motion.div
        className="palette-backdrop"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.14 }}
        onClick={onClose}
      >
        <motion.div
          className="palette-box"
          initial={{ opacity: 0, y: -14, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -10, scale: 0.97 }}
          transition={{ duration: 0.18, ease: EASE }}
          onClick={e => e.stopPropagation()}
        >
          <div className="palette-input-row">
            <CmdIcon size={16} className="palette-ico" />
            <input
              ref={inputRef}
              value={query}
              placeholder={hasGemini ? '搜索、计算，或让 Gemini 帮你做…' : '搜索文件、算式或快捷动作…'}
              onChange={e => setQuery(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Escape') { e.preventDefault(); onClose() }
                else if (e.key === 'Tab' && hasGemini && query.trim()) { e.preventDefault(); void invokeGemini(query) }
                else if (e.key === 'ArrowDown') { e.preventDefault(); setIdx(i => entries.length ? (i + 1) % entries.length : 0) }
                else if (e.key === 'ArrowUp') { e.preventDefault(); setIdx(i => entries.length ? (i - 1 + entries.length) % entries.length : 0) }
                else if (e.key === 'Enter') {
                  e.preventDefault()
                  if (entries[idx]) entries[idx].run(e.ctrlKey)
                  else if (hasGemini && query.trim()) void invokeGemini(query)
                }
              }}
            />
            {hasGemini && (
              <button
                type="button"
                className={'gemini-trigger' + (aiBusy ? ' busy' : '')}
                disabled={aiBusy || !query.trim()}
                title="交给 Gemini 智能执行 (Tab)"
                onClick={() => void invokeGemini(query)}
              >
                <Sparkles size={12} />{aiBusy ? '执行中…' : 'Gemini'}
              </button>
            )}
            <kbd>ESC</kbd>
          </div>

          {(aiBusy || aiReply || aiError) && (
            <div className={'palette-ai-card' + (aiError ? ' is-error' : '')}>
              <div className="palette-ai-head">
                <Sparkles size={13} className={aiBusy ? 'spin' : ''} />
                <b>{aiBusy ? 'Gemini 正在理解并调度工作台…' : aiError ? 'Gemini 未能完成' : 'Gemini 已执行'}</b>
                {!aiBusy && <button className="icon-btn" onClick={() => { setAiReply(''); setAiSteps([]); setAiError('') }}><X size={12} /></button>}
              </div>
              {aiError && <p className="palette-ai-msg">{aiError}</p>}
              {aiReply && <p className="palette-ai-msg">{aiReply}</p>}
              {aiSteps.length > 0 && (
                <div className="palette-ai-steps">
                  {aiSteps.map((s, i) => <span key={i}><Check size={11} />{s}</span>)}
                </div>
              )}
            </div>
          )}

          <div className="palette-list">
            {entries.map((item, i) => (
              <button
                key={item.id}
                type="button"
                className={'palette-row' + (i === idx ? ' active' : '') + (item.kind === 'calc' ? ' is-calc' : '') + (item.kind === 'gemini' ? ' is-gemini' : '')}
                onMouseEnter={() => setIdx(i)}
                onClick={e => item.run(e.ctrlKey)}
              >
                <span className="palette-kind">
                  <PaletteRowIcon item={item} />
                </span>
                <div className="palette-text">
                  <b>{item.title}</b>
                  {item.sub && <small>{item.sub}</small>}
                </div>
                <span className="palette-group">{item.group}</span>
                {item.badge && <em className={'palette-badge ' + (item.badgeKbd ? 'is-kbd ' : '') + (item.tone || '')}>{item.badge}</em>}
              </button>
            ))}
          </div>

          <div className="palette-foot">
            <span>{hasGemini ? 'Alt+Space 全局呼出 · Tab 随时交给 Gemini 执行' : 'Alt+Space 全局呼出 · Ctrl+K 应用内呼出'}</span>
            <span>↑↓ 选择 · Enter 执行 · Ctrl+Enter 定位文件</span>
          </div>
        </motion.div>
      </motion.div>
    )}
  </AnimatePresence>
})

/* ================= 4. 23:00 Sunset Daily Wrap-up Card ================= */

export const SunsetWrapup = memo(function SunsetWrapup({
  open,
  settings,
  day,
  quotes,
  portfolio,
  note,
  redUp,
  onClose,
  copy,
}: {
  open: boolean
  settings: Settings
  day?: Day
  quotes: MarketQuote[]
  portfolio?: PortfolioState
  note: string
  redUp: boolean
  onClose: () => void
  copy: (text: string) => void
}) {
  const now = Date.now()
  const key = dayKey(now)
  const t = timing(now, settings, day)
  const goals = day?.goals ?? []
  const doneCount = goals.filter(g => g.done).length
  const sessions = day?.sessions ?? []
  const focusMin = sessions.reduce((acc, s) => acc + s.minutes, 0)
  const awakeMin = day ? Math.max(1, Math.round((now - day.wake) / 60_000)) : 0
  const awakeText = `${Math.floor(awakeMin / 60)} 小时 ${awakeMin % 60} 分`
  const keyQuotes = quotes.filter(q => ['spx', 'gold', 'btc', 'sse'].includes(q.id) && q.price !== undefined)
  const etfSum = useMemo(() => portfolio?.holdings?.length ? evaluatePortfolio(portfolio) : null, [portfolio])

  const buildMarkdown = () => {
    const lines = [
      `# Until 23 · 日落复盘（${key}）`,
      '',
      `- 首次唤醒：${day ? clock(day.wake) : '—'}（已清醒 ${awakeText}）`,
      `- 收工状态：${day?.finish ? clock(day.finish.at) + ' 已收工' : (t.over ? '已超 ' + t.display : '距 ' + settings.deadline + ' 还剩 ' + t.display)}`,
      `- 心流专注：${sessions.length} 段，共 ${focusMin} 分钟`,
      `- 今日目标：${doneCount} / ${goals.length} 完成`,
      ...goals.map(g => `  - [${g.done ? 'x' : ' '}] ${g.text}`)
    ]
    if (etfSum) {
      lines.push('', `## ${portfolio!.fundName}`, `- 今日涨跌：${etfSum.dayPnlPct > 0 ? '+' : ''}${etfSum.dayPnlPct.toFixed(2)}% · 累计浮盈：${etfSum.totalPnlPct > 0 ? '+' : ''}${etfSum.totalPnlPct.toFixed(2)}%（共 ${etfSum.rows.length} 只正股）`)
    }
    if (keyQuotes.length) {
      lines.push('', '## 市场快照')
      for (const q of keyQuotes) {
        const pct = q.changePct !== undefined ? `${q.changePct > 0 ? '+' : ''}${q.changePct.toFixed(2)}%` : ''
        lines.push(`- ${q.name}：${q.price!.toLocaleString('en-US', { minimumFractionDigits: q.decimals, maximumFractionDigits: q.decimals })} (${pct})`)
      }
    }
    if (note.trim()) {
      lines.push('', '## 灵感摘录', note.trim())
    }
    return lines.join('\n')
  }

  return <AnimatePresence>
    {open && (
      <motion.div
        className="palette-backdrop"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.16 }}
        onClick={onClose}
      >
        <motion.div
          className="wrapup-card"
          initial={{ opacity: 0, y: 16, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 10, scale: 0.96 }}
          transition={{ duration: 0.22, ease: EASE }}
          onClick={e => e.stopPropagation()}
        >
          <div className="wrapup-hero">
            <div>
              <p className="eyebrow">DAILY SUNSET WRAP-UP</p>
              <h2>{key} · 日落复盘</h2>
            </div>
            <button className="icon-btn" aria-label="关闭" onClick={onClose}><X size={15} /></button>
          </div>

          <div className="wrapup-metrics">
            <div><small>首次唤醒</small><b>{day ? clock(day.wake) : '—'}</b><span>清醒 {awakeText}</span></div>
            <div><small>今日目标</small><b>{doneCount}/{goals.length}</b><span>{goals.length ? Math.round((doneCount / goals.length) * 100) + '% 达成' : '轻装上阵'}</span></div>
            <div><small>心流专注</small><b>{focusMin}m</b><span>{sessions.length} 段专注记录</span></div>
          </div>

          {goals.length > 0 && (
            <div className="wrapup-section">
              <h3>今日清单</h3>
              <ul className="wrapup-goals">
                {goals.map(g => (
                  <li key={g.id} className={g.done ? 'done' : ''}>
                    <i className={g.done ? 'ok' : ''}>{g.done && <Check size={10} />}</i>
                    <span>{g.text}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {etfSum && (
            <div className="wrapup-section">
              <h3>{portfolio!.fundName}</h3>
              <div className="wrapup-etf-strip">
                <span>今日 <b className={(etfSum.dayPnlPct >= 0 ? (redUp ? 'tone-red' : 'tone-green') : (redUp ? 'tone-green' : 'tone-red'))}>{etfSum.dayPnlPct > 0 ? '+' : ''}{etfSum.dayPnlPct.toFixed(2)}%</b></span>
                <span>累计 <b className={(etfSum.totalPnlPct >= 0 ? (redUp ? 'tone-red' : 'tone-green') : (redUp ? 'tone-green' : 'tone-red'))}>{etfSum.totalPnlPct > 0 ? '+' : ''}{etfSum.totalPnlPct.toFixed(2)}%</b></span>
                <span>{etfSum.rows.length} 只正股 · 前3占 {etfSum.top3Weight.toFixed(0)}%</span>
              </div>
            </div>
          )}

          {keyQuotes.length > 0 && (
            <div className="wrapup-section">
              <h3>市场收盘快照</h3>
              <div className="wrapup-markets">
                {keyQuotes.map(q => {
                  const up = (q.changePct ?? 0) >= 0
                  const tone = up ? (redUp ? 'tone-red' : 'tone-green') : (redUp ? 'tone-green' : 'tone-red')
                  return <div key={q.id}>
                    <span>{q.name}</span>
                    <b>{q.price!.toLocaleString('en-US', { minimumFractionDigits: q.decimals, maximumFractionDigits: q.decimals })}</b>
                    <em className={tone}>{q.changePct !== undefined ? `${q.changePct > 0 ? '+' : ''}${q.changePct.toFixed(2)}%` : '—'}</em>
                  </div>
                })}
              </div>
            </div>
          )}

          {note.trim() && (
            <div className="wrapup-section">
              <h3>灵感暂存箱摘录</h3>
              <p className="wrapup-note">{note.trim().slice(0, 260)}{note.trim().length > 260 ? '…' : ''}</p>
            </div>
          )}

          <div className="wrapup-actions">
            <button className="primary" onClick={() => { copy(buildMarkdown()); onClose() }}>
              <Copy size={13} />复制 Markdown 日报
            </button>
          </div>
        </motion.div>
      </motion.div>
    )}
  </AnimatePresence>
})

export { soundscape }
