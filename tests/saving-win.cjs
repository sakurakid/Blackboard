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
console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'阅读计划已检查。'}}))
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
  } finally {
    await app.close()
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
