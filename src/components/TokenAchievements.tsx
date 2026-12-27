import { useSecondClock } from './useClock'
import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Activity, ArrowUpRight, CalendarClock, Check, ChevronDown, CircleDollarSign, Flame, CalendarCheck, Info, Layers3, MessagesSquare, Trophy, X } from 'lucide-react'
import { formatModelLabel, type LifetimeSummary, localDateKey, shiftDateKey, type TokenSourceFilter, type TokenUsageState } from '../shared/tokenUsage'
import { priceSummary, prices, projectWeek, speed, weeklyReference, weekMs, type Group } from '../shared/tokenInsights'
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
const tariffName=(name:string)=>formatModelLabel(name.split(':')[0])+(name.endsWith(':long')?' · 长上下文':'')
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
      <p>已折算 {count(bill.covered)} / {count(total)} Token，覆盖 {percent(coverage)}。按标准速度的文本 API 单价估算，不能抵扣或兑换成现金。</p>
      <div className="ach-tariff ach-th"><span>模型</span><span>输入 / 缓存读取 / 输出</span><span>等值</span></div>
      {bill.models.map(b=><div className="ach-tariff" key={b.model}>
        <div><b>{tariffName(b.model)}</b><small>{b.parts.map(compact).join(' / ')} Token</small></div>
        <span>{prices[b.model].map(x=>'$'+x).join(' / ')}</span><strong>{dollars(b.usd)}</strong>
      </div>)}
      {!bill.models.length && <p>所选时间内尚无可折算的模型记录。</p>}
      <p>单位为美元 / 百万 Token。净输入、缓存读取和输出分别计价，推理只算一次。未拆分用量、未知模型、工具费和缓存写入费不计入。</p>
      <p>支持长上下文计价的 GPT 模型，单次输入含缓存超过 272,000 Token 时整次按长价计算。旧记录和无法确认单次输入的记录按短价估算。</p>
      {bill.discount>0 && <p className="ach-discount">按同一输入单价比较，读取缓存约节省 <b>{dollars(bill.discount)}</b>。</p>}
      <h3>速度与周余量怎么算</h3>
      <p>总消耗包含输入、缓存和输出。速度按最近窗口的本机记录平均计算，客户端通常在生成结束后批量记账。每根柱表示一个时间段的新增用量。</p>
      <p>周剩余百分比和重置时间来自客户端。Codex 按套餐和重置时间区分本周记录。跳过断档、大幅跳变和未走完的区间，短暂回退不重复计数。观察满 2 个百分点后，用每个百分点的平均 Token 乘以剩余百分点。</p>
      <p>美元取至少两段完整区间的每个百分点 API 等值中位数，乘以剩余百分点。近 7 天的整周参考单独汇总本机相同套餐与计价模型，满 8 段才显示。各周期独立取样，参考值不参与余量计算。</p>
      <p>Antigravity 根据本机本期用量与已用百分比推算。共享用量、模型和缓存比例的变化都会影响结果。美元仅计入能可靠折算的部分。</p>
    </div>
  </dialog>
}

function ResetList({usage,quota,accounts,source,now,brands}:Props){
  const [detail,setDetail]=useState<string>()
  const items=useMemo(()=>{
    const items:{key:string;group:Group;row:Reading;active?:boolean}[]=[]
    if(source!=='agy'){
      if(!accounts.accounts.length)items.push({key:'codex',group:'codex',row:quota.rows[2]??{}})
      else accounts.accounts.forEach(account=>items.push({key:'c-'+account.id,group:'codex',row:account,
        active:accounts.accounts.length>1 && account.id===accounts.activeId}))
    }
    if(source!=='codex'){
      items.push({key:'gemini',group:'gemini',row:quota.rows[0]??{}},{key:'claude',group:'claude',row:quota.rows[1]??{}})
    }
    return items
  },[accounts,source,quota.rows])
  // The countdown is live. The estimate only changes with new samples,
  // a quota/reset boundary, or expiry of a reading. Avoid sorting an
  // entire week of samples for every second displayed on the clock.
  const samples=usage.insights?.windows
  const latest=samples?.at(-1)?.at??0
  let stamp=latest>now ? now : Math.max(latest,Math.floor(now/60000)*60000)
  for(const {row} of items){
    const end=row.week?.reset??0
    const expiry=(row.at??0)+900001
    for(const t of [end,end-weekMs-120000,expiry])if(t<=now)stamp=Math.max(stamp,t)
  }
  const rows=useMemo(()=>items.map(item=>{
    const end=item.row.week?.reset
    const overlap=!!end && item.group==='codex' && items.some(o=>o!==item && o.group==='codex' && o.row.week?.reset && Math.abs(o.row.week.reset-end)<=240000)
    const estimate=projectWeek(samples??[],item.group,item.row,stamp,accounts.accounts.length>1,overlap)
    return {...item,estimate}
  }).sort((a,b)=>(a.estimate?.reset??Infinity)-(b.estimate?.reset??Infinity)),[items,samples,stamp,accounts.accounts.length])
  const reference=useMemo(()=>{
    const item=rows.find(i=>i.key===detail && i.group==='codex')
    const plan=formatCodexPlan(item?.row.plan)
    const w=item?.estimate
    return plan && w?.model && w.usdRate!=null ? weeklyReference(samples??[],plan,w.model,stamp) : undefined
  },[detail,rows,samples,stamp])
  return <section className="ach-resets ach-card">
    <header><h2><CalendarClock size={16}/>周重置</h2>
      <span className="ach-note">本地时间 · 余量按本期用量估算</span></header>
    <div className="ach-grid ach-th"><span>模型</span><span>周额度剩余</span><span>下一次重置</span><span>预计剩余 Token</span><span>剩余 API 等值</span><span/></div>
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
          <b className="ach-dollar" data-valued={w?.usd!=null} title="按本期用量估算的剩余 API 美元">{w?.usd!=null ? dollars(w.usd) : '—'}</b>
          <ChevronDown size={14} className={open?'turn':''}/>
        </button>
        {open && <div className="ach-explain">
          {w ? <><span>本期已记录 <b>{count(w.used)}</b> Token</span>
            <span>已折算 <b>{w.covered ? dollars(w.amount):'—'}</b></span>
            {!!w.used && <span>价格覆盖 {percent(Math.min(100,w.covered*100/w.used))}</span>}
            {row.at && <span>额度采于 {hm.format(row.at)}</span>}
            {w.sample && w.tokens!=null && w.sample.points>0 && <div className="ach-basis">
              <p>有效样本 <b>{Number(w.sample.points.toFixed(2))} 个百分点</b> · 每 1% 约 <b>{compact(w.sample.tokens/w.sample.points)} Token</b>
                {!!w.sample.covered && <> · 样本计价覆盖 {percent(Math.min(100,w.sample.covered*100/w.sample.tokens))}</>}</p>
              {w.usdRate!=null && w.usd!=null ? <div className="ach-formula">
                <span>按本周用法，整周约 <b>{dollars(w.usdRate*100)}</b></span>
                <span>每 1% 约 <b>{dollars(w.usdRate)}</b> × {Number(w.left.toFixed(2))} ≈ <strong>{dollars(w.usd)}</strong></span>
              </div> : <p>可计价的完整区间不足两个，暂不估算剩余美元。</p>}
              {reference && <p>近 7 天 · {plan} · {formatModelLabel(w.model)} 的整周参考中位数 <b>{dollars(reference.median)}</b>，
                中间 50% 为 {dollars(reference.low)} 至 {dollars(reference.high)}（{reference.n} 段）。</p>}
            </div>}
            <p>{w.reason ? w.reason==='等待连续读数'?'累计观察到至少 2 个百分点的连续变化后显示估算。':w.reason+'，暂不推算。'
              : group==='codex' ? (w.left ? '按本周样本估算，模型、速度和其他设备的用量都会影响结果。' : '本周额度已用尽。') : '按本期使用比例推算，非固定配额。'}
              {plan==='Pro 100'?'ChatGPT 与 Codex 共享周额度，这里只统计本机 Codex。':
                group==='codex'?'只计入本机可归属该周期的 Codex 记录。':group==='claude'?'按 Antigravity 共享组的本机用量估算。':'按本机 Gemini 用量估算。'}
              {index===0 && end && w.tokens!=null ? '到重置前平均每天约可用 '+compact(w.tokens/Math.max(1,(end-now)/86400000))+' Token。':''}</p>
          </> : <span>{msg}，请在「实时余量」检查连接或刷新额度。</span>}
        </div>}
      </div>
    })}
  </section>
}

const streakGoals=[1,3,7,14,21,30,60,90,180,365,730,1000]
const weekGoals=[1,2,4,8,12,26,52,104,156,260]
const chatGoals=[1,3,5,10,20,30,50,100,200,500,1000]
const tokenGoals=[1e5,1e6,1e7,5e7,1e8,5e8,1e9,2e9,5e9,1e10,2e10,5e10,1e11]

const Milestones=memo(function Milestones({life,ready}:{life:LifetimeSummary;ready:boolean}){
  const [selected,choose]=useState<number>()
  const m=life.milestones
  const records=[
    {title:'连续活跃',value:m.longest,unit:'天',goals:streakGoals,icon:Flame,hue:'var(--ach-coral)',
      hint:'按本地日期记录最长连续使用天数。中断后保留纪录，今天继续使用就能续上昨天的连续天数。'},
    {title:'跨日续聊',value:m.resumed,unit:'次',goals:chatGoals,icon:MessagesSquare,hue:'var(--ach-blue)',
      hint:'在两个或更多日期使用同一段对话，就记一次。每段对话只计一次。'},
    {title:'活跃周',value:m.activeWeeks,unit:'周',goals:weekGoals,icon:CalendarCheck,hue:'var(--ach-mint)',
      hint:'每周一至周日，有三天使用主会话就点亮一周。同一天使用多个会话也只算一天。'},
    {title:'累计 Token',value:m.tokens,unit:'',goals:tokenGoals,icon:Layers3,hue:'var(--ach-gold)',
      hint:'累计本机主会话中记录的输入、缓存读取和输出。自动任务的用量只计入上方的统计。'}
  ].map(item=>{
    const {goals,value,unit}=item
    const level=goals.filter(g=>g<=value).length
    const goal=goals[level]
    const label=(n:number)=>unit ? count(n)+' '+unit : compact(n)
    return {...item,level,goal,label}
  })
  const current=records[selected??0]
  const from=Math.max(0,Math.min(current.goals.length-5,current.level-2))
  return <section className="ach-records">
    <header><h2><Trophy size={16}/>个人里程碑</h2>
      <span className="ach-note">{ready ? '仅主会话 · 活跃 '+m.days+' 天 · 当前连续 '+m.current+' 天':'正在读取本机记录'}</span>
    </header>
    <div className="ach-badges">
      {records.map(({title,value,label,level,goal,icon:Icon,hue:color},k)=><button className="ach-badge" key={title} style={hue(color)}
        disabled={!ready} aria-expanded={selected===k} title={'查看'+title+'进度'} onClick={()=>choose(selected===k?undefined:k)}>
        <span><Icon size={19} strokeWidth={1.8}/></span>
        <div><small>{title}</small><strong>{ready?label(value):'—'}</strong></div>
        <ChevronDown size={13} className={selected===k?'turn':''}/>
        <div className="ach-track">
          <i><i style={{width:!ready?'0%':goal?100*value/goal+'%':'100%'}}/></i>
          <small><b>{ready?'Lv. '+level:'—'}</b>{ready && (goal?'目标 '+label(goal):'已达最高档')}</small>
        </div>
      </button>)}
    </div>
    {selected!=null && ready && <div className="ach-levels ach-card" style={hue(current.hue)}>
      <header><b>{current.title} · Lv. {current.level}</b><small>{current.goal?'距下一档还差 '+current.label(current.goal-current.value)+(current.unit?'':' Token'):'已达最高档'}</small></header>
      <p>{current.hint}</p>
      <div>{current.goals.slice(from,from+5).map(goal=><span className={goal<=current.value?'met':goal===current.goal?'goal':''} key={goal}>
        <i>{goal<=current.value && <Check size={10} strokeWidth={3}/>}</i>{current.label(goal)}</span>)}</div>
    </div>}
  </section>
})

export function TokenAchievements(props:Omit<Props,'now'>) {
  const now=useSecondClock()
  const {usage:u,source}=props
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
        <div className="ach-band">{bill.models.map((b,i)=><i key={b.model} title={tariffName(b.model)+' · '+dollars(b.usd)}
          style={{width:100*b.usd/(bill.usd||1)+'%',background:['var(--accent)','var(--ach-mint)','var(--ach-blue)','var(--ach-coral)'][i%4]}}/>)}</div>
        <footer><span>{!total?'尚无用量':'计价覆盖 '+percent(coverage)} · 估算</span>
          <button onClick={()=>setDetails(true)}>折算明细 <Info size={12}/></button></footer>
      </section>
    </div>
    <ResetList {...props} now={now}/>
    <Milestones key={source} life={life} ready={ready}/>
    {details&&<Pricing bill={bill} total={total} scope={range} onClose={()=>setDetails(false)}/>}
  </div>
}
