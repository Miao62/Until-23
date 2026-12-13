import { contextBridge, ipcRenderer } from 'electron'
import type { Desktop } from '../src/shared/model'
import type { Update } from '../src/shared/updates'
const until: Desktop = {
  command: command => ipcRenderer.invoke('until:studio', command),
  read: () => ipcRenderer.invoke('until:read'),
  act: action => ipcRenderer.invoke('until:act', action),
  mini: value => ipcRenderer.invoke('until:mini', value),
  minimize: () => ipcRenderer.invoke('until:minimize'),
  maximize: () => ipcRenderer.invoke('until:maximize'),
  fullscreen: () => ipcRenderer.invoke('until:fullscreen'),
  close: () => ipcRenderer.invoke('until:close'),
  drag: stage => ipcRenderer.send('until:drag', stage),
  subscribe: listener => {
    const fn = (_: Electron.IpcRendererEvent, state: Update) => listener(state)
    ipcRenderer.on('until:update', fn)
    return () => { ipcRenderer.removeListener('until:update', fn) }
  },
  onPalette: listener => {
    const fn = () => listener()
    ipcRenderer.on('until:palette', fn)
    return () => { ipcRenderer.removeListener('until:palette', fn) }
  },
  previewFile: path => ipcRenderer.invoke('until:preview', path),
  listPorts: () => ipcRenderer.invoke('until:ports'),
  killPid: pid => ipcRenderer.invoke('until:killPid', pid),
  askGemini: prompt => ipcRenderer.invoke('until:agent', prompt)
}
contextBridge.exposeInMainWorld('until', until)
