// All model calls use local CLIs. No login, credentials or provider traffic.
const { waitForDesk } = require('./wait-for-desk.cjs')
const assert = require('node:assert/strict')
const { _electron } = require('playwright-core')
const fs = require('node:fs')
const path = require('node:path')
const { desktopEnv, writeCli } = require('./fixture-cli.cjs')
const { mock } = require('./usage-fixture.cjs')

async function run() {
  const base = path.resolve('.local-data/checks'),
    screens = path.resolve('.local-data/screens')
  for (const dir of [base, screens]) fs.mkdirSync(dir, { recursive: true })
  const root = fs.mkdtempSync(path.join(base, 'partner-test-'))
  const mode = (value) => fs.writeFileSync(path.join(root, 'mode'), 'partner-' + value)
  mode('start')
  const bins = ['codex', 'agy', 'claude'].map((name) => writeCli(root, name, mock))
  const env = desktopEnv(root)
  for (const key of ['HOME', 'USERPROFILE', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME']) env[key] = root
  env.DESK_TEST_ACCOUNTS = '1'
  delete env.ANTHROPIC_BASE_URL
  const scale =
    Number(process.argv.find((arg) => /^--(100|125|150|175|200)$/.test(arg))?.slice(2) ?? 125) /
    100
  const app = await _electron.launch({
    executablePath: env.DESK_APP || path.resolve('dist/windows/Blackboard.exe'),
    args: ['--force-device-scale-factor=' + scale],
    env,
    timeout: 25000,
  })
  try {
    const p = await app.firstWindow(),
      errors = []
    p.setDefaultTimeout(12000)
    p.on('pageerror', (error) => errors.push(error.message))
    const state = () => p.evaluate(() => window.desk.invoke({ action: 'get' }))
    const capture = async (name) => {
      await p.mouse.move(50, 20)
      await p.screenshot({
        path: path.join(screens, name + '.png'),
        animations: 'disabled',
        scale: 'css',
      })
    }
    const size = (x, y) =>
      app.evaluate(
        ({ BrowserWindow }, [x, y]) => BrowserWindow.getAllWindows()[0].setSize(x, y),
        [x, y],
      )
    const footer = p.locator('footer .quota-entry')
    const third = footer.locator('[data-provider=partner]')
    const amounts = footer.locator('.quota-value')
    const panel = p.locator('.account-overview')
    const refresh = async (value) => {
      mode(value)
      await footer.click()
      await panel.getByTitle('刷新本机账号与额度').click()
      // The first frame can still have the pre-click enabled state. Check the
      // worker after the ordered IPC request, then its renderer acknowledgement.
      await waitForDesk(p, '刷新本机账号和型号', (db) => !db.refreshing)
      await panel.locator('button[title^=刷新]:enabled').waitFor()
      await p.keyboard.press('Escape')
    }
    const contained = async () =>
      assert(
        await footer.evaluate((el) => {
          const b = el.getBoundingClientRect(),
            left = document.querySelector('footer>button').getBoundingClientRect()
          return (
            el.scrollWidth <= el.clientWidth + 1 &&
            b.left > left.right &&
            b.right <= innerWidth &&
            b.bottom <= innerHeight &&
            b.top >= document.querySelector('main').getBoundingClientRect().bottom
          )
        }),
        '底栏溢出',
      )
    const sent = () => {
      const file = path.join(root, 'sent.jsonl')
      if (!fs.existsSync(file)) return []
      return fs
        .readFileSync(file, 'utf8')
        .trim()
        .split('\n')
        .map((s) => JSON.parse(s))
    }
    await third.filter({ hasText: '39%' }).waitFor()
    await footer.locator('[data-provider=codex]').filter({ hasText: '62%' }).waitFor()
    const db = await state()
    assert.deepEqual(
      ['codex', 'google', 'claude'].map((k) => db.tools[k].path),
      bins,
    )
    assert.deepEqual(await amounts.allTextContents(), ['62%', '76%', '39%'])
    assert.equal(await p.evaluate(() => devicePixelRatio), scale)
    await footer.click()
    await panel
      .locator('[data-provider=partner] .quota-families')
      .getByText(/Sonnet/)
      .first()
      .waitFor()
    assert.equal(await panel.locator('.quota-families button').count(), 0)
    assert.equal((await state()).tasks.length, 0)
    await p.keyboard.press('Escape')
    await p.locator('.start-choice').first().click()
    const input = p.locator('.compose textarea'),
      send = p.locator('.tools .send')
    const draft = '先讨论方案和取舍，列出需要进一步核实的假设。'
    await input.fill(draft)
    await size(860, 600)
    await contained()
    await footer.click()
    await panel
      .locator('[data-provider=partner]')
      .getByText('组内型号共用', { exact: true })
      .waitFor()
    const group = panel.locator('[data-provider=partner]')
    assert.deepEqual(await group.locator('.meter b').allTextContents(), ['39%', '71%'])
    assert.equal(await group.locator('.quota-families button').count(), 2)
    await capture('partner-overview')
    assert(
      await panel.evaluate((el) => {
        const popup = el.closest('.float')
        return (
          popup.scrollHeight <= popup.clientHeight + 1 &&
          popup.scrollWidth <= popup.clientWidth + 1
        )
      }),
      '三组额度和未登录提示要完整显示',
    )
    assert.deepEqual(await group.locator('.quota-families .grow').allInnerTexts(), [
      'Claude Opus 5.5',
      'Claude Sonnet 5.5',
    ])
    const opus = group.locator('.quota-families button').filter({ hasText: 'Opus' })
    await capture('quota-families')
    assert.equal(await opus.locator('small').innerText(), '2 档')
    await opus.click()
    const scope = p.getByRole('combobox', { name: '已定位型号' })
    await scope.waitFor()
    assert.equal(await scope.inputValue(), 'Claude Opus 5.5')
    assert.equal(await scope.getAttribute('aria-activedescendant'), null)
    await scope.press('Enter')
    await scope.press('Enter')
    assert.equal(await p.locator('.model-row').count(), 2)
    assert.equal((await state()).tasks[0].direct, undefined)
    assert.equal(await input.inputValue(), draft)
    await capture('quota-preview')
    assert(
      await p
        .locator('.quota-preview')
        .evaluate((el) => el.clientHeight < 210 && el.scrollHeight <= el.clientHeight + 1),
    )
    await scope.press('Escape')
    await group.locator('.quota-families button:focus').waitFor()
    assert(await opus.evaluate((el) => el === document.activeElement))
    await opus.click()
    await scope.press('ArrowDown')
    mode('gone')
    await p.getByTitle('刷新型号和额度').click()
    await p.getByText('额度或型号已变化，请返回额度面板重新选择').waitFor()
    await scope.press('Enter')
    assert.equal((await state()).tasks[0].direct, undefined)
    await p.getByRole('button', { name: '返回额度面板' }).click()
    await panel.waitFor()
    assert(await panel.evaluate((el) => el.contains(document.activeElement)))
    await p.keyboard.press('Escape')
    await refresh('start')
    await third.filter({ hasText: '39%' }).waitFor()
    await footer.click()
    await opus.click()
    await scope.press('ArrowDown')
    await scope.press('ArrowDown')
    await scope.press('Enter')
    const scoped = p.locator('.partner-recipients')
    await scoped.locator('select').waitFor()
    assert.equal(await scoped.locator('select').inputValue(), 'claude-opus-low')
    assert.equal(sent().length, 0)
    await footer.click()
    await group
      .locator('.quota-families [aria-current=true]')
      .filter({ hasText: 'Opus' })
      .waitFor()
    assert.equal(await panel.locator('[aria-current=true]').count(), 1)
    assert.equal(await group.locator('.quota-families button').count(), 0)
    await p.keyboard.press('Escape')
    await scoped.getByRole('button', { name: '取消本轮指定' }).click()
    const model = p.getByTitle('切换模型'),
      picker = p.locator('.model-picker')
    await model.click()
    const claudeRow = picker.locator('.provider-row[data-provider=claude].blocked')
    await claudeRow.waitFor()
    assert.match(await claudeRow.innerText(), /未登录/)
    await claudeRow.locator('.provider-partner-entry').click()
    const rows = picker.locator('.model-row[data-route=partner]')
    assert.equal(await rows.count(), 2)
    await capture('partner-menu')
    await rows.filter({ hasText: 'Claude Opus' }).click()
    const bar = p.locator('.partner-recipients'),
      select = bar.locator('select')
    await select.waitFor()
    assert.equal(await select.inputValue(), 'claude-opus-high')
    await select.selectOption('claude-opus-low')
    await p.waitForFunction(
      () => document.querySelector('.partner-recipients select')?.title === 'claude-opus-low',
    )
    await capture('partner-choice')
    const context = p.getByTitle('查看下轮上下文')
    await context.click()
    const preview = p.getByRole('dialog', { name: '本轮上下文' })
    const receiver = preview.locator('.context-recipient')
    await receiver.waitFor()
    assert.match(await receiver.innerText(), /Claude Opus 5.5 \(Low\)/)
    assert.match(await receiver.innerText(), /反重力/)
    assert.equal(await receiver.locator('.context-access').innerText(), '只读')
    assert.equal(
      await receiver.locator('.context-model').getAttribute('title'),
      'claude-opus-low',
    )
    assert.doesNotMatch(await preview.innerText(), /Codex|可写/)
    await capture('context-partner')
    // The worker can receive a different local model list while the preview is open.
    const readWhileOpen = async (value) => {
      mode(value)
      await p.evaluate(() => window.desk.invoke({ action: 'syncAccounts', value: 'force' }))
      await waitForDesk(p, '刷新本机账号和型号', (db) => !db.refreshing)
    }
    await readWhileOpen('gone')
    await preview.locator('.context-warning').waitFor()
    assert.equal(await preview.locator('.context-access').textContent(), '待确认')
    assert.doesNotMatch(await preview.innerText(), /Codex|可写/)
    await readWhileOpen('start')
    await receiver.getByText('只读').waitFor()
    await p.keyboard.press('Escape')
    assert(await context.evaluate((el) => document.activeElement === el))
    assert.equal(await input.inputValue(), draft)
    assert.equal(sent().length, 0)
    await bar.getByRole('button', { name: '取消本轮指定' }).click()
    await model.click()
    const search = picker.getByPlaceholder('搜索模型…')
    // Live search-refresh target disappearance: target a Claude model in a mixed
    // query, remove it via refresh while Gemini stays, and verify Enter is a no-op.
    await search.fill('high')
    const targeted = picker.locator('.model-row[data-target]')
    await targeted.waitFor()
    while (!/Claude/.test(await targeted.innerText())) await search.press('ArrowDown')
    const beforeDisappear = (await state()).tasks[0]
    mode('gone')
    await p.getByTitle('刷新型号和额度').click()
    await waitForDesk(p, '刷新本机账号和型号', (db) => !db.refreshing)
    await picker.locator('.model-row').filter({ hasText: 'Claude Opus' }).waitFor({ state: 'detached' })
    assert.equal(await search.getAttribute('aria-activedescendant'), null)
    assert.equal(await picker.locator('.model-row[data-target]').count(), 0)
    await search.press('Enter')
    assert.equal((await state()).tasks[0].provider, beforeDisappear.provider)
    assert.equal((await state()).tasks[0].modelId, beforeDisappear.modelId)
    assert.equal((await state()).tasks[0].direct, undefined)
    await p.locator('.model-picker').waitFor()
    mode('start')
    await p.getByTitle('刷新型号和额度').click()
    await waitForDesk(p, '刷新本机账号和型号', (db) => !db.refreshing)
    await p.locator('button[title="刷新型号和额度"]:enabled').waitFor()
    await search.fill('claude-sonnet-high')
    await picker.locator('.model-row').filter({ hasText: 'Claude Sonnet' }).waitFor()
    await search.press('Enter')
    await select.waitFor()
    assert.equal(await select.inputValue(), 'claude-sonnet-high')
    await refresh('zero')
    await bar.getByText(/用尽/).waitFor()
    assert(await send.isDisabled())
    await input.press('Enter')
    await refresh('gone')
    await bar.getByText(/未提供/).waitFor()
    assert.equal(await third.count(), 0)
    assert.equal(await input.inputValue(), draft)
    assert(await send.isDisabled())
    await refresh('tiny')
    await third.filter({ hasText: '<1%' }).waitFor()
    assert(await send.isEnabled())
    await refresh('unknown')
    await third.filter({ hasText: '未知' }).waitFor()
    assert(await send.isEnabled())
    assert.deepEqual(sent(), [])
    mode('fail')
    await input.press('Enter')
    const confirm = bar.getByRole('button', { name: '确认型号' })
    await confirm.waitFor()
    assert.equal(sent().length, 1)
    assert.equal(await input.inputValue(), draft)
    assert(await send.isDisabled())
    const failure = 'CLI 未发出完成事件，回答可能不完整，请重试。'
    assert.equal(await p.locator('.triage-bar .triage-summary').textContent(), '未确认完成')
    assert.equal(await p.locator('.message .issue').textContent(), failure)
    assert.equal(await p.getByText(failure, { exact: true }).count(), 1)
    await capture('partner-failure')
    await context.click()
    await receiver.getByText('待确认').waitFor()
    await p.keyboard.press('Escape')
    await refresh('all')
    await third.filter({ hasText: 'Claude/GPT' }).waitFor()
    await footer.locator('[data-provider=claude]').waitFor()
    assert.deepEqual(await footer.locator('.quota-name').allTextContents(), [
      'Codex',
      'Gemini',
      'Claude Code',
      'Claude/GPT · 反重力',
    ])
    assert.equal(await footer.locator('.quota-source').innerText(), '未知')
    assert.equal(await footer.locator('img').count(), 0)
    assert(
      await footer.evaluate((el) => {
        const groups = [...el.querySelectorAll('.quota-item')]
        const base = groups[0].getBoundingClientRect()
        return groups.slice(1).every((group, i) => {
          const line = getComputedStyle(group, '::before')
          const gap =
            group.getBoundingClientRect().left - groups[i].getBoundingClientRect().right
          const padding = parseFloat(getComputedStyle(group).paddingLeft)
          return (
            line.content !== 'none' &&
            padding >= 8 &&
            Math.abs(padding - gap) < 1 &&
            Math.abs(group.getBoundingClientRect().top - base.top) < 1
          )
        })
      }),
      '四组额度需同排，分隔线两侧留白一致',
    )
    await contained()
    assert.equal(await footer.locator('.quota-window').count(), 3)
    assert.equal(await amounts.count(), 3)
    await p.mouse.move(60, 30)
    await input.focus()
    await capture('partner-four')
    await input.press('Enter')
    await confirm.click()
    await p.locator('.send:enabled').waitFor()
    assert.equal(sent().length, 1)
    await input.press('Enter')
    await p.locator('.message .prose').filter({ hasText: '只读提问已完成' }).waitFor()
    await model.waitFor()
    assert.deepEqual(
      sent().map((x) => x.id),
      ['claude-sonnet-high', 'claude-sonnet-high'],
    )
    for (const x of sent()) {
      assert(x.prompt.includes(draft))
      assert(!x.args.includes('accept-edits'))
    }
    const after = await state()
    const task = after.tasks.find((x) => x.id === after.current)
    assert.equal(task.provider, 'codex')
    assert.equal(task.direct, undefined)
    assert.equal(task.runs.length, 2)
    assert.match(await p.locator('.message .by b').last().innerText(), /Sonnet.*反重力/)
    assert.deepEqual(errors, [])
    assert(!fs.existsSync(path.join(root, 'unexpected-call')))
    await model.click()
    await search.fill('gemini-pro-low')
    await search.press('Enter')
    await model.getByText('Gemini Pro').waitFor()
    await input.fill('清单改变时绝不发送')
    await refresh('only')
    await p.getByText('所选 Gemini 型号暂不可用').waitFor()
    assert(await send.isDisabled())
    assert.equal(await footer.locator('[data-provider=google]').count(), 0)
    assert.equal(await third.count(), 1)
    await input.press('Enter')
    assert.equal(sent().length, 2)
    await refresh('start')
    await footer
      .locator('[data-provider=google] .quota-value')
      .filter({ hasText: '76%' })
      .waitFor()
    await p.getByText('所选 Gemini 型号暂不可用').waitFor({ state: 'detached' })
    assert(await send.isEnabled())
    assert.equal(sent().length, 2)
    assert.equal(await input.inputValue(), '清单改变时绝不发送')
    await size(1280, 820)
    await capture('partner-completed')
    console.log(
      'Antigravity partner group, availability, one-off consent and failure recovery verified at',
      scale,
    )
  } finally {
    await app.close()
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
