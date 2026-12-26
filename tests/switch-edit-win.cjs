// Delay exactly one IPC response in an isolated packaged app. The actual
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
  }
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
    await p.locator('.start-choice').first().waitFor()
    const seed = async (title, draft) => {
      const id = (await invoke({ action: 'talk' })).current
      await invoke({ action: 'rename', id, value: title })
      await invoke({ action: 'draft', id, value: draft })
      return id
    }
    const beta = '乙的旧稿，等我确认'
    const alpha = '甲的下一条草稿'
    const b = await seed('乙任务', beta)
    const a = await seed('甲任务', alpha)
    await p.reload()
    await visible(a, alpha)
    await gate()
    await select(b)
    await pending()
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
    await select(a)
    assert.equal((await state()).current, b)
    await release()
    await visible(b, beta)
    const previous = await task(a)
    assert(previous.summary.hasDraft)
    assert(!previous.attachments?.length)
    assert(!previous.summary.runs)
    assert.equal((await task(b)).runs.length, 0)
    assert(!fs.existsSync(calls))

    await gate(true)
    await select(a)
    await pending()
    await box.press('Enter')
    await release()
    await p.locator('.error').filter({ hasText: '模拟切换失败' }).waitFor()
    await visible(b, beta)
    assert(!fs.existsSync(calls))
    await select(a)
    await visible(a, alpha)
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
      'Slow and failed task switch, IME, pending Enter, paste, draft recovery and exact CLI prompt OK',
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
