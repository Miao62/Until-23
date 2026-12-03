import assert from 'node:assert/strict'
import test from 'node:test'
import { defaults, emptyData } from '../src/shared/model'
import { atTime, blocks, dayKey, dueReminder, pendingReminder, phase, recentKeys, timing } from '../src/shared/time'
import { applyAction, validateSettings } from '../src/shared/state'

const key = '2026-11-24'
const at = (time: string) => atTime(key, time)
test('倒计时在最后一秒和截止点准确切换', () => {
  assert.equal(timing(at('23:00')-1, defaults).display,'00:00:01')
  assert.equal(timing(at('23:00'), defaults).display,'+00:00:00')
  assert.equal(timing(at('23:00')+1455000, defaults).display,'+00:24:15')
})
test('午夜和 03:59:59 仍然属于前一天', () => {
  assert.equal(dayKey(at('00:05')),key)
  assert.equal(timing(at('00:05'), defaults).display,'+01:05:00')
  assert.equal(dayKey(at('03:59')+59999),key)
  assert.equal(dayKey(at('03:59')+60000),'2026-11-25')
})
test('日历跨月、跨年、闰日和十四天轨迹', () => {
  assert.equal(dayKey(new Date(2027,0,1,1).getTime()),'2026-12-31')
  assert.equal(dayKey(new Date(2028,2,1,1).getTime()),'2028-02-29')
  assert.equal(recentKeys('2027-01-02')[0],'2026-12-20')
  assert.equal(recentKeys(key).length,14)
})
test('半小时分块与不足半小时的尾格', () => {
  assert.equal(blocks(at('07:00'),at('23:00')).length,32)
  const last = blocks(at('08:42'),at('23:00')).at(-1)!
  assert.equal(last.from,at('22:42')); assert.equal(last.to,at('23:00'))
})
test('休眠跨节点时直接从系统时间恢复，不累加秒数', () => {
  assert.equal(timing(at('21:00'),defaults).display,'02:00:00')
  assert.equal(timing(at('22:44'),defaults).display,'00:16:00')
})
test('起点前为 100%，首次打开晚于截止点时为 0%', () => {
  assert.equal(timing(at('06:00'),defaults).remaining,100)
  const t = timing(at('23:10'),{...defaults,startMode:'wake'},{wake:at('23:10'),goals:[]})
  assert.equal(t.remaining,0); assert.equal(t.over,true); assert.equal(blocks(t.start,t.end).length,0)
})
test('自定义次日凌晨截止时间', () => {
  const s = {...defaults,deadline:'01:15'}
  validateSettings(s)
  assert.equal(timing(at('23:00'),s).display,'02:15:00')
  assert.equal(timing(at('01:30'),s).display,'+00:15:00')
  assert.throws(() => validateSettings({...defaults,start:'23:15'}))
})
test('光照分段在边界切换', () => {
  for (const [time,p] of [['05:00','morning'],['12:00','day'],['17:30','dusk'],['20:00','night']])
    assert.equal(phase(at(time),false),p)
  assert.equal(phase(at('00:05'),true),'rest')
})
test('提醒按截止时间偏移，重启去重，休眠后不连发过时提醒', () => {
  const end = at('23:00')
  for (const [time,min] of [['21:00',120],['22:30',30],['23:00',0]] as const) {
    const hit=dueReminder(at(time)+24000,end,[])!
    assert.equal(hit.minutes,min);assert.equal(dueReminder(at(time)+25000,end,[hit.id]),undefined)
  }
  assert.equal(dueReminder(at('22:32'),end,[]),undefined)
})
test('目标限制、归档与跨日写入保护', () => {
  let data=emptyData()
  for (const txt of ['读书','整理','散步']) data=applyAction(data,{type:'add',key,text:txt},at('22:00'),()=>txt)
  assert.throws(()=>applyAction(data,{type:'add',key,text:'第四条'},at('22:00'),()=> '4'))
  data=applyAction(data,{type:'toggle',key,id:'读书'},at('22:01'),()=> '')
  assert.equal(data.days[key].goals[0].done,true)
  const next=at('03:59')+60000
  assert.throws(()=>applyAction(data,{type:'remove',key,id:'读书'},next,()=> ''))
  data=applyAction(data,{type:'add',key:dayKey(next),text:'新目标'},next,()=> 'new')
  assert.equal(data.days[key].goals.length,3);assert.equal(data.days[dayKey(next)].goals.length,1)
})
test('凌晨截止点的提前提醒可以跨越 04:00 换日线', () => {
  const data = emptyData()
  data.settings.deadline = '05:00'
  data.settings.start = '04:00'
  const hit = pendingReminder(at('03:00'), data)!
  assert.equal(hit.key, '2026-11-25')
  assert.equal(hit.minutes, 120)
  data.reminders[hit.key] = [hit.id]
  assert.equal(pendingReminder(at('03:00') + 1000, data), undefined)
})
test('首次收工保留时间以及当时的截止点', () => {
  let data=applyAction(emptyData(),{type:'finish',key},at('22:49'),()=> '')
  data=applyAction(data,{type:'settings',patch:{deadline:'22:30'}},at('22:55'),()=> '')
  data=applyAction(data,{type:'finish',key},at('00:05'),()=> '')
  assert.deepEqual(data.days[key].finish,{at:at('22:49'),deadline:at('23:00')})
})
