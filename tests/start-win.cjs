// Exercise first launch without opening the user's desktop or invoking an online CLI.
const { waitForDesk } = require('./wait-for-desk.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { setTimeout: wait } = require('node:timers/promises')
const path = require('node:path')
const { _electron } = require('playwright-core')
const { desktopEnv, writeCli } = require('./fixture-cli.cjs')

const draft = '讨论下周计划\n把周一留给设计'
const fixture = [
  '#!/usr/bin/env node',
  'const args = process.argv.slice(2)',
  'if (args.includes("--version")) { console.log("fixture"); process.exit() }',
  'if (args[0] !== "exec") process.exit()',
  'const fs = require("node:fs")',
  'fs.appendFileSync(__dirname+"/calls",JSON.stringify({args,input:fs.readFileSync(0,"utf8")})+"\\n")',
  'console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"已收到第一条消息"}}))',
  'console.log(JSON.stringify({type:"turn.completed"}))',
].join('\n')

async function launch(script) {
  const root = path.resolve('.local-data/checks')
  fs.mkdirSync(root, { recursive: true })
  const dir = fs.mkdtempSync(path.join(root, 'start-'))
  for (const name of ['codex', 'agy', 'claude']) writeCli(dir, name, script)
  const app = await _electron.launch({
    executablePath: process.env.DESK_APP,
    args: process.env.DESK_APP ? [] : ['.'],
    env: desktopEnv(dir),
    timeout: 25000,
  })
  return { dir, app }
}

async function fresh(verify, missing = false) {
  const { dir, app } = await launch(missing ? 'process.exit(1)' : fixture)
  const calls = () =>
    fs.existsSync(path.join(dir, 'calls'))
      ? fs
          .readFileSync(path.join(dir, 'calls'), 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line))
      : []
  try {
    const p = await app.firstWindow()
    p.setDefaultTimeout(9000)
    const errors = []
    p.on('pageerror', (e) => errors.push(e.message))
    const state = () => p.evaluate(() => window.desk.invoke({ action: 'get' }))
    const home = p.locator('.welcome textarea')
    const box = p.locator('.compose textarea')
    await p.locator('.welcome textarea:focus').waitFor()
    const info = await state()
    assert.equal(info.tasks.length, 0)
    assert.equal(info.firstChoice.provider, 'codex')
    assert.equal(info.tools.codex.path, path.join(dir, 'codex.cmd'))
    assert.equal(await p.locator('.welcome .send').isDisabled(), true)
    await verify({ p, app, state, calls, home, box })
    assert.deepEqual(errors, [])
  } finally {
    await app.close()
  }
}

async function cancelFirstTask({ p, app, state, calls, home }) {
  const project = fs.mkdtempSync(path.resolve('.local-data/checks', '首个项目 '))
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })
  }, project)
  await home.fill(draft)
  const open = p.getByRole('button', { name: '打开项目', exact: true })
  await open.click()
  const form = p.locator('dialog[open]')
  await form.waitFor()
  await p.keyboard.press('Escape')
  await form.waitFor({ state: 'detached' })
  assert.equal(await open.count(), 1)
  assert.equal(await home.inputValue(), draft)
  const snapshot = await state()
  assert.equal(snapshot.tasks.length, 0)
  assert.equal(snapshot.startDraft, draft)
  assert.equal(snapshot.projects.length, 1)
  await p.getByTitle('新建任务', { exact: true }).click()
  assert.equal(await form.locator('select').first().inputValue(), snapshot.projects[0].id)
  await p.keyboard.press('Escape')
  await form.waitFor({ state: 'detached' })
  assert.equal(await home.inputValue(), draft)
  assert.deepEqual(calls(), [])
  console.log('First project without a task: one opener and unchanged unsent draft')
}

async function send({ p, app, state, calls, home, box }) {
  const editor = await home.elementHandle()
  const cdp = await p.context().newCDPSession(p)
  try {
    await home.fill('讨论下周计划')
    await home.press('Shift+Enter')
    await p.keyboard.insertText('把周一留给')
    for (const text of ['s', 'sheji', '设计']) {
      await cdp.send('Input.imeSetComposition', {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      })
      await home.evaluate((el) =>
        el.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            keyCode: 229,
            bubbles: true,
            isComposing: true,
          }),
        ),
      )
      assert(await editor.evaluate((el) => el.isConnected && document.activeElement === el))
      assert.equal((await state()).tasks.length, 0)
    }
    await cdp.send('Input.insertText', { text: '设计' })
  } finally {
    await cdp.detach()
  }
  assert.equal(await home.inputValue(), draft)
  assert.equal((await state()).startDraft, draft)
  assert.deepEqual(calls(), [])
  await p.reload()
  await p.locator('.welcome textarea:focus').waitFor()
  assert.equal(await home.inputValue(), draft)
  assert.equal(await p.locator('.welcome .send').isEnabled(), true)
  // Delay the reply after moving the draft, leaving a real discussion in the
  // worker and the outgoing home editor in the renderer. Repeated Enter is inert.
  await app.evaluate(({ ipcMain }) => {
    const original = ipcMain._invokeHandlers.get('desk')
    ipcMain.removeHandler('desk')
    ipcMain.handle('desk', async (e, c) => {
      if (c.action !== 'talk') return original(e, c)
      ipcMain.removeHandler('desk')
      ipcMain.handle('desk', original)
      const moved = await original(e, c)
      await new Promise((resolve) => {
        ipcMain.finishTalk = resolve
      })
      return moved
    })
  })
  try {
    await home.press('Enter')
    await p.locator('.welcome textarea[readonly]').waitFor()
    await waitForDesk(p, '首页草稿转入讨论', (db) => !!db.current, 9000)
    await p.keyboard.press('Enter')
    await p.keyboard.press('Control+Enter')
    await p.keyboard.insertText('多余的字')
    const moved = await state()
    assert.equal(moved.tasks.length, 1)
    assert.equal(moved.startDraft, undefined)
    assert.equal(moved.tasks[0].draft, draft)
    assert.equal(moved.tasks[0].runs.length, 0)
    assert.deepEqual(calls(), [])
  } finally {
    await app.evaluate(({ ipcMain }) => {
      ipcMain.finishTalk?.()
      delete ipcMain.finishTalk
    })
  }
  await p.getByText('已收到第一条消息', { exact: true }).waitFor()
  const saved = await state()
  assert.equal(saved.tasks.length, 1)
  assert.equal(saved.projects.length, 1)
  assert(saved.projects[0].discussion)
  assert.equal(saved.tasks[0].runs.length, 1)
  assert.equal(saved.tasks[0].runs[0].prompt, draft)
  assert.equal(await box.inputValue(), '')
  assert.equal(calls().length, 1)
  assert(calls()[0].input.includes(draft))
  assert(calls()[0].args.includes('read-only'))
  console.log(
    'Home IME, reload, held Enter, double press and exactly one read-only delivery OK',
  )
}

async function choose({ p, state, calls, home, box }) {
  await home.fill(draft)
  await p.locator('.welcome .model').click()
  await p.locator('.model-picker').waitFor()
  assert.equal(await box.inputValue(), draft)
  await p.keyboard.press('Escape')
  await p.locator('.model-picker').waitFor({ state: 'hidden' })
  const db = await state()
  assert.equal(db.tasks.length, 1)
  assert.equal(db.tasks[0].draft, draft)
  assert.equal(db.tasks[0].runs.length, 0)
  assert.deepEqual(calls(), [])
}

async function attach({ p, state, calls, home, box }) {
  await home.fill('看下这张图')
  // Preview, then leave the drop area without creating a task or submitting it.
  await home.evaluate((el) => {
    const data = new DataTransfer()
    data.items.add(new File(['not read'], 'preview.png', { type: 'image/png' }))
    el.dispatchEvent(
      new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: data }),
    )
  })
  await p.getByText('松开添加图片', { exact: true }).waitFor({ timeout: 2000 })
  assert.equal((await state()).tasks.length, 0)
  assert.equal(await home.inputValue(), '看下这张图')
  await home.evaluate((el) => el.dispatchEvent(new DragEvent('dragleave', { bubbles: true })))
  await p.locator('.dropzone').waitFor({ state: 'detached' })
  assert(await home.evaluate((el) => el === document.activeElement))
  await home.evaluate((el) => {
    const data = new DataTransfer()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 6
    const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), (c) =>
      c.charCodeAt(0),
    )
    data.items.add(new File([bytes], 'test.png', { type: 'image/png' }))
    data.setData('text/plain', '，确认比例')
    el.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }),
    )
  })
  await p.locator('.attachments img').first().waitFor()
  assert.equal(await box.inputValue(), '看下这张图，确认比例')
  const db = await state()
  assert.equal(db.tasks.length, 1)
  assert.equal(db.tasks[0].attachments.length, 1)
  assert.equal(db.tasks[0].draft, await box.inputValue())
  assert.equal(db.tasks[0].runs.length, 0)
  assert.deepEqual(calls(), [])
}

async function unavailable({ p, home, state, box, calls }) {
  const message = '明天碰面再决定'
  await p.locator('.welcome .login-note').waitFor()
  await home.fill(message)
  assert.equal(await p.locator('.welcome .model').innerText(), '设置模型')
  await p.locator('.welcome .model').click()
  await p.locator('.preferences').waitFor()
  await p.keyboard.press('Escape')
  await p.locator('.preferences').waitFor({ state: 'hidden' })
  assert.equal(await home.inputValue(), message)
  await home.press('Enter')
  await home.press('Control+Enter')
  assert(await p.locator('.welcome .send').isDisabled())
  assert.equal((await state()).startDraft, message)
  assert.equal((await state()).tasks.length, 0)
  if (process.argv.includes('--capture')) {
    fs.mkdirSync(path.resolve('.local-data/screens'), { recursive: true })
    await p.screenshot({
      path: path.resolve('.local-data/screens/start-offline.png'),
      scale: 'css',
    })
  }
  await p.locator('.welcome .example').click()
  await box.waitFor()
  const db = await state()
  assert.equal(db.tasks.length, 2)
  const discussion = db.projects.find((x) => x.discussion)
  const unsent = db.tasks.find((x) => x.pid === discussion.id)
  assert.notEqual(db.current, unsent.id)
  assert(!(await box.inputValue()).includes(message))
  await p.locator('#task-' + unsent.id).click()
  await p.locator('#task-' + unsent.id + '.active').waitFor()
  assert.equal(await box.inputValue(), message)
  assert.deepEqual(calls(), [])
  console.log(
    'Unavailable CLIs block Enter, sample stays separate and original draft restored OK',
  )
}

// Hold CLI discovery across a reload. Quit while both pages are still waiting
// for their first snapshot, then let the worker finish its ordinary shutdown.
async function closeDuringStartup() {
  const { dir, app } = await launch(
    [
      'const fs = require("node:fs")',
      'const name = require("node:path").basename(process.argv[1])',
      'fs.appendFileSync(__dirname+"/"+name+".hits",process.argv.includes("--version")?"v":"!")',
      'const deadline = Date.now() + 4200',
      'function check() {',
      '  if (!fs.existsSync(__dirname+"/release") && Date.now() < deadline) return setTimeout(check, 20)',
      '  console.log("fixture")',
      '}',
      'check()',
    ].join('\n'),
  )
  const release = () => fs.writeFileSync(path.join(dir, 'release'), '')
  const hits = ['agy', 'claude', 'codex'].map((name) => path.join(dir, name + '.hits'))
  let closed = false
  try {
    const p = await app.firstWindow()
    const deadline = Date.now() + 3000
    while (!hits.every((file) => fs.existsSync(file)) && Date.now() < deadline) await wait(20)
    assert(
      hits.every((file) => fs.existsSync(file)),
      'Waiting for version probes',
    )
    await p.reload()
    assert.equal(await p.locator('.welcome textarea').count(), 0)
    const workers = await app.evaluate(
      ({ app }) => app.getAppMetrics().filter((x) => x.name === 'Blackboard tasks').length,
    )
    assert.equal(workers, 1)
    const closing = app.waitForEvent('close', { timeout: 9000 })
    await app.evaluate(({ app }) => app.quit())
    release()
    await closing
    closed = true
    for (const file of hits) assert.equal(fs.readFileSync(file, 'utf8'), 'v')
    console.log('Reload and quit during CLI discovery, one worker and one probe per CLI OK')
  } finally {
    if (!closed) {
      release()
      await app.close().catch(() => {})
    }
  }
}

async function run() {
  await closeDuringStartup()
  await fresh(cancelFirstTask)
  await fresh(send)
  await fresh(choose)
  await fresh(attach)
  await fresh(unavailable, true)
  console.log(
    'First model picker and clipboard image with caption keep the original unsent draft OK',
  )
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
