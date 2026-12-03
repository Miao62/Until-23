import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync,writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cities, DAY, defaultLocation, startOfDate, validLocation } from '../src/shared/astroLocation'
import { moonView, phaseEvent, nightSky, solarDay } from '../src/shared/astronomy'
import { almanac, moonInterference, planetNight, planetReading, solarTerms } from '../src/shared/skyAlmanac'
import { Preferences } from '../electron/services/preferences'

const utc=Date.parse
const sh=cities[0], london=cities.find(c=>c.name==='伦敦')!
const minutes=(a:number,b:number)=>Math.abs(a-b)/60000
// US Naval Observatory, primary phases and seasons (UT), 2024.
test('USNO 月相基准、真实月龄及本地月盘倾角',()=>{
  const phases=[
    ['2024-03-25T07:00Z',180],['2024-04-02T03:15Z',270],['2024-04-08T18:21Z',0],
    ['2024-04-15T19:13Z',90],['2024-04-23T23:49Z',180]
  ] as const
  for(const [iso,angle] of phases) {
    const t=utc(iso),event=phaseEvent(t-DAY,angle)
    assert.ok(minutes(event,t)<12,iso+' '+new Date(event).toISOString())
    const moon=moonView(t,sh)
    if(angle===0) assert.ok(moon.fraction<.003)
    if(angle===180) assert.ok(moon.fraction>.997 && moon.age>13 && moon.age<16)
    if(angle%180===90) assert.ok(Math.abs(moon.fraction-.5)<.012)
    assert.ok(moon.distance>350000&&moon.distance<410000)
  }
  const t=utc('2024-04-09T00:21Z')
  assert.ok(Math.abs(moonView(t,sh).age-.25)<.02)
  assert.notEqual(moonView(t,sh).rotation,moonView(t,{...sh,lat:-32}).rotation)
})
test('太阳视黄经求根与 USNO 两分两至时刻、跨年 24 节气',()=>{
  const list=solarTerms(utc('2024-01-01'),utc('2025-01-01'))
  assert.equal(list.length,24)
  for(const [name,iso] of [['春分','2024-03-20T03:06Z'],['夏至','2024-06-20T20:51Z'],['秋分','2024-09-22T12:44Z'],['冬至','2024-12-21T09:21Z']]) {
    assert.ok(minutes(list.find(e=>e.name===name)!.at,utc(iso))<30,name)
  }
  const winter=solarTerms(utc('2026-12-01'),utc('2027-03-01'))
  assert.deepEqual(winter.map(e=>e.name),['大雪','冬至','小寒','大寒','立春','雨水'])
})
test('格林尼治夏至日出、日落与昼长；高纬极昼和极夜',()=>{
  const start=utc('2024-06-20T23:00Z'),g={...london,lat:51.4779,lon:0}
  const day=solarDay(start,start+DAY,g)
  assert.ok(minutes(day.sun.rise!,utc('2024-06-21T03:43Z'))<4)
  assert.ok(minutes(day.sun.set!,utc('2024-06-21T20:21Z'))<4)
  assert.ok(Math.abs(day.daylight/3600000-16.63)<.1)
  const pole={...sh,lat:89},summer=solarDay(start,start+DAY,pole),winter=utc('2024-12-20')
  assert.equal(summer.daylight,DAY);assert.equal(summer.sun.set,undefined)
  assert.equal(solarDay(winter,winter+DAY,pole).daylight,0)
  assert.equal(nightSky(start,start+DAY,pole).score,0)
})
test('观测地民用日期跨越夏令时采用实际 23 / 25 小时',()=>{
  for(const [date,h] of [['2024-03-10',23],['2024-11-03',25]] as const) {
    const d=utc(date),zone='America/New_York'
    assert.equal((startOfDate(d+DAY,zone)-startOfDate(d,zone))/3600000,h)
  }
})
test('冲日木星、下合金星、金星大距的晨昏方向',()=>{
  const t=utc('2024-12-07T12:00Z')
  assert.ok(planetReading(4,t).elongation>175)
  const j=planetNight(t-DAY/3,t+2*DAY/3,sh,t).find(p=>p.name==='木星')!
  assert.equal(j.status,'整夜可见');assert.ok(j.window);assert.equal(j.direction,'南');assert.ok(j.bestAt!>=j.window[0] && j.bestAt!<=j.window[1])
  assert.ok(planetReading(1,utc('2023-08-13T12:00Z')).elongation<10)
  const v=planetReading(1,utc('2025-01-10T12:00Z'))
  assert.ok(v.delta>0 && v.elongation>45 && v.elongation<48)
  assert.ok(planetReading(1,utc('2025-06-01T12:00Z')).delta<0)
})
test('观星评估跨午夜，流星雨评级随月光与极夜条件改变',()=>{
  const start=utc('2024-04-08T04:00Z')
  const dark=nightSky(start,start+DAY,sh),bright=nightSky(start+15*DAY,start+16*DAY,sh)
  assert.ok(dark.score>bright.score+20);assert.ok(dark.best)
  assert.equal(moonInterference(0,0),'无天文黑夜')
  assert.equal(moonInterference(DAY,.60),'强月光')
  const january=(y:number)=>{const at=Date.UTC(y-1,11,30);return almanac(at,at+10*DAY,sh).find(e=>e.name==='象限仪座流星雨')!}
  assert.notEqual(january(2026).label,january(2027).label)
  const from=utc('2026-12-01')
  const events=almanac(from,from+90*DAY,sh)
  assert.ok(events.some(e=>e.name==='双子座流星雨'))
  assert.ok(events.every((e,i)=>e.at>=from&&e.at<from+90*DAY&&(!i||e.at>=events[i-1].at)))
  assert.ok(almanac(utc('2023-08-01'),utc('2023-09-01'),sh).some(e=>e.name.includes('蓝月亮')))
})
test('观测地验证、旧配置迁移、保存和重读',()=>{
  assert.equal(defaultLocation('Asia/Shanghai',8).name,'上海')
  const dir=mkdtempSync(join(tmpdir(),'until23-sky-'))
  try {
    writeFileSync(join(dir,'studio.json'),JSON.stringify({config:{interval:7,astroLocation:{name:'损坏',lat:110}}}))
    const prefs=new Preferences(dir)
    assert.equal(prefs.config.interval,7);assert.ok(validLocation(prefs.config.astroLocation))
    prefs.patch({astroLocation:london})
    assert.deepEqual(new Preferences(dir).config.astroLocation,london)
    for(const bad of [{lat:NaN},{lon:181},{zone:'Moon/Invalid'},{name:'  '}]) {
      assert.throws(()=>prefs.patch({astroLocation:{...sh,...bad}}))
    }
    assert.deepEqual(JSON.parse(readFileSync(join(dir,'studio.json'),'utf8')).config.astroLocation,london)
  } finally {rmSync(dir,{recursive:true,force:true})}
})

