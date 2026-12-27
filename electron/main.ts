import { centeredTop, fitDips, restoreRect, sameArea } from './windowBounds'
import { checkDirectory, offlineCheck } from './offlineCheck'
import { dueFocus, idleFocus, updateFocus, type FocusCommand } from '../src/shared/focus'
import { ProjectService } from './services/projectService'
import type { ProjectCommand, Span } from '../src/shared/projects'
import { attachDrive } from './services/driveIpc'
import { Transfer } from './services/transfer'
import { pipeClient } from './services/pipeClient'
import type { TransferAction } from '../src/shared/transfer'
import { mkdir } from 'node:fs/promises'
import phonePage from './phone.html?raw'
import { Workbench } from './services/workbench'
import { PaperStream } from './services/paperStream'
import { PaperService } from './services/paperService'
import type { PaperAccount } from '../src/shared/paperAccount'
import { WeatherService } from './services/weatherService'
import { previewLocalFile } from './services/filePreview'
import type { TaskId } from '../src/shared/processes'
import type { PortInfo } from '../src/shared/studio'
import { tabs, tabEnabled, summary, type Mode, type Tab, type Command } from '../src/shared/studio'
import { app, BrowserWindow, dialog, shell, globalShortcut, ipcMain, Menu, nativeImage, net, Notification, powerMonitor, screen, session, Tray } from 'electron'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { Action, Snapshot } from '../src/shared/model'
import { applyAction } from '../src/shared/state'
import { dayKey, pendingReminder, timing } from '../src/shared/time'
import { LocalStore } from './storage'
import { loginEnabled, setLogin } from './login'
import { UpdateEncoder, type Change } from '../src/shared/updates'

const checkDir = checkDirectory()
const WINDOWS_APP_ID = checkDir ? 'studio.until23.community.check' : app.isPackaged ? 'studio.until23.community' : 'studio.until23.community.dev'
if (process.platform === 'win32') app.setAppUserModelId(WINDOWS_APP_ID)

const FULL = { width: 440, height: 600 }, MINI = { width: 226, height: 56 }, STUDIO = { width: 1203, height: 733 }
let win: BrowserWindow, tray: Tray, store: LocalStore
let projects: ProjectService
let focusTimer = idleFocus()
let focusRetry = 0
let transfer: Transfer
const weather = new WeatherService(async (url, signal) => {
  const response = await net.fetch(url, { signal, credentials: 'omit', cache: 'no-store', redirect: 'error' })
  if (!response.ok) throw Error('天气服务暂不可用')
  return response.json()
})
let stopDrive: (() => void) | undefined
let mini = false
let bench: Workbench, prior: Mode = 'studio', quitting = false
let saveTimer: NodeJS.Timeout | undefined, publishTimer: NodeJS.Timeout | undefined
let morphing = false
// Transparent, frameless windows can receive enter-full-screen on Windows
// while Chromium continues to return false from isFullScreen(). Use native
// lifecycle events, including during focus loss, to track the actual mode.
let nativeFullscreen = false
let fullTransition = false
let nativeMaximized = false
let beforeFullscreen: { bounds: Electron.Rectangle; maximized: boolean } | undefined
const isMaximized = () => nativeMaximized || win.isMaximized()
const isFullscreen = () => nativeFullscreen || win.isFullScreen()
function setFullscreen(value: boolean) {
  fullTransition = true
  try {
    if (value) beforeFullscreen = { bounds: win.getBounds(), maximized: isMaximized() }
    win.setFullScreen(value)
    if (!value && process.platform === 'win32' && beforeFullscreen && !isFullscreen()) {
      const { bounds, maximized } = beforeFullscreen
      beforeFullscreen = undefined
      if (maximized) {
        if (!sameArea(win.getBounds(), screen.getDisplayMatching(bounds).workArea)) win.maximize()
        nativeMaximized = true
      } else if (!sameArea(win.getBounds(), bounds, 0)) {
        place(onScreen(bounds), bench.mode)
      }
      broadcast(true)
    }
  } finally { fullTransition = false }
}
let lastTooltip = ''
let saveWarning = ''
let wakeRetry = 0
function reportStorageIssue(message: string) {
  if (message === saveWarning) return
  saveWarning = message
  broadcast()
}
function persistBounds() {
  try { bench.prefs.write() }
  catch { reportStorageIssue('窗口位置保存失败，原设置已保留。') }
}
let dragOrigin: { cursor: Electron.Point; bounds: Electron.Rectangle } | undefined
const resources = (name: string) => join(app.isPackaged ? join(process.resourcesPath, 'icons') : join(app.getAppPath(), 'build'), name)
let revision = 0
const dirty = new Set<Change>()
const encoder = new UpdateEncoder()
const snapshot = (): Snapshot => ({
  storageWarning: saveWarning || store.warning || bench.prefs.warning || undefined,
  revision, version: app.getVersion(), focusTimer,
  studio: bench.state,
  data: store.data,
  mini,
  platform: process.platform,
  maximized: !!win && !win.isDestroyed() && isMaximized(),
  fullscreen: !!win && !win.isDestroyed() && isFullscreen()
})

function publish() {
  publishTimer = undefined
  if (quitting || !win || win.isDestroyed() || !dirty.size) return
  if (win.isMinimized() || !win.isVisible()) return
  revision++
  const update = encoder.encode(snapshot(), dirty)
  dirty.clear()
  win.webContents.send('until:update', update)
}

function broadcast(immediate = false, key: Change = 'window') {
  if (quitting || !win || win.isDestroyed()) return
  dirty.add(key)
  if (immediate) {
    clearTimeout(publishTimer)
    publish()
    return
  }
  if (!publishTimer) publishTimer = setTimeout(publish, 24)
}

function wake(now = Date.now()) {
  const key = dayKey(now)
  if (store.data.days[key] || (now < wakeRetry && wakeRetry - now <= 15_000)) return
  try {
    store.save({ ...store.data, days: { ...store.data.days, [key]: { wake: now, goals: [] } } })
    wakeRetry = 0
    broadcast(false, 'data')
  } catch {
    wakeRetry = now + 15_000
    reportStorageIssue(store.warning || '今日记录暂时无法写入，稍后将重试。')
  }
}

function onScreen(bounds: Electron.Rectangle) {
  const a = screen.getDisplayMatching(bounds).workArea
  return {
    ...bounds,
    x: Math.max(a.x, Math.min(a.x + a.width - bounds.width, bounds.x)),
    y: Math.max(a.y, Math.min(a.y + a.height - bounds.height, bounds.y))
  }
}

function remember() {
  if (!bench || !win || win.isDestroyed() || morphing || fullTransition || win.isMinimized() || win.isMaximized() || isFullscreen()) return
  const bounds = win.getBounds()
  if (process.platform === 'win32' && !mini) {
    // move/resize can arrive before maximize/enter-full-screen.
    const display = screen.getDisplayMatching(bounds)
    if (sameArea(bounds, display.workArea) || sameArea(bounds, display.bounds)) return
    if (nativeMaximized) {
      // Dragging a frameless window away can omit the unmaximize event.
      nativeMaximized = false
      broadcast()
    }
  }
  bench.prefs.bounds[bench.mode] = bounds
  clearTimeout(saveTimer)
  saveTimer = setTimeout(persistBounds, 350)
}

function place(bounds: Electron.Rectangle, mode: Mode) {
  const fractional = process.platform === 'win32' && mode !== 'mini' &&
    !Number.isInteger(screen.getDisplayMatching(bounds).scaleFactor)
  const min = mode === 'studio' ? { width: 780, height: 520 } : { width: 360, height: 480 }
  const target = fractional
    ? fitDips(bounds, min, rect => screen.screenToDipRect(win, screen.dipToScreenRect(win, rect)))
    : bounds
  win.setBounds(target, false)
}

function toggleMaximize() {
  const wasMorphing = morphing
  if (!isMaximized()) remember()
  morphing = true
  try {
    if (!isMaximized()) { win.maximize(); return }
    // Fractional DPI can make unmaximize() a no-op. F11 can also replace
    // Electron's normal bounds with the work area even at integer scales.
    // Only intervene on Windows when the window still covers the work area.
    const area = screen.getDisplayMatching(win.getBounds()).workArea
    win.unmaximize()
    if (process.platform === 'win32' && sameArea(win.getBounds(), area)) {
      const dest = restoreRect(bench.prefs.bounds[bench.mode], area, bench.mode === 'studio' ? STUDIO : FULL)
      nativeMaximized = false
      place(onScreen(dest), bench.mode)
      broadcast(true)
    }
  } finally {
    morphing = wasMorphing
    if (!morphing) remember()
  }
}

function anchoredBounds(fromMode: Mode, toMode: Mode, before: Electron.Rectangle): Electron.Rectangle {
  const saved = bench.prefs.bounds[toMode]
  const area = screen.getDisplayMatching(before).workArea
  const width = toMode === 'focus'
    ? Math.max(360, Math.min(area.width, saved?.width ?? FULL.width))
    : toMode === 'mini'
      ? MINI.width
      : Math.max(780, Math.min(area.width, saved?.width ?? STUDIO.width))
  const height = toMode === 'focus'
    ? Math.max(480, Math.min(area.height, saved?.height ?? FULL.height))
    : toMode === 'mini'
      ? MINI.height
      : Math.max(520, Math.min(area.height, saved?.height ?? STUDIO.height))

  // Mini capsule remembers its dedicated corner if the user dragged it somewhere;
  // otherwise dock cleanly to the top-center of the current window.
  if (toMode === 'mini') {
    if (saved) return onScreen({ x: saved.x, y: saved.y, width, height })
    return onScreen({
      x: before.x + Math.round((before.width - width) / 2),
      y: before.y,
      width,
      height
    })
  }

  // Returning from Mini expands smoothly around the capsule's current center (or last Focus/Studio bounds if nearby).
  if (fromMode === 'mini') {
    const base = saved ?? {
      x: before.x + Math.round((before.width - width) / 2),
      y: before.y,
      width,
      height
    }
    return onScreen({ x: base.x, y: base.y, width, height })
  }

  // Focus <-> Studio: keep the left clock edge anchored so Studio unfolds cleanly
  // to the right like a precision drawer, and folds cleanly back into the clock card.
  return onScreen({
    x: before.x,
    y: centeredTop(before.y, before.height, height),
    width,
    height
  })
}

function changeMode(mode: Mode) {
  if (mode === bench.mode) {
    bench.syncActivity()
    broadcast(true)
    return
  }
  clearTimeout(saveTimer)
  const fromMode = bench.mode
  const expanded = isMaximized() || isFullscreen()
  const before = win.getBounds()
  if (!expanded) remember()

  if (mode === 'mini') prior = fromMode
  mini = mode === 'mini'
  bench.mode = mode

  // Keep user's maximized or fullscreen window intact when switching between Focus and Studio
  if (expanded && mode !== 'mini') {
    win.setMinimumSize(mode === 'studio' ? 780 : 360, mode === 'studio' ? 520 : 480)
    win.setResizable(true)
    win.setMaximizable(true)
    win.setFullScreenable(true)
    bench.syncActivity()
    broadcast(true)
    return
  }

  const dest = anchoredBounds(fromMode, mode, before)
  morphing = true
  try {
    if (mode === 'mini') {
      if (isFullscreen()) setFullscreen(false)
      if (isMaximized()) {
        win.unmaximize()
        nativeMaximized = false
      }
    }
    win.setResizable(true)
    win.setMaximizable(true)
    win.setFullScreenable(true)
    win.setMinimumSize(1, 1)
    win.setMaximumSize(0, 0)
    win.setAlwaysOnTop(mini || store.data.settings.pinned)
    place(dest, mode)
    if (mode === 'studio') {
      win.setMinimumSize(780, 520)
    } else if (mode === 'focus') {
      win.setMinimumSize(360, 480)
    } else if (mode === 'mini') {
      win.setMinimumSize(MINI.width, MINI.height)
      win.setMaximumSize(MINI.width, MINI.height)
      win.setMaximizable(false)
      win.setFullScreenable(false)
      win.setResizable(false)
    }
  } finally {
    morphing = false
  }
  bench.syncActivity()
  broadcast(true)
  remember()
}

function setMini(value: boolean) { changeMode(value ? 'mini' : mini ? prior : bench.mode) }

function navigate(tab: Tab, expand = false, forceFocus = false) {
  if (!tabEnabled(tab, bench.prefs.config.aiEnabled)) return
  bench.select(tab)
  const nextMode: Mode = forceFocus
    ? 'focus'
    : expand
      ? 'studio'
      : tab !== 'today'
        ? 'studio'
        : bench.mode === 'studio' && bench.prefs.config.stayStudio
          ? 'studio'
          : 'focus'
  changeMode(nextMode)
  reveal()
}

function reveal(full = false) {
  if (!win || win.isDestroyed()) return
  if (full) setMini(false)
  wake()
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function finishDueFocus(now: number) {
  const session = dueFocus(focusTimer, now)
  if (!session || (now < focusRetry && focusRetry - now < 10000)) return
  const journal = store.data
  let text = '心流专注 ' + session.minutes + ' 分钟完成，已记入' + (dayKey(now) === session.key ? '今日时间带' : session.key)
  try {
    const next = applyAction(journal, session, now, randomUUID)
    if (journal !== next) store.save(next)
  } catch {
    focusRetry = now + 5000
    focusTimer = { ...focusTimer, completion: { at: now, text: '专注记录保存失败，正在重试' } }
    broadcast(true, 'focusTimer')
    return
  }
  try { projects.recorded(session, journal) }
  catch { text = '专注已保存，项目关联写入失败，请手动归类' }
  focusRetry = 0
  focusTimer = { ...idleFocus(focusTimer.totalSec, focusTimer.label), completion: { at: now, text } }
  dirty.add('data')
  broadcast(true, 'focusTimer')
}

let delivered = ''
function tick() {
  if (!win || win.isDestroyed()) return
  const now = Date.now()
  const key = dayKey(now)
  finishDueFocus(now)
  if (win.isVisible()) wake(now)
  const { settings, days, reminders } = store.data
  const t = timing(now, settings, days[key])
  const tip = 'Until 23 · ' + (t.over ? '超时 ' : '剩 ') + t.display + (bench.prefs.config.aiEnabled ? ' · ' + summary(bench.quota.state.rows, now).label : '')
  if (tip !== lastTooltip) {
    lastTooltip = tip
    tray.setToolTip(tip)
  }
  if (!Notification.isSupported()) return
  const due = pendingReminder(now, store.data)
  if (!due || delivered === due.id) return
  const body = due.minutes === 0 ? '夜深了，今天就到这里吧。' : due.minutes === 30
    ? '还剩半小时，可以慢慢收尾了。' : '还剩两小时，留一点时间给自己。'
  const note = new Notification({ title: 'Until 23 · 今日余额', body, silent: true, icon: resources('icon.png') })
  note.on('click', () => reveal(true))
  try {
    note.show()
    delivered = due.id
    store.save({ ...store.data, reminders: { ...reminders, [due.key]: [...(reminders[due.key] ?? []), due.id] } })
    broadcast(false, 'data')
  } catch { reportStorageIssue('提醒或提醒记录暂不可用，已保留原日记。') }
}

function attachIpc(updateTray: () => void) {
  const trusted = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) =>
    event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame
  const check = (e: Electron.IpcMainInvokeEvent) => { if (!trusted(e)) throw Error('无效的窗口。') }
  projects = new ProjectService(app.getPath('userData'), () => store.data, async () => {
    const selected = await dialog.showOpenDialog(win, {
      title: '关联本地项目文件夹', properties: ['openDirectory'], buttonLabel: '关联项目'
    })
    return selected.canceled ? undefined : selected.filePaths[0]
  }, undefined, () => bench.prefs.config.aiEnabled && !checkDir)
  ipcMain.handle('until:focus', (e, command: FocusCommand) => {
    check(e)
    const now = Date.now()
    const due = dueFocus(focusTimer, now)
    if (due) {
      finishDueFocus(now)
      if (dueFocus(focusTimer, now)) throw Error('请稍候，正在保存上一段专注')
      if (command.type === 'toggle' || command.type === 'pause') return
    }
    const next = updateFocus(focusTimer, command, now, projects.list().active)
    if (next === focusTimer) return
    focusTimer = next
    broadcast(true, 'focusTimer')
  })
  ipcMain.handle('until:project', (e, command: ProjectCommand) => {
    check(e)
    return projects.command(command)
  })
  ipcMain.handle('until:trajectory', (e, day: string, span: Span, force?: boolean) => {
    check(e)
    return projects.report(day, span, force === true)
  })
  app.once('before-quit', () => projects.stop())
  const paper = new PaperService(app.getPath('userData'), async (url, cancel, referer) => {
    const headers: Record<string, string> = { 'User-Agent': 'Mozilla/5.0' }
    if (referer) headers.Referer = referer
    const signal = AbortSignal.any([cancel, AbortSignal.timeout(referer ? 2600 : 5800)])
    const r = await net.fetch(url, { headers, signal, redirect: 'error', cache: 'no-store', credentials: 'omit' })
    if (!r.ok) throw Error('行情源暂不可用')
    return referer ? new TextDecoder('gbk').decode(await r.arrayBuffer()) : r.text()
  }, new PaperStream())
  const checkPaper = (e: Electron.IpcMainInvokeEvent) => {
    check(e)
    if (bench.tab !== 'market' || bench.mode !== 'studio' || mini || quitting) throw Error('请在市场页操作')
  }
  ipcMain.handle('until:paper-read', e => { checkPaper(e); return paper.read() })
  ipcMain.handle('until:paper-save', (e, book: PaperAccount) => { checkPaper(e); return paper.save(book) })
  const checkFeed = (e: Electron.IpcMainInvokeEvent) => {
    checkPaper(e)
    if (!bench.canReadPaperFeed) throw Error('模拟盘已暂停')
  }
  ipcMain.handle('until:paper-tick', e => { checkFeed(e); return paper.tick() })
  ipcMain.handle('until:paper-history', e => { checkFeed(e); return paper.history() })
  ipcMain.on('until:paper-stop', e => { if (trusted(e)) paper.stop() })
  win.on('hide', () => paper.stop())
  win.on('minimize', () => paper.stop())
  win.webContents.on('render-process-gone', () => paper.stop())
  const stopPaper = () => paper.stop()
  powerMonitor.on('suspend', stopPaper)
  app.once('before-quit', () => { powerMonitor.off('suspend', stopPaper); paper.stop() })
  stopDrive = attachDrive(win, e => {
    check(e)
    if (bench.tab !== 'drive' || mini || quitting) throw Error('请在云盘页操作')
  })
  transfer = new Transfer(join(app.getPath('downloads'), 'Until 23 Community 收件箱'), phonePage, () => {
    if (!win.isDestroyed() && !win.webContents.isDestroyed())
      win.webContents.send('until:sharing', !!transfer.state().address)
  })
  transfer.pipeFetch = pipeClient(url => session.defaultSession.resolveProxy(url), (url, options) => net.fetch(url, options))
  transfer.offer = (id, sdp) => win.webContents.send('until:offer',id,sdp)
  ipcMain.on('until:answer',(e,id,sdp)=>{ if (trusted(e)) transfer.answer(id,sdp) })
  ipcMain.on('until:peer-state',(e,id,open)=>{ if (trusted(e)) transfer.peerState(id,open) })
  ipcMain.handle('until:peer-request',(e,id,h,body)=>{
    check(e)
    return transfer.direct(id,h,body)
  })
  ipcMain.handle('until:transfer', async (e, action: TransferAction, value?: string) => {
    check(e)
    try {
      if (action === 'start') await transfer.start(value)
      if (action === 'stop') transfer.stop()
      if (action === 'renew') await transfer.renew()
      if (action === 'remove' && value) transfer.remove(value)
      if (action === 'pick') {
        const result = await dialog.showOpenDialog(win, { title: '发给手机', properties: ['openFile','multiSelections'] })
        if (!result.canceled) return transfer.state(await transfer.add(result.filePaths))
      }
      if (action === 'folder') {
        await mkdir(transfer.folder, { recursive: true })
        if (await shell.openPath(transfer.folder)) throw Error('无法打开收件箱')
      }
      return transfer.state()
    } catch (err) { return transfer.state(err instanceof Error ? err.message : '操作失败') }
  })
  ipcMain.handle('until:drop', async (e, paths: unknown) => {
    check(e)
    if (!Array.isArray(paths) || paths.some(p => typeof p !== 'string')) throw Error('无效文件')
    try { return transfer.state(await transfer.add(paths)) }
    catch { return transfer.state('请重新开启互传后再试') }
  })
  ipcMain.handle('until:studio', async (e, c: Command) => {
    check(e)
    await bench.command(c)
    if (c.type === 'config' && c.patch.weatherEnabled === false) weather.stop()
    if (c.type === 'config' && 'aiEnabled' in c.patch) {
      projects.resetUsage()
      updateTray()
    }
  })
  ipcMain.handle('until:weather', (e, force: boolean) => {
    check(e)
    if (bench.tab !== 'sky' || mini || quitting || bench.prefs.config.weatherEnabled !== true) throw Error('请在天象页开启天气')
    return weather.read(bench.prefs.config.astroLocation, force === true)
  })
  ipcMain.handle('until:weather-source', e => {
    check(e)
    return shell.openExternal('https://open-meteo.com/en/docs/air-quality-api')
  })
  ipcMain.handle('until:read', e => { check(e); encoder.reset(); return snapshot() })
  ipcMain.handle('until:act', (e, action: Action) => {
    check(e)
    const journal = store.data
    const previous = journal.settings
    const next = applyAction(store.data, action, Date.now(), randomUUID)
    if (next === journal) return
    const loginChanged = previous.autoStart !== next.settings.autoStart
    if (loginChanged) {
      setLogin(next.settings.autoStart)
      next.settings.autoStart = loginEnabled()
      if (next.settings.autoStart === previous.autoStart) throw Error('系统未更改此登录项，请检查系统登录项设置。')
    }
    try { store.save(next) } catch (err) { if (loginChanged) setLogin(previous.autoStart); throw err }
    if (next.settings.pinned !== previous.pinned) win.setAlwaysOnTop(mini || next.settings.pinned)
    if (process.platform !== 'linux' && next.settings.opacity !== previous.opacity) win.setOpacity(next.settings.opacity)
    broadcast(true, 'data')
    tick()
    try { projects.recorded(action, journal) }
    catch { throw Error('记录已保存，项目关联写入失败。请在项目轨迹中手动归类。') }
  })
  ipcMain.handle('until:mini', (e, value: boolean) => { check(e); setMini(value === true) })
  ipcMain.handle('until:minimize', e => { check(e); win.minimize() })
  ipcMain.handle('until:maximize', e => {
    check(e)
    if (mini) setMini(false)
    if (isFullscreen()) {
      setFullscreen(false)
      return
    }
    toggleMaximize()
  })
  ipcMain.handle('until:fullscreen', e => {
    check(e)
    if (mini) setMini(false)
    setFullscreen(!isFullscreen())
  })
  ipcMain.handle('until:close', e => { check(e); win.close() })
  ipcMain.handle('until:preview', (e, target: string) => {
    check(e)
    if (!bench.canPreviewSearch || !bench.search.state.items.some(item => item.path === target))
      throw Error('请在快搜结果中选择文件')
    return previewLocalFile(target)
  })
  const checkSystem = (e: Electron.IpcMainInvokeEvent) => {
    check(e)
    if (bench.tab !== 'system' || mini || quitting) throw Error('请在性能页管理进程')
  }
  ipcMain.handle('until:ports', e => { checkSystem(e); return bench.processes.ports() })
  ipcMain.handle('until:port-release', (e, port: PortInfo) => { checkSystem(e); return bench.processes.release(port) })
  ipcMain.handle('until:process-list', e => { checkSystem(e); return bench.processes.list() })
  ipcMain.on('until:system-view', (e, view) => {
    if (quitting || win.isDestroyed() || !trusted(e)) return
    if (view === 'off' || view === 'processes' || view === 'overview') bench.setSystemView(view)
  })
  const icons = new Map<string, Promise<string>>()
  ipcMain.handle('until:process-icon', (e, id: TaskId) => {
    checkSystem(e)
    const file = bench.processes.iconSource(id)
    if (!file) return ''
    const cached = icons.get(file)
    if (cached) return cached
    if (icons.size >= 128) icons.delete(icons.keys().next().value!)
    const data = app.getFileIcon(file, { size: 'normal' }).then(icon =>
      icon.isEmpty() ? '' : icon.toDataURL()).catch(() => '')
    icons.set(file, data)
    return data
  })
  ipcMain.handle('until:process-end', (e, id: TaskId) => { checkSystem(e); return bench.processes.end(id) })
  ipcMain.handle('until:process-reveal', async (e, id: TaskId) => {
    checkSystem(e)
    const path = await bench.processes.location(id)
    checkSystem(e)
    shell.showItemInFolder(path)
  })
  ipcMain.handle('until:agent', (e, prompt: string) => { check(e); return bench.runAgent(prompt, store.data) })
  ipcMain.on('until:drag', (e, stage: string) => {
    if (!trusted(e) || !mini) return
    if (stage === 'start') {
      const b = win.getBounds()
      dragOrigin = { cursor: screen.getCursorScreenPoint(), bounds: { x: b.x, y: b.y, width: MINI.width, height: MINI.height } }
    }
    if (stage === 'end') { dragOrigin = undefined; remember() }
    if (stage === 'move' && dragOrigin) {
      const at = screen.getCursorScreenPoint(), { bounds, cursor } = dragOrigin
      const dest = onScreen({ x: bounds.x + at.x - cursor.x, y: bounds.y + at.y - cursor.y, width: MINI.width, height: MINI.height })
      // Use explicit setBounds with fixed MINI dimensions to prevent Windows high-DPI setPosition size drift
      win.setBounds({ x: dest.x, y: dest.y, width: MINI.width, height: MINI.height }, false)
    }
  })
}

async function start() {
  store = new LocalStore(app.getPath('userData'))
  if (!checkDir) store.data.settings.autoStart = loginEnabled()
  bench = new Workbench(() => win, navigate, key => broadcast(false, key), !!checkDir)
  wake()
  const winIcon = process.platform === 'win32' ? resources('icon.ico') : resources('icon.png')
  const initStudio = bench.prefs.bounds.studio
    ? onScreen({
      x: bench.prefs.bounds.studio.x,
      y: bench.prefs.bounds.studio.y,
      width: Math.max(780, bench.prefs.bounds.studio.width),
      height: Math.max(520, bench.prefs.bounds.studio.height)
    })
    : undefined
  win = new BrowserWindow({
    ...(initStudio ?? STUDIO),
    ...(checkDir && { skipTaskbar: true, focusable: false }),
    minWidth: 780, minHeight: 520,
    title: 'Until 23', frame: false, transparent: true, show: false,
    backgroundColor: '#00000000', resizable: true, maximizable: true, fullscreenable: true,
    roundedCorners: true, hasShadow: true, icon: winIcon,
    alwaysOnTop: store.data.settings.pinned,
    webPreferences: { preload: join(__dirname, '../preload/index.js'), sandbox: true, contextIsolation: true, nodeIntegration: false }
  })
  if (process.platform === 'win32') {
    if (initStudio && !Number.isInteger(screen.getDisplayMatching(initStudio).scaleFactor)) {
      place(initStudio, 'studio')
    }
    win.setIcon(winIcon)
    if (app.isPackaged) {
      win.setAppDetails({
        appId: WINDOWS_APP_ID,
        appIconPath: process.execPath,
        appIconIndex: 0,
        relaunchCommand: `"${process.execPath}"`,
        relaunchDisplayName: app.getName()
      })
    }
  }
  if (process.platform !== 'linux') win.setOpacity(store.data.settings.opacity)
  win.removeMenu()
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', e => e.preventDefault())
  if (app.isPackaged) win.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': ["default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'"]
      }
    })
  })
  if (checkDir) {
    try { await offlineCheck(win, checkDir, snapshot, join(__dirname, '../renderer/index.html'), winIcon) }
    finally { bench.close() }
    app.quit()
    return
  }
  win.once('ready-to-show', () => {
    win.show()
    bench.start()
  })
  win.on('move', remember); win.on('resize', remember)
  win.on('maximize', () => { nativeMaximized = true; broadcast(true) })
  win.on('unmaximize', () => { nativeMaximized = false; broadcast(true) })
  win.on('enter-full-screen', () => { nativeFullscreen = true; broadcast(true) })
  win.on('leave-full-screen', () => { nativeFullscreen = false; broadcast(true) })
  win.on('close', event => {
    transfer?.stop()
    if (!quitting && bench.prefs.config.tray) { event.preventDefault(); win.hide() }
    else if (!quitting) app.quit()
  })
  let recovery: NodeJS.Timeout | undefined, lastRecovery = 0
  win.webContents.on('render-process-gone', (_event, details) => {
    transfer?.stop()
    weather.stop()
    projects?.cancelRead()
    bench.setSystemView('off')
    bench.setVisible(false)
    if (quitting || details.reason === 'clean-exit' || recovery || Date.now() - lastRecovery < 60_000) return
    // Resume from one complete snapshot. Never spin on repeated renderer failures.
    lastRecovery = Date.now()
    recovery = setTimeout(() => {
      recovery = undefined
      if (quitting || win.isDestroyed() || win.webContents.isDestroyed()) return
      win.webContents.reload()
    }, 400)
  })
  win.webContents.on('did-finish-load', () => {
    if (quitting) return
    if (lastRecovery || bench.navigation > 0) {
      bench.select(bench.tab)
      bench.setVisible(win.isVisible() && !win.isMinimized())
      broadcast(true)
    }
  })
  const resumeView = () => { wake(); bench.setVisible(true); broadcast(true) }
  win.on('show', resumeView)
  win.on('restore', resumeView)
  win.on('hide', () => { weather.stop(); projects?.cancelRead(); bench.setVisible(false) })
  win.on('minimize', () => { weather.stop(); projects?.cancelRead(); bench.setVisible(false) })
  app.once('before-quit', () => weather.stop())
  const icon = process.platform === 'darwin' ? nativeImage.createFromPath(resources('trayTemplate.png'))
    : process.platform === 'win32' ? resources('icon.ico') : nativeImage.createFromPath(resources('icon.png')).resize({ width: 24 })
  tray = new Tray(icon)
  const updateTray = () => tray.setContextMenu(Menu.buildFromTemplate([
    { label: '呼出指令浮岛 (Alt+Space)', click: () => summonPalette() },
    { type: 'separator' },
    ...(Object.keys(tabs) as Tab[]).filter(tab => tabEnabled(tab, bench.prefs.config.aiEnabled)).map(tab => ({ label: '打开' + tabs[tab], click: () => navigate(tab) })),
    ...(bench.prefs.config.aiEnabled ? [{ label: '立即刷新额度', click: () => void bench.quota.refresh() }] : []),
    { label: '切换迷你模式', click: () => { setMini(!mini); reveal() } },
    { type: 'separator' }, { label: '退出 Until 23', click: () => app.quit() }
  ]))
  updateTray()
  tray.on('click', () => reveal())
  attachIpc(updateTray)
  const summonPalette = () => {
    if (!win || win.isDestroyed()) return
    if (mini) setMini(false)
    reveal()
    win.webContents.send('until:palette')
  }
  try {
    if (!globalShortcut.register('Alt+Space', summonPalette)) {
      globalShortcut.register('CommandOrControl+Shift+Space', summonPalette)
    }
  } catch { /* ignore shortcut conflict */ }
  tick()
  const timer = setInterval(tick, 1000)
  const suspend = () => { weather.stop(); bench.setSuspended(true) }
  const resume = () => {
    tick()
    bench.resume()
    broadcast(true)
  }
  powerMonitor.on('suspend', suspend)
  powerMonitor.on('resume', resume)
  app.on('before-quit', () => {
    if (quitting) return
    quitting = true
    clearTimeout(recovery)
    stopDrive?.()
    transfer?.stop()
    remember()
    clearTimeout(saveTimer)
    clearTimeout(publishTimer)
    persistBounds()
    bench.close()
  })
  app.on('will-quit', () => { powerMonitor.off('resume', resume); powerMonitor.off('suspend', suspend); globalShortcut.unregisterAll(); clearInterval(timer); tray.destroy() })
  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (!app.isPackaged && devUrl) await win.loadURL(devUrl)
  else await win.loadFile(join(__dirname, '../renderer/index.html'))
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => reveal(true))
  app.on('activate', () => reveal(true))
  app.on('window-all-closed', () => app.quit())
  app.whenReady().then(start).catch(err => { console.error(err); if (checkDir) app.exit(2); else app.quit() })
}
