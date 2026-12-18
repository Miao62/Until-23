import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { parseAgentPlan } from '../../src/shared/agentPlan'
import { computeFundSeries, evaluatePortfolio } from '../../src/shared/portfolio'
import type { AgentAction, AgentPlanResult, Config, Studio } from '../../src/shared/studio'
import type { Data } from '../../src/shared/model'
import { dayKey } from '../../src/shared/time'
import { cliEnv } from './proxyHelper'
import { diagnostic, run } from './process'
import type { ProcessManager } from './processManager'

const SYSTEM_PROMPT = `你是「Until 23 · 天穹工作台」内置的 Gemini 智能中枢副驾。
请结合当前软件实时状态，理解用户的自然语言指令，既可以简短回答问题，也可以直接编排多个软件动作并执行。

严格仅输出一个 JSON 对象（不要输出 Markdown 代码块或任何多余文字），格式如下：
{"reply":"简短自然的中文回复（1-3句）","actions":[...]}

可用 actions（按需组合，可为空数组 []，最多 6 个）：
- {"type":"addGoal","text":"目标内容(<=72字)"}  // 添加今日小目标
- {"type":"toggleGoal","index":0}              // 勾选/取消勾选第 index 个今日目标（从0开始）
- {"type":"finishDay"}                         // 点击今日收工
- {"type":"startFocus","minutes":25,"label":"主题"} // 开启心流专注计时(1-180分钟)
- {"type":"stopFocus"}                         // 暂停/停止心流专注
- {"type":"sound","preset":"雨夜书房"|"海岸独处"|"深夜心流"|"off"} // 控制本地白噪音
- {"type":"switchTab","tab":"today"|"market"|"system"|"quota"|"search"|"clip"|"room"|"sky"} // 切换模块
- {"type":"mini","enabled":true|false}         // 切换迷你悬浮胶囊
- {"type":"search","query":"关键词"}           // 用 Everything 搜全盘文件并打开快搜页
- {"type":"marketRefresh"}                     // 立即刷新全球八大行情
- {"type":"marketAlert","assetId":"spx"|"ndx"|"gold"|"silver"|"btc"|"sse"|"chinext"|"hsi","direction":"above"|"below","target":2700} // 设定价格预警
- {"type":"wrapup"}                            // 打开 23:00 日落复盘卡片
- {"type":"clipNote","text":"笔记内容","append":true} // 写入或追加到灵感暂存箱
- {"type":"quotaRefresh"}                      // 刷新 AI 模型额度
- {"type":"killPort","port":3000}              // 安全释放指定本机监听端口（仅在用户明确要求释放/关闭端口时使用）
- {"type":"copy","text":"要复制的文本"}        // 写入系统剪贴板
- {"type":"askRoom","text":"发给三模型圆桌的话"} // 发送到 AI 圆桌讨论
- {"type":"addHolding","symbol":"NVDA","shares":10,"cost":138.5,"name":"英伟达"} // 添加/更新个人主动基金 ETF 股票持仓
- {"type":"toggleHideMoney","hide":true}        // 开启或关闭持仓金额隐私打码

规则：
1. 涉及操作软件时，优先给出对应 actions，并在 reply 中简洁确认你帮用户做了什么。
2. 如果用户只是闲聊或问行情/性能/今日进度，直接结合实时上下文回答，actions 可为 [] 或附带相关 switchTab。
3. 切勿编造不在上下文里的实时价格或数据。`

export class PaletteAgentService {
  private cwd: string
  private active?: AbortController

  constructor(dataDir: string, private processes: Pick<ProcessManager, 'ports' | 'release'>) {
    this.cwd = join(dataDir, 'palette-agent')
  }

  async run(
    userPrompt: string,
    ctx: {
      studio: Studio
      data: Data
      config: Config
      agyPath: string
      executeBackend: (action: AgentAction) => Promise<string | null>
    }
  ): Promise<AgentPlanResult> {
    const prompt = userPrompt.trim()
    if (!prompt) throw Error('请输入你想让 Gemini 执行的指令')
    if (!ctx.agyPath) throw Error('未检测到 agy.exe，请在设置中检查 CLI 路径')

    this.active?.abort()
    const ctrl = new AbortController()
    this.active = ctrl
    const timeout = AbortSignal.timeout(35_000)
    const signal = AbortSignal.any([ctrl.signal, timeout])

    const now = Date.now()
    const today = ctx.data.days[dayKey(now)]
    const includePorts = /端口|\bports?\b/i.test(prompt)
    const ports = includePorts ? (await this.processes.ports().catch(() => [])).slice(0, 18) : []

    const includePortfolio = !ctx.studio.portfolio.hideMoney && /持仓|组合收益|我的基金|我的\s*ETF|portfolio|holdings/i.test(prompt)
    const stateSummary = {
      now: new Date(now).toLocaleString('zh-CN', { hour12: false }),
      deadline: ctx.data.settings.deadline,
      currentTab: ctx.studio.tab,
      goals: ctx.config.shareAiContext && /目标|待办|进度|收工|复盘|goals?|tasks?/i.test(prompt) ? (today?.goals ?? []).map((g, i) => ({ index: i, text: g.text, done: g.done })) : undefined,
      focusMinutesToday: (today?.sessions ?? []).reduce((a, b) => a + b.minutes, 0),
      markets: ctx.studio.market.quotes.map(q => ({
        id: q.id, name: q.name, price: q.price, changePct: q.changePct !== undefined ? Number(q.changePct.toFixed(2)) : undefined
      })),
      macroIndicators: ctx.studio.macro.quotes.map(q => ({
        id: q.id, name: q.name, price: q.price, changePct: q.changePct !== undefined ? Number(q.changePct.toFixed(2)) : undefined, changeBps: q.changeBps !== undefined ? Number(q.changeBps.toFixed(1)) : undefined
      })),
      fedAndInflation: {
        effr: ctx.studio.fed.effr,
        targetRange: ctx.studio.fed.targetLow !== undefined ? `${ctx.studio.fed.targetLow}%-${ctx.studio.fed.targetHigh}%` : undefined,
        nextFomc: ctx.studio.fed.meetings[0] ? {
          date: ctx.studio.fed.meetings[0].decisionDate,
          label: ctx.studio.fed.meetings[0].label,
          hasSep: ctx.studio.fed.meetings[0].hasSep,
          impliedRate: ctx.studio.fed.meetings[0].impliedRate,
          odds: ctx.studio.fed.meetings[0].odds
        } : null,
        indicators: ctx.studio.fed.indicators.map(i => ({
          id: i.id, name: i.name, latest: i.latest, nextRelease: i.nextRelease
        }))
      },
      system: ctx.studio.telemetry.current ? {
        cpuPct: Math.round(ctx.studio.telemetry.current.cpu.percent),
        ramPct: Math.round(ctx.studio.telemetry.current.memory.percent),
        gpuUtil: ctx.studio.telemetry.current.gpu?.util
      } : null,
      myActiveEtf: ctx.config.shareAiContext && includePortfolio && ctx.studio.portfolio.holdings.length ? (() => {
        const sum = evaluatePortfolio(ctx.studio.portfolio)
        const s3m = computeFundSeries(ctx.studio.portfolio, '3M')
        return {
          fundName: ctx.studio.portfolio.fundName,
          baseCurrency: ctx.studio.portfolio.baseCurrency,
          totalMarketValue: Number(sum.totalMarketValue.toFixed(2)),
          dayPnlPct: Number(sum.dayPnlPct.toFixed(2)),
          totalPnlPct: Number(sum.totalPnlPct.toFixed(2)),
          return3mPct: s3m.dates.length ? Number(s3m.totalReturnPct.toFixed(2)) : undefined,
          alpha3mVsSpxPct: s3m.alphaPct !== undefined ? Number(s3m.alphaPct.toFixed(2)) : undefined,
          holdings: sum.rows.slice(0, 12).map(r => ({
            symbol: r.holding.symbol, name: r.holding.name, weightPct: Number(r.weight.toFixed(1)),
            price: Number(r.price.toFixed(2)), dayPct: Number(r.dayPnlPct.toFixed(2)), pnlPct: Number(r.totalPnlPct.toFixed(2))
          }))
        }
      })() : null,
      ...(includePorts ? { listeningPorts: ports.map(p => ({ port: p.port, process: p.process, protected: p.protected })) } : {})
    }

    mkdirSync(this.cwd, { recursive: true })
    const fullPrompt = `${SYSTEM_PROMPT}\n\n当前软件实时状态：\n${JSON.stringify(stateSummary)}\n\n用户指令：\n${prompt}`
    const model = ctx.config.Neon || 'gemini-4-neon-medium'
    const env = await cliEnv(true, signal)
    const args = ['--mode', 'plan', '--model', model, '--input-format', 'stream-json', '--output-format', 'stream-json']
    const input = JSON.stringify({ event: 'user', message: { content: fullPrompt } }) + '\n'

    const res = await run(ctx.agyPath, args, { input, signal, env, cwd: this.cwd })
    const events = res.out.split(/\r?\n/).flatMap(s => { try { return [JSON.parse(s)] } catch { return [] } }).reverse()
    const result = events.find(e => e?.event === 'result')?.result
    const raw = result?.status === 'SUCCESS' ? result.response : undefined
    if (res.code || typeof raw !== 'string') {
      throw Error(diagnostic(result?.error || res.err || 'Gemini 暂时未响应，请稍后重试'))
    }

    const plan = parseAgentPlan(raw)
    const executed: string[] = []
    const clientActions: AgentAction[] = []

    for (const act of plan.actions) {
      if (act.type === 'killPort') {
        const currentPorts = ports.length ? ports : await this.processes.ports()
        const target = currentPorts.find(p => p.port === act.port)
        if (!target) {
          executed.push(`未找到占用 :${act.port} 的监听进程`)
        } else {
          const ended = await this.processes.release(target)
          executed.push(ended ? '已结束 ' + target.process + '（PID ' + target.pid + '）' : '已取消释放端口 ' + act.port)
        }
        continue
      }
      const backendMsg = await ctx.executeBackend(act)
      if (backendMsg !== null) {
        executed.push(backendMsg)
      } else {
        clientActions.push(act)
      }
    }

    return {
      reply: plan.reply,
      actions: clientActions,
      executed,
      model
    }
  }

  stop() {
    this.active?.abort()
  }
}
