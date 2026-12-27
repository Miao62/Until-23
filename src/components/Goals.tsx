import { memo, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { Check, ChevronDown, ListChecks, Plus, X } from 'lucide-react'
import type { Action, Goal } from '../shared/model'
export type Act = (action: Action) => Promise<boolean>
export const Goals = memo(function Goals({ goals, dayKey, act, deadline }: { goals: Goal[]; dayKey: string; act: Act; deadline: string }) {
  const [open, setOpen] = useState(false), [draft, setDraft] = useState(''), [busy, setBusy] = useState(false)
  return <section className="goals">
    <button className="goals-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
      <span className="section-name"><ListChecks size={16} />今晚小目标</span>
      <span className="goal-count" title="已添加目标 / 每日上限">{goals.length} / 3</span>
      <ChevronDown size={14} style={{transform: open ? 'rotate(180deg)' : undefined}} />
    </button>
    <AnimatePresence>{open && <motion.div initial={{height:0,opacity:0}} animate={{height:'auto',opacity:1}} exit={{height:0,opacity:0}} className="overflow-hidden">
      <div className="goal-body">
        {goals.map(g => <div className="goal-row" key={g.id}>
          <button className={'check-box ' + (g.done ? 'checked' : '')} onClick={() => void act({type:'toggle',key:dayKey,id:g.id})}
            role="checkbox" aria-checked={g.done} aria-label={g.text}>{g.done && <Check size={11} />}</button>
          <span className={g.done ? 'done' : ''}>{g.text}</span>
          <button className="remove-goal" aria-label={'删除 ' + g.text} onClick={() => void act({type:'remove',key:dayKey,id:g.id})}><X size={13}/></button>
        </div>)}
        {goals.length < 3 && <form className="goal-input" onSubmit={async e => {
          e.preventDefault(); if (!draft.trim() || busy) return
          setBusy(true); if (await act({type:'add',key:dayKey,text:draft})) setDraft(''); setBusy(false)
        }}><input aria-label="新目标" placeholder={deadline + ' 前想完成的事'} maxLength={72} value={draft} onChange={e => setDraft(e.target.value)} />
          <button type="submit" disabled={!draft.trim() || busy} aria-label="添加目标"><Plus size={16}/></button></form>}
      </div>
    </motion.div>}</AnimatePresence>
  </section>
})
