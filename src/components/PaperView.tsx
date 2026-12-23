import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { ArrowDownRight, ArrowUpRight, Check, ChevronRight, Eye, EyeOff, MoonStar, Sunrise, Sunset, PencilLine, Plus, Radio, Trash2, X } from 'lucide-react'
import { currencySign } from '../shared/portfolio'
import { exampleBook, intraday, PAPER_LIMIT, paperName, validateAccount, valuation, type History, type PaperAccount, type Point, type Tape } from '../shared/paperAccount'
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
  const x = (i: number) => points.length < 2 ? width : width * i / (points.length - 1)
  const path = points.map((p,i) => (i ? 'L' : 'M') + x(i).toFixed(2) + ',' + y(p.value).toFixed(2)).join(' ')
  return { path, x, y }
}

function MiniLine({ data, change }: { data: Point[]; change?: number }) {
  return data.length < 2 ? <span className="paper-tiny">—</span> :
    <svg className="paper-tiny" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true">
      <path d={shape(data,100,30).path} fill="none" strokeWidth="1.5" vectorEffect="non-scaling-stroke"
        stroke={tone(change)} strokeLinejoin="round" strokeLinecap="round"/>
    </svg>
}

function ValueLine({ data, base, hide, rising, active, awaiting }: {active: boolean; awaiting?:string; data: Point[]; base: PortfolioCurrency; hide: boolean; rising: number}) {
  const [hover, setHover] = useState<number>()
  const last = data.at(-1)
  if (!last) return <div className="paper-plot paper-wait">
    {awaiting ? <span className="paper-await">等待{awaiting}首笔报价</span> : '等待完整报价'}
  </div>
  const { path, x, y } = shape(data,600,150)
  const idx = hover == null ? data.length - 1 : Math.round(hover * (data.length - 1))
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
          {time.format(p.time)}{!hide && <b>{money(p.value,base)}</b>}
        </div></>}
      <b className={'paper-point'+(hover == null && active ? ' alive' : '')} style={coords}/>
    </div>
    <div className="paper-axis">{data.length > 1 && <span>{time.format(data[0].time)}</span>}
      {data.length > 8 && <span>{time.format(data[Math.floor(data.length/2)].time)}</span>}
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
    quotes[symbol] = {symbol, name: paperName(symbol), price: +(prev*(1+[.024,.01,-.018,.015][i]+delta)).toFixed(2), prev, time:now, source:'演示'}
  })
  return { quotes, rates:{usdCny:7,hkdCny:.90}, missing:[], received:now, open:true }
}

type Frame = { tape?: Tape; samples: History; history: History; offline?: boolean }
function appendFrame(frame: Frame, tape: Tape): Frame {
  if (tape.received === frame.tape?.received && !tape.open && !frame.tape?.open && !tape.missing.length && !frame.offline) return frame
  const samples = {...frame.samples}
  const quotes = Object.values(tape.quotes)
  if (tape.received && !tape.missing.length && (tape.waiting?.length ?? 0) < quotes.length) {
    for (const q of quotes) {
      const prev = samples[q.symbol] ?? []
      const point = {time:tape.received,value:q.price}
      const gap = tape.received - (prev.at(-1)?.time ?? 0)
      samples[q.symbol] = gap > 120000 ? [point] : [...prev.slice(-300),point]
    }
  }
  return { tape, samples, history:frame.history }
}

function usePrices(demo: boolean) {
  const [frame, setFrame] = useState<Frame>(() => {
    const initial: Frame = { samples:{},history:{} }
    if (!demo) return initial
    const now = Date.now()
    for (let j=120;j>0;j--) {
      for (const q of Object.values(preview(now-j*1000).quotes))
        (initial.samples[q.symbol] ??= []).push({time:q.time!, value:q.price})
    }
    return appendFrame(initial,preview(now))
  })
  useEffect(() => {
    let generation = 0, timer: number | undefined
    const reset = () => {
      const token = ++generation
      window.clearInterval(timer)
      if (document.hidden) {
        if (!demo) window.until.paperStop()
        return
      }
      let pending = false, nextHistory = 0, historyId = 0, session: Tape['session']
      const run = async () => {
        if (pending || token !== generation || document.hidden) return
        pending = true
        if (!demo && Date.now() >= nextHistory) {
          nextHistory = Date.now() + 60000
          const id = ++historyId
          void window.until.paperHistory().then(history => {
            if (token === generation && id === historyId && Object.keys(history).length) setFrame(f=>({...f,history}))
          }).catch(()=>{})
        }
        try {
          const tape = demo ? preview(Date.now()) : await window.until.paperTick()
          if (generation === token) {
            const switched = session != null && session !== tape.session
            if (switched) ++historyId
            session = tape.session
            if (!tape.open) nextHistory = Infinity
            else if (switched || !Number.isFinite(nextHistory)) nextHistory = 0
            setFrame(f=>appendFrame(switched ? {samples:{},history:{}} : f,tape))
          }
        } catch {
          if (generation === token) setFrame(f=>({...f,offline:true}))
        } finally { pending = false }
      }
      if (!demo) void run()
      timer = window.setInterval(run,1000)
    }
    reset()
    document.addEventListener('visibilitychange',reset)
    return () => {
      ++generation
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange',reset)
      if (!demo) window.until.paperStop()
    }
  }, [demo])
  return frame
}

const lineOptions = ['分时','5 分','1 分'] as const
function Dashboard({ book, example, demo, toggle, edit, savedNames }: {
  savedNames: Map<string,string>
  book: PaperAccount; example: boolean; demo:boolean; toggle:()=>void; edit:(focus:number)=>void
}) {
  const [base,setBase] = useState<PortfolioCurrency>(()=>currencies.find(c=>c===preference('base')) ?? 'USD')
  const [hide,setHide] = useState(()=>preference('hide')==='true')
  const [span,setSpan] = useState<typeof lineOptions[number]>(demo ? '1 分' : '分时')
  const { tape, samples, history, offline } = usePrices(demo)
  const v = useMemo(()=>valuation(book,tape,base),[book,tape,base])
  const { rows,summary,factor } = v
  const recent = useMemo(()=>intraday(v,samples),[v,samples])
  const day = useMemo(()=>intraday(v,history),[v,history])
  const session = tape?.session
  const extended = session === 'pre' || session === 'post' || session === 'overnight'
  const phase = session && extended ? sessionLabels[session] : ''
  const PhaseIcon = session === 'pre' ? Sunrise : session === 'post' ? Sunset : MoonStar
  const waiting = tape?.waiting?.length ?? 0
  const end = recent.at(-1)
  const daily = span === '分时' && day.length > 1 && !(extended && waiting === rows.length) && (!tape?.open || !end || Math.abs(end.time - day.at(-1)!.time) < 3600000)
  const liveMinute = day.at(-1)?.time ?? 0
  const chart = daily ? (!end || !tape?.open || end.time <= liveMinute ? day
    : [...day, ...recent.filter(p=>p.time > liveMinute && p.time < end.time && p.time % 60000 < 1000),end])
    : recent.filter(p=>p.time > (end?.time ?? 0) - (span==='1 分' ? 60000 : 300000))
  const missing = tape?.missing.length ?? 0
  const cached = rows.filter(r=>r.q && tape?.missing.includes(r.symbol)).length
  const times = rows.flatMap(r=>r.q?.time ? [r.q.time] : [])
  const latest = times.length ? Math.max(...times) : 0
  const maxAge = extended ? 90000 : 30000
  const delayed = !!(latest && tape?.received && tape.open && tape.received - latest > maxAge)
  const warning = offline || delayed || missing > 0 || waiting > 0 || (base !== 'USD' && (tape?.cachedFx || !factor))
  const listening = extended && !offline && missing < rows.length
  const status = demo ? '虚拟报价 · 仅演示动画' : offline ? '连接中断 · 等待重试' :
    !tape ? '正在连接行情' : missing ? (missing-cached ? (missing-cached)+' 只缺报价' : '') + (cached ? ' '+cached+' 只用缓存' : '') :
    !factor ? '等待汇率' : waiting === rows.length ? '等待新报价' : waiting ? waiting+' 只待更新' :
    delayed ? '报价可能延迟' : extended ? '每秒检查' : tape.open ? '每秒刷新' : '休市'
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
          <div className="paper-help">{base === 'USD' ? (demo ? '动画演示 · 虚拟价格' : missing ? '部分报价暂不可用' : waiting ? '未更新的股票沿用上次报价' : phase ? phase + ' · 按最新报价估值' : '美股 · 按最新报价估值') :
            (demo ? '示例汇率 · ' : tape?.cachedFx ? '汇率缓存 · ' : '') + baseText}</div>
        </div>
        <div className="paper-chart">
          <div className="paper-chart-top"><span>{daily ? '日内市值' : '本次市值'}</span>
            <div className="paper-toggle">
              {lineOptions.map(option=><button key={option} aria-pressed={span===option}
                title={option==='分时'?'按当前股数回看交易日走势，缺少分时数据时显示本次记录': '按本次查看期间的记录显示'}
                onClick={()=>setSpan(option)}>{option}</button>)}
            </div>
          </div>
          <ValueLine awaiting={listening && waiting === rows.length ? phase : undefined}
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
        const company = paperName(symbol, tape?.names?.[symbol], q?.name, savedNames.get(symbol))
        const stale = tape?.missing.includes(symbol)
        const alert = stale ? (q ? '缓存' : '暂无报价') :
          tape?.waiting?.includes(symbol) ? (q?.period === 'regular' ? '收盘价' : '上次') :
          q && q.time && tape?.open && tape.received-q.time>maxAge ? '延迟' : ''
        const series = samples[symbol] ?? []
        const trail = daily && history[symbol]?.length
          ? [...history[symbol],...series.slice(-1)] : series.filter(p=>p.time > (end?.time ?? 0) - (span === '1 分' ? 60000 : 300000))
        return <button className="paper-row paper-position" key={symbol} disabled={demo} onClick={()=>edit(i)}
          title={[company || symbol, q?.source, q?.time ? new Date(q.time).toLocaleString() : '', alert].filter(Boolean).join(' · ')}>
          <span className="paper-stock">
            <i style={{background:labels[i%labels.length]}}/>
            <span><b>{symbol}</b><small>{hide ? '••••' : shares.format(row.shares)+' 股'}{alert && <em>{alert}</em>}</small></span>
          </span>
          <span className="paper-spark"><MiniLine data={trail} change={q && q.price-q.prev}/></span>
          <span><b><QuoteNumber quote value={q?.price} base="USD"/></b><small>{company || '—'}</small></span>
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
  // Reuse labels already available locally without copying positions or costs.
  const savedNames = useMemo(() => {
    const names = new Map<string,string>()
    for (const h of portfolio.holdings) {
      if (h.market === 'US') names.set(h.symbol, paperName(h.symbol, portfolio.quotes[h.symbol]?.name, h.name))
    }
    return names
  }, [portfolio.holdings, portfolio.quotes])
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
      savedNames={savedNames} edit={setFocus} toggle={()=>setDemo(!demo)}/>
    {focus != null && <Editor focus={focus} book={book ?? exampleBook} portfolio={portfolio}
      onClose={()=>setFocus(undefined)} onSave={next=>{setBook(next);setFocus(undefined);setRevision(v=>v+1)}}/>}
  </>
})
