import { focusAt, idleFocus, type FocusCommand } from './shared/focus'
import { emptyRoster } from './shared/projects'
import { ProjectTrail } from './components/ProjectTrail'
import { useCoarseClock, useSecondClock } from './components/useClock'
import { deferredPage } from './components/deferredPage'
import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { AnimatePresence, MotionConfig, motion } from 'framer-motion'
import {
  Route, Orbit, PanelLeftOpen, PanelLeftClose, Gauge, MessagesSquare, Clock3,
  ChevronRight, GitBranch, ArrowUpRight, Check, CircleDot, Grid2X2,
  Minimize2, Minus, Pin, Settings2, Sunrise, X, TrendingUp, Cpu, Search,
  Cloud, Smartphone, ClipboardList, Command as CmdIcon, Square, Copy, Maximize, Shrink, MoreHorizontal, Play, Pause, RotateCcw, Sunset
} from 'lucide-react'
import { observeState } from './shared/updates'
import { moonLight } from './shared/astronomy'
import type { LucideIcon } from 'lucide-react'
import { tabs, tabEnabled, tabShortcut, summary, marketSummary, usable, type AgentAction, type Tab, type Command, type Studio } from './shared/studio'
import type { AstroLocation } from './shared/astroLocation'
import { SOUND_PRESETS, type BrainwaveId, type SoundId, type SoundPreset } from './shared/soundscape'
import type { Action, Day, Settings, Snapshot } from './shared/model'
import { atTime, clock, dayKey, phase, timing } from './shared/time'
import { Dial, Matrix, ObservatorySky, phases } from './components/Dial'
import { Goals } from './components/Goals'
import { Days } from './components/Days'
import { SettingsPanel } from './components/Settings'
import { Mini } from './components/Mini'
import { StudioSettings } from './components/StudioSettings'
import { ClipPage, CommandPalette, FocusSoundDock, SunsetWrapup, soundscape, fmtTimer, type FocusTimerState } from './components/PowerPages'

const extended = () => import('./components/ExtendedPages')
const dashboard = () => import('./components/StudioPages')
const MarketPage = deferredPage(async () => (await extended()).MarketPage)
const SystemPage = deferredPage(async () => (await extended()).SystemPage)
const SearchPage = deferredPage(async () => (await extended()).SearchPage)
const QuotaPage = deferredPage(async () => (await dashboard()).QuotaPage)
const RoomPage = deferredPage(async () => (await dashboard()).RoomPage)
const SkyView = deferredPage(async () => (await import('./components/SkyView')).SkyView)
const DrivePage = deferredPage(async () => memo((await import('./components/DrivePage')).DrivePage))
const TransferPage = deferredPage(async () => memo((await import('./components/TransferPage')).TransferPage))
const warmPage: Partial<Record<Tab, () => Promise<unknown>>> = {
  market: MarketPage.warm, system: SystemPage.warm, search: SearchPage.warm, quota: QuotaPage.warm,
  room: RoomPage.warm, drive: DrivePage.warm, transfer: TransferPage.warm, sky: SkyView.warm
}

// Pick only the immutable IPC slices this page renders. The component props
// are typed as Pick<Studio,...> so additional dependencies are explicit.
function useSlices<const K extends keyof Studio>(studio: Studio | undefined, ...keys: K[]) {
  return useMemo(() => Object.fromEntries(keys.map(key => [key, studio?.[key]])) as Pick<Studio, K>,
    keys.map(key => studio?.[key]))
}

const navIcons: Record<Tab, LucideIcon> = {
  today: Clock3,
  sky: Orbit,
  market: TrendingUp,
  system: Cpu,
  quota: Gauge,
  search: Search,
  clip: ClipboardList,
  transfer: Smartphone,
  drive: Cloud,
  room: MessagesSquare,
}

const NAV_GROUPS: { title: string; items: Tab[] }[] = [
  { title: '节律', items: ['today', 'sky'] },
  { title: '观测', items: ['market', 'system', 'quota'] },
  { title: '效率', items: ['search', 'clip', 'transfer', 'drive', 'room'] }
]

const TAB_ORDER: Tab[] = ['today', 'market', 'system', 'quota', 'search', 'clip', 'room', 'drive', 'sky', 'transfer']
const EASE_SILK = [0.22, 1, 0.36, 1] as const
const EASE_DRAWER = [0.16, 1, 0.3, 1] as const
const SPRING_PILL = { type: 'spring' as const, stiffness: 520, damping: 36, mass: 0.72 }

function Tool({ icon: Icon, name, click, selected, className }: { icon: LucideIcon; name: string; click: () => void; selected?: boolean; className?: string }) {
  return <button className={'icon-btn' + (selected ? ' active' : '') + (className ? ' ' + className : '')} aria-label={name} title={name} aria-pressed={selected}
    onClick={click}><Icon size={15} strokeWidth={1.65} /></button>
}

function Brand() {
  return <span className="brand"><svg viewBox="0 0 30 30" aria-hidden="true"><path d="M7.2 15a7.8 7.8 0 0 1 15.6 0M4 16h22M7.5 20h15M11 24h8" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" /><circle cx="23.1" cy="6.4" r="1.05" fill="currentColor" /></svg>Until 23</span>
}

const QuickFocus = memo(function QuickFocus({ timer, toggle, reset }: {
  timer: FocusTimerState; toggle: () => void; reset: () => void
}) {
  const now = useSecondClock(timer.running)
  const focusTimer = focusAt(timer, now)
  const inSession = timer.running || timer.pausedMs !== undefined
  const focusAction = timer.running ? '暂停专注' : inSession ? '继续专注' : '开始专注'
  return <div className={'focus-pill' + (inSession ? ' active' : '')}>
    <button onClick={toggle} aria-label={focusAction} title={focusAction + (timer.label ? ' · ' + timer.label : '')}>
      {timer.running ? <Pause size={12} fill="currentColor" /> : <Play size={12} fill="currentColor" />}
      {inSession ? (timer.running ? '' : '继续 ') + fmtTimer(focusTimer.remainingSec) : '专注 ' + Math.round(timer.totalSec / 60) + ' 分钟'}
    </button>
    {inSession && <button title="重置专注" aria-label="重置专注" onClick={reset}><RotateCcw size={12}/></button>}
    {inSession && <i style={{ width: (1 - focusTimer.remainingSec / focusTimer.totalSec) * 100 + '%' }} />}
  </div>
})

const TodayView = memo(function TodayView({
  settings, days, astroLocation, openingAnimations, aiEnabled, quotaRings, quotaCount, marketPulse, viewSwitch, act, finish, go,
  focusTimer: timer, soundPlaying, soundLevels, soundBrainwave, soundBrainwaveLevel, projectName, onProjects,
  onStartFocus, onToggleFocus, onResetFocus, onLabelChange, onToggleSound, onSoundLevel, onApplyPreset, onBrainwave, onBrainwaveLevel, onOpenWrapup
}: {
  settings: Settings
  days: Record<string, Day>
  astroLocation: AstroLocation
  openingAnimations: boolean
  aiEnabled: boolean
  quotaRings: { brand: string; pct?: number }[]
  quotaCount: number
  marketPulse: string
  viewSwitch: React.ReactNode
  act: (action: Action) => Promise<boolean>
  finish: (key: string) => Promise<void>
  go: (tab: Tab, expand?: boolean) => void
  projectName?: string
  onProjects: () => void
  focusTimer: FocusTimerState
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
  const now = useSecondClock()
  const focusTimer = focusAt(timer, now)
  const obsRef = useRef<HTMLElement>(null)
  const key = dayKey(now), day = days[key], t = timing(now, settings, day)
  const atmosphere = phase(now, t.over), { label, Icon } = phases[atmosphere]
  const date = new Date(atTime(key, '12:00'))
  const dateText = date.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' }) + ' · ' + date.toLocaleDateString('zh-CN', { weekday: 'long' })

  const pointer = useRef({ frame: 0, x: 0, y: 0 })
  useEffect(() => {
    const cursor = pointer.current
    return () => cancelAnimationFrame(cursor.frame)
  }, [])
  const onObsMove = (e: React.MouseEvent<HTMLElement>) => {
    const cursor = pointer.current
    cursor.x = e.clientX
    cursor.y = e.clientY
    if (!cursor.frame) cursor.frame = requestAnimationFrame(paintPointer)
  }
  const paintPointer = () => {
    const cursor = pointer.current
    cursor.frame = 0
    const el = obsRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const rx = Math.max(0, Math.min(1, (cursor.x - rect.left) / rect.width))
    const ry = Math.max(0, Math.min(1, (cursor.y - rect.top) / rect.height))
    const nx = (rx - 0.5) * 2
    const ny = (ry - 0.5) * 2
    const deg = Math.atan2(ry - 0.56, rx - 0.5) * 180 / Math.PI + 90
    el.style.setProperty('--px', (-nx * 5).toFixed(2) + 'px')
    el.style.setProperty('--py', (-ny * 3.2).toFixed(2) + 'px')
    el.style.setProperty('--mx', (rx * 100).toFixed(1) + '%')
    el.style.setProperty('--my', (ry * 100).toFixed(1) + '%')
    el.style.setProperty('--glint-deg', deg.toFixed(1) + 'deg')
    el.style.setProperty('--glint-shift', (nx * 24 + ny * 14).toFixed(1) + '%')
    el.style.setProperty('--glint-op', '1')
    el.dataset.mx = rx.toFixed(3)
    el.dataset.my = ry.toFixed(3)
  }
  const onObsLeave = () => {
    cancelAnimationFrame(pointer.current.frame)
    pointer.current.frame = 0
    const el = obsRef.current
    if (!el) return
    el.style.setProperty('--px', '0px')
    el.style.setProperty('--py', '0px')
    el.style.setProperty('--glint-op', '0')
    delete el.dataset.mx
    delete el.dataset.my
  }

  const skyWeather = useMemo(() => (
    soundPlaying
      ? {
        rain: soundLevels.rain ?? 0,
        thunder: soundLevels.thunder ?? 0,
        wind: soundLevels.wind ?? 0,
        fire: soundLevels.fire ?? 0
      }
      : undefined
  ), [soundPlaying, soundLevels.rain, soundLevels.thunder, soundLevels.wind, soundLevels.fire])

  const focusProgress = focusTimer.running || focusTimer.remainingSec < focusTimer.totalSec
    ? Math.max(0, Math.min(1, 1 - focusTimer.remainingSec / Math.max(1, focusTimer.totalSec)))
    : undefined

  return <main className="main-scroll">
    <section ref={obsRef} className="observatory" onMouseMove={onObsMove} onMouseLeave={onObsLeave}>
      <div className="landscape" aria-hidden="true" />
      <ObservatorySky atmosphere={atmosphere} loc={astroLocation} weather={skyWeather} />
      <div className="masthead"><div><h1>今日余额</h1><p>{dateText}</p></div>
        <div className="masthead-right">
          {viewSwitch}
          <span className="phase-tag"><Icon size={12} />{label}</span>
        </div>
      </div>
      <div className="stage"><AnimatePresence initial={false} mode="wait"><motion.div key={settings.view}
        initial={{ opacity: 0, y: 6, scale: 0.985 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -6, scale: 0.985 }}
        transition={{ duration: 0.16, ease: EASE_SILK }}>
        {settings.view === 'halo' ? <Dial t={t} now={now} deadline={settings.deadline} atmosphere={atmosphere} hero openingEnabled={openingAnimations} focusProgress={focusProgress} />
          : <Matrix t={t} now={now} deadline={settings.deadline} />}
      </motion.div></AnimatePresence></div>
    </section>
    <motion.div
      className="lower"
      initial={openingAnimations ? { opacity: 0, y: 10 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={openingAnimations ? { duration: 0.34, delay: 0.08, ease: EASE_SILK } : { duration: 0 }}
    >
      <div className="wake-row"><span className="wake-item"><Sunrise size={15} /><span>首次唤醒</span><b>{day ? clock(day.wake) : '—'}</b></span>
        <button className="trail-open" onClick={onProjects} title={'项目轨迹 · ' + (projectName ?? '未归类')} aria-haspopup="dialog">
          <Route size={14}/>项目轨迹{projectName && <span> · {projectName}</span>}
        </button>
        <motion.button whileTap={{ scale: 0.96 }} className={'finish ' + (day?.finish ? 'finished' : '')}
          onClick={() => void finish(key)} disabled={!!day?.finish} title={day?.finish ? clock(day.finish.at) + ' 已收工' : '记录今日结束时间'}>
          {day?.finish ? <><Check size={12} />{clock(day.finish.at)} 已收工</> : <>今日收工<ArrowUpRight size={12} /></>}</motion.button></div>
      <FocusSoundDock
        day={day}
        settings={settings}
        timer={focusTimer}
        soundPlaying={soundPlaying}
        soundLevels={soundLevels}
        soundBrainwave={soundBrainwave}
        soundBrainwaveLevel={soundBrainwaveLevel}
        onStartFocus={onStartFocus}
        onToggleFocus={onToggleFocus}
        onResetFocus={onResetFocus}
        onLabelChange={onLabelChange}
        onToggleSound={onToggleSound}
        onSoundLevel={onSoundLevel}
        onApplyPreset={onApplyPreset}
        onBrainwave={onBrainwave}
        onBrainwaveLevel={onBrainwaveLevel}
        onOpenWrapup={onOpenWrapup}
      />
      <Goals dayKey={key} key={key} goals={day?.goals ?? []} act={act} deadline={settings.deadline} />
      <Days dayKey={key} days={days} />
      <div className="pulse-bar">
        <button title="打开市场仪表盘" onClick={() => go('market')}><TrendingUp size={12} />{marketPulse}</button>
        {aiEnabled && <button title="打开模型余量" onClick={() => go('quota')}>
          <span className="pulse-rings" aria-hidden="true">
            {quotaRings.map(item => {
              const r = 5, c = 2 * Math.PI * r
              const frac = item.pct !== undefined ? Math.max(0, Math.min(1, item.pct / 100)) : 0
              const stroke = item.pct === undefined ? 'var(--faint)' : item.pct < 20 ? 'var(--neg)' : item.pct < 50 ? 'var(--warn)' : 'var(--pos)'
              return <span key={item.brand} className="pulse-ring">
                <svg viewBox="0 0 14 14">
                  <circle cx="7" cy="7" r={r} fill="none" stroke="var(--surface-3)" strokeWidth="2" />
                  {item.pct !== undefined && <circle cx="7" cy="7" r={r} fill="none" stroke={stroke} strokeWidth="2" strokeDasharray={`${(c * frac).toFixed(2)} ${c.toFixed(2)}`} strokeLinecap="round" />}
                </svg>
              </span>
            })}
          </span>
          <span>额度 {quotaCount}/6</span>
        </button>}
      </div>
    </motion.div>
  </main>
})

const CompanionClock = memo(function CompanionClock({
  settings, days, finish, collapseToFocus, compact
}: {
  settings: Settings
  days: Record<string, Day>
  finish: (key: string) => Promise<void>
  collapseToFocus: () => void
  compact: boolean
}) {
  const now = useSecondClock()
  const key = dayKey(now), day = days[key], t = timing(now, settings, day)
  const atmosphere = phase(now, t.over), { label, Icon } = phases[atmosphere]
  const [short, setShort] = useState(() => window.innerHeight < 700)
  useEffect(() => {
    const screen = window.matchMedia('(max-height: 699px)')
    const update = () => setShort(screen.matches)
    screen.addEventListener('change', update)
    return () => screen.removeEventListener('change', update)
  }, [])
  if (compact || short) {
    const shortTime = t.display.slice(0, 5)
    return <button type="button" className="companion-strip" onClick={collapseToFocus} title="点击收起为专注态">
      <div className="companion-strip-top">
        <span>{t.over ? '超时 ' : '剩 '}<b>{shortTime}</b></span>
        <span>{t.remaining}%</span>
      </div>
      <div className="companion-strip-bar"><i style={{ width: Math.max(0, Math.min(100, t.remaining)) + '%' }} /></div>
    </button>
  }
  return <div className="companion-clock" onDoubleClick={collapseToFocus} title="双击收起为专注态">
    <div className="landscape" />
    <div className="companion-label"><span><Icon size={12} />{label}</span><b>今日余额</b></div>
    <div className="tiny-halo"><Dial t={t} now={now} atmosphere={atmosphere} deadline={settings.deadline} /></div>
    <motion.button whileTap={{ scale: 0.96 }} className={'finish' + (day?.finish ? ' finished' : '')} disabled={!!day?.finish} onClick={() => void finish(key)}>
      {day?.finish ? <><Check size={11} />{clock(day.finish.at)} 已收工</> : <>今日收工<ArrowUpRight size={11} /></>}
    </motion.button>
  </div>
})

const MiniShell = memo(function MiniShell({
  settings, days, restore, alert, focus, soundPlaying
}: {
  settings: Settings
  days: Record<string, Day>
  restore: () => void
  alert: '' | 'ok breathe' | 'warning'
  focus: FocusTimerState
  soundPlaying: boolean
}) {
  const now = useSecondClock()
  const key = dayKey(now), t = timing(now, settings, days[key])
  return <motion.div className="mini-wrap" initial={{ opacity: 0, scale: 0.93 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.18, ease: EASE_SILK }}>
    <Mini t={t} restore={restore} focus={focusAt(focus, now)} soundPlaying={soundPlaying} />
    {alert && <i className={'mini-light signal ' + alert} />}
  </motion.div>
})

const pageVariants = {
  enter: (dir: number) => ({ opacity: 0, y: dir * 14, scale: 0.992 }),
  center: { opacity: 1, y: 0, scale: 1 },
  exit: (dir: number) => ({ opacity: 0, y: dir * -10, scale: 0.994 })
}

export default function App() {
  const [snap, setSnap] = useState<Snapshot | null>(null)
  const marketProps = useSlices(snap?.studio, 'market', 'macro', 'fed', 'portfolio', 'config', 'navigation')
  const quotaProps = useSlices(snap?.studio, 'quota', 'codexAccounts', 'usage', 'config', 'navigation')
  const searchProps = useSlices(snap?.studio, 'search')
  const clipProps = useSlices(snap?.studio, 'clip', 'config')
  const roomProps = useSlices(snap?.studio, 'room', 'cli')
  const tabToWarm = snap?.studio.tab
  useEffect(() => {
    // The transition already has an exit phase. Read the local chunk then,
    // before the entering panel mounts.
    if (tabToWarm) void warmPage[tabToWarm]?.().catch(() => {})
  }, [tabToWarm])
  const [sharing, setSharing] = useState(false)
  useEffect(() => window.until.onSharing(setSharing), [])
  const [prefs, setPrefs] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const moreRef = useRef<HTMLDivElement>(null)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [wrapupOpen, setWrapupOpen] = useState(false)
  const [message, setMessage] = useState('')
  const [problem, setProblem] = useState('')
  const [searchFocusTick, setSearchFocusTick] = useState(0)
  const [projectsOpen, setProjectsOpen] = useState(false)
  const [roster, setRoster] = useState(emptyRoster)
  const openProjects = useCallback(() => setProjectsOpen(true), [])
  const closeProjects = useCallback(() => setProjectsOpen(false), [])
  const openWrapup = useCallback(() => setWrapupOpen(true), [])
  const [label, setLabel] = useState<string>()
  const currentLabel = useRef('')
  const focusTimer = useMemo(() => {
    const timer = snap?.focusTimer ?? idleFocus()
    return label === undefined || label === timer.label ? timer : { ...timer, label }
  }, [snap?.focusTimer, label])
  currentLabel.current = focusTimer.label
  useEffect(() => {
    let active = true
    void window.until.project({ type: 'list' }).then(value => {
      if (active) setRoster(value)
    }).catch(() => { if (active) setMessage('暂时无法读取项目关联') })
    return () => { active = false }
  }, [])
  const [soundPlaying, setSoundPlaying] = useState(false)
  const [soundLevels, setSoundLevels] = useState<Record<SoundId, number>>(() => soundscape.getState().levels)
  const [soundBrainwave, setSoundBrainwave] = useState<BrainwaveId>(() => soundscape.getState().brainwave)
  const [soundBrainwaveLevel, setSoundBrainwaveLevel] = useState<number>(() => soundscape.getState().brainwaveLevel)
  const prevTabRef = useRef<Tab>('today')
  const [dir, setDir] = useState(1)
  const coarseNow = useCoarseClock()

  useEffect(() => { setPrefs(false); setMoreOpen(false) }, [snap?.studio.navigation, snap?.studio.mode])

  useEffect(() => {
    if (!moreOpen) return
    const onDown = (e: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) setMoreOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [moreOpen])

  useEffect(() => {
    const current = snap?.studio.tab
    if (!current || current === prevTabRef.current) return
    const nextIdx = TAB_ORDER.indexOf(current)
    const prevIdx = TAB_ORDER.indexOf(prevTabRef.current)
    setDir(nextIdx >= prevIdx ? 1 : -1)
    prevTabRef.current = current
  }, [snap?.studio.tab])

  const command = useCallback(async (c: Command) => {
    try { await window.until.command(c); return true }
    catch (e) { setMessage((e as Error).message.replace(/^.*?Error: /, '')); return false }
  }, [])

  useEffect(() => {
    if (!prefs) return
    void command({ type: 'settingsOpen', opened: true })
    return () => { void command({ type: 'settingsOpen', opened: false }) }
  }, [prefs, command])

  const copy = useCallback(async (text: string) => {
    try { await navigator.clipboard.writeText(text); setMessage('已复制') }
    catch { setMessage('无法写入剪贴板') }
  }, [])

  useEffect(() => {
    const off = observeState(window.until, setSnap, e => setProblem(String(e)))
    const offPalette = window.until.onPalette(() => { setProjectsOpen(false); setWrapupOpen(false); setPaletteOpen(true) })
    return () => { off(); offPalette() }
  }, [])

  useEffect(() => {
    if (snap?.storageWarning) setMessage(snap.storageWarning)
  }, [snap?.storageWarning])

  useEffect(() => {
    if (!message) return
    const timer = setTimeout(() => setMessage(''), 2600)
    return () => clearTimeout(timer)
  }, [message])

  const go = useCallback((nextTab: Tab, expand = false) => {
    setPrefs(false)
    if (nextTab === 'search') setSearchFocusTick(n => n + 1)
    void command({ type: 'tab', tab: nextTab, expand })
  }, [command])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (projectsOpen) return
      if (e.key === 'F11') {
        e.preventDefault()
        void window.until.fullscreen()
        return
      }
      if (e.key === 'Escape') {
        if (paletteOpen) { setPaletteOpen(false); return }
        if (wrapupOpen) { setWrapupOpen(false); return }
        if (snap?.fullscreen) { void window.until.fullscreen(); return }
        setPrefs(false); setMessage(''); return
      }
      if (e.ctrlKey && !e.shiftKey && !e.altKey) {
        if (e.key.toLowerCase() === 'k') {
          e.preventDefault()
          setWrapupOpen(false)
          setPaletteOpen(v => !v)
          return
        }
        const idx = TAB_ORDER.findIndex(tab => String(tabShortcut[tab]) === e.key && tabEnabled(tab, !!snap?.studio.config.aiEnabled))
        if (idx >= 0 && idx < TAB_ORDER.length) {
          e.preventDefault()
          setPaletteOpen(false)
          go(TAB_ORDER[idx], idx > 0)
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [go, paletteOpen, wrapupOpen, projectsOpen, snap?.fullscreen, snap?.studio.config.aiEnabled])

  const act = useCallback(async (action: Action) => {
    try { await window.until.act(action); return true }
    catch (e) { setMessage((e as Error).message.replace(/^.*?Error: /, '')); return false }
  }, [])

  const sendFocus = useCallback((message: FocusCommand) => {
    void window.until.focus(message).catch(e => setMessage((e as Error).message.replace(/^.*?Error: /, '')))
  }, [])
  const startFocus = useCallback((minutes: number, label?: string) => {
    if (label !== undefined) setLabel(label)
    const length = Math.max(1, Math.round(minutes))
    sendFocus({ type: 'start', minutes: length, label: label ?? currentLabel.current })
    setMessage('已开启 ' + length + ' 分钟心流专注')
  }, [sendFocus])
  const changeFocus = useCallback((pauseOnly: boolean) => {
    sendFocus({ type: pauseOnly ? 'pause' : 'toggle', label: currentLabel.current })
  }, [sendFocus])
  const toggleFocus = useCallback(() => changeFocus(false), [changeFocus])
  const resetFocus = useCallback(() => sendFocus({ type: 'reset' }), [sendFocus])
  const setFocusLabel = useCallback((label: string) => {
    currentLabel.current = label
    setLabel(label)
  }, [])
  useEffect(() => {
    if (label === undefined || label === snap?.focusTimer?.label) return
    const timer = setTimeout(() => sendFocus({ type: 'label', label }), 120)
    return () => clearTimeout(timer)
  }, [label, snap?.focusTimer?.label, sendFocus])
  useEffect(() => {
    const done = snap?.focusTimer?.completion
    if (done && Date.now() - done.at < 24 * 3600_000) setMessage(done.text)
  }, [snap?.focusTimer?.completion?.at])

  const syncSoundUi = useCallback(() => {
    const st = soundscape.getState()
    setSoundPlaying(st.playing)
    setSoundLevels(st.levels)
    setSoundBrainwave(st.brainwave)
    setSoundBrainwaveLevel(st.brainwaveLevel)
  }, [])

  const toggleSound = useCallback(() => {
    soundscape.setPlaying(!soundscape.getState().playing)
    syncSoundUi()
  }, [syncSoundUi])

  const setSoundLevel = useCallback((id: SoundId, val: number) => {
    soundscape.setLevel(id, val)
    syncSoundUi()
  }, [syncSoundUi])

  const applySoundPreset = useCallback((preset: SoundPreset) => {
    soundscape.applyPreset(preset)
    syncSoundUi()
  }, [syncSoundUi])

  const changeBrainwave = useCallback((id: BrainwaveId) => {
    soundscape.setBrainwave(id)
    syncSoundUi()
  }, [syncSoundUi])

  const changeBrainwaveLevel = useCallback((val: number) => {
    soundscape.setBrainwaveLevel(val)
    syncSoundUi()
  }, [syncSoundUi])

  const addQuickGoal = useCallback(async (text: string) => {
    const ok = await act({ type: 'add', key: dayKey(Date.now()), text })
    if (ok) setMessage('已添加到今日目标')
  }, [act])

  const executeAgentActions = useCallback(async (actions: AgentAction[]) => {
    const done: string[] = []
    const todayKey = dayKey(Date.now())
    for (const a of actions) {
      switch (a.type) {
        case 'addGoal':
          if (await act({ type: 'add', key: todayKey, text: a.text })) done.push(`添加目标「${a.text}」`)
          break
        case 'toggleGoal': {
          const g = snap?.data.days[todayKey]?.goals?.[a.index]
          if (g && await act({ type: 'toggle', key: todayKey, id: g.id })) done.push(`${g.done ? '取消' : '完成'}目标「${g.text}」`)
          break
        }
        case 'finishDay':
          if (await act({ type: 'finish', key: todayKey })) done.push('已标记今日收工')
          break
        case 'startFocus':
          startFocus(a.minutes, a.label)
          done.push(`开启 ${a.minutes}m 心流专注`)
          break
        case 'stopFocus':
          changeFocus(true)
          done.push('已暂停心流专注')
          break
        case 'sound':
          if (a.preset === 'off') {
            soundscape.setPlaying(false)
            syncSoundUi()
            done.push('已关闭白噪音')
          } else {
            const p = SOUND_PRESETS.find(item => item.name === a.preset)
            if (p) applySoundPreset(p)
            else {
              soundscape.setPlaying(true)
              syncSoundUi()
            }
            done.push(`开启「${a.preset}」声景`)
          }
          break
        case 'switchTab':
          go(a.tab, a.tab !== 'today')
          done.push(`切换至「${tabs[a.tab]}」`)
          break
        case 'mini':
          void window.until.mini(a.enabled)
          done.push(a.enabled ? '切换迷你胶囊' : '展开主窗口')
          break
        case 'search':
          go('search', true)
          void command({ type: 'searchQuery', query: a.query, filter: 'all' })
          done.push(`全盘搜索「${a.query}」`)
          break
        case 'wrapup':
          setWrapupOpen(true)
          done.push('打开 23:00 日落复盘')
          break
        case 'copy':
          void copy(a.text)
          done.push('已写入剪贴板')
          break
      }
    }
    return done
  }, [act, applySoundPreset, command, copy, go, changeFocus, snap?.data.days, startFocus])

  const collapseToFocus = useCallback(() => {
    setPrefs(false)
    void command({ type: 'tab', tab: 'today', focus: true })
  }, [command])

  const finish = useCallback(async (k: string) => {
    if (await act({ type: 'finish', key: k })) setMessage('今日已收工，好好休息。')
  }, [act])

  const minute = Math.floor(coarseNow / 60000)
  const moonBadge = useMemo(() => Math.round(moonLight(minute * 60000).fraction * 100) + '%', [minute])
  const mktSummary = useMemo(() => snap ? marketSummary(snap.studio.market.quotes) : null, [snap?.studio.market.quotes])

  const view = snap?.data.settings.view
  const viewSwitch = useMemo(() => <div className="view-switch" role="group" aria-label="视图切换">
    <Tool icon={CircleDot} name="天穹光环" selected={view === 'halo'} click={() => void act({ type: 'settings', patch: { view: 'halo' } })} />
    <Tool icon={Grid2X2} name="时间方块" selected={view === 'blocks'} click={() => void act({ type: 'settings', patch: { view: 'blocks' } })} />
  </div>, [view, act])
  const readings = snap?.studio.quota.rows
  const quotaRings = useMemo(() => (['Gemini', 'Claude', 'ChatGPT'] as const).map((brand, i) => {
    const r = readings?.[i]
    const pct = r && !r.error ? usable(r.five, coarseNow) ?? usable(r.week, coarseNow) : undefined
    return { brand, pct }
  }), [readings, coarseNow])
  if (!snap) return <div className="loading">{problem || 'Until 23'}</div>

  const { data, mini, platform } = snap, { settings, days } = data
  const key = dayKey(coarseNow), t = timing(coarseNow, settings, days[key])
  const atmosphere = phase(coarseNow, t.over)
  const skin = settings.theme === 'dark' ? 'night' : settings.theme === 'light' ? 'paper' : atmosphere
  const desktopStyle = { opacity: platform === 'linux' ? settings.opacity : undefined } as CSSProperties
  const switchMini = (value: boolean) => { setPrefs(false); void window.until.mini(value).catch(e => setMessage(String(e))) }

  const studio = snap.studio, wide = studio.mode === 'studio', tab = studio.tab
  const inSession = focusTimer.running || focusTimer.pausedMs !== undefined
  const total = summary(studio.quota.rows, coarseNow)
  const marketPulse = mktSummary && mktSummary.count > 0
    ? (mktSummary.down === 0 ? `${mktSummary.up} 涨` : mktSummary.up === 0 ? `${mktSummary.down} 跌` : `${mktSummary.up}涨 ${mktSummary.down}跌`)
    : '行情加载'
  const cpuPercent = studio.telemetry.totals?.cpu ?? studio.telemetry.current?.cpu.percent
  const cpuBadge = cpuPercent != null ? `${Math.round(cpuPercent)}%` : ''

  const badges: Record<Tab, string> = {
    today: t.remaining + '%',
    sky: moonBadge,
    market: mktSummary && mktSummary.count > 0 ? marketPulse : '',
    system: cpuBadge,
    quota: total.count ? total.count + '/6' : '',
    search: '',
    drive: '',
    transfer: sharing ? '共享中' : '',
    clip: studio.clip.items.length ? String(studio.clip.items.length) : '',
    room: studio.room.active ? '热聊' : studio.room.messages.length ? String(studio.room.messages.length) : '',
  }

  const signal = (name: Tab) =>
    name === 'transfer' && sharing ? 'ok breathe' : name === 'quota' && total.low && total.low.value < 20 ? 'warning'
      : name === 'room' && studio.room.active ? 'ok breathe'
          : name === 'system' && (cpuPercent ?? 0) >= 90 ? 'warning'
            : ''

  const miniAlert = studio.config.aiEnabled && total.low?.value === 0 ? 'warning' : ''

  const utilities = <>
    <Tool icon={Minimize2} name="迷你悬浮模式" click={() => switchMini(true)} />
    <Tool icon={Pin} name="窗口置顶" selected={settings.pinned} click={() => void act({ type: 'settings', patch: { pinned: !settings.pinned } })} />
    <Tool icon={Settings2} name="设置" selected={prefs} click={() => setPrefs(p => !p)} />
  </>

  const pageKey = prefs ? 'settings' : tab

  const isExpanded = !!(snap.maximized || snap.fullscreen)

  return <MotionConfig reducedMotion="user">
    <div
      className={'shell ' + (mini ? 'is-mini' : wide ? 'is-studio' : 'is-focus') + (isExpanded && !mini ? ' is-expanded' : '')}
      data-skin={skin}
      data-red-up={String(studio.config.redUp)}
      style={desktopStyle}
    >
      {mini ? <MiniShell settings={settings} days={days} restore={() => switchMini(false)} alert={miniAlert} focus={focusTimer} soundPlaying={soundPlaying} /> : <>
        <header className="toolbar" onDoubleClick={e => { if (!(e.target as HTMLElement).closest('button,nav,.more-menu')) void window.until.maximize() }}>
          <Brand />
          {wide && <span className="version-chip" title="Until 23 · 当前版本">v{snap.version}</span>}
          {wide && (
            <span className="crumb">
              <button
                type="button"
                className="crumb-home"
                onClick={() => go('today', true)}
                title="返回今日工作台"
              >
                工作台
              </button>
              <ChevronRight size={12} />
              <span>{prefs ? '设置' : tabs[tab]}</span>
            </span>
          )}
          <nav aria-label="窗口控制">
            {wide && <div className="quick-session">
              <QuickFocus timer={focusTimer} toggle={toggleFocus} reset={resetFocus} />
              <button className="quick-review" title="日落复盘 · 预览并导出今日记录" onClick={() => setWrapupOpen(true)}><Sunset size={15} />复盘</button>
              <i className="tool-divider" />
            </div>}
            <Tool icon={CmdIcon} name={'指令浮岛 (Alt+Space / Ctrl+K)'} selected={paletteOpen} click={() => setPaletteOpen(v => !v)} />
            <Tool icon={wide ? PanelLeftClose : PanelLeftOpen} name={wide ? '收起为专注态' : '展开工作台'} click={() => { if (wide) collapseToFocus(); else go('today', true) }} />
            {!wide && (
              <div className="more-wrap" ref={moreRef}>
                <Tool icon={MoreHorizontal} name="更多选项" selected={moreOpen || prefs} click={() => setMoreOpen(v => !v)} />
                {moreOpen && (
                  <div className="more-menu" role="menu">
                    <button type="button" onClick={() => { setMoreOpen(false); switchMini(true) }}><Minimize2 size={14} />迷你悬浮胶囊</button>
                    <button type="button" className={settings.pinned ? 'on' : ''} onClick={() => { setMoreOpen(false); void act({ type: 'settings', patch: { pinned: !settings.pinned } }) }}><Pin size={14} />{settings.pinned ? '取消置顶' : '窗口置顶'}</button>
                    <button type="button" className={snap.fullscreen ? 'on' : ''} onClick={() => { setMoreOpen(false); void window.until.fullscreen() }}>{snap.fullscreen ? <Shrink size={14} /> : <Maximize size={14} />}{snap.fullscreen ? '退出全屏' : '全屏模式 (F11)'}</button>
                    <button type="button" className={prefs ? 'on' : ''} onClick={() => { setMoreOpen(false); setPrefs(p => !p) }}><Settings2 size={14} />设置</button>
                  </div>
                )}
              </div>
            )}
            <i className="tool-divider" />
            {wide && <Tool icon={snap.fullscreen ? Shrink : Maximize} name={snap.fullscreen ? '退出全屏 (F11)' : '全屏模式 (F11)'} selected={snap.fullscreen} click={() => void window.until.fullscreen()} />}
            <Tool icon={Minus} name="最小化" click={() => void window.until.minimize()} />
            <Tool icon={snap.maximized ? Copy : Square} name={snap.maximized ? '还原窗口' : '最大化'} click={() => void window.until.maximize()} />
            <Tool icon={X} name="关闭" className="close-btn" click={() => void window.until.close()} />
          </nav>
        </header>

        {!wide && <nav className="segments focus-dock" aria-label="模块">
          {TAB_ORDER.filter(value => tabEnabled(value, studio.config.aiEnabled)).map(value => {
            const Glyph = navIcons[value], dot = signal(value), active = tab === value && !prefs
            return <button key={value} className={active ? 'selected' : ''} title={tabs[value]} aria-label={tabs[value]} onClick={() => go(value)}>
              {active && <motion.span layoutId="focus-tab-pill" className="seg-pill" transition={SPRING_PILL} />}
              <span className="nav-inner">
                <Glyph size={13} />
                {active && <span>{tabs[value]}</span>}
                {dot && <i className={'signal ' + dot} />}
              </span>
            </button>
          })}
        </nav>}

        <motion.div
          key={wide ? 'studio-shell' : 'focus-shell'}
          className="stage-layout"
          data-tab={wide ? tab : undefined}
          initial={{ opacity: 0.45, scale: wide ? 0.99 : 0.975 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.22, ease: EASE_DRAWER }}
        >
          {wide && <motion.aside className="companion" initial={{ opacity: 0.5, x: -10 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.24, ease: EASE_DRAWER }}>
            <CompanionClock settings={settings} days={days} finish={finish} collapseToFocus={collapseToFocus} compact={tab === 'today' && !prefs} />
            <nav className="vertical-nav grouped-nav" aria-label="工作台导航">
              {NAV_GROUPS.map(group => (
                <div key={group.title} className="nav-group">
                  <span className="nav-group-title">{group.title}</span>
                  {group.items.filter(value => tabEnabled(value, studio.config.aiEnabled)).map(value => {
                    const Glyph = navIcons[value], dot = signal(value), active = tab === value && !prefs
                    return <button key={value} className={active ? 'selected' : ''} onClick={() => go(value)} aria-current={active ? 'page' : undefined}>
                      {active && <motion.span layoutId="studio-nav-pill" className="nav-pill" transition={SPRING_PILL} />}
                      <span className="nav-inner">
                        <Glyph size={15} />
                        <span className="nav-name">{tabs[value]}</span>
                        <span className="nav-right">
                          {dot && <i className={'signal ' + dot} />}
                          {badges[value] && <small className="nav-badge">{badges[value]}</small>}
                        </span>
                      </span>
                    </button>
                  })}
                </div>
              ))}
            </nav>
            <div className="side-tools">{utilities}</div>
          </motion.aside>}

          <motion.div
            className="stage-content"
            initial={wide ? { opacity: 0, x: -20 } : false}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.26, ease: EASE_DRAWER }}
          >
            {wide && <div className="sky-glow" aria-hidden="true" />}
            <AnimatePresence mode="wait" initial={false} custom={dir}>
              <motion.div
                key={pageKey}
                custom={dir}
                variants={pageVariants}
                initial="enter"
                animate="center"
                exit="exit"
                transition={{ duration: 0.19, ease: EASE_SILK }}
                className="page-frame"
              >
                {prefs
                  ? <SettingsPanel settings={settings} act={act} back={() => setPrefs(false)}><StudioSettings config={studio.config} send={command} /></SettingsPanel>
                  : tab === 'today'
                    ? <TodayView
                      settings={settings} days={days} astroLocation={studio.config.astroLocation} openingAnimations={studio.config.openingAnimations !== false} aiEnabled={studio.config.aiEnabled} quotaRings={quotaRings} quotaCount={total.count} marketPulse={marketPulse}
                      viewSwitch={viewSwitch}
                      act={act} finish={finish} go={go}
                      focusTimer={focusTimer} soundPlaying={soundPlaying} soundLevels={soundLevels}
                      soundBrainwave={soundBrainwave} soundBrainwaveLevel={soundBrainwaveLevel}
                      onStartFocus={startFocus} onToggleFocus={toggleFocus} onResetFocus={resetFocus}
                      onLabelChange={setFocusLabel} onToggleSound={toggleSound} onSoundLevel={setSoundLevel}
                      onApplyPreset={applySoundPreset} onBrainwave={changeBrainwave} onBrainwaveLevel={changeBrainwaveLevel}
                      onOpenWrapup={openWrapup}
                      projectName={roster.projects.find(p => p.id === roster.active)?.name} onProjects={openProjects}
                    />
                    : tab === 'sky' ? <SkyView loc={studio.config.astroLocation} weatherEnabled={studio.config.weatherEnabled} deadline={settings.deadline} send={command} />
                    : tab === 'market'
                      ? <MarketPage studio={marketProps} send={command} notify={setMessage} />
                      : tab === 'system'
                        ? <SystemPage telemetry={studio.telemetry} openingEnabled={studio.config.openingAnimations !== false} notify={setMessage} />
                        : tab === 'quota'
                          ? <QuotaPage studio={quotaProps} send={command} />
                          : tab === 'search'
                            ? <SearchPage studio={searchProps} send={command} copy={copy} focusTick={searchFocusTick} />
                            : tab === 'drive' ? <DrivePage />
                            : tab === 'transfer' ? <TransferPage />
                            : tab === 'clip'
                              ? <ClipPage studio={clipProps} send={command} addGoal={addQuickGoal} notify={setMessage} />
                              : <RoomPage studio={roomProps} send={command} copy={copy} />}
              </motion.div>
            </AnimatePresence>
          </motion.div>
        </motion.div>
        <CommandPalette
          open={paletteOpen}
          studio={studio}
          tabList={TAB_ORDER.filter(value => tabEnabled(value, studio.config.aiEnabled))}
          soundPlaying={soundPlaying}
          onClose={() => setPaletteOpen(false)}
          onGoTab={go}
          onAddGoal={addQuickGoal}
          onStartFocus={startFocus}
          onToggleSound={toggleSound}
          onToggleMini={() => switchMini(true)}
          onOpenWrapup={() => setWrapupOpen(true)}
          onAgentActions={executeAgentActions}
          send={command}
          copy={copy}
        />
        {projectsOpen && <ProjectTrail aiEnabled={studio.config.aiEnabled} today={key} roster={roster} onRoster={setRoster} close={closeProjects}
          inProgress={inSession ? focusTimer.projectId ?? '' : undefined} revision={days} />}
        {wrapupOpen && <SunsetWrapup
          hasProjects={!!roster.projects.length} onProjects={openProjects} projectsOpen={projectsOpen}
          settings={settings}
          day={days[key]}
          quotes={studio.market.quotes}
          portfolio={studio.portfolio}
          note={studio.clip.note}
          onClose={() => setWrapupOpen(false)}
          copy={copy}
        />}
      </>}
      <AnimatePresence>
        {message && !mini && <motion.div role="status" className="toast" initial={{ opacity: 0, y: 8, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 4, scale: 0.96 }} transition={{ duration: 0.16, ease: EASE_SILK }}>{message}</motion.div>}
      </AnimatePresence>
    </div>
  </MotionConfig>
}
