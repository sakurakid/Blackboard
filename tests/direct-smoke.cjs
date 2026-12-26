// Native Windows package with isolated local CLI fixtures. Exercise both the
// no-catalog two-provider case and an asynchronously discovered third CLI.
const { _electron } = require('playwright-core')
const { writeCli, desktopEnv } = require('./fixture-cli.cjs')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

const fixture = String.raw`#!/usr/bin/env node
const path = require('node:path')
const fs = require('node:fs')
const name = path.basename(process.argv[1])
const args = process.argv.slice(2)
if (args.includes('--version')) { console.log('fixture'); process.exit() }
if (args[0] === 'models') { console.log('gemini-local Gemini Local'); process.exit() }
if (args[0] === 'login') { console.log('Logged in'); process.exit() }
if (args[0] === 'usage' || args[0] === 'auth') { console.log('{"loggedIn":true}'); process.exit() }
if (args[0] === 'app-server') process.exit()
const raw = fs.readFileSync(0, 'utf8')
const text = name === 'agy' ? JSON.parse(raw).message.content : raw
if (!text.includes('预约冲突如何处理') || !text.includes('独立回答')) process.exit(4)
if (!args.includes(name === 'agy' ? '--sandbox' : name === 'claude' ? 'dontAsk' : 'read-only')) process.exit(5)
fs.writeFileSync(path.join(__dirname,name + '.call'),text,{flag:'wx'})
if (name === 'codex') {
  console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'对同一资源和时段建立唯一约束，冲突时提示重新选择。'}}))
  console.log(JSON.stringify({type:'turn.completed'}))
} else if (name === 'claude') {
  console.log(JSON.stringify({type:'result',result:'可以先短暂锁定时段，超时自动释放。注意处理支付回调。'}))
} else {
  console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',response:'把预约写入放在事务里，使用条件更新避免重复占位。'}}))
}
`

async function exercise(count) {
  const base = path.resolve('.local-data/checks')
  const screens = path.resolve('.local-data/screens')
  fs.mkdirSync(base, { recursive: true })
  fs.mkdirSync(screens, { recursive: true })
  const root = fs.mkdtempSync(path.join(base, 'direct-ui-'))
  const bins = ['agy', 'codex', 'claude'].map((name) => writeCli(root, name, fixture))
  const env = desktopEnv(root)
  for (const k of ['HOME', 'USERPROFILE', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR']) env[k] = root
  delete env.ANTHROPIC_BASE_URL
  if (count === 3) env.DESK_TEST_ACCOUNTS = '1'
  const app = await _electron.launch({
    args: env.DESK_APP ? [] : ['.'],
    executablePath: env.DESK_APP,
    env,
    timeout: 25000,
  })
  const p = await app.firstWindow()
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  const state = () => p.evaluate(() => window.desk.invoke({ action: 'get' }))
  const shot = (name) => p.screenshot({ scale: 'css', path: path.join(screens, name + '.png') })
  try {
    p.setDefaultTimeout(12000)
    await p.locator('.start-choice').first().waitFor()
    const db = await state()
    assert.deepEqual(
      ['google', 'codex', 'claude'].map((k) => db.tools[k].path),
      bins,
    )
    await p.getByText('直接讨论', { exact: true }).first().click()
    const box = p.locator('.compose textarea')
    const label = count === 2 ? '两家分别回答' : '三家分别回答'
    await p.locator('.starters').getByText(label).click()
    await p.locator('.direct-recipients').waitFor()
    assert.equal(await box.inputValue(), '')
    await box.fill('预约冲突如何处理？请比较可靠性和用户体验。')
    await p.getByTitle('取消本轮指定').click()
    await p.locator('.direct-recipients').waitFor({ state: 'hidden' })
    assert.match(await box.inputValue(), /预约冲突/)
    await p.getByTitle('添加附件', { exact: true }).click()
    await p.locator('.attachment-menu').getByText(label).click()
    await p.locator('.direct-recipients').waitFor()
    const initial = (await state()).tasks[0]
    assert.equal(initial.runs.length, 0)
    assert.equal(initial.direct.providers.length, count)
    await shot('direct-' + count)
    await box.press('Enter')
    await p
      .getByText(/对同一资源和时段建立唯一约束/)
      .first()
      .waitFor()
    await p
      .getByText(/超时自动释放/)
      .first()
      .waitFor()
    if (count === 3)
      await p
        .getByText(/使用条件更新/)
        .first()
        .waitFor()
    await p.locator('.send:not(.stopping)').waitFor()
    const t = (await state()).tasks[0]
    assert(!t.branch && !t.direct && !t.draft)
    assert.equal(t.runs.length, count)
    assert.equal(new Set(t.runs.map((r) => r.provider)).size, count)
    assert(
      t.runs.every((r) => r.state === '已完成' && !r.dispatch?.planner && r.mode === '讨论'),
    )
    assert.equal(await p.locator('.question').count(), 1)
    assert.equal(await p.locator('.answer').count(), count)
    assert.equal(await p.locator('.compose .model').count(), 1)
    assert.deepEqual(errors, [])
    await shot('answers-' + count)
  } catch (e) {
    await shot('direct-error-' + count).catch(() => {})
    console.error('Evidence', root)
    throw e
  } finally {
    await app.close()
  }
}
exercise(2)
  .then(() => exercise(3))
  .then(() =>
    console.log(
      'Two and three independent answers, review-only permissions and original draft OK',
    ),
  )
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
