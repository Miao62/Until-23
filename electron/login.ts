import { app } from 'electron'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'

function desktopFile() {
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'autostart', 'studio.until23.community')
}
function windowsArgs() { return app.isPackaged ? [] : [app.getAppPath()] }
export function loginEnabled(): boolean {
  if (process.platform === 'linux') return existsSync(desktopFile())
  return app.getLoginItemSettings(process.platform === 'win32' ? { path: process.execPath, args: windowsArgs() } : {}).openAtLogin
}
export function setLogin(enabled: boolean) {
  if (process.platform !== 'linux') {
    app.setLoginItemSettings({ openAtLogin: enabled, ...(process.platform === 'win32' ? { path: process.execPath, args: windowsArgs() } : {}) })
    return
  }
  const file = desktopFile()
  if (!enabled) { rmSync(file, { force: true }); return }
  const args = [process.env.APPIMAGE || process.execPath, ...windowsArgs()]
  const escaped = args.map(a => '"' + a.replace(/["\\$`]/g, '\\$&').replace(/%/g, '%%') + '"').join(' ')
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, ['[Desktop Entry]', 'Type=Application', 'Name=Until 23', 'Exec=' + escaped, 'Terminal=false', ''].join('\n'))
}
