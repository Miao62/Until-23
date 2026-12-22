import { ProcessManager } from './processManager'
import { app, BrowserWindow, dialog, shell } from 'electron'
import { join, extname } from 'node:path'
import { tabs, tabEnabled, type Command, type Studio, type Mode, type Tab } from '../../src/shared/studio'
import { Preferences } from './preferences'
import { discover } from './cliDiscovery'
import { QuotaService } from './quotaService'
import { CodexAccountService } from './codexAccountService'
import { TokenUsageService } from './tokenUsageService'
import { RoundtableService } from './roundtableService'
import { MarketService } from './marketService'
import { MacroService } from './macroService'
import { FedMacroService } from './fedMacroService'
import { PortfolioService } from './portfolioService'
import { TelemetryService } from './telemetryService'
import { SearchService } from './searchService'
import { ClipboardService } from './clipboardService'
import { PaletteAgentService } from './paletteAgentService'
import { exportChat } from './pdfExporter'
import { shutdown } from './process'
import type { Data } from '../../src/shared/model'
import { MARKET_ASSETS, type AgentAction } from '../../src/shared/studio'

export class Workbench {
  navigation = 0
  tab: Tab = 'today'
  mode: Mode = 'studio'
  visible = true
  cli: Studio['cli'] = { agy: '', codex: '' }
  prefs = new Preferences(app.getPath('userData'))
  private config = () => this.prefs.config
  private paths = () => this.cli
  private toolsDir = join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'tools')
  quota: QuotaService
  codexAccounts: CodexAccountService
  usage: TokenUsageService
  room: RoundtableService
  market: MarketService
  macro: MacroService
  fed: FedMacroService
  portfolio: PortfolioService
  telemetry: TelemetryService
  processes: ProcessManager
  search: SearchService
  clip: ClipboardService
  agent: PaletteAgentService
  private lookup?: { key: string; result: Promise<Studio['cli']> }
  private delayedStart?: NodeJS.Timeout
  private started = false
  private fedStarted = false
  private systemView: 'overview' | 'processes' | 'off' = 'off'
  private closed = false

  constructor(
    private window: () => BrowserWindow,
    private navigate: (tab: Tab, expand?: boolean, focus?: boolean) => void,
    private changed: (key: keyof Studio) => void
  ) {
    const dataDir = app.getPath('userData')
    const emit = (key: keyof Studio) => () => changed(key)
    const ai = this.createAiServices(dataDir)
    this.codexAccounts = ai.accounts
    this.quota = ai.quota
    this.usage = ai.usage
    this.room = new RoundtableService(this.config, this.paths, emit('room'), join(dataDir, 'roundtable'))
    this.market = new MarketService(emit('market'), dataDir)
    this.macro = new MacroService(emit('macro'))
    this.fed = new FedMacroService(emit('fed'), dataDir)
    this.portfolio = new PortfolioService(dataDir, emit('portfolio'))
    this.telemetry = new TelemetryService(this.toolsDir, emit('telemetry'))
    this.search = new SearchService(this.toolsDir, this.config, emit('search'))
    this.clip = new ClipboardService(dataDir, emit('clip'))
    this.processes = new ProcessManager(this.toolsDir, async (row, port) => {
      const win = this.window()
      if (this.closed || win.isDestroyed() || !win.isVisible()) return false
      const result = await dialog.showMessageBox(win, {
        type: 'warning', title: 'Until 23 · 结束进程',
        message: '确定结束 ' + row.name + '（PID ' + row.pid + '）吗？',
        detail: (port ? '释放端口 ' + port + ' 将结束占用该端口的进程。\n' : '') +
          '未保存的内容可能会丢失，相关应用可能会关闭。\n\n' + row.image,
        buttons: ['取消', '结束进程'], defaultId: 0, cancelId: 0, noLink: true
      })
      return result.response === 1 && !this.closed && !win.isDestroyed()
    }, (cpu, memory) => this.telemetry.ingestTotals(cpu, memory))
    this.agent = new PaletteAgentService(dataDir, this.processes)
  }

  private createAiServices(dataDir: string) {
    const accounts = new CodexAccountService(dataDir, () => this.discovery(), () => {
      // Publish both views of the same reading in one IPC batch.
      this.changed('codexAccounts')
      this.changed('quota')
    }, this.config().aiEnabled)
    const quota = new QuotaService(this.config, () => this.discovery(), () => this.changed('quota'), accounts)
    const usage = new TokenUsageService(dataDir, () => this.changed('usage'), undefined, true)
    return { accounts, quota, usage }
  }

  get state(): Studio {
    return {
      navigation: this.navigation,
      mode: this.mode,
      tab: this.tab,
      cli: this.cli,
      config: this.config(),
      quota: this.quota.state,
      codexAccounts: this.codexAccounts.state,
      usage: this.usage.state,
      room: this.room.state,
      market: this.market.state,
      macro: this.macro.state,
      fed: this.fed.state,
      portfolio: this.portfolio.state,
      telemetry: this.telemetry.state,
      search: this.search.state,
      clip: this.clip.state
    }
  }

  async discovery(): Promise<Studio['cli']> {
    const config = this.config()
    if (!config.aiEnabled) return this.cli
    const key = JSON.stringify([config.agy, config.codex])
    if (this.lookup?.key === key) return this.lookup.result
    const result: Promise<Studio['cli']> = discover(config).then(found => {
      if (this.lookup?.result !== result) return this.lookup?.result ?? this.cli
      if (!this.closed) { this.cli = found; this.changed('cli') }
      return found
    }).finally(() => {
      if (this.lookup?.result === result) this.lookup = undefined
    })
    this.lookup = { key, result }
    return result
  }

  setSystemView(view: 'overview' | 'processes' | 'off') {
    if (this.closed || (view !== 'off' && this.tab !== 'system')) return
    this.systemView = view
    this.syncSystem()
  }

  private syncSystem() {
    const active = this.visible && this.mode === 'studio' && this.tab === 'system' && this.systemView !== 'off'
    this.telemetry.setActive(active, this.systemView === 'overview')
    if (!active || this.systemView !== 'processes') this.processes.stop()
  }

  syncActivity() {
    const inStudio = this.visible && this.mode === 'studio'
    this.market.setActive(inStudio && this.tab === 'market')
    this.macro.setActive(inStudio && this.tab === 'market')
    this.portfolio.setActive(inStudio && this.tab === 'market')
    this.syncSystem()
    if (inStudio && this.tab === 'search') this.search.ensureReady()
    if (inStudio && this.tab === 'market' && !this.fedStarted) {
      this.fedStarted = true
      this.fed.start()
    }
    if (!inStudio || !this.config().aiEnabled) return
    if (this.tab === 'room' && !this.cli.agy && !this.cli.codex) void this.discovery()
    if (this.tab === 'quota') {
      if (!this.usage.state.busy && Date.now() - this.usage.state.updatedAt > 60_000) void this.usage.refresh()
      if (!this.quota.state.busy && !this.codexAccounts.state.busy &&
          (!this.quota.state.next || Date.now() - this.codexAccounts.state.updatedAt > 90_000)) void this.quota.refresh()
    }
  }

  setVisible(visible: boolean) {
    this.visible = visible
    this.syncActivity()
  }

  start() {
    if (this.started || this.closed) return
    this.started = true
    this.clip.setRecording(this.config().clipboardHistory)
    this.delayedStart = setTimeout(() => {
      if (this.closed) return
      if (!this.market.state.updatedAt) void this.market.refresh(false)
      if (this.config().aiEnabled && !this.quota.state.next) void this.quota.refresh()
      if (this.portfolio.state.holdings.length) void this.portfolio.refresh()
    }, 900)
  }

  async command(c: Command) {
    if (!this.config().aiEnabled && ['refresh', 'usageRefresh', 'usagePulse', 'codexAccountsRefresh', 'codexAccountsImport', 'codexAccountAdd', 'codexAccountSwitch', 'codexAccountRemove', 'codexAutoRestart', 'send', 'resume', 'export', 'new', 'pause'].includes(c.type)) throw Error('请先在设置中连接 AI')
    switch (c.type) {
      case 'tab':
        if (!Object.hasOwn(tabs, c.tab) || !tabEnabled(c.tab, this.config().aiEnabled)) throw Error('未知页面')
        this.navigate(c.tab, c.expand === true, c.focus === true)
        this.syncActivity()
        break
      case 'config': {
        const old = this.config()
        this.prefs.patch(c.patch)
        this.changed('config')
        const next = this.config()
        if (old.clipboardHistory !== next.clipboardHistory) this.clip.setRecording(next.clipboardHistory)
        if (old.aiEnabled !== next.aiEnabled) {
          this.lookup = undefined
          this.cli = { agy: '', codex: '' }
          this.quota.stop()
          this.codexAccounts.stop()
          this.usage.stop()
          const ai = this.createAiServices(app.getPath('userData'))
          this.codexAccounts = ai.accounts
          this.quota = ai.quota
          this.usage = ai.usage
          for (const key of ['cli', 'codexAccounts', 'quota', 'usage'] as const) this.changed(key)
          if (!next.aiEnabled) {
            this.room.pause()
            this.agent.stop()
            if (!tabEnabled(this.tab, false)) this.navigate('today')
          }
        }
        if (next.aiEnabled && (!old.aiEnabled || 'agy' in c.patch || 'codex' in c.patch)) {
          if (this.quota.state.busy) void this.discovery()
          else void this.quota.refresh()
          if (!old.aiEnabled) void this.usage.refresh()
        } else if (next.aiEnabled && old.interval !== next.interval) this.quota.schedule()
        if ('everything' in c.patch || 'everythingEnabled' in c.patch) this.search.ensureReady()
        break
      }
      case 'refresh':
        await this.quota.refresh()
        break
      case 'codexAccountsRefresh': await this.codexAccounts.refresh(false); break
      case 'codexAccountsImport': await this.codexAccounts.refresh(true); break
      case 'codexAccountAdd': await this.codexAccounts.addAccount(); break
      case 'codexAccountSwitch': await this.codexAccounts.switchAccount(c.id); break
      case 'codexAccountRemove': this.codexAccounts.removeAccount(c.id); break
      case 'codexAutoRestart': this.codexAccounts.setAutoRestart(c.enabled); break
      case 'usagePulse':
        if (this.config().aiEnabled && this.visible && this.tab === 'quota' && this.mode === 'studio') await this.usage.pulse()
        break
      case 'usageRefresh': await this.usage.refresh(); break
      case 'marketRefresh': await this.market.refresh(); break
      case 'marketMinutes':
        if (!c.enabled || this.tab === 'market') this.market.watchMinutes(c.assetId, c.enabled)
        break
      case 'readCpuTemperature': this.telemetry.requestTemperature(); break
      case 'macroRefresh': await this.macro.refresh(); break
      case 'fedRefresh': await this.fed.refresh(); break
      case 'portfolioRefresh': await this.portfolio.refresh(); break
      case 'portfolioUpsert':
        this.portfolio.upsert({ id: c.id, symbol: c.symbol, name: c.name, shares: c.shares, cost: c.cost, note: c.note })
        break
      case 'portfolioRemove': this.portfolio.remove(c.id); break
      case 'portfolioClear': this.portfolio.clear(); break
      case 'portfolioPrefs': this.portfolio.patchPrefs({ baseCurrency: c.baseCurrency, hideMoney: c.hideMoney, cashUsd: c.cashUsd, fundName: c.fundName }); break
      case 'portfolioImportText': this.portfolio.importFromText(c.text, c.replace !== false); break
      case 'portfolioImportCsv': await this.portfolio.importCsvDialog(this.window()); break
      case 'marketAlertAdd': this.market.addAlert(c.assetId, c.direction, c.target); break
      case 'marketAlertRemove': this.market.removeAlert(c.id); break
      case 'clipCopy': await this.clip.copyItem(c.id); break
      case 'clipPin': this.clip.togglePin(c.id); break
      case 'clipRemove': this.clip.removeItem(c.id); break
      case 'clipClear': this.clip.clearUnpinned(); break
      case 'clipNote': this.clip.setNote(c.text); break
      case 'searchStartEverything': this.search.startEverything(); break
      case 'searchQuery':
        this.search.query(c.query, {
          filter: c.filter,
          sort: c.sort,
          matchCase: c.matchCase,
          regex: c.regex,
          matchPath: c.matchPath
        })
        break
      case 'searchOpen': {
        if (!c.path || typeof c.path !== 'string') throw Error('无效路径')
        if (c.reveal) {
          shell.showItemInFolder(c.path)
        } else {
          const err = await shell.openPath(c.path)
          if (err) throw Error(err)
        }
        break
      }
      case 'send': this.room.send(c.text); break
      case 'pause': this.room.pause(); break
      case 'resume': this.room.start(); break
      case 'new': this.room.clear(); break
      case 'export': {
        const state = this.room.state
        if (!['pdf', 'md', 'txt'].includes(c.format) || !state.messages.length || state.exporting) throw Error('当前无法导出')
        const messages = [...state.messages]; state.exporting = true; this.changed('room')
        try {
          const topic = await this.room.topic(messages)
          if (this.closed) return
          const path = await exportChat(this.window(), messages, topic, c.format)
          if (path) state.file = path
        } finally { state.exporting = false; this.changed('room') }
        break
      }
      case 'open': {
        const path = this.room.state.file
        if (c.target === 'folder' && path) { shell.showItemInFolder(path); break }
        const local = c.target === 'export' && ['.md', '.pdf', '.txt'].includes(extname(path).toLowerCase()) ? path : ''
        if (!local) throw Error('没有可打开的文件')
        const error = await shell.openPath(local); if (error) throw Error(error)
        break
      }
      default: throw Error('未知工作台操作')
    }
  }

  async runAgent(prompt: string, data: Data) {
    if (!this.config().aiEnabled) throw Error('请先在设置中连接 AI')
    if (!this.cli.agy) await this.discovery()
    return this.agent.run(prompt, {
      studio: this.state,
      data,
      config: this.config(),
      agyPath: this.cli.agy,
      executeBackend: async (act: AgentAction) => {
        switch (act.type) {
          case 'marketRefresh':
            void this.market.refresh()
            return '已触发全球市场刷新'
          case 'marketAlert': {
            this.market.addAlert(act.assetId, act.direction, act.target)
            const name = MARKET_ASSETS.find(a => a.id === act.assetId)?.name ?? act.assetId
            return `已设预警：${name} ${act.direction === 'above' ? '≥' : '≤'} ${act.target}`
          }
          case 'quotaRefresh':
            void this.quota.refresh()
            return '已刷新 AI 模型余量'
          case 'clipNote': {
            const next = act.append && this.clip.state.note.trim()
              ? this.clip.state.note.trimEnd() + '\n' + act.text
              : act.text
            this.clip.setNote(next)
            return '已记入灵感暂存箱'
          }
          case 'askRoom':
            this.room.send(act.text)
            this.navigate('room', true, false)
            return '已发送至三模型圆桌'
          case 'addHolding':
            this.portfolio.upsert({ symbol: act.symbol, shares: act.shares, cost: act.cost, name: act.name })
            this.navigate('market', true, false)
            return `已记录持仓 ${act.symbol.toUpperCase()} × ${act.shares}`
          case 'toggleHideMoney': {
            const nextHide = act.hide ?? !this.portfolio.state.hideMoney
            this.portfolio.patchPrefs({ hideMoney: nextHide })
            return nextHide ? '已隐藏持仓金额' : '已显示持仓金额'
          }
          default:
            return null
        }
      }
    })
  }

  close() {
    this.closed = true
    clearTimeout(this.delayedStart)
    this.quota.stop()
    this.codexAccounts.stop()
    this.usage.stop()
    this.room.stop()
    this.market.stop()
    this.macro.stop()
    this.fed.stop()
    this.portfolio.stop()
    this.telemetry.stop()
    this.processes.stop()
    this.search.stop()
    this.clip.stop()
    this.agent.stop()
    shutdown()
  }
}
