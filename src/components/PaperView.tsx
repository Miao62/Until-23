import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { ArrowDownRight, ArrowUpRight, Check, ChevronRight, Eye, EyeOff, MoonStar, Sunrise, Sunset, PencilLine, Plus, Radio, Trash2, X } from 'lucide-react'
import { currencySign } from '../shared/portfolio'
import { closestSample, exampleBook, intraday, openingTrail, openingValue, PAPER_FULL_DAY_LIMIT, PAPER_LIMIT, paperWindow, priceTrail, validateAccount, valuation, type History, type PaperAccount, type Point, type Tape } from '../shared/paperAccount'
import type { PortfolioCurrency, PortfolioState } from '../shared/studio'
import './paper.css'

const sessionLabels = {overnight:'夜盘', pre:'盘前', regular:'盘中', post:'盘后', closed:'休市'}
const currencies = ['USD','CNY','HKD'] as const
const number = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const quoteFormat = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })
const shares = new Intl.NumberFormat('en-US', { maximumFractionDigits: 8 })
const time = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
const percent = (n: number) => (n > 0 ? '+' : '') + n.toFixed(2) + '%'
const tone = (n?: number) => !n ? 'var(--muted)' : n > 0 ? 'var(--paper-up)' : 'var(--paper-down)'
const money = (n: number, base: PortfolioCurrency, plus = false) =>
  (n < 0 ? '−' : plus && n > 0 ? '+' : '') + currencySign(base) + number.format(Math.abs(n))
const ink = (n?: number) => ({ color: tone(n) })
const message = (e: unknown) => e instanceof Error ? e.message.replace(/^.*?Error: /, '') : '暂时无法读取数据'
const labels = ['#80b5fa','#ad99f7','#ef9c8e','#63c9b5','#f2c087','#91a4ff']

function preference(name: string) {
  try { return localStorage.getItem('paper-' + name) } catch { return null }
}
function remember(name: string, value: string) {
  try { localStorage.setItem('paper-' + name, value) } catch { /* session only */ }
}

// The old and new digits share a single cell. Keys count from the decimal end,
// preserving unchanged digits even when a carry adds a new column.
const Balance = memo(function Balance({ value, base }: { value: number; base: PortfolioCurrency }) {
  const text = number.format(value)
  const prev = useRef(value)
  const old = number.format(prev.current)
  const direction = value > prev.current ? 'rise' : 'fall'
  useLayoutEffect(() => { prev.current = value }, [value])
  return <div className="paper-balance" aria-label={money(value, base)} style={{'--length': text.length + (base === 'HKD' ? 2 : 0)} as CSSProperties}>
    <span>{currencySign(base)}</span>
    {text.split('').map((c,i) => {
      const k = text.length - i
      const before = old.at(-k)
      const changed = before !== c && !!before && /\d/.test(c) && /\d/.test(before)
      return <span key={k} className={k <= 3 ? 'paper-cents' : ''}><i key={c} data-before={changed ? before : undefined}
        className={changed ? direction : ''}>{c}</i></span>
    })}
  </div>
})

const QuoteNumber = memo(function QuoteNumber({ value, base, hide = false, quote = false }: { value?: number; base: PortfolioCurrency; hide?: boolean; quote?: boolean }) {
  const old = useRef(value)
  const move = (value ?? 0) - (old.current ?? value ?? 0)
  useLayoutEffect(() => { old.current = value }, [value])
  if (hide) return <>••••••</>
  if (value == null) return <>—</>
  const display = quote ? '$' + quoteFormat.format(value) : money(value, base)
  return <span key={display} style={{ '--flash': tone(move) } as CSSProperties} className={move ? 'paper-flash' : ''}>{display}</span>
})

function shape(points: Point[], width: number, height: number) {
  const values = points.map(p => p.value)
  const high = Math.max(...values), low = Math.min(...values)
  const y = (p: number) => high > low ? height * (.90 - .80 * (p - low) / (high - low)) : height / 2
  const duration = points[points.length-1].time - points[0].time
  const x = (i: number) => duration > 0 ? width * (points[i].time - points[0].time) / duration : width
  const path = points.map((p,i) => (i ? 'L' : 'M') + x(i).toFixed(2) + ',' + y(p.value).toFixed(2)).join(' ')
  return { path, x, y }
}

function MiniLine({ data, change, loading }: { data: Point[]; change?: number; loading?: boolean }) {
  if (loading) return <span className="paper-tiny paper-loading">加载中</span>
  return data.length < 2 ? <span className="paper-tiny">—</span> :
    <svg className="paper-tiny" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true">
      <path d={shape(data,100,30).path} fill="none" strokeWidth="1.5" vectorEffect="non-scaling-stroke"
        stroke={tone(change)} strokeLinejoin="round" strokeLinecap="round"/>
    </svg>
}

function ValueLine({ data, base, hide, rising, active, awaiting, loading }: {active: boolean; awaiting?:string; loading?:boolean; data: Point[]; base: PortfolioCurrency; hide: boolean; rising: number}) {
  const [hover, setHover] = useState<number>()
  const last = data.at(-1)
  if (loading) return <div className="paper-plot paper-wait" role="status">正在加载最近行情…</div>
  if (!last) return <div className="paper-plot paper-wait">
    {awaiting ? <span className="paper-await">等待{awaiting}首笔报价</span> : '等待完整报价'}
  </div>
  const { path, x, y } = shape(data,600,150)
  const at = (fraction: number) => closestSample(data, data[0].time + fraction * (last.time - data[0].time))
  const idx = hover == null ? data.length - 1 : at(hover)
  const p = data[idx], left = x(idx) / 6
  const coords = {left: left+'%', top: y(p.value) / 1.5 + '%'}
  return <>
    <div className="paper-plot" style={ink(rising)} aria-label="模拟持仓市值走势"
      onPointerMove={e => {
        const rect = e.currentTarget.getBoundingClientRect()
        setHover(Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)))
      }} onPointerLeave={()=>setHover(undefined)}>
      <svg viewBox="0 0 600 150" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id="paper-wash" x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="currentColor" stopOpacity=".25"/><stop offset="1" stopColor="currentColor" stopOpacity="0"/>
        </linearGradient></defs>
        {[15,75,135].map(y => <path key={y} d={'M0 '+y+'H600'} stroke="var(--line-strong)" strokeDasharray="3 5" vectorEffect="non-scaling-stroke"/>)}
        {data.length > 1 && <path d={path + ' L600,150 H0 Z'} fill="url(#paper-wash)" />}
        <path d={path} stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinecap="round" strokeLinejoin="round" fill="none"/>
      </svg>
      {hover != null && <><div className="paper-cross" style={{left:coords.left}}/>
        <div className="paper-tooltip" style={{left:'clamp(0px, calc('+left+'% - 70px), 100% - 140px)'}}>
          {time.format(p.time)}{p.carried && ' · 含前值'}{!hide && <b>{money(p.value,base)}</b>}
        </div></>}
      <b className={'paper-point'+(hover == null && active ? ' alive' : '')} style={coords}/>
    </div>
    <div className="paper-axis">{data.length > 1 && <span>{time.format(data[0].time)}</span>}
      {last.time - data[0].time >= 60000 && <span>{time.format((data[0].time + last.time) / 2)}</span>}
      <span>{time.format(last.time)}</span></div>
  </>
}

type Draft = { symbol: string; shares: string }
const toDraft = (book: PaperAccount) => book.positions.map(row => ({ symbol: row.symbol, shares: String(row.shares) }))
const blank = () => ({ symbol:'', shares:'' })

function Editor({ book, portfolio, focus, onClose, onSave }: {
  book: PaperAccount; portfolio: PortfolioState; focus: number; onClose: () => void; onSave: (a: PaperAccount) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [rows,setRows] = useState<Draft[]>(() => focus === -2 ? [blank()] : toDraft(book))
  const [error,setError] = useState('')
  const [busy,setBusy] = useState(false)
  const fromETF = portfolio.holdings.filter(h => h.market === 'US')
  const select = (idx: number) => {
    const el = dialog.current?.querySelectorAll<HTMLInputElement>('.paper-entry input')[idx]
    if (el) { el.focus(); el.select() }
  }
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    select(focus >= 0 ? focus*2 + 1 : 0)
    return () => el.close()
  }, [focus])
  function replace(next: Draft[], index = 0) {
    setRows(next.length ? next : [blank()])
    setError('')
    requestAnimationFrame(() => select(index))
  }
  function update(i: number, patch: Partial<Draft>) {
    setError('')
    setRows(old => old.map((r,k) => i === k ? {...r,...patch} : r))
  }
  const save = async () => {
    if (busy) return
    try {
      const validated = validateAccount({ positions:rows.map(r => ({symbol:r.symbol, shares:Number(r.shares)})) })
      setBusy(true)
      onSave(await window.until.paperSave(validated))
    } catch(e) { setError(message(e)); setBusy(false) }
  }
  return <dialog ref={dialog} className="paper-editor" onCancel={e=>{e.preventDefault();if (!busy) onClose()}}
    onKeyDown={e=>e.stopPropagation()} aria-labelledby="paper-edit-name">
    <form onSubmit={e=>{e.preventDefault();void save()}}>
      <header><div><p className="eyebrow">US EQUITIES</p><h2 id="paper-edit-name">编辑模拟持仓</h2></div>
        <button type="button" className="icon-btn" disabled={busy} onClick={onClose} aria-label="关闭"><X size={16}/></button></header>
      <div className="paper-tools">
        {fromETF.length > 0 && <button type="button" className="subtle" title="将草稿替换成我的 ETF 中的美股，仅复制代码和股数"
          onClick={()=>replace(toDraft({positions:fromETF}))}>从我的 ETF 复制美股</button>}
        <button type="button" className="subtle" onClick={()=>replace(toDraft(exampleBook))}>填入示例</button>
        <button type="button" className="subtle" onClick={()=>replace([blank()])}>清空重填</button>
      </div>
      <div className="paper-entry paper-labels"><span>美股代码</span><span>股数 · 支持碎股</span></div>
      <div className="paper-drafts">
        {rows.map((row,i) => <div className="paper-entry" key={i}>
          <input value={row.symbol} aria-label={'股票代码 '+(i+1)} placeholder="AAPL" autoComplete="off" maxLength={16}
            onChange={e=>update(i,{symbol:e.target.value.toUpperCase()})}/>
          <input value={row.shares} aria-label={'股数 '+(i+1)} type="number" min="0.00000001" max="1000000000" step="any" placeholder="10"
            onChange={e=>update(i,{shares:e.target.value})}/>
          <button type="button" className="icon-btn" aria-label={'移除第 '+(i+1)+' 行'}
            onClick={()=>replace(rows.filter((_,k)=>k!==i))}><Trash2 size={15}/></button>
        </div>)}
      </div>
      <button type="button" className="paper-add" disabled={rows.length >= PAPER_LIMIT}
        onClick={()=>replace([...rows,blank()],rows.length*2)}><Plus size={14}/>添加股票</button>
      {error && <p role="alert">{error}</p>}
      <footer><span>仅保存在本机，不会下单或修改「我的 ETF」。</span>
        <button type="button" className="subtle" onClick={onClose} disabled={busy}>取消</button>
        <button className="primary" disabled={busy}><Check size={14}/>保存持仓</button>
      </footer>
    </form>
  </dialog>
}


// Animation preview uses a fixed fictional book and no market connection.
function preview(now: number): Tape {
  const quotes: Tape['quotes'] = {}
  exampleBook.positions.forEach(({ symbol }, i) => {
    const prev = [145, 305, 410, 440][i], t = Math.floor(now/1000) + 37*i
    const delta = .006*Math.sin(t/41) + .002*Math.sin(t/7) + .0015*Math.sin(t*1.4) + .001*Math.cos(t*7.4)
    quotes[symbol] = {symbol, price: +(prev*(1+[.024,.01,-.018,.015][i]+delta)).toFixed(2), prev, time:now, source:'演示'}
  })
  return { quotes, rates:{usdCny:7,hkdCny:.90}, missing:[], received:now, open:true }
}

type Frame = { tape?: Tape; samples: History; history: History; offline?: boolean; loading?: boolean }
function appendFrame(frame: Frame, tape: Tape): Frame {
  if (tape.received === frame.tape?.received && !tape.open && !frame.tape?.open && !tape.missing.length && !frame.offline) return frame
  const samples = {...frame.samples}
  const quotes = Object.values(tape.quotes)
  if (tape.received && tape.open && (tape.waiting?.length ?? 0) < quotes.length) {
    for (const q of quotes) {
      if (tape.missing.includes(q.symbol) || tape.waiting?.includes(q.symbol)) continue
      const prev = samples[q.symbol] ?? []
      // Polls can repeat the last extended-session trade for minutes.
      if (!q.time || q.time > tape.received + 5000) continue
      const point = { time: q.time, value: q.price }
      const gap = q.time - (prev.at(-1)?.time ?? 0)
      if (gap === 0 && q.price !== prev.at(-1)?.value) samples[q.symbol] = [...prev.slice(0, -1), point]
      if (gap > 0) samples[q.symbol] = [...prev.slice(-300),point]
    }
  }
  const history = tape.recent && frame.loading ? {...frame.history,...tape.recent} : frame.history
  return { tape, samples, history, loading:frame.loading }
}

// Keep a single book's price samples in memory while navigating. Never
// cache the displayed balance, share counts or demo prices.
let recentView: { symbols: string; at: number; samples: History; history: History } | undefined

function usePrices(demo: boolean, book: PaperAccount) {
  const symbols = book.positions.map(p=>p.symbol).join(',')
  const [frame, setFrame] = useState<Frame>(() => {
    const initial: Frame = { samples:{},history:{},loading:!demo }
    const now = Date.now()
    if (!demo) {
      if (recentView?.symbols === symbols && now >= recentView.at && now - recentView.at < 300000 &&
          paperWindow(now).start === paperWindow(recentView.at).start) {
        initial.samples = recentView.samples
        initial.history = recentView.history
      }
      return initial
    }
    for (let j=180;j>0;j--) {
      for (const q of Object.values(preview(now-j*1000).quotes))
        (initial.samples[q.symbol] ??= []).push({time:q.time!, value:q.price})
    }
    return appendFrame(initial,preview(now))
  })
  useEffect(() => {
    if (!demo && frame.tape?.open && frame.tape.received) {
      recentView = {symbols,at:frame.tape.received,samples:frame.samples,history:frame.history}
    }
  }, [demo,frame,symbols])
  useEffect(() => {
    let generation = 0, timer: number | undefined
    let session: Tape['session']
    const reset = () => {
      const token = ++generation
      window.clearTimeout(timer)
      if (document.hidden) {
        if (!demo) window.until.paperStop()
        return
      }
      let pending = false, nextHistory = 0, historyId = 0
      const run = async () => {
        if (pending || token !== generation || document.hidden) return
        pending = true
        const started = Date.now()
        if (!demo && Date.now() >= nextHistory) {
          nextHistory = Date.now() + 60000
          const id = ++historyId
          void window.until.paperHistory().catch(()=>({})).then(history => {
            if (token === generation && id === historyId) {
              setFrame(f=>({...f,loading:false,history:{...f.history,...history}}))
            }
          })
        }
        try {
          const tape = demo ? preview(Date.now()) : await window.until.paperTick()
          if (generation === token) {
            const switched = session != null && session !== tape.session
            if (switched) ++historyId
            session = tape.session
            if (switched) nextHistory = 0
            else if (!tape.open) nextHistory = Infinity
            setFrame(f=>appendFrame(switched ? {samples:{},history:{},loading:true} : f,tape))
          }
        } catch {
          if (generation === token) setFrame(f=>({...f,offline:true}))
        } finally {
          pending = false
          if (generation === token && !document.hidden) {
            const now = Date.now()
            // US sessions change on minute boundaries. Closed books do not
            // need a fresh IPC snapshot (including all symbols) every second.
            const delay = !demo && session === 'closed' && paperWindow(now).session === 'closed'
              ? Math.min(10_000, 60_000 - now % 60_000 + 15)
              : Math.max(50, Math.min(1000, 1000 - (now - started)))
            timer = window.setTimeout(run, delay)
          }
        }
      }
      if (!demo) void run()
      else timer = window.setTimeout(run,1000)
    }
    reset()
    document.addEventListener('visibilitychange',reset)
    return () => {
      ++generation
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange',reset)
      if (!demo) window.until.paperStop()
    }
  }, [demo])
  return frame
}

const lineOptions = ['分时','5 分','1 分'] as const
const hasMovement = (points: Point[]) => points.some(p=>p.value !== points[0].value)
function Dashboard({ book, example, demo, toggle, edit }: {
  book: PaperAccount; example: boolean; demo:boolean; toggle:()=>void; edit:(focus:number)=>void
}) {
  const [base,setBase] = useState<PortfolioCurrency>(()=>currencies.find(c=>c===preference('base')) ?? 'USD')
  const [hide,setHide] = useState(()=>preference('hide')==='true')
  const [span,setSpan] = useState<typeof lineOptions[number] | null>(demo ? '1 分' : null)
  const { tape, samples, history, offline, loading } = usePrices(demo,book)
  const v = useMemo(()=>valuation(book,tape,base),[book,tape,base])
  const { rows,summary,factor } = v
  const daily = span === '分时' && !demo && (book.positions.length <= PAPER_FULL_DAY_LIMIT || tape?.session === 'closed')
  const minutes = span === '1 分' ? 1 : span === null ? 3 : 5
  const asOf = tape?.received || Date.now()
  const market = useMemo(()=>paperWindow(asOf),[asOf])
  const closed = !demo && (tape?.session ?? market.session) === 'closed'
  const opening = span === null && !closed && !demo
  const trails = useMemo(() => {
    const result: History = {}
    for (const { symbol } of book.positions) {
      const bars = history[symbol] ?? []
      const live = samples[symbol] ?? []
      if (opening) {
        result[symbol] = openingTrail(bars,live,asOf,market.start)
      } else if (daily && bars.length > 1 && (closed || asOf - bars.at(-1)!.time < 3600000)) {
        const last = live.at(-1)
        const lastBar = bars.at(-1)!.time
        if (!last || closed || last.time <= lastBar) result[symbol] = bars
        else result[symbol] = [...bars, ...live.filter(p=>p.time > lastBar && p.time < last.time && p.time % 60000 < 1000), last]
      } else {
        result[symbol] = priceTrail(bars,live,asOf,minutes,closed)
      }
    }
    return result
  }, [book,history,samples,asOf,minutes,closed,daily,opening,market.start])
  const chart = useMemo(()=>opening ? openingValue(v,trails) : intraday(v,trails),[v,trails,opening])
  const estimated = chart.some(p=>p.carried)
  const session = tape?.session
  const extended = session === 'pre' || session === 'post' || session === 'overnight'
  const phase = session && extended ? sessionLabels[session] : ''
  const PhaseIcon = session === 'pre' ? Sunrise : session === 'post' ? Sunset : MoonStar
  const waiting = tape?.waiting?.length ?? 0
  const missing = tape?.missing.length ?? 0
  const cached = rows.filter(r=>r.q && tape?.missing.includes(r.symbol)).length
  const times = rows.flatMap(r=>r.q?.time ? [r.q.time] : [])
  const latest = times.length ? Math.max(...times) : 0
  const maxAge = extended ? 90000 : 30000
  const delayed = !!(tape?.open && rows.some(r => r.q && (!r.q.time || r.q.time > Date.now() + 5000 || Date.now() - r.q.time > maxAge)))
  const warning = offline || delayed || missing > 0 || waiting > 0 || (base !== 'USD' && (tape?.cachedFx || !factor))
  const listening = extended && !offline && missing < rows.length
  const status = demo ? '虚拟报价 · 仅演示动画' : offline ? '连接中断 · 等待重试' :
    !tape ? '正在连接行情' : missing ? (missing-cached ? (missing-cached)+' 只缺报价' : '') + (cached ? ' '+cached+' 只用缓存' : '') :
    !factor ? '等待汇率' : waiting === rows.length ? '等待新报价' : waiting ? waiting+' 只待更新' :
    delayed ? '含延迟或时间未知报价' : extended ? '每秒检查' : tape.open ? '每秒刷新' : '休市'
  const staleDate = latest && Math.abs(Date.now() - latest) > 24*3600_000
  const sources = [...new Set(rows.map(r=>r.q?.source).filter(Boolean))].join(' / ')
  const n = summary?.day ?? 0
  const baseText = factor == null ? '暂无汇率' : '1 USD ≈ ' + factor.toFixed(4) + ' ' + base
  return <div className="paper-book" data-session={session} data-listening={listening || undefined}>
    <section className="paper-hero" aria-label="模拟持仓市值">
      <div className="paper-hero-top">
        <div className="paper-meta">
          {phase && <span className="paper-phase"><PhaseIcon size={14} aria-hidden="true"/>{phase}</span>}
          <span className={'paper-state'+(demo || warning ? ' warn' : tape?.open ? ' ready' : '')}><i/>{status}</span>
          {example && !demo && <span className="paper-example">示例持仓</span>}
          {latest > 0 && <time title={'最新一笔报价 · '+new Date(latest).toLocaleString()}>报价 {staleDate ? new Date(latest).toLocaleDateString('zh-CN',{month:'numeric',day:'numeric'})+' ' : ''}{time.format(latest)}</time>}
        </div>
        <div className="paper-tools">
          <div className="paper-toggle" aria-label="市值币种">
            {currencies.map(c=><button key={c} aria-pressed={c===base} onClick={()=>{setBase(c);remember('base',c)}}>{c}</button>)}
          </div>
          <button className="icon-btn" aria-label={hide?'显示金额':'隐藏金额'} title={hide?'显示金额':'隐藏金额'}
            onClick={()=>{remember('hide',String(!hide));setHide(!hide)}}>{hide ? <EyeOff size={15}/> : <Eye size={15}/>}</button>
          {demo ? <button className="primary" onClick={toggle}><Radio size={14}/>返回行情</button> :
            <button className="primary paper-edit" onClick={()=>edit(example ? -2 : -1)}>
              {example ? <Plus size={15}/> : <PencilLine size={14}/>}{example?'录入持仓':'编辑持仓'}</button>}
        </div>
      </div>
      <div className="paper-hero-content">
        <div className="paper-account">
          <div className="paper-title">持仓总市值 <small>{base}</small>
            {listening && <span className="paper-signal" title="正在监听行情，价格变化时更新市值" aria-hidden="true"><i/><i/><i/><i/><i/></span>}
          </div>
          {summary && !hide ? <Balance key={base} value={summary.total} base={base}/> :
            <div className="paper-balance">{hide ? '••••••' : '—'}</div>}
          <div className="paper-profit" style={ink(n)}>
            {summary && (n >= 0 ? <ArrowUpRight size={16}/> : <ArrowDownRight size={16}/>)}
            {hide ? '••••••' : summary ? <b>{money(n,base,true)}</b> : '—'}
            {summary && !hide && <span>{percent(summary.dayPct)}</span>}<small>今日</small>
          </div>
          <div className="paper-help">{base === 'USD' ? (demo ? '动画演示 · 虚拟价格' : missing ? '部分报价暂不可用' : waiting ? '未更新的股票沿用上次报价' : delayed || offline ? '按可用报价估值' : phase ? phase + ' · 按最新报价估值' : '美股 · 按最新报价估值') :
            (demo ? '示例汇率 · ' : tape?.cachedFx ? '汇率缓存 · ' : '') + baseText}</div>
        </div>
        <div className="paper-chart">
          <div className="paper-chart-top"><span title={estimated?'各时点用当时已知的最新价格估算，缺少同步报价时沿用同一时段的前值':undefined}>
            {daily ? '日内市值' : closed ? '收盘前市值' : opening && !warning ? '实时市值' : '持仓市值'}{estimated && ' · 含前值'}</span>
            <div className="paper-toggle">
              {lineOptions.map(option=><button key={option} aria-pressed={span===option}
                title={span===option?'再次点击返回实时走势':option==='分时'?'按当前股数回看交易日走势，缺少分时数据时显示本次记录': '最近 ' + option + '钟 · 分钟行情与实时采样'}
                onClick={()=>setSpan(span===option ? null : option)}>{option}</button>)}
            </div>
          </div>
          <ValueLine loading={loading && !hasMovement(chart)} awaiting={listening && waiting === rows.length ? phase : undefined}
            active={!!tape?.open && !offline && !missing && waiting < rows.length} data={chart} rising={daily ? n : (chart.at(-1)?.value ?? 0)-(chart[0]?.value ?? 0)} base={base} hide={hide}/>
        </div>
      </div>
    </section>
    <section className="paper-list">
      <header><h2>股票 <small>{rows.length}</small></h2>
        <div className="paper-allocation" aria-label="持仓权重" hidden={hide || !summary}>
          {!hide && summary && rows.map((r,i)=><span key={r.symbol} style={{width:100*r.value!/summary.total+'%',background:labels[i%labels.length]}}
            title={r.symbol+' · '+(100*r.value!/summary.total).toFixed(1)+'%'}/>)}
        </div>
        <span className="paper-count" style={ink(1)}>{rows.filter(r=>r.q && r.q.price>r.q.prev).length} 涨</span>
        <span style={ink(-1)}>{rows.filter(r=>r.q && r.q.price<r.q.prev).length} 跌</span>
      </header>
      <div className="paper-row paper-columns"><span>股票 / 股数</span><span className="paper-spark">走势</span><span>现价 · USD</span><span>今日涨跌</span><span>市值 · {base}</span><span/></div>
      {rows.map((row,i)=>{
        const {q,symbol,value,change} = row
        const stale = tape?.missing.includes(symbol)
        const alert = stale ? (q ? '缓存' : '暂无报价') :
          tape?.waiting?.includes(symbol) ? (q?.period === 'regular' ? '收盘价' : '上次') :
          q && !q.time ? '时间未知' : q && q.time && tape?.open && Date.now()-q.time>maxAge ? '延迟' : ''
        const trail = trails[symbol]
        return <button className="paper-row paper-position" key={symbol} disabled={demo} onClick={()=>edit(i)}
          title={[symbol, q?.source, q?.time ? new Date(q.time).toLocaleString() : '', alert].filter(Boolean).join(' · ')}>
          <span className="paper-stock">
            <i style={{background:labels[i%labels.length]}}/>
            <span><b>{symbol}</b><small>{hide ? '••••' : shares.format(row.shares)+' 股'}{alert && <em>{alert}</em>}</small></span>
          </span>
          <span className="paper-spark" title={trail[0]?.carried?'起点沿用该时段此前最近的报价':undefined}>
            <MiniLine data={trail} loading={loading && !hasMovement(trail)} change={q && q.price-q.prev}/>
          </span>
          <span><b><QuoteNumber quote value={q?.price} base="USD"/></b></span>
          <span style={ink(q && q.price-q.prev)}><b>{q ? percent(100*(q.price/q.prev-1)) : '—'}</b>
            <small>{hide?'••••':change == null ? '—' : money(change,base,true)}</small></span>
          <span><b><QuoteNumber key={base} value={value} base={base} hide={hide}/></b><small>
            {hide ? '••••' : summary && value != null ? (100*value/summary.total).toFixed(1)+'%' : '—'}</small></span>
          <ChevronRight size={13} visibility={demo?'hidden':undefined}/>
        </button>
      })}
    </section>
    <footer className="paper-foot">
      <span>{demo ? '演示使用虚拟价格和示例持仓' : (sources ? sources+' · ' : '')+'行情可能延迟 · 仅模拟，不会下单'}</span>
      <button onClick={toggle}>{demo ? '结束演示' : '动画演示'}</button>
    </footer>
  </div>
}

export const PaperView = memo(function PaperView({ portfolio }: { portfolio: PortfolioState }) {
  const [book,setBook] = useState<PaperAccount | null>()
  const [demo,setDemo] = useState(false)
  const [focus,setFocus] = useState<number>()
  const [error,setError] = useState('')
  const [revision,setRevision] = useState(0)
  useEffect(()=>{
    let current = true
    window.until.paperRead().then(v=>{ if (current) setBook(v) }).catch(e=>{if(current)setError(message(e))})
    return ()=>{current=false}
  },[])
  if (book === undefined) return <div role="status">{error || '正在打开模拟账户…'}</div>
  return <>
    <Dashboard key={demo?'preview':revision} book={demo ? exampleBook : book ?? exampleBook} example={!book} demo={demo}
      edit={setFocus} toggle={()=>setDemo(!demo)}/>
    {focus != null && <Editor focus={focus} book={book ?? exampleBook} portfolio={portfolio}
      onClose={()=>setFocus(undefined)} onSave={next=>{setBook(next);setFocus(undefined);setRevision(v=>v+1)}}/>}
  </>
})
