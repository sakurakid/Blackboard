// Execute the unpacked program outside the repository. Use its normal desktop
// profile in the temporary copy so persistence and the instance lock are real.
const fs = require('node:fs')
const { setTimeout: delay } = require('node:timers/promises')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const assert = require('node:assert/strict')
const { _electron } = require('playwright-core')
const { portableEnv, writeCli } = require('./fixture-cli.cjs')
const { entries } = require('../scripts/copy-tree.cjs')
const { inventory } = require('../scripts/portable.cjs')
const { version } = require('../package.json')

const [current, previous] = process.argv.slice(2)
const temp = process.cwd()
const fixture = path.join(temp, '本地 CLI')
const text = '小黑板离线验收'
const result = '本地讨论已完成'
const draft = '保留这条未发送的草稿'
const cli = `#!/usr/bin/env node
const args = process.argv.slice(2)
if(args.includes('--version')){console.log('fixture');process.exit()}
if(args[0]==='models'){console.log('gemini-local Local');process.exit()}
if(args[0]==='auth'){console.log('{"loggedIn":true}');process.exit()}
if(args[0]!=='exec')process.exit()
const prompt = require('node:fs').readFileSync(0,'utf8')
if(!args.includes('read-only') || !prompt.includes('${text}'))process.exit(1)
console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'${result}'}}))
console.log(JSON.stringify({type:'turn.completed'}))
`
const bin = {}
fs.mkdirSync(fixture)
for (const name of ['codex', 'claude', 'agy']) bin[name] = writeCli(fixture, name, cli)
const env = portableEnv(fixture)

async function run(dir, expected, first) {
  const executablePath = path.join(dir, 'Blackboard.exe')
  console.log('Starting', expected, first ? 'clean profile' : 'restored profile')
  const app = await _electron.launch({
    executablePath,
    env,
    args: [],
    cwd: dir,
    timeout: 22000,
  })
  try {
    console.log('Checking main window')
    const p = await app.firstWindow()
    p.setDefaultTimeout(14000)
    const info = await app.evaluate(({ app, Notification }) => {
      // Keep the real profile and instance lock, but never send a system toast.
      Notification.isSupported = () => false
      return {
        version: app.getVersion(),
        data: app.getPath('userData'),
      }
    })
    assert.equal(info.version, expected)
    assert.equal(info.data, path.join(dir, '.local-data', 'desktop', 'userData'))
    const state = () => p.evaluate(() => window.desk.invoke({ action: 'get' }))
    const box = p.locator('.compose textarea')
    if (first) {
      await p.locator('.start-choice').first().waitFor()
      const { tools } = await state()
      assert.equal(tools.codex.path, bin.codex)
      assert.equal(tools.claude.path, bin.claude)
      assert.equal(tools.google.path, bin.agy)
      const home = p.locator('.welcome textarea')
      if (dir === current) {
        const guide = fs.readFileSync(path.join(dir, '使用说明.txt'), 'utf8')
        assert(guide.includes('Blackboard ' + version))
        assert(guide.includes('首页输入问题，按 Enter 发送，Shift+Enter 换行'))
        for (const label of ['打开项目', '体验本地示例']) {
          assert(guide.includes('「' + label + '」'))
          assert(await p.getByRole('button', { name: label, exact: true }).isVisible())
        }
        assert(await home.isVisible())
        await home.fill('第一行')
        await home.press('Shift+Enter')
        assert.equal(await home.inputValue(), '第一行\n')
        assert.equal((await state()).tasks.length, 0)
        console.log('Packaged instructions and first launch controls match')
      }
      const firstInput = (await home.count()) ? home : box
      if (firstInput === box) await p.locator('.start-choice').first().click()
      await firstInput.fill(text)
      await firstInput.press('Enter')
      await p.getByText(result, { exact: true }).first().waitFor()
      await box.fill(draft)
      await p.waitForFunction(async (draft) => {
        const db = await window.desk.invoke({ action: 'get' })
        return db.tasks[0]?.draft === draft
      }, draft)
    } else {
      await p.getByText(result, { exact: true }).first().waitFor()
      assert.equal(await box.inputValue(), draft)
      console.log('Checking single instance')
      execFileSync(executablePath, [], {
        env,
        cwd: dir,
        stdio: 'ignore',
        windowsHide: true,
        timeout: 10000,
      })
      assert.equal(app.windows().length, 1)
      const task = (await state()).tasks[0]
      assert.equal(task.draft, draft)
      assert.equal(task.runs.length, 1)
      assert.equal(task.runs[0].answer, result)
    }
  } finally {
    console.log('Closing isolated app')
    await app.close()
  }
}

async function check() {
  assert(fs.existsSync(path.join(current, 'Blackboard.exe')))
  assert(!fs.existsSync(path.join(current, '.local-data')))
  if (previous) {
    console.log('Checking old distribution')
    const older = inventory(previous)
    const metadata = JSON.parse(
      fs.readFileSync(path.join(previous, 'resources/app/package.json'), 'utf8'),
    )
    const upgrade = path.join(temp, '原地 升级')
    fs.mkdirSync(upgrade)
    for (const { source } of older) {
      const dest = path.join(upgrade, path.relative(previous, source))
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.copyFileSync(source, dest, fs.constants.COPYFILE_EXCL)
    }
    await run(upgrade, metadata.version, true)
    await delay(400)
    const record = path.join(upgrade, '.local-data', 'desktop', 'state.json')
    const before = fs.readFileSync(record)
    for (const { source, file, directory } of entries(current)) {
      const dest = path.join(upgrade, file)
      if (directory) fs.mkdirSync(dest, { recursive: true })
      else {
        // Windows can release Electron subprocess handles just after the main window exits.
        const deadline = Date.now() + 5000
        for (;;) {
          try {
            fs.copyFileSync(source, dest)
            break
          } catch (e) {
            if (
              !['EBUSY', 'EPERM', 'EACCES', 'UNKNOWN'].includes(e.code) ||
              Date.now() >= deadline
            )
              throw e
            await delay(100)
          }
        }
      }
    }
    assert.deepEqual(fs.readFileSync(record), before)
    await run(upgrade, version, false)
    console.log(
      'In-place upgrade, history, draft and instance lock OK',
      metadata.version,
      '->',
      version,
    )
  }
  await run(current, version, true)
  await run(current, version, false)
  console.log('Fresh ZIP, offline CLI, persistence and second launch OK', version)
}
check().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
