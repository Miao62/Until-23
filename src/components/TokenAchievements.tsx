import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Activity, ArrowUpRight, CalendarClock, Check, ChevronDown, CircleDollarSign, Flame, Gauge, Info, Layers3, ShieldCheck, Trophy, X } from 'lucide-react'
import { formatModelLabel, type LifetimeSummary, localDateKey, shiftDateKey, type TokenSourceFilter, type TokenUsageState } from '../shared/tokenUsage'
import { priceSummary, prices, projectWeek, speed, type Group } from '../shared/tokenInsights'
import { percent, type Quota, type Reading } from '../shared/studio'
import type { CodexAccountsState } from '../shared/codexAccounts'
import { formatCodexPlan } from '../shared/parsers'
import './achievements.css'

type Props={usage:TokenUsageState;source:TokenSourceFilter;quota:Quota;accounts:CodexAccountsState;now:number;brands:Record<string,string>}
const units=['','K','M','B','T']
const count=(n:number)=>Math.round(n).toLocaleString('en-US')
function compact(n:number){
  const k=Math.max(0,Math.min(4,Math.floor(Math.log10(Math.max(n,1))/3)))
  return k ? Number((n/1000**k).toFixed(n/1000**k<10?2:1))+units[k] : count(n)
}
const dollars=(n:number)=>n>0 && n<.01?'<$0.01':'$'+n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})
const niceDate=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
const hm=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'})
const pad=(n:number)=>String(n).padStart(2,'0')
function delta(ms:number){
  const n=Math.max(0,Math.ceil(ms/1000)),days=Math.floor(n/86400)
  return (days ? days+'天 ' : '')+pad(Math.floor(n/3600)%24)+':'+pad(Math.floor(n/60)%60)+':'+pad(n%60)
}
const hue=(c:string)=>({'--hue':c} as CSSProperties)
const labels={codex:'Codex',gemini:'Gemini',claude:'Claude'}
const colors={codex:'var(--ach-mint)',gemini:'var(--ach-blue)',claude:'var(--ach-coral)'}
const days=['今日','近 7 天','累计'] as const

function Pricing({bill,total,scope,onClose}:{bill:ReturnType<typeof priceSummary>;total:number;scope:string;onClose:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null)
  useEffect(()=>{const d=dialog.current!;d.showModal();return ()=>d.close()},[])
  const coverage=total ? Math.min(100,bill.covered*100/total):0
  return <dialog ref={dialog} className="ach-dialog" aria-labelledby="ach-cost-title"
    onCancel={e=>{e.preventDefault();onClose()}} onKeyDown={e=>e.stopPropagation()}>
    <header><div><p className="eyebrow">API EQUIVALENT</p><h2 id="ach-cost-title">{scope} · API 等值明细</h2></div>
      <button className="icon-btn" aria-label="关闭明细" onClick={onClose}><X size={17}/></button></header>
    <div className="ach-dialog-body">
      <p>已折算 {count(bill.covered)} / {count(total)} Token，覆盖 {percent(coverage)}。按标准短上下文文本单价估算，实际订阅费用和 API 账单可能不同。</p>
      <div className="ach-tariff ach-th"><span>模型</span><span>输入 / 缓存读取 / 输出</span><span>等值</span></div>
      {bill.models.map(b=><div className="ach-tariff" key={b.model}>
        <div><b>{formatModelLabel(b.model)}</b><small>{b.parts.map(compact).join(' / ')} Token</small></div>
        <span>{prices[b.model].map(x=>'$'+x).join(' / ')}</span><strong>{dollars(b.usd)}</strong>
      </div>)}
      {!bill.models.length && <p>所选时间内尚无可折算的模型记录。</p>}
      <p>单价单位为美元 / 百万 Token，按 2026 年 12 月 22 日的公开价统一估算。推理计入输出一次。未拆分用量、未知模型和额外工具费用不折算。缓存按读取计，未另计写入费和长上下文加价。</p>
      {bill.discount>0 && <p className="ach-discount">按同一输入单价比较，读取缓存约节省 <b>{dollars(bill.discount)}</b>。</p>}
      <h3>速度与周余量怎么算</h3>
      <p>总消耗包含输入、缓存和输出。速度按最近窗口的本机记录平均计算，客户端通常在生成结束后批量记账。每根柱表示一个时间段的新增用量。</p>
      <p>周剩余百分比和重置时间来自客户端。Codex 按套餐和重置时间匹配本周记录，只用连续读数之间的完整区间，跳过断档和大幅跳变。每消耗 1 个百分点对应的平均 Token 和 API 等值，分别乘以剩余百分点。累计观察不足 2 个百分点时暂不推算。</p>
      <p>Antigravity 根据本机本期用量与已用百分比推算。共享用量、模型和缓存比例的变化都会影响结果。美元仅计入能可靠折算的部分。</p>
    </div>
  </dialog>
}

function ResetList({usage,quota,accounts,source,now,brands}:Props){
  const [detail,setDetail]=useState<string>()
  const items:{key:string;group:Group;row:Reading;active?:boolean}[]=[]
  if(source!=='agy'){
    if(!accounts.accounts.length)items.push({key:'codex',group:'codex',row:quota.rows[2]??{}})
    else accounts.accounts.forEach(account=>items.push({key:'c-'+account.id,group:'codex',row:account,
      active:accounts.accounts.length>1 && account.id===accounts.activeId}))
  }
  if(source!=='codex'){
    items.push({key:'gemini',group:'gemini',row:quota.rows[0]??{}},{key:'claude',group:'claude',row:quota.rows[1]??{}})
  }
  const rows=items.map(item=>{
    const end=item.row.week?.reset
    const overlap=!!end && item.group==='codex' && items.some(o=>o!==item && o.group==='codex' && o.row.week?.reset && Math.abs(o.row.week.reset-end)<=240000)
    const estimate=projectWeek(usage.insights?.windows??[],item.group,item.row,now,accounts.accounts.length>1,overlap)
    return {...item,estimate}
  }).sort((a,b)=>(a.estimate?.reset??Infinity)-(b.estimate?.reset??Infinity))
  return <section className="ach-resets ach-card">
    <header><h2><CalendarClock size={16}/>周重置</h2>
      <span className="ach-note">本地时间 · 余量按本期用量估算</span></header>
    <div className="ach-grid ach-th"><span>模型</span><span>周额度剩余</span><span>下一次重置</span><span>预计剩余 Token</span><span>预计剩余等值</span><span/></div>
    {rows.map(({key,group,active,row,estimate:w},index)=>{
      const open=detail===key
      const end=w?.reset
      const msg=row.error?'读取失败':row.week?.disabled?'未提供':row.week?.reset && row.week.reset<=now?'等待重置同步':quota.busy?'正在同步':'暂无读数'
      const icon=brands[group==='codex'?'ChatGPT':labels[group]]
      const plan=group==='codex' ? formatCodexPlan(row.plan) : undefined
      return <div className="ach-window" key={key} style={hue(colors[group])}>
        <button className="ach-grid ach-reset" aria-expanded={open} onClick={()=>setDetail(open?undefined:key)}>
          <span className="ach-provider"><span>{icon&&<img src={icon} alt=""/>}</span>
            <span className="ach-name">{labels[group]}{plan && <small>{plan}</small>}</span>
            {active && <i aria-label="当前使用中" title="当前使用中"/>}</span>
          <span className="ach-progress">{w ? <><b>{percent(w.left)}</b><i><i style={{width:w.left+'%'}}/></i></> : <small>{msg}</small>}</span>
          <span className="ach-when">{end ? <><b>{niceDate.format(end).replace('周',' 周')}</b>
            <small className={index===0?'next':''}>{delta(end-now)} 后</small></> : '—'}</span>
          <b className="ach-left" title={w?.tokens!=null ? count(w.tokens)+' Token' : w?.reason}>
            {w?.tokens!=null ? compact(w.tokens) : <small>{w?.reason || '—'}</small>}</b>
          <b className="ach-dollar">{w?.usd!=null ? dollars(w.usd) : '—'}</b>
          <ChevronDown size={14} className={open?'turn':''}/>
        </button>
        {open && <div className="ach-explain">
          {w ? <><span>本期已记录 <b>{count(w.used)}</b> Token</span>
            <span>已折算 <b>{w.covered ? dollars(w.amount):'—'}</b></span>
            {!!w.used && <span>价格覆盖 {percent(Math.min(100,w.covered*100/w.used))}</span>}
            {row.at && <span>额度采于 {hm.format(row.at)}</span>}
            {w.sample && w.tokens!=null && w.sample.points>0 && <p className="ach-basis">
              有效样本 <b>{Number(w.sample.points.toFixed(2))} 个百分点</b> · 每 1% 约 <b>{compact(w.sample.tokens/w.sample.points)} Token</b>
              {!!w.sample.covered && <> · API 等值 <b>{dollars(w.sample.usd/w.sample.points)}</b>（样本计价覆盖 {percent(Math.min(100,w.sample.covered*100/w.sample.tokens))}）</>}
            </p>}
            <p>{w.reason ? w.reason==='等待连续读数'?'累计观察到至少 2 个百分点的连续变化后显示估算。':w.reason+'，暂不推算。'
              : group==='codex' ? (w.left ? '已排除断档和额度跳变。' : '本周额度已用尽。') : '按本期使用比例推算，非固定配额。'}
              {plan==='Pro 100'?'ChatGPT 与 Codex 共享周额度。这里只统计本机 Codex 用量，其他端的消耗会影响估算。':
                group==='codex'?'只计入本机可归属该周期的 Codex 记录。':group==='claude'?'按 Antigravity 共享组的本机用量估算。':'按本机 Gemini 用量估算。'}
              {index===0 && end && w.tokens!=null ? '到重置前平均每天约可用 '+compact(w.tokens/Math.max(1,(end-now)/86400000))+' Token。':''}</p>
          </> : <span>{msg}，请在「实时余量」检查连接或刷新额度。</span>}
        </div>}
      </div>
    })}
  </section>
}

const levels=[
  [1e5,1e6,1e7,5e7,1e8,5e8,1e9,2e9,5e9,1e10,2e10,5e10,1e11],
  [1,3,7,14,21,30,60,90,180,365,730,1000],
  [1e4,1e5,1e6,5e6,1e7,2e7,5e7,1e8,2e8,5e8,1e9],
  [10,25,40,50,60,70,80,90,95,99,100]
]
function Milestones({life,ready}:{life:LifetimeSummary;ready:boolean}){
  const [selected,choose]=useState<number>()
  const values=[life.totalTokens,life.currentStreak,life.peakDayTokens,life.cacheHitRate??0]
  const titles=['累计用量','连续使用','单日纪录','缓存命中']
  const format=(n:number,k:number)=>k===1?n+' 天':k===3?percent(n):compact(n)
  const next=(i:number)=>levels[i].find(n=>n>values[i])
  const i=selected??0
  const index=levels[i].findIndex(n=>n>values[i])
  const from=Math.max(0,Math.min(levels[i].length-5,(index<0?levels[i].length:index)-2))
  return <section className="ach-records">
    <header><h2><Trophy size={16}/>个人里程碑</h2><span className="ach-note">本机累计 · {life.activeDays} 个活跃日</span></header>
    <div className="ach-badges">
      {([
        [Layers3,next(0)?'下一站 '+compact(next(0)!):'已达最高档', 'var(--accent)'],
        [Flame,'最长 '+life.longestStreak+' 天','var(--ach-coral)'],
        [Gauge,life.peakDayDate||'尚无记录','var(--ach-blue)'],
        [ShieldCheck,'按可拆分输入统计','var(--ach-mint)']
      ] as const).map(([Icon,note,color],k)=><button className="ach-badge" key={k} style={hue(color)}
        aria-expanded={selected===k} title={'查看'+titles[k]+'进度'} onClick={()=>choose(selected===k?undefined:k)}>
        <span><Icon size={19} strokeWidth={1.7}/></span><div><small>{titles[k]}</small>
          <strong>{!ready || (k===3 && life.cacheHitRate==null)?'—':format(values[k],k)}</strong>
          <small>{note}</small></div><ChevronDown size={12} className={selected===k?'turn':''}/>
      </button>)}
    </div>
    {selected!=null && <div className="ach-levels ach-card">
      <header><b>{titles[i]} · 当前进度</b><small>{next(i)?'距下一档还差 '+(i===3?Number((next(i)!-values[i]).toFixed(2))+' 个百分点':format(next(i)!-values[i],i)+(i===1?'':' Token')):'已达最高档'}</small></header>
      <div>{levels[i].slice(from,from+5).map(goal=><span className={goal<=values[i]?'met':goal===next(i)?'goal':''} key={goal}>
        <i>{goal<=values[i] && <Check size={10} strokeWidth={3}/>}</i>{format(goal,i)}</span>)}</div>
    </div>}
  </section>
}

export function TokenAchievements(props:Props) {
  const {usage:u,source,now}=props
  const [range,setRange]=useState<typeof days[number]>('今日')
  const [span,setSpan]=useState<60|300>(60)
  const [details,setDetails]=useState(false)
  const today=localDateKey(now)
  const from=range==='今日'?today:range==='近 7 天'?shiftDateKey(today,-6):''
  const bill=useMemo(()=>priceSummary(u.insights,source,from,today),[u.insights,source,from,today])
  const total=useMemo(()=>u.days.reduce((n,d)=>n+(d.date>=from && d.date<=today && (source==='all'||source===d.source)?d.total:0),0),[u.days,source,from,today])
  const live=speed(u.insights,source,now,span)
  const life=u.lifetime[source],max=Math.max(1,...live.bars)
  const ready=!!u.insights && !!u.updatedAt
  const stale=!!u.error || (ready && now-u.updatedAt>75000)
  const active=!!live.last && now-live.last<15000 && !stale
  const coverage=total ? Math.min(100,bill.covered*100/total):0
  const timeTitle=live.last?'最近一次记录 '+hm.format(live.last):'最近 5 分钟无新增记录'
  return <div className="ach">
    {stale && <div role="status" className="ach-alert">用量同步暂时中断，保留上次记录。请点右上角刷新。</div>}
    <div className="ach-top">
      <section className="ach-card ach-speed">
        <header><h2><Activity size={16}/>消耗速度</h2>
          <span className={'ach-live'+(active?' on':'')} title={timeTitle}><i/>{!ready?'同步中':stale?'待同步':active?'活跃':'空闲'}</span>
          <div className="ach-switch">{([60,300] as const).map(n=><button key={n} aria-pressed={span===n} onClick={()=>setSpan(n)}>{n/60} 分</button>)}</div>
        </header>
        <div className="ach-speed-main">
          <div><strong>{ready && !stale ? count(live.burn):'—'}</strong><span>Token / 分</span></div>
          <div title="包含推理在内的输出，按窗口时长平均"><b>{ready && !stale ? live.tps.toFixed(1):'—'}</b> 输出 / 秒</div>
        </div>
        <div className="ach-chart" aria-label="新增 Token 柱状图" key={span+'-'+source}>
          {live.bars.map((n,i)=><span key={i} title={'约 '+((60-i)*span/60)+' 秒前 · '+count(n)+' Token'}>
            <i className={n?'lit':''} style={{height:n?Math.max(9,100*Math.sqrt(n/max))+'%':'3px'}}/></span>)}
        </div>
        <footer><span>近 {span/60} 分钟均速</span><span>{ready ? timeTitle : '读取本机记录'}</span></footer>
      </section>
      <section className="ach-card ach-cost">
        <header><h2><CircleDollarSign size={16}/>API 等值</h2>
          <div className="ach-switch">{days.map(d=><button key={d} aria-pressed={range===d} onClick={()=>setRange(d)}>{d}</button>)}</div>
        </header>
        <button className="ach-price" onClick={()=>setDetails(true)} title="查看模型、单价与估算口径">
          <strong>{ready && (bill.covered||!total) ? dollars(bill.usd) : '—'}</strong><ArrowUpRight size={17}/>
        </button>
        <div className="ach-under">{range}用量 <b title={count(total)}>{ready?compact(total):'—'}</b> Token</div>
        <div className="ach-band">{bill.models.map((b,i)=><i key={b.model} title={formatModelLabel(b.model)+' · '+dollars(b.usd)}
          style={{width:100*b.usd/(bill.usd||1)+'%',background:['var(--accent)','var(--ach-mint)','var(--ach-blue)','var(--ach-coral)'][i%4]}}/>)}</div>
        <footer><span>{!total?'尚无用量':'计价覆盖 '+percent(coverage)} · 估算</span>
          <button onClick={()=>setDetails(true)}>折算明细 <Info size={12}/></button></footer>
      </section>
    </div>
    <ResetList {...props}/>
    <Milestones life={life} ready={ready}/>
    {details&&<Pricing bill={bill} total={total} scope={range} onClose={()=>setDetails(false)}/>}
  </div>
}
