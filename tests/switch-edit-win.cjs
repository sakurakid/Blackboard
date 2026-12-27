// Delay individual IPC responses in an isolated Windows session. The actual
// selection, editor, draft store and mock CLI stay on their normal paths.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { _electron } = require('playwright-core')
const { desktopEnv, writeCli } = require('./fixture-cli.cjs')

async function run() {
  const root = path.resolve('.local-data/checks')
  fs.mkdirSync(root, { recursive: true })
  const dir = fs.mkdtempSync(path.join(root, 'switch-edit-'))
  const calls = path.join(dir, 'calls')
  writeCli(
    dir,
    'codex',
    `#!/usr/bin/env node
if(process.argv.includes('--version')){console.log('fixture');process.exit()}
if(process.argv.includes('app-server'))process.exit()
const fs=require('node:fs')
fs.writeFileSync(__dirname+'/calls',fs.readFileSync(0,'utf8'),{flag:'wx'})
console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'收到本次问题'}}))
console.log(JSON.stringify({type:'turn.completed'}))`,
  )
  const app = await _electron.launch({
    executablePath: process.env.DESK_APP,
    args: process.env.DESK_APP ? [] : ['.'],
    env: desktopEnv(dir),
    timeout: 25000,
  })
  const p = await app.firstWindow()
  p.setDefaultTimeout(8000)
  const errors = []
  const motion = async () =>
    p.locator('.task[aria-busy=true]').evaluate((node) => {
      const style = getComputedStyle(node, '::after')
      return [style.animationName, style.animationDelay]
    })
  p.on('pageerror', (e) => errors.push(e.message))
  const invoke = (command) => p.evaluate((c) => window.desk.invoke(c), command)
  const state = () => invoke({ action: 'get' })
  const task = async (id) => (await state()).tasks.find((t) => t.id === id)
  const box = p.locator('.compose textarea')
  const select = (id) => p.locator('#task-' + id).click()
  const visible = async (id, draft) => {
    await p.locator('#task-' + id + '.active').waitFor()
    await p.locator('.compose textarea:not([readonly])').waitFor()
    assert.equal(await box.inputValue(), draft)
    assert.equal((await state()).current, id)
    assert.equal(await p.locator('.task[aria-busy=true]').count(), 0)
  }
  const busy = async (from, to) => {
    await p.locator('#task-' + to + '[aria-busy=true]').waitFor()
    assert.equal(await p.locator('.task[aria-busy=true]').count(), 1)
    assert.equal(await p.locator('.task[aria-current=true]').getAttribute('id'), 'task-' + from)
    assert(await box.evaluate((el) => el.readOnly))
  }
  const selections = () => app.evaluate(({ ipcMain }) => ipcMain.selections.splice(0))
  const gate = (fail = false) =>
    app.evaluate(({ ipcMain }, fail) => {
      // Keep Electron's own handler. Let the worker select B but withhold
      // confirmation from the renderer until the test explicitly releases it.
      const handler = ipcMain._invokeHandlers.get('desk')
      ipcMain.removeHandler('desk')
      ipcMain.handle('desk', async (e, c) => {
        if (c.action !== 'select') return handler(e, c)
        ipcMain.removeHandler('desk')
        ipcMain.handle('desk', handler)
        const result = !fail && (await handler(e, c))
        await new Promise((resolve) => {
          ipcMain.releaseSelection = resolve
        })
        if (fail) throw Error('模拟切换失败')
        return result
      })
    }, fail)
  const release = () =>
    app.evaluate(({ ipcMain }) => {
      ipcMain.releaseSelection?.()
      delete ipcMain.releaseSelection
    })
  const pending = async () => {
    const end = Date.now() + 4000
    while (Date.now() < end) {
      if (await app.evaluate(({ ipcMain }) => typeof ipcMain.releaseSelection === 'function'))
        return
      await new Promise((r) => setTimeout(r, 20))
    }
    throw Error('The test did not reach the selection gate')
  }
  try {
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await p.locator('.start-choice').first().waitFor()
    const seed = async (title, draft) => {
      const id = (await invoke({ action: 'talk' })).current
      await invoke({ action: 'rename', id, value: title })
      await invoke({ action: 'draft', id, value: draft })
      return id
    }
    const beta = '乙的旧稿，等我确认'
    const alpha = '甲的下一条草稿'
    const c = await seed('丙任务', '丙的草稿')
    const d = await seed('丁任务', '丁的草稿')
    const b = await seed('乙任务', beta)
    const a = await seed('甲任务', alpha)
    await p.reload()
    await visible(a, alpha)
    await app.evaluate(({ ipcMain }) => {
      const handler = ipcMain._invokeHandlers.get('desk')
      ipcMain.selections = []
      ipcMain.removeHandler('desk')
      ipcMain.handle('desk', (e, c) => {
        if (c.action === 'select') ipcMain.selections.push(c.id)
        return handler(e, c)
      })
    })
    await gate()
    await select(b)
    await pending()
    await busy(a, b)
    const early = await box.fill('新字不能落入甲', { timeout: 280 }).then(
      () => true,
      (e) => {
        if (e.name !== 'TimeoutError') throw e
        return false
      },
    )
    await box.press('Enter')
    const changed = await box.inputValue()
    assert.deepEqual({ early, changed }, { early: false, changed: alpha })
    assert.deepEqual(await motion(), ['opening-task', '0.15s'])
    await p.screenshot({
      path: path.resolve('.local-data/screens/switch-opening.png'),
      scale: 'css',
    })
    await box.evaluate((el) => {
      const data = new DataTransfer()
      data.setData('text/plain', '不能插入的粘贴说明')
      data.items.add(new File([new Uint8Array([1])], 'file.png', { type: 'image/png' }))
      el.dispatchEvent(
        new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }),
      )
      el.dispatchEvent(
        new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }),
      )
      for (const flags of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }])
        el.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            bubbles: true,
            cancelable: true,
            ...flags,
          }),
        )
    })
    // The renderer still shows A. The worker is in B, so returning to A
    // requires a real selection even though A still looks active.
    await select(a)
    await busy(a, a)
    await p.emulateMedia({ reducedMotion: 'reduce' })
    assert.equal((await motion())[0], 'none')
    assert.equal((await state()).current, b)
    await release()
    await visible(a, alpha)
    assert.deepEqual(await selections(), [b, a])
    assert.equal((await task(a)).draft, alpha)

    // Hold both confirmations. Don't render B, replay text or even visit C.
    await gate()
    await select(b)
    await pending()
    await select(c)
    await select(d)
    await busy(a, d)
    await gate()
    await release()
    await pending()
    await busy(a, d)
    assert.equal((await state()).current, d)
    assert.equal(await box.inputValue(), alpha)
    await box.press('Enter')
    await release()
    await visible(d, '丁的草稿')
    assert.deepEqual(await selections(), [b, d])
    assert(!fs.existsSync(calls))

    // If the last selection fails, the prior confirmed task owns the editor.
    await gate()
    await select(b)
    await pending()
    await select(a)
    await gate(true)
    await release()
    await pending()
    await busy(d, a)
    await release()
    await p.locator('.error').filter({ hasText: '模拟切换失败' }).waitFor()
    await visible(b, beta)
    assert.deepEqual(await selections(), [b])
    const previous = await task(a)
    assert(previous.summary.hasDraft)
    assert(!previous.attachments?.length)
    assert(!previous.summary.runs)
    assert.equal((await task(b)).runs.length, 0)
    assert(!fs.existsSync(calls))

    // If the first selection fails, discard later clicks.
    await select(b)
    await p.locator('.error').waitFor({ state: 'hidden' })
    await visible(b, beta)
    await selections()
    await gate(true)
    await select(a)
    await pending()
    await select(c)
    await busy(b, c)
    await box.press('Enter')
    await release()
    await p.locator('.error').filter({ hasText: '模拟切换失败' }).waitFor()
    await visible(b, beta)
    assert(!fs.existsSync(calls))
    assert.deepEqual(await selections(), [])

    // A late response from before a disconnect cannot reopen the queued row.
    await gate()
    await select(a)
    await pending()
    await select(c)
    await busy(b, c)
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].webContents.send('engine-lost')
    })
    await p.locator('.offline').waitFor()
    await p.locator('.reconnect').click()
    await visible(a, alpha)
    await release()
    await visible(a, alpha)
    assert.deepEqual(await selections(), [a])
    // Normal rapid input waits for the arriving editor, with no explicit
    // test wait between clicking the task and trying to fill its text.
    const text = '只发送给乙的这句新问题'
    await gate()
    await select(b)
    const fill = box.fill(text)
    await pending()
    await release()
    await fill
    await box.press('Enter')
    await p.getByText('收到本次问题', { exact: true }).waitFor()
    assert((await task(a)).summary.hasDraft)
    const sent = await task(b)
    assert.equal(sent.runs.length, 1)
    assert.equal(sent.runs[0].prompt, text)
    const body = fs.readFileSync(calls, 'utf8')
    assert(body.includes(text) && !body.includes(alpha) && !body.includes(beta))
    await p.reload()
    await visible(b, '')
    await select(a)
    await visible(a, alpha)
    assert.deepEqual(errors, [])
    console.log(
      'Latest task selection, failure, reconnect, IME, paste, draft recovery and exact CLI prompt OK',
    )
  } finally {
    await release().catch(() => {})
    await app.close()
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
