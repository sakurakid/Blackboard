// One task and a real worktree. Only mock local providers receive the example.
const { _electron } = require('playwright-core')
const { writeCli, desktopEnv } = require('./fixture-cli.cjs')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

const script = String.raw`#!/usr/bin/env node
const fs = require('node:fs')
const name = require('node:path').basename(process.argv[1])
const args = process.argv.slice(2)
if (args.includes('--version')) { console.log('fixture'); process.exit() }
if (args[0] === 'models') {console.log('gemini-local-pro Gemini Pro');process.exit()}
if (args[0] === 'login') {console.log('Logged in');process.exit()}
if (args[0] === 'usage' || args[0] === 'auth') {console.log('{"loggedIn":true}');process.exit()}
if (args[0] === 'app-server')process.exit()
const raw=fs.readFileSync(0,'utf8')
const input=name==='agy'?JSON.parse(raw).message.content:raw
fs.appendFileSync(__dirname+'/calls',name+'\n')
if (name==='claude' && args.includes('acceptEdits')){
  fs.writeFileSync('升级说明.md','# 升级指南\n\n解压到现有目录，覆盖全部文件。\n')
  console.log(JSON.stringify({type:'result',result:'已更新升级说明，新版已验证，可以直接覆盖安装。'}))
}else if(name==='agy' && args.includes('gemini-local-pro')){
  const deny=JSON.parse(args[args.indexOf('--settings')+1]).permissions.deny
  if(!deny.includes('command(*)') || !deny.includes('write_file(*)') || args.includes('accept-edits'))process.exit(12)
  if(!input.includes('独立审阅当前改动') || !input.includes('必须保留用户配置') || !input.includes('覆盖全部文件') || input.includes('新版已验证')) process.exit(15)
  const next=input.includes('再核对一下')
  fs.writeFileSync(__dirname+(next?'/second':'/first'),input,{flag:'wx'})
  const response=next?'仍需补充备份和还原步骤。':'**升级会覆盖用户配置。** 升级说明.md 第 3 行要求覆盖全部文件。请先备份配置，升级后再还原。'
  console.log(JSON.stringify({event:'result', result:{status:'SUCCESS',response}}))
}else process.exit(17)
`

async function run() {
  const base = path.resolve('.local-data/checks'),
    screens = path.resolve('.local-data/screens')
  fs.mkdirSync(base, { recursive: true })
  fs.mkdirSync(screens, { recursive: true })
  const dir = fs.mkdtempSync(path.join(base, 'check-ui-'))
  const bins = ['codex', 'claude', 'agy'].map((k) => writeCli(dir, k, script))
  const env = desktopEnv(dir)
  for (const key of ['HOME', 'USERPROFILE', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR']) env[key] = dir
  delete env.ANTHROPIC_BASE_URL
  env.DESK_TEST_ACCOUNTS = '1'
  const app = await _electron.launch({
    args: env.DESK_APP ? [] : ['.'],
    executablePath: env.DESK_APP,
    env,
    timeout: 25000,
  })
  const p = await app.firstWindow()
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  const shot = (name) =>
    p.screenshot({
      path: path.join(screens, 'quick-' + name + '.png'),
      scale: 'css',
      animations: 'disabled',
    })
  const invoke = (action, id, value) =>
    p.evaluate((c) => window.desk.invoke(c), { action, id, value })
  const read = (name) =>
    fs.existsSync(path.join(dir, name)) ? fs.readFileSync(path.join(dir, name), 'utf8') : ''
  const resize = async (w, h) => {
    await app.evaluate(
      ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h),
      [w, h],
    )
    await p.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
    )
  }
  const box = p.locator('.compose textarea')
  const send = p.locator('.tools .send-review')
  const picker = p.locator('.model-picker')
  const choose = async (name) => {
    await p.locator('.tools .model').click()
    await picker.locator('.rail-list button').filter({ hasText: name }).click()
    await picker.locator('.model-row:enabled').first().click()
    await picker.waitFor({ state: 'hidden' })
  }
  const fit = async () => {
    const metrics = await p.evaluate(() =>
      Array.from(document.querySelectorAll('.box,.tools,.foot,.delivery,.model > span')).map(
        (el) => [el.className, el.clientWidth, el.scrollWidth],
      ),
    )
    for (const [name, width, required] of metrics)
      assert(width + 1 >= required, JSON.stringify(metrics))
    return metrics
  }
  try {
    p.setDefaultTimeout(12500)
    await p.locator('.start-choice').first().waitFor()
    const db = await invoke('sample')
    assert.deepEqual(
      ['codex', 'claude', 'google'].map((k) => db.tools[k].path),
      bins,
    )
    const next = await invoke('new', db.tasks[0].pid, '升级说明')
    const task = next.tasks.find((t) => t.id === next.current)
    await p.reload()
    await p.locator('#task-' + task.id + '.active').waitFor()
    assert.equal(await send.count(), 0)
    await choose('Claude')
    await box.fill('编写升级说明，升级时必须保留用户配置。')
    await box.press('Enter')
    await p.getByText('新版已验证', { exact: false }).first().waitFor()
    await p.getByRole('button', { name: '换人审查' }).waitFor()
    assert.equal(read('calls'), 'claude\n')
    await resize(860, 600)
    await shot('author')
    await choose('Google')
    await p.getByRole('button', { name: '发送审查' }).waitFor()
    assert.equal(await box.inputValue(), '')
    assert.equal(await p.locator('.direct-recipients,.pair-recipients').count(), 0)
    assert.equal(read('calls'), 'claude\n')
    assert.match(await send.getAttribute('title'), /Google.*Gemini/)
    await fit()
    await shot('small')
    await resize(1280, 860)
    await shot('ready')
    await send.click()
    await p.getByText('升级会覆盖用户配置。', { exact: false }).first().waitFor()
    await p.getByText('只读审查', { exact: true }).first().waitFor()
    await send.waitFor()
    assert.equal(read('calls'), 'claude\nagy\n')
    const current = (await invoke('get')).tasks.find((t) => t.id === task.id)
    assert.equal(current.runs.length, 2)
    assert.equal(current.provider, 'google')
    assert.equal(current.runs[1].modelId, 'gemini-local-pro')
    assert.equal(current.runs[1].mode, '审阅')
    assert.equal(current.direct, undefined)
    assert(read('first').includes('只读，审阅当前改动'))
    assert.equal(await p.locator('article .question').count(), 1)
    const badge = p.getByRole('button', { name: '只读审查', exact: true })
    await badge.click()
    await p
      .locator('dialog[open]')
      .getByText('只读，审阅当前改动', { exact: false })
      .first()
      .waitFor()
    await p.keyboard.press('Escape')
    await p.locator('dialog[open]').waitFor({ state: 'hidden' })
    await shot('answer')
    await resize(860, 600)
    await box.fill('再核对一下恢复步骤')
    // IME, a fast model selection and a premature Enter must not submit.
    await p.locator('.tools .model').click()
    await picker.locator('.rail-list button').filter({ hasText: 'Claude' }).click()
    await picker
      .locator('.model-row:enabled')
      .first()
      .evaluate((el) => {
        el.click()
        const editor = document.querySelector('.compose textarea')
        for (const flags of [{ isComposing: true }, { keyCode: 229 }, {}])
          editor.dispatchEvent(
            new KeyboardEvent('keydown', {
              bubbles: true,
              cancelable: true,
              key: 'Enter',
              ...flags,
            }),
          )
      })
    await picker.waitFor({ state: 'hidden' })
    await p.locator('.send-note').filter({ hasText: '未发送' }).waitFor()
    assert.equal(read('calls'), 'claude\nagy\n')
    assert.equal(await box.inputValue(), '再核对一下恢复步骤')
    await send.waitFor()
    assert.match(await send.innerText(), /换人审查/)
    await choose('Google')
    await fit()
    await send.click()
    await p.getByText('仍需补充备份和还原步骤。').first().waitFor()
    assert.equal(read('calls'), 'claude\nagy\nagy\n')
    assert(read('second').includes('再核对一下恢复步骤'))
    assert(!read('second').includes('升级会覆盖用户配置。'))
    await invoke('talk')
    await p.reload()
    await box.waitFor()
    assert.equal(await send.count(), 0)
    assert.deepEqual(errors, [])
    console.log(
      'Claude to Gemini in place: empty review, exact model, IME, focus prompt, no duplicate requests or author claims OK',
    )
  } catch (e) {
    await shot('error').catch(() => {})
    console.log('Quick review test', dir, errors)
    throw e
  } finally {
    await app.close()
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
