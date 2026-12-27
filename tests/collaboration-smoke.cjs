// Local CLI fixtures exercise the real renderer, process, Git and project-test paths.
const { _electron } = require('playwright-core')
const { writeCli, desktopEnv } = require('./fixture-cli.cjs')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

;(async () => {
  const storage = path.resolve('.local-data/checks')
  fs.mkdirSync(storage, { recursive: true })
  const dir = fs.mkdtempSync(path.join(storage, 'collab-ui-'))
  const plan = JSON.stringify({
    dispatch: [
      {
        provider: 'claude',
        id: 'test',
        instruction: '新增失败测试',
        after: [],
        files: ['export.test.mjs'],
      },
      {
        provider: 'codex',
        id: 'export',
        instruction: '实现账单导出',
        after: [],
        files: ['export.mjs'],
      },
      {
        provider: 'codex',
        id: 'review',
        instruction: '检查导出与测试',
        after: ['test', 'export'],
        readonly: true,
      },
    ],
  })
  const bin = String.raw`#!/usr/bin/env node
if(process.argv.includes('--version')){console.log('fixture');process.exit()}
const fs=require('node:fs')
const provider=require('node:path').basename(process.argv[1])
const raw=fs.readFileSync(0,'utf8')
const input=raw.trim().split('本轮要求\n').at(-1).trim()
fs.appendFileSync(__dirname+'/calls',provider+' '+input+'\n')
function reply(text){
 console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}))
 console.log(JSON.stringify({type:'turn.completed'}))
}
if(provider==='claude' && input.startsWith('独立审阅当前改动')) {
 if(!process.argv.includes('dontAsk'))process.exit(3)
 fs.writeFileSync(__dirname+'/review-input',raw)
 console.log(JSON.stringify({type:'result',result:'审阅结束，金额边界有遗漏。'}))
 process.exit(0)
}
if(provider==='claude' && input.includes('补充一份导出说明')){
 if(!process.argv.includes('acceptEdits'))process.exit(3)
 fs.writeFileSync('说明.md','在账单页点击导出。')
 console.log(JSON.stringify({type:'result',result:'已补充发布说明。'}))
 process.exit(0)
}
if(provider==='claude') {console.error('限流，请稍后重试');process.exit(1)}
if(input==='实现账单导出'){
 if(!process.argv.includes('workspace-write'))process.exit(2)
 setTimeout(()=>{
   fs.writeFileSync('export.mjs','export default 100\n')
   reply('已实现导出。')
 },450)
}else if(input==='新增失败测试'){
 fs.writeFileSync('export.test.mjs',"import test from 'node:test';test('receipt',()=>{throw Error('amount-mismatch')})\n")
 reply('已新增导出测试。')
}else if(input==='检查导出与测试'){
 if(!process.argv.includes('read-only') || !fs.existsSync('export.test.mjs') || !fs.existsSync('export.mjs'))process.exit(3)
 reply('**金额单位需要统一**，见 \x60export.mjs\x60。')
}else reply(${JSON.stringify(plan)})
`
  const tools = new Map(['claude', 'codex', 'agy'].map((name) => [name, writeCli(dir, name, bin)]))
  const env = desktopEnv(dir)
  const app = await _electron.launch({
    args: env.DESK_APP ? [] : ['.'],
    executablePath: env.DESK_APP,
    env,
    timeout: 25000,
  })
  try {
    const page = await app.firstWindow()
    page.setDefaultTimeout(16000)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    const invoke = (action) => page.evaluate((action) => window.desk.invoke({ action }), action)
    const screens = path.resolve('.local-data/screens')
    fs.mkdirSync(screens, { recursive: true })
    const capture = (name) =>
      page.screenshot({
        path: path.join(screens, 'review-' + name + '.png'),
        scale: 'css',
        animations: 'disabled',
      })
    const shot = (name) =>
      page.screenshot({ path: path.join(dir, name + '.png'), scale: 'css' })
    await page.locator('.open-project').waitFor()
    const initial = await invoke('sample')
    for (const name of ['claude', 'codex'])
      assert.equal(initial.tools[name].path, tools.get(name))
    const original = initial.tasks[0]
    assert(original.branch)
    fs.writeFileSync(
      path.join(original.dir, 'AGENTS.md'),
      'never-add-rule-contents-automatically\n',
    )
    await page.reload()
    const box = page.locator('.compose textarea')
    await page.getByTitle('查看下轮上下文').click()
    await page
      .locator('.usage-panel')
      .getByText(/项目说明 .*AGENTS.md/)
      .waitFor()
    await page.keyboard.press('Escape')
    await box.fill('请实现账单导出、补上测试，再检查边界。')
    await box.press('Enter')
    await page.locator('.change-agent').waitFor()
    const first = (await invoke('get')).tasks[0]
    assert.equal(first.runs.filter((r) => r.state === '已完成').length, 1)
    assert.equal(first.runs.find((r) => r.state === '失败').provider, 'claude')
    const history = page.locator('.step-toggle').first()
    assert.match(await history.innerText(), /当时改动.*独立步骤 · 未合入/s)
    await history.click()
    await page.locator('.step-file').filter({ hasText: 'export.mjs' }).click()
    await page.locator('.step-preview').getByText(/export default 100/).waitFor()
    await capture('step-isolated')
    await history.click()
    await page.getByText('仅提交工作树改动').click()
    await page
      .locator('dialog[open]')
      .getByText(/仍有步骤的改动未合入/)
      .waitFor()
    await page.getByText('取消', { exact: true }).click()
    await page.locator('.change-agent').click()
    await page.locator('.retry-menu').getByText('改派给 Codex').waitFor()
    await page
      .locator('.retry-menu')
      .evaluate((el) => Promise.all(el.parentElement.getAnimations().map((a) => a.finished)))
    await shot('retry')
    await page.locator('.retry-menu').getByText('改派给 Codex').click()
    await page.locator('.result .fix-tests').waitFor()
    const after = (await invoke('get')).tasks[0]
    assert.equal(after.runs.length, 3)
    assert(after.runs.every((r) => r.state === '已完成' && r.provider === 'codex'))
    assert(after.runs.some((r) => r.mode === '审阅'))
    assert.equal(after.test.state, '失败')
    assert.equal(fs.readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n').length, 5)
    assert.equal(await page.locator('article .question').count(), 1)
    assert.match(await history.innerText(), /当时改动 · 2 步/)
    assert.doesNotMatch(await history.innerText(), /未合入/)
    await history.click()
    assert.equal(await page.locator('.step-group').count(), 2)
    await page.locator('.step-file').filter({ hasText: 'export.test.mjs' }).click()
    await page.locator('.step-preview').getByText(/amount-mismatch/).waitFor()
    await capture('step-merged')
    await history.click()
    await box.fill('保留这条草稿')
    await page.locator('.result .fix-tests').click()
    await page.waitForFunction(() =>
      document.querySelector('.compose textarea').value.includes('amount-mismatch'),
    )
    assert((await box.inputValue()).includes('保留这条草稿'))
    const visible = page.locator('article > .message').last()
    await visible.hover()
    await visible.getByTitle('记到黑板').click()
    await page.locator('.board-panel strong').getByText('金额单位需要统一').waitFor()
    await shot('board')
    const board = await invoke('get')
    assert(board.tasks[0].board.includes('金额单位需要统一'))
    assert(board.detail.context.includes('金额单位需要统一'))
    await page.getByTitle('任务详情').click()
    await page.getByText('重命名任务').click()
    const name = page.getByLabel('任务名称')
    await name.fill('导出金额边界')
    await name.press('Enter')
    await page.locator('.tab').getByText('导出金额边界').waitFor()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(860, 600))
    await box.fill('只看金额边界')
    const change = page.getByRole('button', { name: '换人审查', exact: true })
    await change.waitFor()
    const hint = page.locator('.tools .review-help')
    assert.match(await hint.textContent(), /Codex 参与写入/)
    assert.equal(await change.getAttribute('aria-describedby'), await hint.getAttribute('id'))
    await change.hover()
    await hint.waitFor({ timeout: 2200 })
    await page.keyboard.press('Escape')
    await hint.waitFor({ state: 'hidden', timeout: 2200 })
    await capture('author')
    await change.click()
    const picker = page.locator('.model-picker')
    await picker.waitFor()
    // Only Claude is eligible and has no saved preference yet, so the picker
    // opens straight into Claude's model list without an extra click.
    assert.equal(await picker.getAttribute('data-view'), 'provider')
    await picker.locator('#model-options[aria-label="Claude 可选型号"]').waitFor()
    assert.equal(await picker.locator('.provider-row[data-provider=codex]').count(), 0)
    await picker.locator('.model-row:enabled').first().click()
    const review = page.getByRole('button', { name: '发送审查', exact: true })
    await review.waitFor()
    assert.match(await hint.textContent(), /仅发给 Claude/)
    assert.equal(await box.inputValue(), '只看金额边界')
    assert.equal(await page.locator('.direct-recipients').count(), 0)
    assert(!fs.existsSync(path.join(dir, 'review-input')))
    await capture('choice')
    const final = await invoke('get')
    await page.getByTitle('查看下轮上下文').click()
    const panel = page.locator('.context-panel')
    await panel.getByText('看审查资料').click()
    await panel
      .locator('.context-sources')
      .getByText(/部分改动缺少原始要求/)
      .waitFor()
    await panel.getByText('只读审查', { exact: true }).waitFor()
    assert.doesNotMatch(await panel.innerText(), /独立审查/)
    assert.match(await panel.innerText(), /部分改动缺少原始要求/)
    assert.equal(await panel.locator('.context-access').innerText(), '只读')
    const summary = await panel.locator('.context-sources').innerText()
    assert.match(summary, /1 条原始要求/)
    assert.match(summary, /测试失败/)
    assert.match(summary, /未附历史回复/)
    assert.doesNotMatch(summary, /近期对话/)
    assert(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await capture('proof')
    await panel.locator('.context-raw summary').click()
    const evidence = await panel.locator('.context-text').textContent()
    assert.notEqual(evidence, final.detail.context)
    assert.equal(final.tasks[0].provider, 'claude')
    assert.equal(final.tasks[0].direct, undefined)
    assert.equal(evidence.split('请实现账单导出、补上测试，再检查边界。').length, 2)
    assert.match(evidence, /金额单位需要统一/)
    assert.match(evidence, /项目测试 [^\n]*失败/)
    assert.doesNotMatch(evidence, /thread-log\.md|已实现导出。|已新增导出测试。|未验证处理/)
    await page.keyboard.press('Escape')
    assert.equal(final.tasks[0].runs.length, 3)
    assert.equal(final.tasks[0].branch, original.branch)
    assert.equal(
      await page.locator('.box').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      true,
    )
    await review.click()
    await page.getByText('审阅结束，金额边界有遗漏。').waitFor()
    const reviewed = (await invoke('get')).tasks[0]
    const raw = fs.readFileSync(path.join(dir, 'review-input'), 'utf8')
    assert(raw.includes(evidence))
    assert.match(raw, /本次审阅要求\n只看金额边界/)
    assert.doesNotMatch(raw, /thread-log\.md|已实现导出。|已新增导出测试。/)
    assert.equal(reviewed.runs.length, 4)
    assert.equal(reviewed.runs.at(-1).provider, 'claude')
    assert.equal(reviewed.runs.at(-1).mode, '审阅')
    assert.equal(reviewed.direct, undefined)
    // Remove only the two unassigned edits from this disposable fixture.
    // All remaining files now have a known writer. Never reuse the stale test.
    const guide = path.join(original.dir, 'AGENTS.md')
    assert.equal(fs.readFileSync(guide, 'utf8'), 'never-add-rule-contents-automatically\n')
    fs.unlinkSync(guide)
    const fromGit = require('node:child_process').execFileSync(
      'git',
      ['show', 'HEAD:rotation.ts'],
      { cwd: original.dir, windowsHide: true },
    )
    fs.writeFileSync(path.join(original.dir, 'rotation.ts'), fromGit)
    await page.reload()
    await review.waitFor()
    assert.match(await hint.textContent(), /Codex 参与写入/)
    await page.getByText('审查针对旧版').waitFor()
    await page.getByTitle('查看下轮上下文').click()
    await panel.getByText('看审查资料').click()
    await panel
      .locator('.context-sources')
      .getByText(/未附历史回复/)
      .waitFor()
    await panel.getByText('独立审查', { exact: true }).waitFor()
    const complete = await panel.innerText()
    assert.doesNotMatch(complete, /部分改动缺少原始要求/)
    assert.match(complete, /1 条原始要求/)
    assert.match(complete, /测试已过期/)
    await capture('complete')
    await page.keyboard.press('Escape')
    await page.locator('.direct-recipients').waitFor({ state: 'hidden' })
    assert.equal((await invoke('get')).tasks[0].runs.length, 4)
    // A later author must not make the original writer eligible to certify the whole result.
    await page.evaluate(
      async ({ id, model }) => {
        await window.desk.invoke({ action: 'model', id, provider: 'claude', model })
        await window.desk.invoke({ action: 'single', id, value: 'yes' })
      },
      { id: original.id, model: initial.tools.claude.catalog[0].label },
    )
    await page.reload()
    await box.fill('补充一份导出说明，写入说明.md')
    await box.press('Enter')
    await page.getByText('已补充发布说明。', { exact: false }).first().waitFor()
    await page.locator('.send:not(.stopping)').waitFor()
    await page.evaluate(
      (id) => window.desk.invoke({ action: 'single', id, value: 'no' }),
      original.id,
    )
    await page.reload()
    await page.locator('.tools .review-wait').waitFor()
    const updated = (await invoke('get')).tasks[0]
    assert.deepEqual(updated.runs.at(-1).files, ['说明.md'])
    const priorCalls = fs.readFileSync(path.join(dir, 'calls'), 'utf8')
    const draft = '先核对说明与实际行为'
    await box.fill(draft)
    const reason = page.locator('.tools .review-wait')
    assert.match(await reason.innerText(), /配置审查/)
    assert.match(await hint.textContent(), /暂无其他可用模型。打开设置/)
    assert.equal(await reason.getAttribute('aria-describedby'), await hint.getAttribute('id'))
    assert.equal(await reason.getAttribute('aria-haspopup'), 'dialog')
    assert.match(await hint.textContent(), /Codex、Claude 参与写入/)
    assert.equal(await page.locator('.send-review').count(), 0)
    await capture('waiting')
    await page.getByTitle('查看全部改动').click()
    await page.locator('.side .filetitle').waitFor()
    await require('./composer-layout.cjs')(page)
    await page.locator('.tools .agency').click()
    await page.locator('.tools .agency[aria-pressed=false]:enabled').waitFor()
    await capture('waiting-diff')
    await require('./composer-layout.cjs')(page)
    await reason.click()
    await page.locator('dialog[open]').waitFor()
    await page.keyboard.press('Escape')
    await page.locator('dialog[open]').waitFor({ state: 'hidden' })
    assert.equal(await box.inputValue(), draft)
    assert.equal(fs.readFileSync(path.join(dir, 'calls'), 'utf8'), priorCalls)
    assert(
      await page
        .locator('.result .delivery')
        .first()
        .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    )
    assert.equal(await page.locator('.compose .send:enabled').count(), 1)
    console.log('No independent reviewer after two writers, draft and normal send preserved')
    assert.deepEqual(errors, [])
    console.log('Parallel failure, reassignment, read-only review, notes and logs OK', dir)
  } catch (e) {
    await app
      .windows()[0]
      ?.screenshot({ path: path.join(dir, 'failure.png'), scale: 'css' })
      .catch(() => {})
    console.error('Evidence', dir)
    throw e
  } finally {
    await app.close()
  }
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
