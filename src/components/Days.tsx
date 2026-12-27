import { memo, useState } from 'react'
import { Activity } from 'lucide-react'
import type { Data } from '../shared/model'
import { clock, recentKeys } from '../shared/time'
export const Days = memo(function Days({ dayKey, days }: { dayKey: string; days: Data['days'] }) {
  const [hover, setHover] = useState<string | null>(null)
  const keys = recentKeys(dayKey)
  const describe = (key: string) => {
    const day = days[key]
    if (!day) return '未打开'
    const f = day.finish
    return clock(day.wake) + ' 唤醒 · ' + (f ? clock(f.at) + (f.at <= f.deadline ? ' 按时收工' : ' 超时收工') : '未记录收工')
  }
  return <section className="history" aria-label="近十四天打开与收工记录">
    <div className="section-line"><span className="section-name"><Activity size={14} />节奏轨迹</span><span className="micro">近 14 天</span></div>
    <div className="days">{keys.map(key => {
      const day = days[key]
      const state = !day ? 'absent' : !day.finish ? 'awake' : day.finish.at <= day.finish.deadline ? 'ontime' : 'late'
      return <button key={key} className={'day ' + state + (key === dayKey ? ' today' : '')}
        aria-label={key + ' ' + describe(key)} onFocus={() => setHover(key)} onBlur={() => setHover(null)}
        onMouseEnter={() => setHover(key)} onMouseLeave={() => setHover(null)} onClick={() => setHover(key)}><i /></button>
    })}</div>
    <div className="history-axis"><span>{keys[0].slice(5).replace('-', '.')}</span><span>今天</span></div>
    {hover && <div className="day-tip" role="tooltip">{hover.slice(5).replace('-', '.')}　{describe(hover)}</div>}
  </section>
})
