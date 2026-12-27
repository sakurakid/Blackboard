import { loadImage } from './images'
import { savedText } from './history'
import { presentOutput, type OutputTarget } from './outputs'
import {
  app,
  Notification,
  BrowserWindow,
  ipcMain,
  dialog,
  utilityProcess,
  shell,
} from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { turnRoot, type Command, type RunView } from '../shared'
const bundleDir =
  process.platform === 'darwin'
    ? path.resolve(path.dirname(process.execPath), '../../..')
    : process.platform === 'win32' &&
        path.basename(path.dirname(process.execPath)) === 'windows' &&
        path.basename(path.resolve(process.execPath, '../..')) === 'dist'
      ? path.resolve(process.execPath, '../..')
      : path.dirname(process.execPath)
const root = app.isPackaged
  ? path.basename(bundleDir) === 'dist'
    ? path.dirname(bundleDir)
    : bundleDir
  : app.getAppPath()
const data = path.join(
  root,
  '.local-data',
  process.env.DESK_TEST === '1'
    ? 'smoke-' + process.pid + '-' + randomUUID().slice(0, 8)
    : 'desktop',
)
for (const key of ['userData', 'sessionData', 'logs', 'crashDumps', 'temp'] as const) {
  const dir = path.join(data, key)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  app.setPath(key, dir)
}
process.env.TMPDIR = process.env.TEMP = process.env.TMP = app.getPath('temp')
const waits = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
let worker: Electron.UtilityProcess | undefined,
  win: BrowserWindow | undefined,
  quitting = false,
  generation = 0,
  disconnected = false,
  reconnecting: Promise<unknown> | undefined
const stateFile = path.join(data, 'state.json')
let blocked = ''
let hadState = fs.existsSync(stateFile)
const panels = new Map<string, BrowserWindow>()
// Follow the same turn even if its initial worker fails and a new attempt replaces it.
const panelRoots = new WeakMap<BrowserWindow, string>()
function refreshPanels(root?: string) {
  for (const panel of panels.values()) {
    const bound = panelRoots.get(panel)
    if (root && bound && bound !== root) continue
    if (!panel.isDestroyed()) panel.webContents.send('refresh')
  }
}
// Keep code, task titles, paths and account details off the lock screen.
function showResult({ id, label }: { id: string; label: string }) {
  if (quitting || BrowserWindow.getFocusedWindow() || process.env.DESK_TEST === '1') return
  try {
    if (!Notification.isSupported()) return
    const note = new Notification({
      title: 'Blackboard',
      body: label + ' · 点击查看任务',
      silent: true,
    })
    note.once('click', () => {
      if (!win || win.isDestroyed() || quitting) return
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
      win.webContents.send('open-result', id)
    })
    note.show()
  } catch {
    // The persisted unread indicator also works without notification permission.
  }
}
function visible() {
  return !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized()
}
function startWorker(recovering = false) {
  const child = utilityProcess.fork(
    path.join(__dirname, 'worker.js'),
    [data, visible() ? 'visible' : 'hidden', recovering ? 'recover' : 'start'],
    {
      serviceName: 'Blackboard tasks',
    },
  )
  blocked = ''
  worker = child
  // Snapshots and transient progress share one ordered worker port. Compare
  // against the last snapshot at delivery, never a selection captured at launch.
  let selected = ''
  child.on('message', ({ key, value, error, result, progress, blocked: problem }) => {
    if (worker !== child) return
    if (problem) {
      blocked = problem
      child.kill()
      return
    }
    if (blocked || (disconnected && !key)) return
    if (result) return showResult(result)
    if (!key) {
      // All durable changes and unknown owners still refresh every window.
      const target = progress?.task && progress.root ? progress : undefined
      refreshPanels(target?.root)
      if (target && selected && target.task !== selected) return
      // Inspectors still fetch their scoped view. Only the selected main window
      // receives preview text, and only after its owning task is known.
      if (win && !win.isDestroyed()) {
        const frame = target?.run && target.task === selected ? target : undefined
        win.webContents.send('refresh', frame)
      }
      return
    }
    if (!error && typeof value?.current === 'string') {
      selected = value.current
      hadState = true
    }
    const p = waits.get(key)
    waits.delete(key)
    if (error) p?.reject(new Error(error))
    else p?.resolve(value)
  })
  child.once('exit', () => {
    if (worker !== child) return
    worker = undefined
    for (const p of waits.values()) p.reject(Error('工作进程已断开'))
    waits.clear()
    if (quitting) return app.quit()
    disconnected = true
    ++generation
    for (const view of [win, ...panels.values()])
      if (view && !view.isDestroyed()) view.webContents.send('engine-lost')
  })
  return child
}
type Request = Command & { panelRoot?: string; scope?: string }
function post(child: Electron.UtilityProcess, c: Request) {
  const key = randomUUID()
  return new Promise<unknown>((resolve, reject) => {
    waits.set(key, { resolve, reject })
    try {
      child.postMessage({ key, c })
    } catch (error) {
      waits.delete(key)
      reject(error)
    }
  })
}
async function call(c: Request) {
  if (c.action === 'quit' && worker) return post(worker, c)
  if (quitting || disconnected) throw Error('工作进程不可用，请先重新载入记录')
  return post(worker ?? startWorker(), c)
}

// An old control must never start a fresh worker. Only the main window can
// explicitly load the persisted snapshot. A failed attempt stays disconnected.
async function recover() {
  // Only a first launch blocked before Engine.open can start with no index.
  const child = startWorker(hadState || !blocked)
  try {
    const snapshot = await post(child, { action: 'get' })
    if (worker !== child || quitting) throw Error('工作进程不可用')
    disconnected = false
    refreshPanels()
    return snapshot
  } catch {
    if (worker === child && !quitting) {
      worker = undefined
      child.kill()
    }
    throw Error('未能载入保存的记录，请检查记录文件和磁盘权限后重试。')
  }
}
function reconnect() {
  if (quitting) throw Error('正在关闭')
  if (!disconnected) return call({ action: 'get' })
  return (reconnecting ??= recover().finally(() => {
    reconnecting = undefined
  }))
}
function requireConnected(e: Electron.IpcMainInvokeEvent, action: string) {
  if (disconnected || quitting) {
    // Also cover a page which subscribed after the worker exited.
    if (action === 'get' || action === 'inspect') e.sender.send('engine-lost')
    throw Error('工作进程不可用，请先重新载入记录')
  }
  const issued = generation
  return () => {
    if (quitting || disconnected || issued !== generation)
      throw Error('之前的操作已失效，请重新确认')
  }
}
const page = path.join(__dirname, '../renderer/index.html')
async function create() {
  const w = new BrowserWindow({
    title: 'Blackboard',
    width: 1380,
    height: 880,
    minWidth: 860,
    minHeight: 600,
    backgroundColor: '#131315',
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 15, y: 16 } }
      : {}),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  win = w
  // Only the native workspace controls background polling. Neither focus
  // changes nor opening a step inspector should affect account reads.
  const visibility = (shown: boolean) => {
    if (win === w) worker?.postMessage({ visibility: shown })
  }
  const show = () => visibility(visible())
  const hide = () => visibility(false)
  w.on('show', show).on('restore', show).on('hide', hide).on('minimize', hide)
  // A Windows launcher can start us hidden and reveal the native window
  // during startup without emitting Electron's show event. Recheck at paint
  // and load, without bringing the window forward or polling for focus.
  w.once('ready-to-show', show)
  show()
  w.once('closed', () => {
    hide()
    for (const panel of panels.values()) if (!panel.isDestroyed()) panel.destroy()
  })
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  w.webContents.on('will-navigate', (e) => e.preventDefault())
  w.webContents.session.setPermissionRequestHandler((_a, _b, done) => done(false))
  const loading =
    !app.isPackaged && process.env.ELECTRON_RENDERER_URL
      ? w.loadURL(process.env.ELECTRON_RENDERER_URL)
      : w.loadFile(page)
  // The first view always requests the engine. Let its normal protected
  // startup overlap the renderer load. Never restart a disconnected worker.
  if (!worker && !quitting && !disconnected) {
    try {
      startWorker()
    } catch {
      // A synchronous fork failure still has the normal first IPC error path.
    }
  }
  await loading
  show()
}
async function openRun(id: string, rootId: string) {
  const issued = generation
  const existing = panels.get(id)
  if (existing && !existing.isDestroyed()) {
    existing.show()
    existing.focus()
    return
  }
  const w = new BrowserWindow({
    width: 580,
    height: 680,
    minWidth: 380,
    minHeight: 340,
    backgroundColor: '#131315',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  panels.set(id, w)
  panelRoots.set(w, rootId)
  w.on('closed', () => panels.delete(id))
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  w.webContents.on('will-navigate', (e) => e.preventDefault())
  try {
    if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL)
      await w.loadURL(process.env.ELECTRON_RENDERER_URL + '#run=' + id)
    else await w.loadFile(page, { hash: 'run=' + id })
    if (!w.isDestroyed()) {
      if (issued !== generation || quitting) w.destroy()
      else w.show()
    }
  } catch (err) {
    w.destroy()
    throw err
  }
}
async function openOutput(
  sender: Electron.WebContents,
  { id, value, intent }: Command,
  panelRoot?: string,
) {
  const issued = generation
  const request: Request = {
    action: 'output',
    id,
    value,
    intent,
    panelRoot,
    scope: String(sender.id),
  }
  // Closing a destroyed inspector can skip the renderer's pagehide handler.
  const reading = typeof intent === 'object' && intent?.action === 'hash'
  const cancel = () => {
    if (reading && worker && issued === generation && !quitting)
      void post(worker, { ...request, intent: { ...intent, action: 'cancel' } }).catch(() => {})
  }
  if (reading) {
    sender.once('destroyed', cancel)
    sender.once('render-process-gone', cancel)
  }
  try {
    const target = (await call(request)) as OutputTarget
    if (issued !== generation || quitting || sender.isDestroyed()) throw Error('请重新打开文件')
    return presentOutput(target, shell)
  } finally {
    if (reading) {
      sender.off('destroyed', cancel)
      sender.off('render-process-gone', cancel)
    }
  }
}
// Retry a missing local renderer chunk without permitting any renderer URL.
ipcMain.on('reload-view', (e) => {
  if (e.senderFrame !== e.sender.mainFrame) return
  if (
    [win, ...panels.values()].some(
      (view) => view && !view.isDestroyed() && view.webContents === e.sender,
    )
  )
    e.sender.reloadIgnoringCache()
})
const panelChanges = new Set([
  'apply',
  'discard',
  'stop',
  'send',
  'review',
  'retry',
  'undo',
  'archive',
  'close',
])
ipcMain.handle('desk', async (e, c: Command) => {
  const child = [...panels].find(
    ([, panel]) => !panel.isDestroyed() && panel.webContents === e.sender,
  )
  if (child && e.senderFrame === e.sender.mainFrame) {
    requireConnected(e, c?.action)
    if (c?.action === 'output')
      return openOutput(e.sender, c, panelRoots.get(child[1]) ?? child[0])
    if (c?.action !== 'inspect' && c?.action !== 'image') throw Error('此窗口只能查看本轮')
    const view = (await call({
      action: 'inspect',
      id: panelRoots.get(child[1]) ?? child[0],
    })) as RunView
    if (c.action === 'inspect') return view
    if (
      !view.runs.some((r) =>
        [...(r.images || []), ...(r.attachments || [])].some((i) => i.src === c.value),
      )
    )
      throw Error('本轮没有该图片')
    return loadImage(data, c.value!)
  }
  if (
    !win ||
    win.isDestroyed() ||
    e.sender !== win.webContents ||
    e.senderFrame !== win.webContents.mainFrame ||
    !c ||
    typeof c.action !== 'string'
  )
    throw Error('无效的请求')
  if (c.action === 'inspect') throw Error('请在步骤窗口查看本轮记录')
  if (c.action === 'savedText')
    return disconnected && blocked && !quitting ? savedText(stateFile, blocked, c.id) : undefined
  if (c.action === 'reconnect') return reconnect()
  const check = requireConnected(e, c.action)
  if (c.action === 'openRun' && c.id && /^[a-f0-9-]{36}$/.test(c.id)) {
    const view = (await call({ action: 'inspect', id: c.id })) as RunView
    check()
    return openRun(c.id, turnRoot(view.runs[0]))
  }
  if (c.action === 'output') return openOutput(e.sender, c)
  if (c.action === 'image') return loadImage(data, c.value || '')
  if (c.action === 'reference') {
    const cwd = (await call({ action: 'location', id: c.id })) as string
    check()
    const result = await dialog.showOpenDialog(win, {
      properties: ['openFile', 'multiSelections'],
      defaultPath: cwd,
      title: '选择任务目录内要发送的文本文件',
    })
    check()
    return result.canceled
      ? call({ action: 'get' })
      : call({
          action: 'addRefs',
          id: c.id,
          value: JSON.stringify(
            result.filePaths.map((file) => path.relative(cwd, file).split(path.sep).join('/')),
          ),
        })
  }
  if (c.action === 'folder' || c.action === 'binary') {
    const folder = c.action === 'folder'
    const result = await dialog.showOpenDialog(win, {
      properties: [folder ? 'openDirectory' : 'openFile'],
      title: folder ? '打开项目' : '选择可信的 CLI 程序',
    })
    check()
    if (result.canceled) return null
    const value = result.filePaths[0]
    if (!folder) {
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        message: '信任并运行这个程序？',
        detail: value + '\n将调用它探测版本并执行你发送的请求。',
        buttons: ['取消', '信任程序'],
        cancelId: 0,
      })
      check()
      if (!response) return call({ action: 'get' })
    }
    return call({ ...c, action: folder ? 'add' : 'pin', value })
  }
  if (c.action === 'reveal') {
    const location = await call({ action: 'location', id: c.id })
    check()
    if (typeof location === 'string') shell.showItemInFolder(location)
    return call({ action: 'get' })
  }
  if (['add', 'pin', 'quit', 'location'].includes(c.action))
    throw Error('操作只能从系统选择器发起')
  const result = await call(c)
  if (panelChanges.has(c.action)) refreshPanels()
  return result
})
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    win?.show()
    win?.focus()
  })
  app.whenReady().then(create)
  app.on('window-all-closed', () => app.quit())
  app.on('before-quit', (event) => {
    if (worker) {
      event.preventDefault()
      if (!quitting) {
        quitting = true
        const finish = (discard = false): void => {
          void call({ action: 'quit', value: discard ? 'discardDraft' : undefined }).catch(
            () => {
              if (!worker) return
              const choice = dialog.showMessageBoxSync({
                type: 'warning',
                message: '还有本地记录未保存',
                detail: '退出可能丢失回复或草稿。可先取消退出，回到窗口复制待存文本。重试保存不会重新调用模型。',
                buttons: ['重试保存', '放弃未保存的记录并退出', '取消退出'],
                defaultId: 0,
                cancelId: 2,
              })
              if (choice === 2) {
                quitting = false
                if (!win || win.isDestroyed()) void create()
              } else finish(choice === 1)
            },
          )
        }
        finish()
      }
    }
  })
}
