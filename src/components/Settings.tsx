import { useState } from 'react'
import { ArrowLeft, Bell, Check, Eclipse, Moon, Power, Sun } from 'lucide-react'
import type { Settings as Prefs } from '../shared/model'
import { validateSettings } from '../shared/state'
import type { Act } from './Goals'
const themes = [{ value:'auto', label:'跟随天色', Icon:Eclipse }, { value:'dark', label:'深色磨砂', Icon:Moon }, { value:'light', label:'浅色暖纸', Icon:Sun }] as const
function Toggle({ on, name, change }: { on:boolean; name:string; change:()=>void }) {
  return <button className={'switch ' + (on ? 'on' : '')} role="switch" aria-checked={on} aria-label={name} onClick={change}><i/></button>
}
export function SettingsPanel({ settings, act, back,children }: {settings:Prefs; act:Act; back:()=>void;children?:React.ReactNode}) {
  const [schedule, setSchedule] = useState({ start:settings.start, deadline:settings.deadline, startMode:settings.startMode })
  const [error, setError] = useState('')
  const change = (patch:Partial<Prefs>) => act({type:'settings',patch})
  const dirty = (Object.keys(schedule) as (keyof typeof schedule)[]).some(k => schedule[k] !== settings[k])
  return <main className="prefs">
    <div className="pref-title"><button className="icon-btn" aria-label="返回主界面" onClick={back}><ArrowLeft size={17}/></button><h1>设置</h1></div>
    <h2>外观</h2>
    <div className="theme-options">{themes.map(({value,label,Icon}) => <button key={value} aria-pressed={settings.theme === value}
      onClick={() => void change({theme:value})} className={'theme-choice ' + (settings.theme === value ? 'selected' : '')}>
      <Icon size={18}/><span>{label}</span></button>)}</div>
    <label className="pref-row"><span>窗口不透明度</span><input type="range" aria-label="窗口不透明度" min="65" max="100"
      value={Math.round(settings.opacity*100)} onChange={e => void change({opacity:Number(e.target.value)/100})}/><b>{Math.round(settings.opacity*100)}%</b></label>
    <h2>每日节奏</h2>
    <label className="pref-row">目标截止时间<input aria-label="目标截止时间" type="time" value={schedule.deadline} onChange={e => {setError('');setSchedule({...schedule,deadline:e.target.value})}}/></label>
    <label className="pref-row">今日进度起点<select aria-label="今日进度起点" value={schedule.startMode} onChange={e => {setError('');setSchedule({...schedule,startMode:e.target.value as Prefs['startMode']})}}>
      <option value="fixed">固定时间</option><option value="wake">每日首次唤醒</option></select></label>
    {schedule.startMode === 'fixed' && <label className="pref-row">固定起点<input type="time" aria-label="固定起点" value={schedule.start} onChange={e => {setError('');setSchedule({...schedule,start:e.target.value})}}/></label>}
    <p className="pref-note">凌晨 04:00 换日。午夜后的收工仍归入前一天。</p>
    {error && <p className="error" role="alert">{error}</p>}
    {dirty && <button className="save-schedule" onClick={async () => {
      try { validateSettings({...settings,...schedule}); if (await change(schedule)) setError('') }
      catch(e) {setError((e as Error).message)}
    }}><Check size={14}/>保存时间设置</button>}
    <h2>系统与托盘</h2>
    <div className="pref-row"><span><Bell size={14}/>温和提醒</span><Toggle name="温和提醒" on={settings.notify} change={() => void change({notify:!settings.notify})}/></div>
    <p className="pref-note">截止前 2 小时、30 分钟及到点时提醒。</p>
    <div className="pref-row"><span><Power size={14}/>开机自启动</span><Toggle name="开机自启动" on={settings.autoStart} change={() => void change({autoStart:!settings.autoStart})}/></div>
    {children}
  </main>
}
