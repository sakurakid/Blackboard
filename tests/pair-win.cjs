// Explicit assignment, local mock executables only. The normal release build
// gets a fresh private profile through the Windows suite.
const { _electron } = require('playwright-core')
const { writeCli, desktopEnv } = require('./fixture-cli.cjs')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

;(async () => {
  const storage = path.resolve('.local-data/checks')
  const screens = path.resolve('.local-data/screens')
  fs.mkdirSync(storage, { recursive: true })
  fs.mkdirSync(screens, { recursive: true })
  const dir = fs.mkdtempSync(path.join(storage, 'pair-ui-'))
  const cli = String.raw`#!/usr/bin/env node
if(process.argv.includes('--version')){console.log('fixture');process.exit()}
const fs=require('node:fs'),path=require('node:path')
const name=path.basename(process.argv[1])
const request=fs.readFileSync(0,'utf8')
const log=__dirname+'/calls'
const index=fs.existsSync(log)?fs.readFileSync(log,'utf8').trim().split('\n').length:0
fs.appendFileSync(log,name+'\n')
fs.writeFileSync(__dirname+'/request-'+index,request)
function reply(text){
 if(name==='claude')console.log(JSON.stringify({type:'result',result:text}))
 else {
 console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}))
 console.log(JSON.stringify({type:'turn.completed'}))
 }
}
if(index===0&&name==='claude'&&process.argv.includes('acceptEdits')){
 fs.writeFileSync('升级说明.md','在设置里选择升级，然后重新启动。')
 reply('已写入升级说明。所有旧版本都已验证。')
}else if((index===1||index===2)&&name==='codex'&&process.argv.includes('read-only')){
 if(!fs.readFileSync('升级说明.md','utf8').includes('选择升级'))process.exit(5)
 if(index===1){console.error('服务繁忙，复核没有完成');process.exit(2)}
 reply('缺少升级前的备份步骤。建议先备份配置，再点击升级。')
}else if(index===3&&name==='codex'&&process.argv.includes('workspace-write')){
 reply('还需要提供实际的安装包。')
}else{console.error('unexpected request');process.exit(4)}
`
  const tools = new Map(['claude', 'codex', 'agy'].map((p) => [p, writeCli(dir, p, cli)]))
  const env = desktopEnv(dir)
  const app = await _electron.launch({
    args: env.DESK_APP ? [] : ['.'],
    executablePath: env.DESK_APP,
    env,
    timeout: 25000,
  })
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const shot = (name) =>
    page.screenshot({
      path: path.join(screens, 'pair-' + name + '.png'),
      scale: 'css',
      animations: 'disabled',
    })
  const invoke = (action) => page.evaluate((action) => window.desk.invoke({ action }), action)
  const calls = () =>
    fs.existsSync(path.join(dir, 'calls'))
      ? fs.readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n')
      : []
  try {
    page.setDefaultTimeout(18000)
    await page.locator('.open-project').waitFor()
    const sample = await invoke('sample')
    for (const p of ['codex', 'claude']) assert.equal(sample.tools[p].path, tools.get(p))
    const created = await page.evaluate(
      (id) => window.desk.invoke({ action: 'new', id, value: '升级说明' }),
      sample.tasks[0].pid,
    )
    const task = created.tasks.find((x) => x.id === created.current)
    assert(!task.branch)
    const active = page.locator('#task-' + task.id + '.active')
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setSize(860, 600),
    )
    await page.reload()
    await page.locator('#task-' + task.id + '.active').waitFor()
    const focus =
      process.argv.includes('--focus') &&
      '检查旧配置的迁移及回滚。' + '检查跨版本兼容性。'.repeat(57)
    if (focus) {
      const heading = page.locator('#project-' + task.pid)
      await heading.click({ button: 'right' })
      await page.getByRole('menuitem', { name: '审查重点…' }).click()
      const dialog = page.locator('dialog[open]')
      await dialog.locator('textarea').fill(focus)
      await dialog.getByRole('button', { name: '保存' }).click()
      await dialog.waitFor({ state: 'hidden' })
    }
    const text = page.locator('.compose textarea')
    const add = page.getByTitle('添加附件', { exact: true })
    const menu = page.locator('.attachment-menu')
    const entry = menu.getByText('指定执行和复核', { exact: true })
    const bar = page.locator('.pair-recipients')
    const actor = bar.getByLabel('执行人', { exact: true })
    const reviewer = bar.getByLabel('复核人', { exact: true })
    const swap = bar.getByTitle('互换执行人和复核人')
    const request = '编写升级说明，提醒用户先备份配置。'
    const next = '请保留这条新草稿'
    const ready = () => page.locator('.compose .send:enabled:not(.stopping)').waitFor()
    const verify = async (a, b) => {
      await page.waitForFunction(
        ([a, b]) => {
          const list = document.querySelectorAll('.pair-recipients select')
          return (
            list.length === 2 && list[0].value === a && list[1].value === b && !list[0].disabled
          )
        },
        [a, b],
      )
      assert.equal(await actor.inputValue(), a)
      assert.equal(await reviewer.inputValue(), b)
      assert(await bar.evaluate((el) => el.clientWidth + 1 >= el.scrollWidth))
      assert(
        await page
          .locator('.compose .box')
          .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      )
    }
    await text.fill(request)
    await add.click()
    await entry.waitFor()
    await shot('menu')
    await entry.click()
    await verify('codex', 'claude')
    await swap.evaluate((el) => {
      el.click()
      const text = document.querySelector('.compose textarea')
      text.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      )
    })
    await verify('claude', 'codex')
    await ready()
    assert.equal(await text.inputValue(), request)
    assert.deepEqual(calls(), [])
    await bar.getByLabel('取消分工').click()
    await bar.waitFor({ state: 'hidden' })
    assert.equal(await text.inputValue(), request)
    await add.click()
    await entry.click()
    await verify('codex', 'claude')
    await reviewer.selectOption('codex')
    await verify('claude', 'codex')
    await text.fill('只读，请不要动文件')
    await bar.getByText(/当前要求为只读/).waitFor()
    assert(await page.locator('.compose .send').isDisabled())
    await text.press('Enter')
    assert.deepEqual(calls(), [])
    await text.fill(request)
    await ready()
    await page.reload()
    await verify('claude', 'codex')
    assert.equal(await text.inputValue(), request)
    await shot('choice')
    await page.locator('.tools .context-size').click()
    const panel = page.locator('.context-panel')
    await panel.getByText('执行和复核', { exact: true }).waitFor()
    assert.deepEqual(await panel.locator('.context-access').allInnerTexts(), [
      '执行 · 可写',
      '复核 · 只读',
    ])
    assert.deepEqual(
      await panel
        .locator('.context-recipient')
        .evaluateAll((rows) => rows.map((row) => row.dataset.provider)),
      ['claude', 'codex'],
    )
    assert(await panel.evaluate((el) => el.clientWidth + 1 >= el.scrollWidth))
    const fit = async (target) => {
      const result = await target.evaluate((el) => {
        const outer = el.closest('.float')
        const area = outer.getBoundingClientRect()
        const rect = el.getBoundingClientRect()
        return {
          cut: Math.ceil(
            Math.max(
              0,
              area.top - rect.top,
              rect.bottom - area.bottom,
              area.bottom - innerHeight,
              -area.top,
            ),
          ),
          overflow: Math.max(0, outer.scrollWidth - outer.clientWidth),
        }
      })
      assert.deepEqual(result, { cut: 0, overflow: 0 })
    }
    if (focus) {
      const section = panel.locator('.focus-material')
      await section.getByText('附带项目重点 · 仅发给复核人').waitFor()
      assert.equal(await section.locator('.focus-text').innerText(), focus)
      assert(await section.getByRole('checkbox', { name: '本轮附带项目重点' }).isChecked())
      await fit(section)
    }
    const summary = panel.locator('.context-raw summary')
    await fit(summary)
    const left = (await panel.boundingBox()).x
    await shot('context')
    await summary.click()
    await panel.locator('.context-text').waitFor()
    await page.waitForFunction(() =>
      document.querySelector('.context-panel .context-raw[open]'),
    )
    if (focus)
      assert(
        !(await panel.locator('.context-text').innerText()).includes('检查旧配置的迁移及回滚'),
      )
    await fit(panel.locator('.context-text'))
    assert(Math.abs((await panel.boundingBox()).x - left) < 1)
    await shot('material')
    await page.keyboard.press('Escape')
    assert.deepEqual(calls(), [])
    await text.press('Enter')
    await page.locator('.compose .send.stopping').waitFor()
    await text.fill(next)
    const retry = page.getByRole('button', { name: '只重试复核' })
    await retry.waitFor()
    await active.getByText('复核未完成', { exact: true }).waitFor()
    await shot('retry')
    assert.equal(await page.locator('[aria-label="引用这条意见"]').count(), 0)
    const commit = page.getByText('提交到分支', { exact: true })
    assert(!(await commit.evaluate((el) => el.classList.contains('primary'))))
    await commit.click()
    await page
      .locator('dialog[open]')
      .getByText(/复核未完成。提交只保存/)
      .waitFor()
    await page.getByText('取消', { exact: true }).click()
    assert.deepEqual(calls(), ['claude', 'codex'])
    assert.equal(await text.inputValue(), next)
    await retry.click()
    await page.getByText(/缺少升级前的备份步骤/).waitFor()
    await ready()
    const state = (await invoke('get')).tasks.find((x) => x.id === task.id)
    assert(state.branch && state.dir !== task.dir)
    assert.equal(state.runs.length, 2)
    assert.equal(state.provider, task.provider)
    assert.equal(state.draft, next)
    assert.equal(state.direct, undefined)
    assert.equal(state.runs[0].mode, '修改')
    assert.equal(state.runs[1].mode, '审阅')
    assert.deepEqual(calls(), ['claude', 'codex', 'codex'])
    const first = fs.readFileSync(path.join(dir, 'request-1'), 'utf8')
    if (focus) {
      assert(
        !fs
          .readFileSync(path.join(dir, 'request-0'), 'utf8')
          .includes('检查旧配置的迁移及回滚'),
      )
      assert(first.includes(focus))
    }
    assert(first.includes(request))
    assert(first.includes('在设置里选择升级'))
    assert(first.includes('未验证'))
    assert(!first.includes('所有旧版本都已验证'))
    assert(!first.includes(next))
    assert.equal(first, fs.readFileSync(path.join(dir, 'request-2'), 'utf8'))
    assert.equal(await page.locator('article .question').count(), 1)
    const badge = page.locator('.message:visible .review-badge')
    const inspect = async (label, keyboard) => {
      await badge.filter({ hasText: label }).waitFor()
      assert.equal(await badge.innerText(), label)
      assert.match(await badge.getAttribute('title'), /查看复核要求和资料/)
      assert.equal(
        await badge.evaluate(
          (b) =>
            b.scrollWidth <= b.clientWidth + 1 &&
            b.closest('.by').scrollWidth <= b.closest('.by').clientWidth + 1,
        ),
        true,
      )
      if (keyboard) await badge.press('Enter')
      else await badge.click()
      const data = await page.locator('dialog[open] pre.document').innerText()
      assert(data.includes(request))
      assert(data.includes('在设置里选择升级'))
      assert(!data.includes('所有旧版本都已验证'))
      assert(!data.includes('请在安装前先备份。'))
      assert(!data.includes(next))
      await page.keyboard.press('Escape')
      await page.locator('dialog[open]').waitFor({ state: 'hidden' })
    }
    await inspect('只读复核', true)
    assert.equal(await text.inputValue(), next)
    assert.deepEqual(calls(), ['claude', 'codex', 'codex'])
    assert.equal(
      await page.locator('.work-summary summary').innerText(),
      '查看 Claude 的执行记录',
    )
    assert(!(await commit.evaluate((el) => el.classList.contains('primary'))))
    await shot('review')
    const history = page.locator('.step-toggle')
    assert.match(await history.innerText(), /当时改动 · Claude · 1 个文件/)
    await history.click()
    await page.locator('.step-file').getByText('升级说明.md').click()
    await page.locator('.step-preview').getByText(/在设置里选择升级/).waitFor()
    assert.equal(await page.locator('.work-summary[open]').count(), 0)
    assert.equal(await text.inputValue(), next)
    await shot('step')
    await history.click()
    await page.getByRole('button', { name: '引用这条意见' }).click()
    const opinion = page.locator('.box .opinion')
    await opinion.getByText('Codex 复核', { exact: true }).waitFor()
    assert.match(await opinion.innerText(), /缺少升级前的备份步骤/)
    assert.equal(await text.inputValue(), next)
    await opinion.getByLabel('移除引用').click()
    await opinion.waitFor({ state: 'detached' })
    assert.equal(await text.inputValue(), next)
    assert.deepEqual(calls(), ['claude', 'codex', 'codex'])
    fs.appendFileSync(path.join(state.dir, '升级说明.md'), '请在安装前先备份。')
    await page.reload()
    await inspect('复核针对旧版', false)
    assert.equal(await page.locator('.turn-note.review-wait').count(), 0)
    await commit.click()
    await page
      .locator('dialog[open]')
      .getByText(/上次复核对应旧版本/)
      .waitFor()
    await page.getByText('取消', { exact: true }).click()
    assert.equal(await text.inputValue(), next)
    assert.deepEqual(calls(), ['claude', 'codex', 'codex'])
    assert(!(await commit.evaluate((el) => el.classList.contains('primary'))))
    assert.equal(await retry.count(), 0)
    await shot('changed')
    await text.fill('编写安装包说明')
    await add.click()
    await entry.click()
    await verify('codex', 'claude')
    await text.press('Enter')
    await page
      .locator('.turn-note.review-wait')
      .filter({ hasText: /待复核/ })
      .waitFor()
    assert.match(
      await page.locator('.turn-note.review-wait').last().innerText(),
      /没有可核对的文件/,
    )
    await active.getByText('待复核', { exact: true }).waitFor()
    assert.deepEqual(calls(), ['claude', 'codex', 'codex', 'codex'])
    await shot('waiting')
    await inspect('复核针对旧版', true)
    await page.reload()
    await inspect('复核针对旧版', false)
    assert.deepEqual(calls(), ['claude', 'codex', 'codex', 'codex'])
    assert.deepEqual(errors, [])
    console.log('Pair draft, swap, stale Enter, retry only review and missing files OK')
  } catch (e) {
    await shot('failure').catch(() => {})
    console.log('Pair evidence', dir, errors)
    throw e
  } finally {
    await app.close()
  }
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
