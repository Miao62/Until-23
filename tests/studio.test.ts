import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync,mkdtempSync,readFileSync,writeFileSync,rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Preferences } from '../electron/services/preferences'
import { LocalStore } from '../electron/storage'
import { parseAgy,parseCodex,formatCodexPlan,parseClaudeUsage,inferClaudePlan,candidates,parseReply,cleanTopic,makePrompt } from '../src/shared/parsers'
import {members,percent,usable,summary,marketSummary,MARKET_ASSETS,parseYahooChart,type Message} from '../src/shared/studio'
import { buildEverythingQuery } from '../electron/services/searchService'
import { parseNetstatListening } from '../electron/services/portInspector'
import { evaluateQuickCalc } from '../src/shared/calc'
import { parseAgentPlan } from '../src/shared/agentPlan'
import { computeFundSeries, evaluatePortfolio, isOptionEntry, normalizeTicker, parsePortfolioCsv } from '../src/shared/portfolio'
import { computeMacroInsights, MACRO_INDICATORS, parseCnbcMacroQuotes, parseSinaMacroLines } from '../src/shared/macro'
import { classifyWscnUsTitle, computeRateOdds, parseFedH15Effr, parseFomcCalendarHtml, zqSymbolForMonth } from '../src/shared/fed'
import { applyAction } from '../src/shared/state'
import { emptyData } from '../src/shared/model'
import { dayKey } from '../src/shared/time'

test('旧文件原样读取并保留收工、目标与提醒',()=>{
  const dir=mkdtempSync(join(tmpdir(),'until23-data-'))
  try{
    const old=emptyData();old.days['2026-10-01']={wake:123,goals:[{id:'a',text:'阅读',done:true}],finish:{at:456,deadline:789}}
    old.reminders['2026-10-01']=['23:00/30'];const raw=JSON.stringify(old)
    writeFileSync(join(dir,'until23.json'),raw)
    const store=new LocalStore(dir);assert.deepEqual(store.data,old);assert.equal(readFileSync(store.file,'utf8'),raw)
    store.save(store.data);assert.deepEqual(new LocalStore(dir).data,old)
  }finally{rmSync(dir,{recursive:true})}
})
test('Antigravity 桶 ID 优先、共享组、停用窗口与日期边界',()=>{
  const rows=parseAgy(JSON.stringify({status:'SUCCESS',command:{data:{groups:[
    {name:'Claude',buckets:[{id:'gemini-fast-5h',remaining_fraction:'0.0005',reset_time:'1999-12-31'},{id:'misc-weekly',remaining_fraction:0.9998}]},
    {name:'Gemini',buckets:[{id:'3p-fast-5h',disabled:true},{id:'azure',window:'weekly',remaining_fraction:2},{id:'gemini-weekly',remaining_fraction:true}]},
    {name:'Other',buckets:[{id:'claude-other',window:'weekly',remaining_fraction:0.5,reset_time:'2025-01-01T00:00:00Z'}]}
  ]}}}))
  assert.equal(percent(rows[0].five?.percent),'<0.1%');assert.equal(rows[0].five?.reset,undefined)
  assert.equal(rows[1].five?.disabled,true);assert.equal(usable(rows[1].five),undefined)
  assert.equal(usable(rows[1].week,Date.UTC(2025,0,1)),undefined);assert.equal(usable(rows[1].week,0),50)
  assert.equal(rows[0].week,undefined);assert.throws(()=>parseAgy('{}'))
})
test('Codex 使用命名池、按窗口分钟映射，排除无效值和过期窗口',()=>{
  const b={limitId:'codex',secondary:{usedPercent:0.03,windowDurationMins:300,resetsAt:123456},primary:{usedPercent:100,windowDurationMins:10080,resetsAt:999999999999}}
  const r=parseCodex({rateLimits:{limitId:'other'},rateLimitsByLimitId:{codex:b}})
  assert.equal(percent(r.five?.percent),'>99.9%');assert.equal(r.five?.reset,123456000)
  assert.equal(usable(r.five,123456000),undefined);assert.equal(usable(r.week),0);assert.equal(r.week?.reset,undefined)
  assert.deepEqual(parseCodex({rateLimits:b}),r);assert.throws(()=>parseCodex({rateLimits:{limitId:'other'}}))
  for(const v of [null,true,'',101,-1])assert.deepEqual(parseCodex({rateLimits:{primary:{usedPercent:v,windowDurationMins:300}}}),{})
  assert.equal(parseCodex({rateLimits:{...b,planType:'plus'}}).plan,'Plus')
  assert.equal(formatCodexPlan('pro'),'Pro')
  assert.equal(formatCodexPlan('free'),'Free')
  assert.equal(summary([r,{...r,error:'offline'}],0).count,2)
})
test('点名优先和单词边界，排除刚发言及本轮失败成员',()=>{
  const msg:Message={speaker:'Neon',text:'@Solace @oPuS',at:1}
  assert.deepEqual(candidates(members,msg,{},()=>0).map(m=>m.alias),['Opus','Astra'])
  assert.deepEqual(candidates(members,msg,{Opus:'离线'}).map(m=>m.alias),['Astra'])
  assert.equal(candidates(members,{...msg,text:'@Sol_2'},{},()=>.9)[0].alias,'Opus')
})
test('回复、沉默、Markdown 围栏、裁剪与主题名清洗',()=>{
  assert.equal(parseReply('{"reply":" 你好 "}'),'你好');assert.equal(parseReply('```json\n{"reply":""}\n```'),'')
  for(const bad of ['hi','{}','{"reply":42}','{"reply":"x","other":1}',JSON.stringify({reply:'a'.repeat(1401)})])assert.throws(()=>parseReply(bad))
  const messages:Message[]=Array.from({length:40},(_,i)=>({speaker:'你',at:i,text:String(i)+'x'.repeat(650)}))
  const prompt=makePrompt(members[0],messages,members)
  const recent=JSON.parse(prompt.split('Messages oldest first:\n')[1]);assert.equal(recent.length,27);assert.equal(recent.at(-1).text,messages[39].text)
  assert.equal(cleanTopic(' 《日/落》：山 * 湖！'),'日落山湖');assert.equal([...cleanTopic('一二三四五六七八九十甲')].length,10)
})
test('圆桌旧配置迁移到 High 和 Astra，保存后可重新加载', () => {
  const dir = mkdtempSync(join(tmpdir(), 'until23-room-'))
  try {
    const config = { Neon: 'gemini-4-neon-medium', Opus: 'claude-opus-5-5-medium', Sol: 'gpt-6.2-sol', interval: 7 }
    writeFileSync(join(dir, 'studio.json'), JSON.stringify({ config }))
    const prefs = new Preferences(dir)
    assert.deepEqual([prefs.config.Neon, prefs.config.Opus, prefs.config.Astra], ['gemini-4-neon-high', 'claude-opus-5-5-high', 'gpt-6.2-astra'])
    assert.equal(prefs.config.interval, 7)
    prefs.patch({ Opus: 'claude-opus-5-5-medium' })
    assert.equal(new Preferences(dir).config.Opus, 'claude-opus-5-5-medium')
    assert.equal('Sol' in JSON.parse(readFileSync(join(dir, 'studio.json'), 'utf8')).config, false)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('全球八大市场解析、降采样与涨跌统计', () => {
  assert.equal(MARKET_ASSETS.length, 8)
  const closes = Array.from({ length: 120 }, (_, i) => 6000 + i)
  const timestamps = closes.map((_, i) => 1795600000 + i * 300)
  const q = parseYahooChart(MARKET_ASSETS[0], {
    chart: {
      result: [{
        meta: { regularMarketPrice: 6119, chartPreviousClose: 6000, regularMarketDayHigh: 6150, regularMarketDayLow: 5990, currency: 'USD' },
        timestamp: timestamps,
        indicators: { quote: [{ close: closes, open: [6005] }] }
      }]
    }
  })
  assert.equal(q.price, 6119)
  assert.equal(q.change, 119)
  assert.equal(q.points.length, 64)
  assert.throws(() => parseYahooChart(MARKET_ASSETS[0], { chart: { error: { description: 'bad' } } }))
  const s = marketSummary([q, { ...q, id: 'ndx', changePct: -2.5 }])
  assert.equal(s.up, 1)
  assert.equal(s.down, 1)
  assert.equal(s.top?.id, 'ndx')
})

test('Everything 分类前缀与查询拼接', () => {
  assert.equal(buildEverythingQuery('  Until 23  ', 'all'), 'Until 23')
  assert.equal(buildEverythingQuery('电路', 'doc'), 'ext:pdf;doc;docx;xls;xlsx;ppt;pptx;md;txt;csv;epub 电路')
  assert.equal(buildEverythingQuery('', 'folder'), 'folder:')
})

test('指令浮岛安全计算器与汇率/单位换算', () => {
  assert.equal(evaluateQuickCalc('256 * 1.08')?.value, '276.48')
  assert.equal(evaluateQuickCalc('(1200 + 300) / 3')?.value, '500')
  assert.equal(evaluateQuickCalc('2^10')?.value, '1,024')
  assert.equal(evaluateQuickCalc('100 usd')?.value, '725.00 CNY')
  assert.equal(evaluateQuickCalc('25 c')?.value, '77.0 °F')
  assert.equal(evaluateQuickCalc('hello world'), null)
  assert.equal(evaluateQuickCalc('1 / 0'), null)
})

test('端口监听解析与受保护系统进程识别', () => {
  const sample = [
    '  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       880',
    '  TCP    127.0.0.1:5173         0.0.0.0:0              LISTENING       14200',
    '  TCP    [::1]:5173             [::]:0                 LISTENING       14200',
    '  TCP    127.0.0.1:8080         127.0.0.1:54321        ESTABLISHED     14200'
  ].join('\n')
  const pidMap = new Map([[880, 'svchost.exe'], [14200, 'node.exe']])
  const ports = parseNetstatListening(sample, pidMap)
  assert.equal(ports.length, 2)
  assert.equal(ports[0].port, 135)
  assert.equal(ports[0].protected, true)
  assert.equal(ports[1].port, 5173)
  assert.equal(ports[1].process, 'node.exe')
  assert.equal(ports[1].protected, false)
})

test('心流专注记录写入今日时间带并校验范围', () => {
  const now = new Date('2026-11-27T14:00:00+08:00').getTime()
  const key = dayKey(now)
  const d0 = emptyData()
  const d1 = applyAction(d0, { type: 'session', key, start: now - 25 * 60_000, end: now, minutes: 25, label: '代码重构' }, now, () => 's1')
  assert.equal(d1.days[key].sessions?.length, 1)
  assert.equal(d1.days[key].sessions?.[0].minutes, 25)
  assert.equal(d1.days[key].sessions?.[0].label, '代码重构')
  assert.throws(() => applyAction(d0, { type: 'session', key, start: now, end: now, minutes: 0 }, now, () => 's2'))
})

test('Gemini 指令副驾 JSON 编排解析与非法动作过滤', () => {
  const raw = '```json\n{"reply":"已为你开启 30 分钟专注并添加目标。","actions":[{"type":"addGoal","text":"整理周报"},{"type":"startFocus","minutes":30,"label":"周报"},{"type":"sound","preset":"雨夜书房"},{"type":"marketAlert","assetId":"gold","direction":"above","target":2700},{"type":"unknownBad","x":1}]}\n```'
  const plan = parseAgentPlan(raw)
  assert.equal(plan.reply, '已为你开启 30 分钟专注并添加目标。')
  assert.equal(plan.actions.length, 4)
  assert.deepEqual(plan.actions[0], { type: 'addGoal', text: '整理周报' })
  assert.deepEqual(plan.actions[3], { type: 'marketAlert', assetId: 'gold', direction: 'above', target: 2700 })
})

test('moomoo CSV 导入自动过滤期权并正确归一化多市场正股', () => {
  assert.equal(isOptionEntry('US.NVDA261218C150000', 'NVDA 261218 150C'), true)
  assert.equal(isOptionEntry('TSLA250117P00250000', 'TSLA Put'), true)
  assert.equal(isOptionEntry('HK.00700', '腾讯控股', '正股'), false)
  assert.equal(normalizeTicker('US.NVDA').symbol, 'NVDA')
  assert.equal(normalizeTicker('HK.00700').yahoo, '0700.HK')
  assert.equal(normalizeTicker('600519').sina, 'sh600519')

  const csv = [
    '代码,名称,类型,持有数量,成本价',
    'US.NVDA,英伟达,股票,10,"120.50"',
    'US.NVDA261218C150000,NVDA 261218 150.00C,期权,2,8.20',
    'HK.00700,腾讯控股,股票,100,380',
    'US.TSLA 260619 300P,TSLA Put,Option,-1,12.0'
  ].join('\n')
  const parsed = parsePortfolioCsv(csv)
  assert.equal(parsed.skippedOptions, 2)
  assert.equal(parsed.items.length, 2)
  assert.equal(parsed.items[0].symbol, 'NVDA')
  assert.equal(parsed.items[1].symbol, '00700.HK')
})

test('个人主动基金 ETF 权重占比、NAV 净值曲线与超额 Alpha 计算', () => {
  const t0 = new Date('2026-10-01T16:00:00Z').getTime()
  const day = 86_400_000
  const state = {
    holdings: [
      { id: '1', symbol: 'NVDA', name: 'NVIDIA', market: 'US' as const, currency: 'USD' as const, shares: 10, cost: 100, at: t0 },
      { id: '2', symbol: 'AAPL', name: 'Apple', market: 'US' as const, currency: 'USD' as const, shares: 10, cost: 100, at: t0 }
    ],
    quotes: {
      NVDA: { symbol: 'NVDA', price: 140, prevClose: 130, closes: [100, 120, 110, 140], times: [t0, t0 + day, t0 + 2 * day, t0 + 3 * day] },
      AAPL: { symbol: 'AAPL', price: 120, prevClose: 120, closes: [100, 100, 110, 120], times: [t0, t0 + day, t0 + 2 * day, t0 + 3 * day] }
    },
    benchmark: { symbol: '^GSPC', name: '标普 500', closes: [5000, 5050, 5100, 5250], times: [t0, t0 + day, t0 + 2 * day, t0 + 3 * day] },
    fundName: 'MY-ETF',
    cashUsd: 0,
    baseCurrency: 'USD' as const,
    hideMoney: false,
    fx: { usdCny: 7.25, hkdCny: 0.93, usdHkd: 7.78 },
    busy: false,
    updatedAt: t0
  }
  const sum = evaluatePortfolio(state)
  assert.equal(sum.totalMarketValue, 2600)
  assert.equal(sum.totalPnl, 600)
  assert.equal(Math.round(sum.rows[0].weight), 54)
  const nav = computeFundSeries(state, '3M')
  assert.equal(nav.dates.length, 4)
  assert.equal(Number(nav.latestNav.toFixed(2)), 1.3)
  assert.equal(Number(nav.totalReturnPct.toFixed(1)), 30)
  assert.equal(Number(nav.benchReturnPct!.toFixed(1)), 5)
  assert.equal(Number(nav.alphaPct!.toFixed(1)), 25)
})

test('十大宏观市场指标 CNBC/新浪解析与美债 2s10s 利差/VIX 情绪计算', () => {
  assert.equal(MACRO_INDICATORS.length, 10)
  const cnbc = {
    FormattedQuoteResult: {
      FormattedQuote: [
        { symbol: 'US3M', last: '4.292%', change: '+0.03', previous_day_closing: '4.262%' },
        { symbol: 'US1Y', last: '4.598%', change: '+0.042', previous_day_closing: '4.556%' },
        { symbol: 'US2Y', last: '4.687%', change: '+0.052', previous_day_closing: '4.635%' },
        { symbol: 'US10Y', last: '4.916%', change: '+0.068', previous_day_closing: '4.848%' },
        { symbol: '.VIX', last: '26.80', change: '-1.49', previous_day_closing: '28.29' },
        { symbol: '.VVIX', last: '115.38', change: '+1.31', previous_day_closing: '114.07' },
        { symbol: '.DXY', last: '103.71', change: '+0.045', previous_day_closing: '103.665' },
        { symbol: 'CNH=', last: '6.6643', previous_day_closing: '6.6600' },
        { symbol: 'CNY=', last: '7.0000' }
      ]
    }
  }
  const map = parseCnbcMacroQuotes(cnbc, new Map())
  assert.equal(map.get('usdcnh')?.price, 6.6643)
  assert.equal(MACRO_INDICATORS.find(d => d.id === 'usdcnh')?.yahoo, 'USDCNH=X')
  assert.equal(map.get('us1y')?.price, 4.598)
  assert.equal(Number(map.get('us10y')?.changeBps?.toFixed(1)), 6.8)
  const insights = computeMacroInsights(Array.from(map.values()))
  assert.equal(Number(insights.spread2s10sBps?.toFixed(1)), 22.9)
  assert.equal(insights.inverted2s10s, false)
  assert.equal(insights.vixRegime?.label, '警戒升温')

  const sina = parseSinaMacroLines('var hq_str_fx_susdcnh="14:59:01,6.6558,6.6560,6.6609,161,6.6603,6.6650,6.6500";\nvar hq_str_fx_susdcny="14:59:01,7.0000";', new Map())
  assert.equal(sina.get('usdcnh')?.price, 6.6558)
})

test('美联储 FOMC 议息日程解析、CME FedWatch 隐含概率与通胀标题分类', () => {
  const html = `<div class="panel panel-default"><div class="panel-heading"><h4><a id="42828">2026 FOMC Meetings</a></h4></div>
    <div class="fomc-meeting__month"><strong>December</strong></div><div class="fomc-meeting__date">8-9*</div>
  </div><div class="panel panel-default"><div class="panel-heading"><h4><a id="45694">2027 FOMC Meetings</a></h4></div>
    <div class="fomc-meeting__month"><strong>January</strong></div><div class="fomc-meeting__date">26-27</div></div>`
  const meetings = parseFomcCalendarHtml(html)
  assert.equal(meetings.length, 2)
  assert.equal(meetings[0].decisionDate, '2026-12-09')
  assert.equal(meetings[0].hasSep, true)
  assert.equal(zqSymbolForMonth(2026, 12), 'ZQZ26.CBT')
  assert.equal(zqSymbolForMonth(2027, 3), 'ZQH27.CBT')

  const h15 = parseFedH15Effr('<tr><th>Federal funds (effective)</th><td>&nbsp;3.88&nbsp;</td></tr>')
  assert.equal(h15.effr, 3.88)
  assert.equal(h15.targetLow, 3.75)
  assert.equal(h15.targetHigh, 4.0)

  const hikeOdds = computeRateOdds(4.055, 3.88)
  assert.equal(hikeOdds.odds.hike, 70)
  assert.equal(hikeOdds.odds.hold, 30)
  const cutOdds = computeRateOdds(3.68, 3.88)
  assert.equal(cutOdds.odds.cut, 80)

  assert.equal(classifyWscnUsTitle('10月核心PCE物价指数同比'), 'core_pce')
  assert.equal(classifyWscnUsTitle('10月CPI同比'), 'cpi')
  assert.equal(classifyWscnUsTitle('10月非农就业人口变动(万人)'), 'nfp')
  assert.equal(classifyWscnUsTitle('10月ADP就业人数'), null)
})

test('Claude Code 5h/周额度解析、Plan 推断与 StatusLine 兼容', () => {
  assert.equal(inferClaudePlan({ capabilities: ['chat', 'claude_pro'] }), 'Pro')
  assert.equal(inferClaudePlan({ rate_limit_tier: 'default_claude_max_5x' }), 'Max 5x')
  assert.equal(inferClaudePlan({ capabilities: ['chat'] }), 'Free')

  const r = parseClaudeUsage({
    five_hour: { utilization: 37.5, resets_at: '2026-11-27T14:00:00Z' },
    seven_day: { utilization: 12, resets_at: '2026-12-03T00:00:00Z' }
  }, { capabilities: ['chat', 'claude_pro'] })
  assert.equal(r.five?.percent, 62.5)
  assert.equal(r.five?.reset, Date.parse('2026-11-27T14:00:00Z'))
  assert.equal(r.week?.percent, 88)
  assert.equal(r.plan, 'Pro')
  assert.equal(r.source, 'Claude Code')

  const cli = parseClaudeUsage({
    rate_limits: {
      five_hour: { used_percentage: 20, resets_at: 1800000000 },
      seven_day: { used_percentage: 5, resets_at: 1800500000 }
    }
  })
  assert.equal(cli.five?.percent, 80)
  assert.equal(cli.five?.reset, 1800000000000)
  assert.equal(cli.week?.percent, 95)

  assert.throws(() => parseClaudeUsage({}))
})
