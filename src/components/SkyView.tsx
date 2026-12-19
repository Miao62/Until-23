import { memo, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { motion, useReducedMotion } from 'framer-motion'
import { MapPin, Moon, RotateCcw, Sun, Telescope } from 'lucide-react'
import { DAY, cities, civilDate, startOfDate, validLocation, type AstroLocation } from '../shared/astroLocation'
import { aboveIntervals, moonHeight, moonView, nightSky, phaseEvent, solarDay, sunHeight } from '../shared/astronomy'
import { almanac, planetNight } from '../shared/skyAlmanac'
import { LunarBackdrop, LunarDial, SolarArc } from './SkyInstruments'
import { CityWeather } from './CityWeather'
import type { Dispatch } from './StudioPages'
import './sky.css'

const HOUR = 3600000
function countdown(ms: number) {
  const mins = Math.max(0, Math.ceil(ms / 60000)), d = Math.floor(mins / 1440), h = Math.floor(mins / 60) % 24
  return (d ? d + '天 ' : '') + (h ? h + '小时 ' : '') + (d ? '' : mins % 60 + '分')
}
function duration(ms: number) {
  const minutes = Math.round(ms / 60000)
  return Math.floor(minutes / 60) + 'h ' + String(minutes % 60).padStart(2, '0') + 'm'
}
function deltaLabel(ms: number) {
  const s = Math.round(Math.abs(ms) / 1000)
  return (ms < 0 ? '−' : '+') + (s >= 60 ? Math.floor(s / 60) + '分' : '') + s % 60 + '秒'
}
function coords(loc: AstroLocation) {
  return Math.abs(loc.lat).toFixed(1) + '°' + (loc.lat < 0 ? 'S' : 'N') + ' ' + Math.abs(loc.lon).toFixed(1) + '°' + (loc.lon < 0 ? 'W' : 'E')
}

/* Smoothly morphs the displayed lunar instant on phase-button jumps / reset,
   while staying 1:1 instant during direct slider scrubbing. */
function useMorphTime(target: number, animate: boolean, reduce: boolean | null) {
  const [shown, setShown] = useState(target)
  const shownRef = useRef(target)
  useEffect(() => {
    if (!animate || reduce || Math.abs(target - shownRef.current) < 60_000) {
      shownRef.current = target
      setShown(target)
      return
    }
    const from = shownRef.current
    const diff = target - from
    const dur = Math.min(720, Math.max(360, Math.abs(diff) / (15 * DAY) * 640))
    const t0 = performance.now()
    let raf = 0
    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / dur)
      const ease = 1 - Math.pow(1 - p, 3)
      const val = from + diff * ease
      shownRef.current = val
      setShown(val)
      if (p < 1) raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [target, animate, reduce])
  return shown
}

function ObserverEditor({ loc, save, close }: { loc: AstroLocation; save: (p: AstroLocation) => Promise<boolean>; close: () => void }) {
  const [name, setName] = useState(loc.name), [lat, setLat] = useState(String(loc.lat)), [lon, setLon] = useState(String(loc.lon)), [zone, setZone] = useState(loc.zone)
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const p = { name: name.trim(), lat: Number(lat), lon: Number(lon), zone: zone.trim() }
    if (!lat.trim() || !lon.trim() || !validLocation(p)) { setError('请填写有效的城市名、经纬度与 IANA 时区。'); return }
    setBusy(true)
    try { if (await save(p)) close(); else setError('保存失败，请重试。') } finally { setBusy(false) }
  }
  return <form className="sky-location" aria-label="观测地设置" onSubmit={submit}>
    <div className="sky-pills">{cities.map(c => <button type="button" key={c.name} aria-pressed={c.lat === Number(lat) && c.lon === Number(lon)} onClick={() => { setName(c.name); setLat(String(c.lat)); setLon(String(c.lon)); setZone(c.zone); setError('') }}>{c.name}</button>)}</div>
    <div className="sky-fields">
      <label>观测地<input required maxLength={48} value={name} onChange={e => setName(e.target.value)} /></label>
      <label>纬度 · 北为正<input type="number" required min="-90" max="90" step="any" value={lat} onChange={e => setLat(e.target.value)} /></label>
      <label>经度 · 东为正<input type="number" required min="-180" max="180" step="any" value={lon} onChange={e => setLon(e.target.value)} /></label>
      <label>IANA 时区<input required value={zone} onChange={e => setZone(e.target.value)} list="sky-zones" /><datalist id="sky-zones">{[...new Set(cities.map(c => c.zone))].map(z => <option key={z}>{z}</option>)}</datalist></label>
    </div>
    <div className="sky-actions">{error && <span role="alert">{error}</span>}<button type="button" className="subtle" onClick={close}>取消</button><button className="subtle" disabled={busy}>保存观测地</button></div>
  </form>
}
function cutoffInDay(start: number, end: number, deadline: string) {
  const [hour, min] = deadline.split(':').map(Number)
  for (const reference of [start, (start + end) / 2, end - 1]) {
    const d = new Date(reference); d.setHours(hour, min, 0, 0)
    if (+d >= start && +d < end) return +d
  }
}
function Metric({ label, value }: { label: string; value: string }) {
  return <div><dt>{label}</dt><dd>{value}</dd></div>
}
export const SkyView = memo(function SkyView({ loc, weatherEnabled, deadline, send }: { loc: AstroLocation; weatherEnabled: boolean; deadline: string; send: Dispatch }) {
  const [now, setNow] = useState(Date.now), [preview, setPreview] = useState<number | null>(null)
  const [morph, setMorph] = useState(false)
  const [editing, setEditing] = useState(false), [filter, setFilter] = useState('全部')
  const reduce = useReducedMotion()
  useEffect(() => {
    const update = () => setNow(Date.now())
    const timer = window.setInterval(update, 30000)
    window.addEventListener('focus', update)
    return () => { clearInterval(timer); window.removeEventListener('focus', update) }
  }, [])
  const t = preview ?? now
  const dialT = useMorphTime(t, morph, reduce)
  const date = civilDate(t, loc.zone)
  const fmt = useMemo(() => ({
    time: new Intl.DateTimeFormat('en-GB', { timeZone: loc.zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
    day: new Intl.DateTimeFormat('zh-CN', { timeZone: loc.zone, year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' }),
    event: new Intl.DateTimeFormat('zh-CN', { timeZone: loc.zone, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
  }), [loc.zone])
  const clock = (v: number | undefined) => v === undefined ? '—' : fmt.time.format(v)
  const nightClock = (v: number) => clock(v) + (civilDate(v, loc.zone) > date ? '⁺¹' : '')
  const model = useMemo(() => {
    const start = startOfDate(date, loc.zone), end = startOfDate(date + DAY, loc.zone), prev = startOfDate(date - DAY, loc.zone)
    const morningEnd = startOfDate(date + 2 * DAY, loc.zone)
    const nightStart = (start + end) / 2, nightEnd = (end + morningEnd) / 2
    const sun = solarDay(start, end, loc)
    const previousDay = aboveIntervals(prev, start, v => sunHeight(v, loc) + .833)
    const prevDaylight = previousDay.above.reduce((sum, [a, b]) => sum + b - a, 0)
    return {
      start, end, sun, delta: sun.daylight - prevDaylight, nightStart, nightEnd,
      moon: aboveIntervals(start, end, v => moonHeight(v, loc) + .83), night: nightSky(nightStart, nightEnd, loc)
    }
  }, [date, loc.name, loc.lat, loc.lon, loc.zone])
  const { start, end, sun, night } = model
  const moon = useMemo(() => moonView(dialT, loc), [dialT, loc.lat, loc.lon])
  const phases = useMemo(() => [0, 90, 180, 270].map(a => phaseEvent(start - 1, a)), [start])
  const next = (idx: number) => phases[idx] > t ? phases[idx] : phaseEvent(t, idx * 90)
  const planets = useMemo(() => planetNight(model.nightStart, model.nightEnd, loc, t), [date, Math.floor(t / HOUR), loc.lat, loc.lon])
  const events = useMemo(() => almanac(start, end + 90 * DAY, loc), [start, end, loc.lat, loc.lon, loc.zone])
  const upcoming = events.filter(e => e.at >= t && e.at < t + 90 * DAY)
  const nextTerm = upcoming.find(e => e.kind === '节气')
  const visible = upcoming.filter(e => filter === '全部' || (filter === '节气' ? e.kind === '节气' : e.kind !== '节气'))
  const jump = (a: number) => {
    const options = [phaseEvent(t - 60000, a), phaseEvent(t + 60000, a, false)].filter(v => v >= now - 15 * DAY && v <= now + 30 * DAY)
    if (options.length) {
      setMorph(true)
      setPreview(options.sort((x, y) => Math.abs(x - t) - Math.abs(y - t))[0])
    }
  }
  const range = (a: number | undefined, b: number | undefined) => a === undefined || b === undefined ? '—' : clock(a) + '–' + clock(b)
  const nodes = [
    ['天文晨光', clock(sun.astro.rise)], ['晨间蓝调', range(sun.civil.rise, sun.blue.rise)], ['日出', clock(sun.sun.rise)],
    ['晨间黄金', range(sun.blue.rise, sun.gold.rise)], ['日中', clock(sun.noon) + ' · ' + sun.peak.toFixed(1) + '°'],
    ['傍晚黄金', range(sun.gold.set, sun.blue.set)], ['日落', clock(sun.sun.set)], ['傍晚蓝调', range(sun.blue.set, sun.civil.set)], ['天文黑夜', clock(sun.astro.set)]
  ]
  const note = !night.darkMs ? '太阳整夜未低于 −18°，今晚没有天文黑夜。' :
    night.best && night.best[1] - night.best[0] >= 1800000 ? '无月暗夜 ' + night.best.map(nightClock).join('–') + '，适合看暗星。' :
      night.interference > .35 ? '明月照亮夜空，今晚更适合赏月。' : '暗夜中月光较弱，可以寻找较暗的星群。'
  return <motion.div className="page sky-page" initial={reduce ? false : { opacity: 0, y: 5 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: .26, ease: [.22, 1, .36, 1] }}>
    <header className="page-head"><div><p className="eyebrow">CELESTIAL OBSERVATORY</p><h1>天象仪</h1></div>
      <button className="subtle sky-place" aria-expanded={editing} onClick={() => setEditing(v => !v)}><MapPin size={14} />{loc.name}<small>{coords(loc)}</small></button></header>
    {editing && <ObserverEditor loc={loc} close={() => setEditing(false)} save={astroLocation => send({ type: 'config', patch: { astroLocation } })} />}
    <div className="sky-hero-row">
      <section className="sky-panel lunar-panel">
        <LunarBackdrop fraction={moon.fraction} />
        <div className="lunar-stage">
          <div className="sky-instrument"><LunarDial moon={moon} /><span>月龄环 · 29.53 天</span></div>
          <div className="lunar-readout">
            <p className="sky-overline">{fmt.day.format(dialT)} · {clock(dialT)}</p>
            <div className="sky-phase-title"><motion.h2 key={moon.name[0]} initial={reduce ? false : { opacity: .55, y: 2 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: .18, ease: [.22, 1, .36, 1] }}>{moon.name[0]}</motion.h2><span>{moon.name[1]}</span></div>
            <div className="sky-illum"><strong>{(moon.fraction * 100).toFixed(1)}<small>%</small></strong><span>月面照度</span>{moon.special && <b>{moon.special}</b>}</div>
            <p className="sky-moon-rs">月出 / 月落 <b>{clock(model.moon.rise)} / {clock(model.moon.set)}</b></p>
          </div>
        </div>
        <dl className="sky-metrics">
          <Metric label="月龄" value={moon.age.toFixed(2) + ' 天'} />
          <Metric label="地月距离" value={Math.round(moon.distance).toLocaleString('zh-CN') + ' km'} />
          <Metric label="距下次满月" value={countdown(next(2) - t)} />
          <Metric label="距下次新月" value={countdown(next(0) - t)} />
        </dl>
        <div className="sky-scrubber"><div className="sky-scrub-label"><label htmlFor="sky-time">月相推演</label><span>{preview === null ? '此刻' : fmt.event.format(dialT)} · {loc.zone}</span></div>
          <input id="sky-time" type="range" min="-15" max="30" step=".01" value={Math.max(-15, Math.min(30, (dialT - now) / DAY))} aria-valuetext={fmt.day.format(dialT) + ' ' + clock(dialT)} onChange={e => { setMorph(false); setPreview(now + Number(e.target.value) * DAY) }} />
          <div className="sky-range-label"><span>−15 天</span><span>+30 天</span></div>
          <div className="sky-pills">{['新月', '上弦', '满月', '下弦'].map((p, i) => <button key={p} onClick={() => jump(i * 90)}>{p}</button>)}<button className="sky-reset" onClick={() => { setMorph(true); setNow(Date.now()); setPreview(null) }}><RotateCcw size={12} />此刻</button></div>
        </div>
      </section>
      <section className="sky-panel solar-panel"><header className="sky-heading"><h2><Sun />太阳光律</h2><span>昼长 <b>{duration(sun.daylight)}</b> · 较昨日 {deltaLabel(model.delta)}</span></header>
        <SolarArc sun={sun} start={start} end={end} instant={t} height={sunHeight(t, loc)} cutoff={cutoffInDay(start, end, deadline)} clock={clock} />
        <p className="sky-caption">暮光下界　民用 −6°　航海 −12°　天文 −18°{sun.sun.rise === undefined && sun.sun.set === undefined ? (sun.daylight ? ' · 全天日照' : ' · 极夜') : ''}</p>
        <dl className="sky-nodes">{nodes.map(([label, value]) => <Metric key={label} label={label} value={value} />)}</dl>
      </section>
    </div>
    {weatherEnabled
      ? <CityWeather key={[loc.lat,loc.lon,loc.zone].join('/')} loc={loc} send={send} />
      : <section className="sky-panel wx wx-disabled" aria-label="城市天气">
        <div><strong>城市天气</strong><p>开启后，向 Open-Meteo 发送观测地的经纬度（保留两位小数）和时区，获取体感温度、五日预报与空气质量。</p></div>
        <button className="subtle" onClick={() => void send({type:'config', patch:{weatherEnabled:true}})}>开启天气</button>
      </section>}
    <section className="sky-panel"><header className="sky-heading"><h2><Telescope />今晚夜空</h2><span>暗夜评分 <b>{night.score} / 100</b></span></header><p className="sky-night-note">{note}</p>
      <div className="sky-planets">{planets.map(p => <div key={p.name}><strong>{p.name}</strong><span>{p.status}</span><small>{p.delta >= 0 ? '东' : '西'}距 {p.elongation.toFixed(0)}°</small><small>{p.window && p.status !== '近日不可见' ? p.window.map(nightClock).join('–') : '—'}</small>
        {p.bestAt !== undefined && <small>{nightClock(p.bestAt)} 望{p.direction}</small>}</div>)}</div>
      <p className="sky-caption">东距、西距为相对太阳的角距；观测方向取可见窗口内的最高点。⁺¹ 为次日。评分仅计天文黑夜与月光。</p>
    </section>
    <section className="sky-panel"><header className="sky-heading"><h2><Moon />天象年历</h2><span>未来 90 天</span></header>
      {nextTerm && <p className="sky-next-term">下一节气 <strong>{nextTerm.name}</strong>　{fmt.event.format(nextTerm.at)} · 还有 {countdown(nextTerm.at - t)}</p>}
      <div className="sky-pills">{['全部', '节气', '流星雨与天象'].map(f => <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>{f}</button>)}</div>
      <div className="sky-events">{visible.map(e => <details key={e.kind + e.at}><summary><time>{e.kind === '流星雨' ? '约 ' : ''}{fmt.event.format(e.at)}</time><b>{e.name}</b><small>{e.label}</small></summary><p>{e.advice}</p></details>)}</div>
    </section>
  </motion.div>
})
