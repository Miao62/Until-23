import './direct'
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { Desktop } from '../src/shared/model'
import type { Update } from '../src/shared/updates'
const until: Desktop = {
  focus: command => ipcRenderer.invoke('until:focus', command),
  project: command => ipcRenderer.invoke('until:project', command),
  trajectory: (day, span, force) => ipcRenderer.invoke('until:trajectory', day, span, force),
  paperRead: () => ipcRenderer.invoke('until:paper-read'),
  paperSave: book => ipcRenderer.invoke('until:paper-save', book),
  paperTick: () => ipcRenderer.invoke('until:paper-tick'),
  paperHistory: () => ipcRenderer.invoke('until:paper-history'),
  paperStop: () => ipcRenderer.send('until:paper-stop'),
  drive: (action, value) => ipcRenderer.invoke('until:drive', action, value),
  driveDrop: files => ipcRenderer.invoke('until:drive-drop', files.slice(0, 201).map(f => webUtils.getPathForFile(f))),
  transfer: (action, value) => ipcRenderer.invoke('until:transfer', action, value),
  transferDrop: files => ipcRenderer.invoke('until:drop', files.slice(0, 200).map(f => webUtils.getPathForFile(f))),
  onSharing: cb => {
    const fn = (_: Electron.IpcRendererEvent, active: boolean) => cb(active)
    ipcRenderer.on('until:sharing', fn)
    return () => { ipcRenderer.removeListener('until:sharing', fn) }
  },
  command: command => ipcRenderer.invoke('until:studio', command),
  read: () => ipcRenderer.invoke('until:read'),
  weather: force => ipcRenderer.invoke('until:weather', force),
  weatherSource: () => ipcRenderer.invoke('until:weather-source'),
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
  processIcon: id => ipcRenderer.invoke('until:process-icon', id),
  listProcesses: () => ipcRenderer.invoke('until:process-list'),
  systemView: view => ipcRenderer.send('until:system-view', view),
  endProcess: id => ipcRenderer.invoke('until:process-end', id),
  revealProcess: id => ipcRenderer.invoke('until:process-reveal', id),
  releasePort: port => ipcRenderer.invoke('until:port-release', port),
  askGemini: prompt => ipcRenderer.invoke('until:agent', prompt)
}
contextBridge.exposeInMainWorld('until', until)
