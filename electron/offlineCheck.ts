import { app, ipcMain, Tray, type BrowserWindow } from 'electron'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Snapshot } from '../src/shared/model'

// Offline launch verification for installed/portable builds. No profile path,
// script or URL can be supplied to the check. Normal startup is unaffected.
export function checkDirectory() {
  if (!process.argv.includes('--until23-offline-check')) return ''
  const root = mkdtempSync(join(tmpdir(), 'until23-check-'))
  for (const key of ['home','userData','sessionData','downloads','crashDumps'] as const) app.setPath(key, root)
  app.setAppLogsPath(root)
  app.commandLine.appendSwitch('disable-background-networking')
  app.commandLine.appendSwitch('disable-component-update')
  return root
}

export async function offlineCheck(win: BrowserWindow, dir: string, snapshot: () => Snapshot, html: string, icon: string) {
  // Read-only, in-process diagnostic. No OS clipboard, startup, shortcut,
  // drive, account discovery, project picker or service timers.
  const timeout = setTimeout(() => app.exit(3), 20000)
  win.webContents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (_request, reply) => reply({ cancel: true }))
  ipcMain.handle('until:read', () => snapshot())
  ipcMain.handle('until:project', () => ({ projects: [], active: '' }))
  win.setIgnoreMouseEvents(true)
  const tray = new Tray(icon)
  tray.setToolTip('Until 23 · 离线自检')
  try {
    await win.loadFile(html)
    win.showInactive()
    const ready = await win.webContents.executeJavaScript(
      'new Promise(resolve => { let n=0; function frame() {' +
      ' if (document.querySelector(".main-scroll .stage .dial-svg") && document.querySelector(".trail-open"))' +
      ' requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));' +
      ' else if (++n>220) resolve(false); else requestAnimationFrame(frame)' +
      '} frame() })')
    const image = await win.webContents.capturePage()
    const result = { version: app.getVersion(), packaged: app.isPackaged, today: !!ready,
      visible: win.isVisible(), tray: !tray.isDestroyed(), pixels: image.getSize(),
      isolated: app.getPath('userData') === dir && app.getPath('sessionData') === dir }
    writeFileSync(join(dir, 'check.json'), JSON.stringify(result), { flag: 'wx' })
    if (!image.isEmpty()) writeFileSync(join(dir, 'today.png'), image.toPNG(), { flag: 'wx' })
    if (!result.today || !result.visible || !result.isolated || !result.tray || image.isEmpty()) throw Error('离线自检未通过')
  } finally {
    tray.destroy()
    clearTimeout(timeout)
  }
}
