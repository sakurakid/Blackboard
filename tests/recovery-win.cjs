// A disposable instrumented copy exits its own utility process at a known
// request. Never target an OS process by name or by a previously saved PID.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawn, spawnSync } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')
const { _electron } = require('playwright-core')
const { inventory } = require('../scripts/portable.cjs')
const { copyTree } = require('../scripts/copy-tree.cjs')
const { writeCli, desktopEnv } = require('./fixture-cli.cjs')

const driver = String.raw`#!/usr/bin/env node
if(process.argv.includes('--version')){console.log('fixture');process.exit()}
const fs=require('node:fs')
const {spawn}=require('node:child_process')
const input=fs.readFileSync(0,'utf8')
if(!input.includes('整理周末阅读计划')||!process.argv.includes('read-only'))process.exit(4)
fs.appendFileSync(__dirname+'/invoked','x')
const finish=__dirname+'/release'
const code=[
  "const fs=require('node:fs')",
  "fs.writeFileSync(process.argv[1]+'/grandchild',String(process.pid))",
  "const deadline=Date.now()+25000",
  "function run(){if(Date.now()>deadline||fs.existsSync(process.argv[1]+'/release'))return;setTimeout(run,50)}",
  "run()"
].join('\n')
spawn(process.execPath,['-e',code,__dirname],{stdio:'ignore',windowsHide:true})
fs.writeFileSync(__dirname+'/cli',String(process.pid))
console.log(JSON.stringify({type:'response.output_text.delta',delta:'先核对章节，再安排时间。'}))
const deadline=Date.now()+25000
function run(){if(Date.now()>deadline||fs.existsSync(finish))return;setTimeout(run,50)}
run()
`

async function until(check, msg, timeout = 7000) {
  const end = Date.now() + timeout
  while (!(await check())) {
    assert(Date.now() < end, msg)
    await delay(40)
  }
}
function observe(file) {
  if (!fs.existsSync(file)) return false
  const raw = fs.readFileSync(file, 'utf8')
  if (!raw) return false
  const pid = Number(raw)
  assert(Number.isInteger(pid) && pid > 0)
  try {
    return process.kill(pid, 0)
  } catch (error) {
    if (error.code === 'ESRCH') return false
    throw error
  }
}
async function run() {
  assert.equal(process.platform, 'win32')
  assert.equal(process.env.DESK_TEST, '1')
  assert.equal(process.env.DESK_APP, path.resolve('dist/windows/Blackboard.exe'))
  assert(fs.lstatSync(path.resolve('../.suite-owner')).isFile())
  const base = path.resolve('.local-data/checks')
  const screens = path.resolve('.local-data/screens')
  fs.mkdirSync(base, { recursive: true })
  fs.mkdirSync(screens, { recursive: true })
  const dir = fs.mkdtempSync(path.join(base, 'recovery-'))
  const file = (name) => path.join(dir, name)
  const text = (name) => (fs.existsSync(file(name)) ? fs.readFileSync(file(name), 'utf8') : '')
  const logs = () => text('workers').trim().split(/\r?\n/).filter(Boolean)
  const live = () => ['cli', 'grandchild'].map((name) => observe(file(name)))
  const windows = file('dist/windows')
  const src = path.dirname(process.env.DESK_APP)
  inventory(src)
  copyTree(src, windows)
  inventory(windows)
  const nonce = randomUUID()
  const worker = path.join(windows, 'resources/app/out/main/worker.js')
  fs.appendFileSync(
    worker,
    [
      '',
      ';{',
      '  const diagFS=require("node:fs")',
      '  diagFS.appendFileSync(' + JSON.stringify(file('workers')) + ',process.pid+"\\n")',
      '  process.parentPort.on("message", ({data:{c}})=>{',
      '    if(c && c.value===' + JSON.stringify(nonce) + ') process.exit(89)',
      '  })',
      '}',
      '',
    ].join('\n'),
  )
  const bins = ['codex', 'agy', 'claude'].map((name) => writeCli(dir, name, driver))
  const env = desktopEnv(dir)
  const app = await _electron.launch({
    executablePath: path.join(windows, 'Blackboard.exe'),
    env,
    timeout: 25000,
  })
  const initial = app.process()
  const p = await app.firstWindow()
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  p.setDefaultTimeout(10000)
  const shot = (name) =>
    p.screenshot({ path: path.join(screens, 'lost-' + name + '.png'), scale: 'css' })
  const invoke = (c) => p.evaluate((c) => window.desk.invoke(c), c)
  const state = () => invoke({ action: 'get' })
  const fail = async () => {
    await invoke({ action: 'get', value: nonce }).catch(() => null)
    await p.waitForFunction(
      () =>
        document.body.innerText.includes('工作进程') || !!document.querySelector('.reconnect'),
    )
  }
  // This process belongs to the test runner, outside the app's job.
  const sentinel = spawn(process.execPath, ['-e', 'setTimeout(()=>{},90000)'], {
    windowsHide: true,
    stdio: 'ignore',
  })
  const release = () => fs.writeFileSync(file('release'), 'done')
  try {
    const data = path.dirname(await app.evaluate(({ app }) => app.getPath('userData')))
    assert.equal(path.dirname(data), file('.local-data'))
    assert.match(path.basename(data), /^smoke-\d+-[a-f0-9]{8}$/)
    const index = path.join(data, 'state.json')
    const saved = () => JSON.parse(fs.readFileSync(index, 'utf8'))
    const box = p.locator('.compose textarea')
    await p.locator('.start-choice').first().click()
    await box.waitFor()
    const db = await state()
    const id = db.current
    assert.deepEqual(
      ['codex', 'google', 'claude'].map((k) => db.tools[k].path),
      bins,
    )
    await box.fill('整理周末阅读计划')
    await box.press('Enter')
    await until(() => live().every(Boolean), '没有启动临时子进程')
    await p.getByText('先核对章节', { exact: false }).first().waitFor()
    const task = (await state()).tasks.find((task) => task.id === id)
    assert.equal(task.runs[0].state, '执行中')
    const draft = '读到第七章，保留这段后续问题'
    await box.fill(draft)
    await until(() => saved().tasks[0].draft === draft, '没有持久化草稿')
    const opening = app.waitForEvent('window', { timeout: 8000 })
    await p.evaluate((id) => window.desk.openRun(id), task.runs[0].id)
    const inspector = await opening
    await inspector.locator('.inspector').waitFor({ timeout: 8000 })
    assert.equal(logs().length, 1)
    await fail()
    await delay(400)
    console.log(
      'After utility exit',
      JSON.stringify({
        drivers: live(),
        starts: logs().length,
        oldState: (await inspector.locator('body').innerText()).includes('执行中'),
        invocations: text('invoked').length,
      }),
    )
    await until(() => !live().some(Boolean), '工作进程退出后仍有 CLI 或孙进程', 1600)
    assert.equal(sentinel.exitCode, null)
    assert(!text('release'))
    await shot('midway')
    const reconnect = p.locator('.reconnect')
    await reconnect.waitFor()
    await inspector.locator('.offline').waitFor({ timeout: 6500 })
    assert(!/执行中|正在回复/.test(await inspector.locator('body').innerText()))
    assert.equal(await p.locator('.compose,.spin').count(), 0)
    assert.equal(await inspector.locator('.spin').count(), 0)
    assert.equal(logs().length, 1)
    await p.evaluate(() =>
      Object.defineProperty(navigator.clipboard, 'writeText', {
        configurable: true,
        value: async (value) => {
          window.copied = value
        },
      }),
    )
    await p.getByRole('button', { name: '复制文字' }).click()
    const visible = await p.locator('.offline-copy pre').textContent()
    assert(visible.includes(draft))
    assert(visible.includes('整理周末阅读计划'))
    assert(visible.includes('先核对章节'))
    assert.equal(await p.evaluate(() => window.copied), visible)
    assert(!visible.includes(dir))
    for (const c of [
      { action: 'draft', id, value: '旧界面修改' },
      { action: 'send', id },
      { action: 'get' },
      { action: 'test', id },
      { action: 'merge', id },
    ]) {
      await assert.rejects(invoke(c), /工作进程不可用/)
    }
    await assert.rejects(inspector.evaluate(() => window.desk.invoke({ action: 'reconnect' })))
    await p.keyboard.press('F8')
    await p.keyboard.press('Control+n')
    await delay(100)
    assert.equal(logs().length, 1)
    assert.equal(saved().tasks[0].draft, draft)
    assert.equal(text('invoked'), 'x')

    // Only this test's own state file may move, and only for the duration of
    // a failed load. Never create a blank index in place of the missing one.
    release()
    await until(() => !live().some(Boolean), '模拟进程没有按约定结束')
    const backup = index + '.aside'
    fs.renameSync(index, backup)
    try {
      await reconnect.click()
      await p.locator('.offline [role=alert]').waitFor()
      assert.equal(logs().length, 2)
      assert(!fs.existsSync(index))
      assert.equal(await p.locator('.offline-copy pre').textContent(), visible)
      await assert.rejects(state(), /工作进程不可用/)
      assert.equal(logs().length, 2)
      await shot('retry')
    } finally {
      fs.renameSync(backup, index)
    }
    await p.evaluate(async () => {
      document.querySelector('.reconnect').click()
      const a = await Promise.all([
        window.desk.invoke({ action: 'reconnect' }),
        window.desk.invoke({ action: 'reconnect' }),
      ])
      if (!a[0].current || a[0].current !== a[1].current) throw Error('载入结果不一致')
    })
    await box.waitFor()
    await inspector.getByText('已中断', { exact: false }).first().waitFor({ timeout: 7000 })
    assert.equal(logs().length, 3)
    assert.equal(await box.inputValue(), draft)
    const current = (await state()).tasks.find((t) => t.id === id)
    assert.equal(current.runs.length, 1)
    assert.equal(current.runs[0].state, '已中断')
    assert.equal(text('invoked'), 'x')
    assert.equal(await p.locator('.recovered').count(), 1)
    await p.locator('.recovered summary').click()
    const restored = await p.locator('.recovered pre').textContent()
    assert(restored.includes('先核对章节'))
    assert(!restored.includes(draft))
    await shot('restored')
    await p.getByRole('button', { name: '清除这份副本' }).click()

    // Simulate a second disconnect before the next draft can reach disk.
    await box.fill(nonce)
    await reconnect.waitFor()
    assert.equal(saved().tasks[0].draft, draft)
    assert((await p.locator('.offline-copy pre').textContent()).includes(nonce))
    await reconnect.click()
    await box.waitFor()
    assert.equal(await box.inputValue(), draft)
    await p.locator('.recovered summary').click()
    assert((await p.locator('.recovered pre').textContent()).includes(nonce))
    assert.equal(logs().length, 4)
    await box.fill('载入后可以继续编辑')
    await until(() => saved().tasks[0].draft === '载入后可以继续编辑', '重新载入后无法保存')
    const main = await app.browserWindow(p)
    await main.evaluate((win) => win.minimize())
    await until(() => main.evaluate((win) => win.isMinimized()), '主窗口没有最小化')
    await fail()
    assert(await main.evaluate((win) => win.isMinimized()))
    await main.evaluate((win) => win.restore())
    await reconnect.waitFor()
    await p.reload()
    await reconnect.waitFor()
    assert.equal(logs().length, 4)
    await reconnect.click()
    await box.waitFor()
    assert.equal(await box.inputValue(), '载入后可以继续编辑')
    assert.equal(await p.locator('.recovered').count(), 0)
    assert.equal(logs().length, 5)
    assert.equal(text('invoked'), 'x')
    console.log(
      'Recovery verified',
      JSON.stringify({
        starts: logs().length,
        invocations: text('invoked').length,
        oldControls: false,
        missingIndex: true,
        retainedDraft: true,
        drivers: live(),
      }),
    )
    const guard = path.join(path.dirname(worker), 'Blackboard.Job.exe')
    const bytes = fs.readFileSync(guard)
    const before = fs.readFileSync(index)
    assert.equal(await p.evaluate(() => window.desk.savedText()), undefined)
    await fail()
    const view = p.locator('.saved-text pre')
    try {
      // This private copy has already saved a task. Reject the binary
      // even when its size is unchanged, and don't touch the saved index.
      const changed = Buffer.from(bytes)
      changed[changed.length - 1] ^= 1
      fs.writeFileSync(guard, changed)
      await reconnect.click()
      await view.waitFor()
      assert.match(await view.textContent(), /载入后可以继续编辑/)
      assert.match(await view.textContent(), /整理周末阅读计划/)
      assert.match(await p.locator('.offline h1').innerText(), /保护未就绪/)
      assert.match(await p.locator('.offline p').first().innerText(), /版本不一致/)
      assert.equal(await p.locator('.compose').count(), 0)
      await assert.rejects(state(), /工作进程不可用/)
      assert.deepEqual(fs.readFileSync(index), before)
      assert.equal(await p.locator('.offline-copy').count(), 1)
      await shot('blocked')
    } finally {
      fs.writeFileSync(guard, bytes)
    }
    await reconnect.click()
    await box.waitFor()
    assert.equal(await box.inputValue(), '载入后可以继续编辑')
    assert.equal(text('invoked'), 'x')
    await app.close()

    // An early EOF before the acknowledgement must make no assignment.
    const handshake = spawnSync(guard, [], {
      input: nonce + '\n',
      encoding: 'utf8',
      windowsHide: true,
      timeout: 3000,
    })
    assert.equal(handshake.status, 2)
    assert.equal(handshake.stdout.trim(), 'ready ' + nonce)

    // First launch without the component: no calls, no empty state
    // written. Repair the copy, then explicitly request a fresh start.
    fs.renameSync(guard, guard + '.away')
    const fresh = await _electron.launch({
      executablePath: path.join(windows, 'Blackboard.exe'),
      env,
      timeout: 25000,
    })
    const child = fresh.process()
    try {
      const page = await fresh.firstWindow()
      page.setDefaultTimeout(9000)
      await page.getByText('后台保护未就绪', { exact: false }).first().waitFor()
      const first = path.dirname(await fresh.evaluate(({ app }) => app.getPath('userData')))
      assert.equal(path.dirname(first), file('.local-data'))
      assert(!fs.existsSync(path.join(first, 'state.json')))
      assert.equal(text('invoked'), 'x')
      fs.renameSync(guard + '.away', guard)
      await page.locator('.reconnect').click()
      await page.locator('.start-choice').first().click()
      const composer = page.locator('.compose textarea')
      await composer.waitFor()
      fs.unlinkSync(file('release'))
      await composer.fill('整理周末阅读计划')
      await composer.press('Enter')
      await until(
        () => text('invoked') === 'xx' && live().every(Boolean),
        '未启动新的模拟 CLI 及后代',
      )
      const exe = path.join(windows, 'Blackboard.exe')
      assert.equal(await fresh.evaluate(() => process.execPath), exe)
      fs.writeFileSync(file('active-worker'), logs().at(-1))
      assert(observe(file('active-worker')))
      const started = Date.now()
      // Windows Playwright may return a cmd wrapper. Have this exact
      // temporary Electron main process terminate itself, never the wrapper.
      const closed = fresh.waitForEvent('close', { timeout: 7500 })
      await fresh.evaluate((_, expected) => {
        if (process.execPath !== expected || process.env.DESK_TEST !== '1')
          throw Error('非临时测试程序')
        setImmediate(() => process.kill(process.pid, 'SIGKILL'))
      }, exe)
      await closed
      await until(
        () => !observe(file('active-worker')) && !live().some(Boolean),
        '主进程退出后工作进程或命令仍未结束',
        3000,
      )
      assert.equal(sentinel.exitCode, null)
      assert(!text('release'))
      console.log(
        'Job verified',
        JSON.stringify({
          mainExitMs: Date.now() - started,
          drivers: live(),
          sentinel: true,
          readOnly: true,
          noAck: true,
          missing: true,
          mismatch: true,
        }),
      )
    } finally {
      release()
      if (child.exitCode === null && !child.killed) await fresh.close().catch(() => {})
    }
    await require('./recovery-many-win.cjs').verifyConcurrentRecovery({
      dir,
      windows,
      screens,
      nonce,
      until,
      observe,
      sentinel,
    })
    assert.deepEqual(errors, [])
  } catch (err) {
    await shot('error').catch(() => {})
    throw err
  } finally {
    release()
    if (sentinel.exitCode === null) sentinel.kill()
    if (initial.exitCode === null) await app.close()
    await until(() => !live().some(Boolean), '模拟进程没有退出')
    inventory(src)
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
