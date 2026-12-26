// Run only in the disposable Windows suite. Block a real file replacement
// without changing permissions, touching the user's profile or filling a volume.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { _electron } = require('playwright-core')
const { writeCli, desktopEnv } = require('./fixture-cli.cjs')

const fixture = String.raw`#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
if(process.argv.includes('--version')){console.log('fixture');process.exit()}
const input=fs.readFileSync(0,'utf8')
fs.appendFileSync(path.join(__dirname,'calls'), 'x')
if(!process.argv.includes('read-only') || !input.includes('帮我检查阅读计划')) process.exit(2)
if(input.includes('中断这次任务')){
 setTimeout(()=>process.exit(3),20000)
 return
}
const next = input.includes('需要在周末安排哪些章节？')
if(next) {
 const until=Date.now()+18000
 while(!fs.existsSync(path.join(__dirname,'release'))) {
   if(Date.now()>until)process.exit(3)
   Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20)
 }
}
const text=next?'周六看第一章，周日看第二章。':'阅读计划已检查。'
console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}))
console.log(JSON.stringify({type:'turn.completed'}))
`
async function occupied(dir, file, check) {
  const target = path.resolve(dir, file)
  assert(target.startsWith(dir + path.sep))
  assert(fs.lstatSync(target).isFile())
  assert.equal(fs.realpathSync(target), target)
  const held = target + '.fixture'
  assert(!fs.existsSync(held))
  fs.renameSync(target, held)
  try {
    fs.mkdirSync(target)
    try {
      await check()
    } finally {
      fs.rmdirSync(target)
    }
  } finally {
    fs.renameSync(held, target)
  }
}

async function saved(file, value) {
  const deadline = Date.now() + 8000
  while (Date.now() < deadline) {
    const { tasks, current } = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (tasks.find((t) => t.id === current)?.draft === value) return
    await delay(30)
  }
  assert.fail('草稿未能写入测试目录')
}

async function run() {
  assert.equal(process.platform, 'win32')
  assert.equal(process.env.DESK_TEST, '1')
  assert.equal(process.env.DESK_APP, path.resolve('dist/windows/Blackboard.exe'))
  assert(fs.lstatSync(path.resolve('../.suite-owner')).isFile())
  const base = path.resolve('.local-data/checks')
  fs.mkdirSync(base, { recursive: true })
  const dir = fs.mkdtempSync(path.join(base, 'saving-'))
  const bin = writeCli(dir, 'codex', fixture)
  for (const name of ['claude', 'agy'])
    writeCli(dir, name, '#!/usr/bin/env node\nprocess.exit(1)')
  const count = () =>
    fs.existsSync(path.join(dir, 'calls')) ? fs.statSync(path.join(dir, 'calls')).size : 0
  const app = await _electron.launch({
    executablePath: process.env.DESK_APP,
    env: desktopEnv(dir),
    timeout: 25000,
  })
  try {
    const data = path.dirname(await app.evaluate(({ app }) => app.getPath('userData')))
    assert.equal(path.dirname(data), path.resolve('.local-data'))
    assert.match(path.basename(data), /^smoke-\d+-[a-f0-9]{8}$/)
    const p = await app.firstWindow()
    p.setDefaultTimeout(12000)
    const errors = []
    p.on('pageerror', (err) => errors.push(err.message))
    const db = () => p.evaluate(() => window.desk.invoke({ action: 'get' }))
    const box = p.locator('.compose textarea')
    await p.locator('.start-choice').first().click()
    await box.waitFor()
    assert.equal((await db()).tools.codex.path, bin)
    const prompt = '帮我检查阅读计划'
    await box.fill(prompt)
    const file = path.join(data, 'state.json')
    await saved(file, prompt)
    const [before] = (await db()).tasks
    await occupied(data, 'state.json', async () => {
      await box.press('Enter')
      await p
        .locator('.error')
        .getByText(/未发送/)
        .waitFor()
      const [now] = (await db()).tasks
      assert.equal(now.id, before.id)
      assert.equal(now.title, before.title)
      assert.equal(now.draft, prompt)
      assert.equal(now.runs.length, 0)
      assert.equal(await box.inputValue(), prompt)
      assert.equal(await p.locator('.send.stopping').count(), 0)
      assert.equal(count(), 0)
    })
    await p.reload()
    await box.waitFor()
    assert.equal(await box.inputValue(), prompt)
    assert.equal(count(), 0)
    await box.press('Enter')
    await p.getByText('阅读计划已检查。', { exact: true }).waitFor()
    assert.equal(count(), 1)
    assert.equal((await db()).tasks[0].runs.length, 1)
    assert.equal(await box.inputValue(), '')
    assert.deepEqual(errors, [])
    console.log(
      'Blocked Windows index replacement: no CLI, draft intact on reload, one explicit send OK',
    )
    await p.evaluate(() => {
      Object.defineProperty(navigator.clipboard, 'writeText', {
        configurable: true,
        value: async (text) => {
          window.testCopy = text
        },
      })
    })
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setSize(860, 600)
    })
    const next = '需要在周末安排哪些章节？'
    const draft = '下一条先保留这份草稿'
    const answer = '周六看第一章，周日看第二章。'
    await box.fill(next)
    await box.press('Enter')
    await p.locator('.send.stopping').waitFor()
    for (let i = 0; i < 200 && count() < 2; i++) await delay(25)
    assert.equal(count(), 2)
    async function cancelQuit() {
      // Provoke the native before-quit handler but answer its dialog inside
      // this test process. No real dialog or Windows clipboard is needed.
      await app.evaluate(({ app, dialog }) => {
        app.quitPrompt = undefined
        dialog.showMessageBoxSync = (options) => {
          app.quitPrompt = options
          return 2
        }
        app.quit()
      })
      let prompt
      for (let i = 0; i < 400 && !prompt; i++) {
        await delay(25)
        prompt = await app.evaluate(({ app }) => app.quitPrompt)
      }
      assert.equal(prompt?.cancelId, 2)
      assert.match(prompt?.message || '', /未保存/)
    }
    const notice = p.locator('.save-notice')
    const retry = notice.getByText('重试保存', { exact: true })
    await occupied(data, 'state.json', async () => {
      fs.writeFileSync(path.join(dir, 'release'), 'ok', { flag: 'wx' })
      await notice.waitFor()
      await p.getByText(answer, { exact: true }).waitFor()
      assert((await db()).saveIssue)
      await box.fill(draft)
      await box.press('F8')
      assert.equal(await p.locator('.next-task').count(), 0)
      await box.press('Enter')
      assert.equal(await box.inputValue(), draft)
      assert(await p.locator('.send').isDisabled())
      assert.equal(count(), 2)
      const screens = path.resolve('.local-data/screens')
      fs.mkdirSync(screens, { recursive: true })
      await p.screenshot({ path: path.join(screens, 'saving.png'), scale: 'css' })
      assert(
        await notice.evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth &&
            el.getBoundingClientRect().bottom <
              document.querySelector('.compose').getBoundingClientRect().top,
        ),
      )
      await notice.getByRole('button', { name: '复制待存文本' }).click()
      await notice.getByText('已复制').waitFor()
      const copied = await p.evaluate(() => window.testCopy)
      for (const value of [next, answer, draft]) assert(copied.includes(value))
      assert(!copied.includes('帮我检查阅读计划'))
      assert(!copied.includes('先选两本书') && !copied.includes('阅读计划已检查。'))
      assert(!copied.includes('issue.md') && !copied.includes('thread-log.md'))
      await retry.click()
      await notice.getByText('记录仍未保存').waitFor()
      assert.equal(count(), 2)
      await cancelQuit()
      assert.equal(await box.inputValue(), draft)
      assert((await db()).saveIssue)
    })
    await retry.evaluate((el) => {
      el.click()
      el.click()
    })
    await notice.waitFor({ state: 'hidden' })
    await p.locator('.compose textarea:focus').waitFor()
    assert.equal(count(), 2)
    assert.equal(await box.inputValue(), draft)
    const after = await db()
    assert.equal(after.saveIssue, undefined)
    assert.equal(after.tasks[0].runs.at(-1).answer, answer)
    await saved(file, draft)
    await p.reload()
    await box.waitFor()
    assert.equal(await box.inputValue(), draft)
    await p.getByText(answer, { exact: true }).waitFor()
    assert.equal(count(), 2)
    assert.deepEqual(errors, [])
    console.log(
      'Final save blocked: reply readable, copy scoped, quit cancellable, retry twice without another CLI OK',
    )
    // A task can acquire an unsaved result *after* the first quit check,
    // as the worker stops its CLI. Stay open and let the user recover it.
    const interrupted = '中断这次任务'
    await box.fill(interrupted)
    await box.press('Enter')
    await p.locator('.send.stopping').waitFor()
    for (let i = 0; i < 200 && count() < 3; i++) await delay(25)
    assert.equal(count(), 3)
    assert.equal((await db()).saveIssue, undefined)
    await occupied(data, 'state.json', async () => {
      await cancelQuit()
      await notice.waitFor()
      await p.waitForFunction(
        (text) => document.querySelector('.compose textarea')?.value === text,
        interrupted,
      )
      assert.equal((await db()).tasks[0].runs.at(-1).state, '已中断')
    })
    await retry.click()
    await notice.waitFor({ state: 'hidden' })
    await saved(file, interrupted)
    assert.equal(count(), 3)
    assert.deepEqual(errors, [])
    console.log(
      'Failure during quit cancellation: interrupted task and draft visible, manual local save OK',
    )
  } finally {
    await app
      .evaluate(({ dialog }) => {
        dialog.showMessageBoxSync = () => 1
      })
      .catch(() => {})
    await app.close()
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
