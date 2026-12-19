import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { Cloud, CloudDrizzle, CloudFog, CloudLightning, CloudMoon, CloudOff, CloudRain, CloudSnow, CloudSun, Droplet, Moon, RefreshCw, Sun, Wind } from 'lucide-react'
import type { Command } from '../shared/studio'
import { DAY, civilDate, type AstroLocation } from '../shared/astroLocation'
import { airBand, weatherKey, weatherLabel, type WeatherReport } from '../shared/weather'
import './weather.css'

const degrees = (n?: number) => n == null ? '—' : Math.round(n) + '°'
function Conditions({ code, night = false }: {code?: number; night?: boolean}) {
  const Icon = code == null ? Cloud : code === 0 ? (night ? Moon : Sun) : code < 3 ? (night ? CloudMoon : CloudSun) :
    code === 3 ? Cloud : code < 50 ? CloudFog : code < 60 ? CloudDrizzle : code >= 95 ? CloudLightning :
    (code >= 71 && code < 80) || code >= 85 ? CloudSnow : CloudRain
  return <Icon aria-hidden="true" strokeWidth={1.65} className={code != null && code < 3 ? 'wx-sun' : 'wx-cloud'} />
}
const week = ['周日','周一','周二','周三','周四','周五','周六']
function dayName(date: number, today: number) {
  return date === today ? '今天' : date === today + DAY ? '明天' : week[new Date(date).getUTCDay()]
}

export const CityWeather = memo(function CityWeather({loc, send}: {loc: AstroLocation; send: (cmd: Command) => Promise<boolean>}) {
  const [data, setData] = useState<WeatherReport>()
  const [busy, setBusy] = useState(true)
  const [now, setNow] = useState(Date.now)
  const token = useRef(0)
  const key = weatherKey(loc)
  const read = useCallback(async (force = false) => {
    if (document.hidden) return
    const current = ++token.current
    setBusy(true)
    try {
      const report = await window.until.weather(force)
      if (current === token.current && report.location === key) setData(report)
    } catch {
      if (current === token.current) setData(old => old && { ...old, staleWeather: !!old.forecast, staleAir: !!old.air })
    } finally {
      if (current === token.current) { setNow(Date.now()); setBusy(false) }
    }
  }, [key])
  const limited = data && (!data.forecast || !data.air || data.staleWeather || data.staleAir)
  useEffect(() => {
    const sync = () => { if (!document.hidden) void read() }
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => { token.current++; document.removeEventListener('visibilitychange', sync) }
  }, [read])
  useEffect(() => {
    const timer = window.setInterval(() => void read(), limited || !data ? 120_000 : 900_000)
    return () => clearInterval(timer)
  }, [read, !!data, limited])

  const w = data?.forecast
  const a = data?.air
  const today = civilDate(now, loc.zone)
  const days = w?.days.filter(day => Date.parse(day.date) >= today) ?? []
  return <section className="sky-panel wx" aria-label="城市天气" aria-busy={busy}>
    <header className="sky-heading">
      <h2><CloudSun/>城市天气 <span title={loc.name}>{loc.name}</span></h2>
      <div className="wx-update">
        <button className="wx-source" title="使用保留两位小数的经纬度和时区获取预报 · 查看 Open-Meteo 与 CAMS 数据说明"
          onClick={() => void window.until.weatherSource()}>Open-Meteo · CAMS</button>
        {w && <span title={'当地时间 ' + w.time.replace('T',' ')}>{data?.staleWeather ? '缓存 ' : ''}{w.time.slice(11)}</span>}
        <button className="icon-btn" aria-label="刷新天气" title="刷新天气和空气质量" disabled={busy} onClick={() => void read(true)}>
          <RefreshCw size={13} className={busy ? 'spin' : ''}/>
        </button>
        <button className="icon-btn" aria-label="关闭天气" title="关闭城市天气，停止获取预报" onClick={() => void send({type:'config',patch:{weatherEnabled:false}})}>
          <CloudOff size={13}/>
        </button>
      </div>
    </header>
    {!w && !a ? <p role="status" className="wx-empty">{busy ? '正在获取当地天气…' : '暂无天气数据，稍后自动重试。也可以点右上角刷新。'}</p> :
      <div className="wx-body">
        <div className="wx-current">
          {w ? <div>
            <div className="wx-temp"><Conditions code={w.code} night={w.night}/><strong>{degrees(w.temperature)}</strong><span>{weatherLabel(w.code)}</span></div>
            <div className="wx-hint">体感 {degrees(w.feels)} <span>湿度 {w.humidity == null ? '—' : Math.round(w.humidity)+'%'}</span></div>
            {w.wind != null && <div className="wx-wind"><Wind size={13}/>{Math.round(w.wind)} km/h</div>}
          </div> : <span>天气暂不可用</span>}
          <div className="wx-air" title={a ? '美国 AQI · 当地时间 ' + a.time.replace('T',' ') : undefined}>
            <span>{data?.staleAir ? '空气质量 · 缓存' : '空气质量'}</span>
            {a ? <>
              <div>{a.aqi != null && <b className={'wx-aqi ' + (a.aqi <= 50 ? 'clean' : a.aqi <= 100 ? 'moderate' : 'poor')}>{airBand(a.aqi)} {a.aqi}</b>}
                <small>美国 AQI{a.aqi == null && ' —'}</small></div>
              <small>PM2.5　{a.pm25 == null ? '—' : Math.round(a.pm25) + ' µg/m³'}</small>
            </> : <small>暂不可用</small>}
          </div>
        </div>
        {days.length > 0 && <div className="wx-days">
          {days.map(day => <div key={day.date} className="wx-day" title={day.date + ' · ' + weatherLabel(day.code)}>
            <span>{dayName(Date.parse(day.date), today)}</span>
            <div><Conditions code={day.code}/>{weatherLabel(day.code)}</div>
            <strong>{degrees(day.high)} <span>{degrees(day.low)}</span></strong>
            <small title="最高降水概率"><Droplet size={11}/>{day.rain == null ? '—' : Math.round(day.rain) + '%'}</small>
          </div>)}
        </div>}
      </div>}
  </section>
})
