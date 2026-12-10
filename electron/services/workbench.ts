import { app, BrowserWindow, shell } from 'electron'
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
  search: SearchService
  clip: ClipboardService
  agent: PaletteAgentService
  private version = 0
  private closed = false

  private makeCodexAccounts(dataDir: string, autoSync: boolean) {
    return new CodexAccountService(
      dataDir,
      () => this.discovery(),
      this.changed,
      () => {
        const active = this.codexAccounts.state.accounts.find(a => a.id === this.codexAccounts.state.activeId)
        if (active && (active.five || active.week)) {
          this.quota.state.rows[2] = {
            ...(active.five ? { five: active.five } : {}),
            ...(active.week ? { week: active.week } : {}),
            ...(active.plan ? { plan: active.plan } : {}),
            at: active.at ?? Date.now()
          }
          this.changed()
        }
        if (this.config().aiEnabled) void this.quota.refresh()
      },
      autoSync
    )
  }

  constructor(
    private window: () => BrowserWindow,
    private navigate: (tab: Tab, expand?: boolean, focus?: boolean) => void,
    private changed: () => void
  ) {
    const dataDir = app.getPath('userData')
    this.quota = new QuotaService(this.config, () => this.discovery(), changed)
    this.codexAccounts = this.makeCodexAccounts(dataDir, this.config().aiEnabled)
    this.usage = new TokenUsageService(dataDir, changed)
    this.room = new RoundtableService(this.config, this.paths, changed, join(dataDir, 'roundtable'))
    this.market = new MarketService(changed, dataDir)
    this.macro = new MacroService(changed)
    this.fed = new FedMacroService(changed, dataDir)
    this.portfolio = new PortfolioService(dataDir, changed)
    this.telemetry = new TelemetryService(this.toolsDir, changed)
    this.search = new SearchService(this.toolsDir, this.config, changed)
    this.clip = new ClipboardService(dataDir, changed)
    this.agent = new PaletteAgentService(dataDir)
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

  async discovery() {
    if (!this.config().aiEnabled) return this.cli
    const id = ++this.version
    const found = await discover(this.config())
    if (id === this.version && !this.closed) { this.cli = found; this.changed() }
    return this.cli
  }

  syncActivity() {
    const inStudio = this.visible && this.mode === 'studio'
    this.market.setActive(inStudio && this.tab === 'market')
    this.macro.setActive(inStudio && this.tab === 'market')
    this.portfolio.setActive(inStudio && this.tab === 'market')
    this.telemetry.setActive(inStudio && this.tab === 'system')
    if (inStudio && this.tab === 'search') this.search.ensureReady()
    if (inStudio && this.tab === 'quota' && this.config().aiEnabled) {
      if (!this.usage.state.busy && Date.now() - this.usage.state.updatedAt > 60_000) void this.usage.refresh()
      if (!this.codexAccounts.state.busy && Date.now() - this.codexAccounts.state.updatedAt > 90_000) void this.codexAccounts.refresh(false)
    }
  }

  setVisible(visible: boolean) {
    this.visible = visible
    this.syncActivity()
  }

  start() {
    if (this.config().aiEnabled) {
      void this.quota.refresh()
      void this.codexAccounts.refresh(false)
      void this.usage.refresh()
    }
    void this.market.refresh()
    void this.macro.refresh()
    this.fed.start()
    void this.portfolio.refresh()
    this.telemetry.warmup()
    this.clip.setRecording(this.config().clipboardHistory)
  }

  async command(c: Command) {
    if (!this.config().aiEnabled && ['refresh', 'usageRefresh', 'codexAccountsRefresh', 'codexAccountsImport', 'codexAccountAdd', 'codexAccountSwitch', 'codexAccountRemove', 'codexAutoRestart', 'send', 'resume', 'export', 'new', 'pause'].includes(c.type)) throw Error('请先在设置中连接 AI')
    switch (c.type) {
      case 'tab':
        if (!Object.hasOwn(tabs, c.tab) || !tabEnabled(c.tab, this.config().aiEnabled)) throw Error('未知页面')
        this.navigate(c.tab, c.expand === true, c.focus === true)
        this.syncActivity()
        break
      case 'config': {
        const old = this.config()
        this.prefs.patch(c.patch)
        this.changed()
        const next = this.config()
        if (old.clipboardHistory !== next.clipboardHistory) this.clip.setRecording(next.clipboardHistory)
        if (old.aiEnabled && !next.aiEnabled) {
          const dataDir = app.getPath('userData')
          this.version++
          this.cli = { agy: '', codex: '' }
          this.quota.stop()
          this.codexAccounts.stop()
          this.usage.stop()
          this.quota = new QuotaService(this.config, () => this.discovery(), this.changed)
          this.codexAccounts = this.makeCodexAccounts(dataDir, false)
          this.usage = new TokenUsageService(dataDir, this.changed)
          this.room.pause()
          this.agent.stop()
          if (!tabEnabled(this.tab, false)) this.navigate('today')
        } else if (next.aiEnabled && (!old.aiEnabled || 'agy' in c.patch || 'codex' in c.patch)) {
          void this.quota.refresh()
          void this.codexAccounts.refresh(true)
          void this.usage.refresh()
        } else if (next.aiEnabled && old.interval !== next.interval) this.quota.schedule()
        if ('everything' in c.patch || 'everythingEnabled' in c.patch) this.search.ensureReady()
        this.changed()
        break
      }
      case 'refresh':
        void this.codexAccounts.refresh(false)
        await this.quota.refresh()
        break
      case 'codexAccountsRefresh': await this.codexAccounts.refresh(false); break
      case 'codexAccountsImport': await this.codexAccounts.refresh(true); break
      case 'codexAccountAdd': await this.codexAccounts.addAccount(); break
      case 'codexAccountSwitch': await this.codexAccounts.switchAccount(c.id); break
      case 'codexAccountRemove': this.codexAccounts.removeAccount(c.id); break
      case 'codexAutoRestart': this.codexAccounts.setAutoRestart(c.enabled); break
      case 'usageRefresh': await this.usage.refresh(); break
      case 'marketRefresh': await this.market.refresh(); break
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
        const messages = [...state.messages]; state.exporting = true; this.changed()
        try {
          const topic = await this.room.topic(messages)
          if (this.closed) return
          const path = await exportChat(this.window(), messages, topic, c.format)
          if (path) state.file = path
        } finally { state.exporting = false; this.changed() }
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
    this.quota.stop()
    this.codexAccounts.stop()
    this.usage.stop()
    this.room.stop()
    this.market.stop()
    this.macro.stop()
    this.fed.stop()
    this.portfolio.stop()
    this.telemetry.stop()
    this.search.stop()
    this.clip.stop()
    this.agent.stop()
    shutdown()
  }
}
