import { app, dialog, ipcMain, safeStorage, session, shell, type BrowserWindow } from 'electron'
import { join } from 'node:path'
import type { DriveAction } from '../../src/shared/drive'
import { DriveClient, DriveError } from './driveClient'
import { DriveManager } from './driveManager'

export function attachDrive(win: BrowserWindow, check: (e: Electron.IpcMainInvokeEvent) => void) {
  const exe = join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'tools', 'rclone.exe')
  const client = new DriveClient(exe, join(app.getPath('userData'), 'drive'), {
    encrypt(value) {
      if (!safeStorage.isEncryptionAvailable()) throw new DriveError('Windows 登录保护不可用，请重新登录系统后重试')
      return safeStorage.encryptString(value)
    },
    decrypt: value => safeStorage.decryptString(value),
    browser: url => shell.openExternal(url),
    async proxy() {
      if (process.env.HTTPS_PROXY) return process.env.HTTPS_PROXY
      const route = await session.defaultSession.resolveProxy('https://www.googleapis.com/drive/v3/')
      const match = /^(PROXY|HTTPS|SOCKS5?)\s+([^;]+)/i.exec(route)
      if (match) return (match[1] === 'PROXY' ? 'http' : match[1].toLowerCase()) + '://' + match[2]
    }
  })
  const drive = new DriveManager(client, join(app.getPath('downloads'), 'Until 23 Community 云盘'), {
    async pick(custom) {
      const result = await dialog.showOpenDialog(win, custom ? {
        title: '导入 Google 桌面应用 OAuth 配置', filters: [{ name: 'OAuth JSON', extensions: ['json'] }], properties: ['openFile']
      } : { title: '上传到当前 Google Drive 文件夹', properties: ['openFile', 'multiSelections'] })
      return result.canceled ? [] : result.filePaths
    },
    async openFolder(path) { if (await shell.openPath(path)) throw new DriveError('无法打开下载目录') },
    reveal: path => shell.showItemInFolder(path),
    external: url => shell.openExternal(url),
    async confirm() {
      return (await dialog.showMessageBox(win, {
        type: 'question', message: '断开 Google Drive 连接？', title: 'Until 23 Community 云盘',
        detail: '将清除本机保存的云盘登录信息和传输记录。云端文件、已下载文件会保留。要撤销授予的访问权限，请前往 Google 账号设置。',
        buttons: ['取消', '断开连接'], defaultId: 0, cancelId: 0
      })).response === 1
    }
  })
  ipcMain.handle('until:drive', (e, action: DriveAction, value?: string) => {
    check(e)
    if (value != null && (typeof value !== 'string' || value.length > (action === 'download' ? 7400 : 1024))) throw Error('无效的云盘请求')
    return drive.request(action, value)
  })
  ipcMain.handle('until:drive-drop', (e, paths: string[]) => {
    check(e)
    if (!Array.isArray(paths) || paths.some(p => typeof p !== 'string')) throw Error('无效的文件')
    return drive.request('pick', '', paths)
  })
  return () => drive.stop()
}
