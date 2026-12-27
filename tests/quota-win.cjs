// Exercise the normal account readers using local CLIs. There are no requests
// for model replies or real credentials in this test.
const { waitForDesk } = require('./wait-for-desk.cjs')
const assert = require('node:assert/strict')
const { _electron } = require('playwright-core')
const fs = require('node:fs')
const path = require('node:path')
const { desktopEnv, writeCli } = require('./fixture-cli.cjs')

const { mock } = require('./usage-fixture.cjs')

async function run() {
  const base = path.resolve('.local-data/checks')
  const screens = path.resolve('.local-data/screens')
  for (const dir of [base, screens]) fs.mkdirSync(dir, { recursive: true })
  const root = fs.mkdtempSync(path.join(base, 'quota-test-'))
  const bins = ['codex', 'agy', 'claude'].map((name) => writeCli(root, name, mock))
  const env = desktopEnv(root)
  for (const key of ['HOME', 'USERPROFILE', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME']) env[key] = root
  env.DESK_TEST_ACCOUNTS = '1'
  delete env.ANTHROPIC_BASE_URL
  const mode = (value) => fs.writeFileSync(path.join(root, 'mode'), value)
  mode('two')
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
    const p = await app.firstWindow()
    const errors = []
    p.on('pageerror', (e) => errors.push(e.message))
    p.setDefaultTimeout(12000)
    const footer = p.locator('footer .quota-entry')
    const value = (key) => footer.locator('[data-provider=' + key + '] .quota-value')
    const sources = footer.locator('.quota-name')
    const checkReading = async (key, percent, window) => {
      const group = footer.locator('[data-provider=' + key + ']')
      assert.equal(await value(key).textContent(), percent)
      assert.equal(await group.locator('.quota-window').textContent(), window)
      assert(
        await group.evaluate((el) => {
          const parts = ['.quota-name', '.quota-value', '.quota-window'].map((selector) =>
            el.querySelector(selector).getBoundingClientRect(),
          )
          return parts.every(
            (r, i) =>
              !i || (r.left >= parts[i - 1].right + 3 && Math.abs(r.top - parts[0].top) < 2),
          )
        }),
      )
    }
    const panel = p.locator('.account-overview')
    const refresh = panel.getByTitle('刷新本机账号与额度')
    const capture = (name) =>
      p.screenshot({
        path: path.join(screens, name + '.png'),
        scale: 'css',
        animations: 'disabled',
      })
    const state = () => p.evaluate(() => window.desk.invoke({ action: 'get' }))
    const resize = () =>
      app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(860, 600))
    await value('google').filter({ hasText: '76%' }).waitFor()
    await value('codex').filter({ hasText: '62%' }).waitFor()
    const db = await state()
    assert.deepEqual(
      ['codex', 'google', 'claude'].map((key) => db.tools[key].path),
      bins,
    )
    assert.equal(await p.evaluate(() => devicePixelRatio), scale)
    await footer.locator('[data-provider=claude]').waitFor({ state: 'detached' })
    assert.deepEqual(await sources.allTextContents(), ['Codex', 'Gemini'])
    assert.deepEqual(await footer.locator('.quota-window').allTextContents(), ['5h', '7d'])
    await p.locator('.start-choice').first().click()
    const box = p.locator('.compose textarea')
    await box.fill('对比两个方案的实施成本，先列出需要验证的假设。')
    await p.mouse.move(60, 30)
    assert.match(
      await footer.getAttribute('aria-label'),
      /Codex 5 小时剩余 62%.*Gemini 7 天剩余 76%/,
    )
    assert.deepEqual(await footer.locator('.quota-value').allTextContents(), ['62%', '76%'])
    assert(
      await footer.evaluate((el) =>
        [...el.querySelectorAll('.quota-name,.quota-window,.quota-value')].every(
          (x) => x.getBoundingClientRect().width > 10 && x.scrollWidth <= x.clientWidth + 1,
        ),
      ),
    )
    await checkReading('codex', '62%', '5h')
    await checkReading('google', '76%', '7d')
    await footer.screenshot({ path: path.join(screens, 'quota-summary.png'), scale: 'css' })
    await capture('quota-workspace')
    await resize()
    await p.getByTitle('收起任务栏').click()
    assert.deepEqual(await sources.allTextContents(), ['Codex', 'Gemini'])
    await p.getByTitle('展开任务栏').click()
    await footer.focus()
    await p.keyboard.press('Enter')
    await panel.waitFor()
    await panel.locator('[data-provider=claude]').filter({ hasText: '未登录' }).waitFor()
    assert.deepEqual(await panel.locator('.meter b').allTextContents(), [
      '62%',
      '87%',
      '93%',
      '76%',
    ])
    assert(
      await panel.evaluate((el) => {
        const popover = el.closest('.float')
        const b = popover.getBoundingClientRect()
        return (
          b.top > 0 &&
          b.right <= innerWidth &&
          b.bottom < innerHeight - 30 &&
          popover.scrollHeight <= popover.clientHeight + 1 &&
          el.scrollWidth <= el.clientWidth + 1
        )
      }),
    )
    const codex = panel.locator('[data-provider=codex]')
    const models = codex.locator('.quota-families')
    const more = codex.locator('.quota-more')
    assert.deepEqual(await models.locator('.grow').allInnerTexts(), [
      'GPT Local',
      'GPT Test',
      'GPT Preview',
    ])
    assert.equal(await models.locator('[aria-current=true] .grow').textContent(), 'GPT Local')
    assert.equal(await more.innerText(), '另 2 个')
    assert(
      await panel.evaluate((el) => el.contains(document.activeElement)),
      'keyboard stays inside overview',
    )
    assert(
      await panel.locator('.meter').evaluateAll((rows) =>
        rows.every((row) => {
          const cells = ['.ellipsis', 'b', '.rail', 'span:last-child'].map((selector) =>
            row.querySelector(selector).getBoundingClientRect(),
          )
          return cells.every((rect, i) => i === 0 || rect.left >= cells[i - 1].right + 4)
        }),
      ),
    )
    await p.mouse.move(60, 30)
    await capture('quota-popover')
    assert.equal(
      await panel.locator('[data-provider=google] .quota-families button').count(),
      2,
    )
    await more.press('Enter')
    assert.equal(await more.getAttribute('aria-expanded'), 'true')
    assert.equal(await models.locator('button:focus').textContent(), 'GPT Development')
    await p.keyboard.press('ArrowDown')
    assert.equal(await models.locator('button:focus').textContent(), 'GPT Review')
    const initialModel = (await state()).tasks[0].modelId
    const review = models.locator('button').filter({ hasText: 'GPT Review' })
    await review.click()
    const search = p.getByRole('combobox', { name: '已定位型号' })
    await search.press('Escape')
    await models.locator('button:focus').waitFor()
    assert(await review.evaluate((el) => el === document.activeElement))
    assert.equal((await state()).tasks[0].modelId, initialModel)
    await review.press('Enter')
    await search.press('Enter')
    assert.equal(await search.getAttribute('aria-activedescendant'), null)
    assert.equal(await p.locator('.model-row').count(), 1)
    assert.equal((await state()).tasks[0].modelId, initialModel)
    await search.press('ArrowDown')
    await search.press('Enter')
    await p.locator('.tools .model').getByText('GPT Review').waitFor()
    assert.equal((await state()).tasks[0].modelId, 'gpt-local-4')
    assert.equal(await box.inputValue(), '对比两个方案的实施成本，先列出需要验证的假设。')
    await footer.click()
    await panel.waitFor()
    assert.equal(await models.locator('button').first().getAttribute('aria-current'), 'true')
    assert.equal(await models.locator('button').first().textContent(), 'GPT Review')
    assert.equal(await more.getAttribute('aria-expanded'), 'false')
    await panel.getByText('额度设置').press('Tab')
    await panel.waitFor({ state: 'detached' })
    assert(await footer.evaluate((el) => el === document.activeElement))
    const refreshAs = async (next) => {
      mode(next)
      await footer.click()
      await refresh.click()
      // The first frame can still have the pre-click enabled state. Check the
      // worker after the ordered IPC request, then its renderer acknowledgement.
      await waitForDesk(p, '刷新本机账号和型号', (db) => !db.refreshing)
      await p.locator('.account-overview button[title^=刷新]:enabled').waitFor()
    }
    await refreshAs('three')
    await value('google').filter({ hasText: '0%' }).waitFor()
    await p.keyboard.press('Escape')
    await p.getByTitle('切换模型').click()
    await p.locator('.provider-row[data-provider=google] .provider-quota[data-tone=exhausted]').waitFor()
    assert.match(
      await p.locator('.provider-row[data-provider=google] .provider-quota').textContent(),
      /用尽/,
    )
    assert.match(
      await p.locator('.provider-row[data-provider=claude] .provider-quota').textContent(),
      /未知/,
    )
    await p.keyboard.press('Escape')
    await footer.click()
    await panel.waitFor()
    await footer
      .locator('[data-provider=claude] .quota-source')
      .filter({ hasText: '未知' })
      .waitFor()
    assert.deepEqual(await sources.allTextContents(), ['Codex', 'Gemini', 'Claude'])
    await checkReading('google', '0%', '5h')
    assert.equal(await footer.locator('.quota-value.low').textContent(), '0%')
    assert.match(await footer.getAttribute('aria-label'), /Gemini 5 小时剩余 0%，额度偏低/)
    assert.equal(
      await footer
        .locator('[data-provider=claude] .quota-value,[data-provider=claude] .quota-window')
        .count(),
      0,
    )
    await p.keyboard.press('Escape')
    await p.mouse.move(60, 30)
    assert(
      await footer.evaluate((el) => {
        const r = el.getBoundingClientRect()
        const ws = document.querySelector('main').getBoundingClientRect()
        return (
          el.scrollWidth <= el.clientWidth + 1 &&
          r.right <= innerWidth &&
          r.right >= innerWidth - 20 &&
          r.bottom <= innerHeight &&
          r.bottom >= innerHeight - 8 &&
          r.top >= ws.bottom
        )
      }),
    )
    await box.focus()
    await capture('quota-three')
    await refreshAs('cache')
    await footer
      .locator('[data-provider=codex] .quota-source')
      .filter({ hasText: '缓存' })
      .waitFor()
    assert.equal(await value('codex').textContent(), '62%')
    assert.match(await footer.getAttribute('aria-label'), /Codex 缓存.*62%/)
    await p.keyboard.press('Escape')
    await refreshAs('long')
    const longModel = '加长型号名称'.repeat(8) + '甲'
    const preview = models.locator('button').filter({ hasText: longModel })
    await preview.waitFor()
    assert.match(await preview.getAttribute('title'), /甲，确认后才切换/)
    assert(
      await preview.evaluate((el) => {
        const prefix = el.querySelector('.ellipsis')
        const text = el.querySelector('.grow')
        return (
          prefix.scrollWidth > prefix.clientWidth &&
          prefix.clientWidth > 20 &&
          text.scrollWidth <= text.clientWidth + 1 &&
          el.scrollWidth <= el.clientWidth + 1 &&
          el.getBoundingClientRect().height >= 24
        )
      }),
    )
    assert(
      await models
        .locator('[aria-current=true] .grow')
        .evaluate(
          (el) =>
            el.textContent === 'GPT Review' &&
            el.clientWidth + 1 >= el.scrollWidth &&
            el.getBoundingClientRect().width > 55,
        ),
    )
    await capture('quota-folded-long')
    await more.press('Enter')
    const longName = panel
      .locator('.quota-families button .grow')
      .filter({ hasText: longModel })
    await longName.waitFor()
    assert(
      await longName.evaluate(
        (el) => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1,
      ),
    )
    assert.equal(await box.inputValue(), '对比两个方案的实施成本，先列出需要验证的假设。')
    assert.equal((await state()).tasks[0].runs.length, 0)
    await capture('quota-long')
    await p.keyboard.press('Escape')
    await refreshAs('many')
    await more.filter({ hasText: '另 22 个' }).waitFor()
    const names = models.locator('.grow')
    await capture('quota-many')
    assert.deepEqual(await names.allTextContents(), [
      'Series research checkpoint 05',
      'Series research checkpoint 01',
    ])
    assert(
      await names.evaluateAll((items) =>
        items.every((el) => {
          const front = el.firstElementChild
          const tail = el.lastElementChild
          return (
            el.scrollWidth <= el.clientWidth + 1 &&
            front.clientWidth > 24 &&
            tail.textContent.endsWith(el.textContent.slice(-2)) &&
            tail.clientWidth > 0 &&
            tail.scrollWidth <= tail.clientWidth + 1 &&
            tail.getBoundingClientRect().right <= el.getBoundingClientRect().right + 1
          )
        }),
      ),
      '保留相同前缀型号的末尾编号',
    )
    await more.press('Enter')
    assert.equal(await models.locator('button').count(), 24)
    assert(
      await models.evaluate((el) => el.scrollHeight > el.clientHeight && el.clientHeight < 150),
    )
    const last = models.getByRole('button', { name: 'Series research checkpoint 24' })
    await last.click()
    await search.press('Escape')
    await models.locator('button:focus').waitFor()
    assert(
      await last.evaluate((el) => {
        const list = el.parentElement.getBoundingClientRect(),
          item = el.getBoundingClientRect()
        return (
          el === document.activeElement &&
          item.top >= list.top - 1 &&
          item.bottom <= list.bottom + 1
        )
      }),
    )
    await more.click()
    assert.equal(await models.locator('button').count(), 2)
    assert.equal((await state()).tasks[0].modelId, 'gpt-local-4')
    assert.equal((await state()).tasks[0].runs.length, 0)
    await p.keyboard.press('Escape')
    await refreshAs('logout')
    await sources.first().waitFor({ state: 'detached' })
    assert.match(await footer.innerText(), /模型与额度/)
    assert.equal(await panel.locator('.meter').count(), 0)
    await p.keyboard.press('Escape')
    await footer.click()
    await panel.waitFor()
    await p.keyboard.press('Escape')
    await refreshAs('two')
    await value('codex').filter({ hasText: '62%' }).waitFor()
    await p.keyboard.press('Escape')
    await p.evaluate(() =>
      window.desk.invoke({ action: 'profile', provider: 'codex', value: '个人' }),
    )
    await value('codex').filter({ hasText: '100%' }).waitFor()
    await p.getByTitle('切换模型').click()
    await p.locator('.provider-row[data-provider=codex][data-reason=account-changed]').waitFor()
    assert.match(
      await p.locator('.provider-row[data-provider=codex]').textContent(),
      /账号已切换，请重选/,
    )
    // Verify Esc layering: Home -> provider -> accounts -> Esc -> provider -> Esc -> home -> Esc -> closed
    await p.locator('.provider-row[data-provider=codex] .provider-expand').click()
    await p.locator('.provider-back').waitFor()
    await p.locator('.model-footer button').first().click()
    await p.locator('.usage-panel').getByText('Codex 账号').waitFor()
    await p.keyboard.press('Escape')
    await p.locator('.provider-back').waitFor()
    await p.keyboard.press('Escape')
    await p.locator('.provider-list').waitFor()
    await p.keyboard.press('Escape')
    await p.locator('.float').waitFor({ state: 'detached' })
    assert.equal(await value('google').innerText(), '76%')
    assert.equal(await box.inputValue(), '对比两个方案的实施成本，先列出需要验证的假设。')
    assert.equal((await state()).tasks[0].runs.length, 0)
    const reselect = p.locator('.login-note').filter({ hasText: '账号已切换，请重选型号' })
    await reselect.waitFor()
    await footer.click()
    await panel.waitFor()
    assert.equal(
      await panel.locator('[aria-current=true]').count(),
      0,
      '账号改变后不要标成已选',
    )
    await p.keyboard.press('Escape')
    const send = p.locator('.compose .send')
    assert(await send.isDisabled())
    await box.press('Enter')
    assert.equal((await state()).tasks[0].runs.length, 0)
    await reselect.getByRole('button', { name: '选择型号' }).click()
    await p.locator('.provider-row[data-provider=codex] .provider-expand').click()
    await p.locator('.provider-back').waitFor()
    assert.equal(await p.locator('.model-row.active').count(), 0)
    await p.locator('.model-row').filter({ hasText: 'GPT Review' }).click()
    await reselect.waitFor({ state: 'detached' })
    await p.locator('.compose .send:enabled').waitFor()
    assert.equal(await box.inputValue(), '对比两个方案的实施成本，先列出需要验证的假设。')
    const chosen = (await state()).tasks[0]
    assert.equal(chosen.modelId, 'gpt-local-4')
    assert.equal(chosen.preferences.codex.account, '个人')
    assert.equal(chosen.runs.length, 0)
    await p.clock.setFixedTime(new Date(Date.now() + 301000))
    await footer.click()
    const stale = panel.locator('[data-provider=google]')
    await stale.getByText(/已过期 · 上次读取/).waitFor()
    assert.equal(await stale.locator('.meter.previous-reading b').count(), 2)
    assert.match(
      await stale.locator('.quota-families').textContent(),
      /Gemini Local.*Gemini Test/,
    )
    assert.equal(await stale.locator('.quota-families button').count(), 0)
    assert.equal(await value('google').count(), 0)
    assert.equal(await footer.locator('.quota-caption').innerText(), '额度待刷新')
    assert.equal(await footer.locator('.quota-source,.quota-value,.quota-window').count(), 0)
    assert.deepEqual(await sources.allTextContents(), ['Codex', 'Gemini'])
    await capture('quota-stale')
    await p.keyboard.press('Escape')
    assert(!fs.existsSync(path.join(root, 'unexpected-call')))
    assert.deepEqual(errors, [])
    console.log('Global quota, account change, cache, logout and zero verified at', scale)
  } finally {
    await app.close()
  }
}
run().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
