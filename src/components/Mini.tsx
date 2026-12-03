import { ArrowUpRight, Flame, MoonStar } from 'lucide-react'
import type { Timing } from '../shared/time'
import { fmtTimer, type FocusTimerState } from './PowerPages'

export function Mini({
  t,
  restore,
  focus,
  soundPlaying
}: {
  t: Timing
  restore: () => void
  focus?: FocusTimerState
  soundPlaying?: boolean
}) {
  const inFocus = !!focus?.running
  const pct = inFocus && focus!.totalSec > 0
    ? (1 - focus!.remainingSec / focus!.totalSec) * 100
    : t.elapsed * 100

  return <div className="capsule" onDoubleClick={restore} onPointerDown={e => {
    if ((e.target as HTMLElement).closest('button') || e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId); window.until.drag('start')
  }} onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) window.until.drag('move') }}
  onLostPointerCapture={() => window.until.drag('end')}>
    {inFocus ? <Flame className="mini-moon" size={18} /> : <MoonStar className="mini-moon" size={19} />}
    <div className="mini-read">
      <span>
        {inFocus ? '心流 ' : (t.over ? '超时 ' : '剩 ')}
        <b>{inFocus ? fmtTimer(focus!.remainingSec) : t.display}</b>
      </span>
      <i><em style={{ width: Math.max(0, Math.min(100, pct)) + '%' }} /></i>
    </div>
    {soundPlaying && <span className="eq-bars mini-eq" aria-hidden="true"><i /><i /><i /></span>}
    <button className="icon-btn" aria-label="展开主窗口" onClick={restore}><ArrowUpRight size={16} /></button>
  </div>
}
