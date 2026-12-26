// Explicit local integration check. Queries the user's CLIs without sending prompts.
const { _electron } = require('playwright-core')
const assert = require('node:assert/strict')
const path = require('node:path')
;(async () => {
  const env = {
    ...process.env,
    DESK_TEST: '1',
    DESK_TEST_ACCOUNTS: '1',
    TMPDIR: path.resolve('.local-data/tmp'),
  }
  delete env.ELECTRON_RUN_AS_NODE
  if (process.platform === 'darwin') {
    env.PATH = '/usr/bin:/bin:/usr/sbin:/sbin'
    for (const key of Object.keys(env))
      if (/^(ANTHROPIC_|CLAUDE_CONFIG_DIR|CODEX_HOME)/.test(key)) delete env[key]
  }
  const app = await _electron.launch({
    args: env.DESK_APP ? [] : ['.'],
    executablePath: env.DESK_APP,
    env,
    timeout: 25000,
  })
  try {
    const p = await app.firstWindow()
    p.setDefaultTimeout(32000)
    const errors = []
    p.on('pageerror', (e) => errors.push(e.message))
    await p.getByTitle('账号与剩余额度').click()
    const panel = p.locator('.account-overview')
    await panel.getByTitle('刷新本机账号与额度').waitFor()
    await p.waitForFunction(
      () => document.querySelector('.account-overview button[title^=刷新]')?.disabled === false,
    )
    for (const key of ['codex', 'google', 'claude']) {
      const section = panel.locator('[data-provider=' + key + ']')
      const text = await section.innerText()
      console.log(
        key,
        'masked',
        text.includes('•••'),
        'relay',
        text.includes('中转站'),
        await section.locator('.meter b').allTextContents(),
      )
      if (key === 'claude') assert(text.includes('中转站'))
      else {
        assert(text.includes('•••'), key + ' not identified')
        assert((await section.locator('.meter').count()) >= 1, key + ' missing usage')
      }
    }
    const capture = async (name) => {
      await p.waitForTimeout(250)
      const box = await panel.boundingBox()
      assert(box.y >= 0 && box.y + box.height < (await p.evaluate(() => innerHeight)))
      await p.screenshot({
        path: path.resolve('.local-data/screens/' + name + '.png'),
        scale: 'css',
        clip: { x: 0, y: box.y - 10, width: box.width + 28, height: box.height + 66 },
      })
    }
    await capture('live-accounts')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(960, 640))
    await p.locator('.float').waitFor({ state: 'detached' })
    await p.getByTitle('账号与剩余额度').click()
    await capture('live-narrow')
    await panel.getByTitle('刷新本机账号与额度').click()
    await p.waitForFunction(
      () => document.querySelector('.account-overview button[title^=刷新]')?.disabled === false,
    )
    assert.equal((await panel.locator('.meter').count()) >= 3, true)
    await p.keyboard.press('Escape')
    await p.getByText('体验本地示例').click()
    await p.getByTitle('切换模型').click()
    assert((await p.locator('.model-footer').innerText()).includes('剩余'))
    const choose = async (label) =>
      p.locator('.rail-list').getByText(label, { exact: true }).click()
    const rows = p.locator('.model-row')
    const shot = async (name) => {
      await p.waitForTimeout(200)
      const box = await p.locator('.float').boundingBox()
      const trigger = await p.locator('.tools .model').boundingBox()
      assert(box.y > 0 && Math.abs(box.y + box.height + 8 - trigger.y) < 2)
      await p.screenshot({
        path: path.resolve('.local-data/screens/' + name + '.png'),
        scale: 'css',
        clip: { x: box.x - 12, y: box.y - 12, width: box.width + 24, height: box.height + 70 },
      })
    }
    assert((await rows.count()) > 1)
    console.log('Codex', (await rows.count()) - 1, await rows.first().innerText())
    await shot('live-codex')
    const state = () =>
      p.evaluate(async () => {
        const db = await window.desk.invoke({ action: 'get' })
        const t = db.tasks.find((x) => x.id === db.current)
        const model = db.tools[t.provider].catalog.find((m) => m.id === t.modelId)
        return {
          id: t.modelId,
          draft: t.draft,
          fast: !!t.fast,
          effort: t.effort || model?.defaultEffort,
          single: !!t.single,
          model,
        }
      })
    const settings = p.locator('.selected-model .model-tuning')
    const initial = await state()
    assert.equal(await p.locator('.tools [title="思考强度"],.tools [title="速度"]').count(), 0)
    const choice = p.locator('.collaboration-choice')
    assert.equal(await choice.locator('[aria-pressed=true]').innerText(), '自动协作')
    await choice.getByText('仅本轮当前模型', { exact: true }).click()
    await choice.locator('[aria-pressed=true]').filter({ hasText: '仅本轮当前模型' }).waitFor()
    assert((await state()).single)
    await choice.getByText('自动协作', { exact: true }).click()
    await choice.locator('[aria-pressed=true]').filter({ hasText: '自动协作' }).waitFor()
    assert(!(await state()).single)
    const chooseSetting = async (title, value, screen) => {
      await settings.getByTitle(title).click()
      const option = p.locator('.tuning-choice[data-value="' + value + '"]')
      await option.waitFor()
      if (screen) await shot(screen)
      await option.click()
      await settings.getByTitle(title).waitFor()
      assert.equal(await p.locator('.tuning-page').count(), 0)
    }
    if (initial.model?.efforts?.length > 1) {
      const alternative = initial.model.efforts.find((v) => v !== initial.effort)
      await chooseSetting('思考强度', alternative, 'live-strength')
      assert.equal((await state()).effort, alternative)
      await settings.getByTitle('思考强度').click()
      await p.locator('.tuning-choice[aria-pressed=true]').waitFor()
      await p.keyboard.press('Escape')
      await settings.getByTitle('思考强度').waitFor()
      if (initial.effort) await chooseSetting('思考强度', initial.effort)
    }
    if (initial.model?.fast) {
      await chooseSetting('速度', 'fast', 'live-speed')
      assert((await state()).fast)
      await chooseSetting('速度', 'standard')
      assert(!(await state()).fast)
    }
    assert.equal((await state()).draft, initial.draft)
    assert.equal((await state()).id, initial.id)
    await choose('Google')
    assert.equal(await settings.count(), 0)
    assert((await rows.count()) > 1)
    assert((await p.locator('.model-footer').innerText()).includes('剩余'))
    console.log('Google', await rows.count(), await rows.first().innerText())
    const first = await rows.first().getAttribute('title')
    assert(first.startsWith('gemini-'))
    await shot('live-google')
    await p.getByPlaceholder('搜索模型…').fill(first)
    await p.keyboard.press('Enter')
    await p.locator('.tools .model img[alt="Google"]').waitFor()
    await p.getByTitle('切换模型').click()
    assert.equal(await p.locator('.model-row.active').getAttribute('title'), first)
    await shot('live-selected')
    assert.equal(await settings.getByTitle('速度').count(), 0)
    if (await settings.getByTitle('思考强度').count()) {
      await settings.getByTitle('思考强度').click()
      const alternate = p.locator('.tuning-choice[aria-pressed=false]').first()
      const value = await alternate.getAttribute('data-value')
      await alternate.click()
      await settings.getByTitle('思考强度').waitFor()
      assert.equal((await state()).id, first.replace(/-(xhigh|high|medium|low)$/, '-' + value))
    }
    await choose('Claude')
    console.log('Claude', (await rows.count()) - 1, await rows.first().innerText())
    await shot('live-claude')
    assert((await p.locator('.model-footer').innerText()).includes('中转站'))
    await p.keyboard.press('Escape')
    await p.getByTitle('账号与剩余额度').click()
    await p.locator('[data-provider=codex] .account-id').click()
    await p.getByLabel('新账号别名').fill('未配置')
    await p.getByText('添加并切换').click()
    await p.locator('.account-overview').waitFor()
    await p.keyboard.press('Escape')
    await p.getByTitle('切换模型').click()
    await choose('Codex')
    await rows.first().click()
    await p.locator('.login-note').waitFor()
    assert(await p.getByTitle('发送', { exact: true }).isDisabled())
    await p
      .locator('.compose')
      .screenshot({ path: path.resolve('.local-data/screens/no-login.png'), scale: 'css' })
    await p.locator('.login-note').getByText('选择账号').click()
    await p.locator('.profile').filter({ hasText: '本机 ·' }).first().click()
    await p.locator('.login-note').waitFor({ state: 'detached' })
    await p.waitForFunction(async () => {
      const db = await window.desk.invoke({ action: 'get' })
      return db.tools.codex.catalog.length > 1 && !db.refreshing
    })
    assert(await p.getByTitle('发送', { exact: true }).isEnabled())
    assert.equal(errors.length, 0)
    console.log('Live account check OK')
  } finally {
    await app.close()
  }
})()
