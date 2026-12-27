import { contextBridge, ipcRenderer } from 'electron'
import type { Command, PreviewFrame } from '../shared'
contextBridge.exposeInMainWorld('desk', {
  output: (id: string, value: string, intent: Command['intent'] = 'open') =>
    ipcRenderer.invoke('desk', { action: 'output', id, value, intent }),
  openRun: (id: string) => ipcRenderer.invoke('desk', { action: 'openRun', id }),
  reloadView: () => ipcRenderer.send('reload-view'),
  runContext: (id: string, step: string) =>
    ipcRenderer.invoke('desk', { action: 'runContext', id, step }),
  stepDiff: (id: string, step: string, value: string) =>
    ipcRenderer.invoke('desk', { action: 'stepDiff', id, step, value }),
  inspect: () => ipcRenderer.invoke('desk', { action: 'inspect' }),
  image: (value: string) => ipcRenderer.invoke('desk', { action: 'image', value }),
  previewReview: (id: string, directKey: string) =>
    ipcRenderer.invoke('desk', { action: 'previewReview', id, directKey }),
  savedText: (id?: string) => ipcRenderer.invoke('desk', { action: 'savedText', id }),
  pendingText: () => ipcRenderer.invoke('desk', { action: 'pendingText' }),
  invoke: (c: Command) => ipcRenderer.invoke('desk', c),
  onResultClick: (fn: (id: string) => void) => {
    const open = (_event: Electron.IpcRendererEvent, id: string) => fn(id)
    ipcRenderer.on('open-result', open)
    return () => ipcRenderer.removeListener('open-result', open)
  },
  subscribe: (fn: (lost?: boolean, preview?: PreviewFrame) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, preview?: PreviewFrame) =>
      fn(false, preview)
    ipcRenderer.on('refresh', listener)
    const lost = () => fn(true)
    ipcRenderer.on('engine-lost', lost)
    return () => {
      ipcRenderer.removeListener('refresh', listener)
      ipcRenderer.removeListener('engine-lost', lost)
    }
  },
})
