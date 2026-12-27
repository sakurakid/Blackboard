const { writeCli, desktopEnv } = require('./fixture-cli.cjs')
const { _electron } = require('playwright-core'),
  assert = require('node:assert/strict'),
  path = require('node:path'),
  fs = require('node:fs')
;(async () => {
  const base = path.resolve('.local-data/checks')
  fs.mkdirSync(base, { recursive: true })
  const dir = fs.mkdtempSync(path.join(base, 'desktop-tools-'))
  for (const name of ['codex', 'claude', 'agy'])
    writeCli(
      dir,
      name,
      '#!/usr/bin/env node\nif (!process.argv.includes("--version")) process.exit(1)\nconsole.log("fixture")\n',
    )
  const env = desktopEnv(dir)
  const app = await _electron.launch({
    args: process.env.DESK_APP ? [] : ['.'],
    executablePath: process.env.DESK_APP,
    env,
    timeout: 25000,
  })
  const output = path.resolve('.local-data/screens')
  fs.mkdirSync(output, { recursive: true })
  try {
    const p = await app.firstWindow(),
      errors = []
    if (process.env.BLACKBOARD_DEV_SMOKE === '1' && !process.env.DESK_APP) {
      const info = await app.evaluate(({ app }) => ({
        packaged: app.isPackaged,
        root: app.getAppPath(),
        data: app.getPath('userData'),
      }))
      assert.equal(info.packaged, false)
      assert.equal(path.resolve(info.root), process.cwd())
      assert.equal(path.basename(info.data), 'userData')
      const profile = path.dirname(info.data)
      assert.equal(path.dirname(profile), path.resolve('.local-data'))
      assert.match(path.basename(profile), /^smoke-\d+-[a-f0-9]{8}$/)
    }
    p.setDefaultTimeout(7000)
    p.on('pageerror', (e) => {
      console.error(e)
      errors.push(e)
    })
    p.on('console', (msg) => {
      if (msg.type() === 'error') console.warn(msg.text().slice(0, 350))
    })
    const click = (s) => p.getByText(s, { exact: true }).first().click(),
      title = (s) => p.getByTitle(s, { exact: true }).first().click(),
      shot = async (name) => {
        await p.waitForTimeout(220)
        await p.screenshot({ scale: 'css', path: path.join(output, name + '.png') })
      }
    const resize = (w, h) =>
      app.evaluate(
        ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h),
        [w, h],
      )
    try {
      await p.locator('.usage').waitFor({ timeout: 15000 })
      if (await p.getByText('体验本地示例').isVisible()) {
        await shot('welcome')
        await click('体验本地示例')
      }
      await title('改动与黑板')
      await p.locator('.filetitle').waitFor()
      await shot('desk')
      assert(
        await p.locator('img').evaluateAll((imgs) => imgs.every((i) => i.naturalWidth > 0)),
        'broken logo',
      )
      const quotaEntry = p.locator('footer .quota-entry')
      assert.deepEqual(await quotaEntry.locator('.quota-name').allTextContents(), [
        'Codex',
        'Claude',
      ])
      assert.equal(await quotaEntry.locator('.quota-value').count(), 0)
      assert.equal(await quotaEntry.locator('.quota-caption').innerText(), '额度未知')
      assert.equal(await quotaEntry.locator('.quota-source').count(), 0)
      assert.equal((await quotaEntry.innerText()).match(/未知/g)?.length, 1)
      await title('账号与剩余额度')
      assert.equal(await quotaEntry.getAttribute('aria-expanded'), 'true')
      await shot('usage')
      await click('额度设置')
      await shot('prefs')
      await p.getByText('记录剩余额度').first().click()
      for (const [i, label] of ['5 小时', '7 天'].entries()) {
        await p
          .locator('input[name="' + label + '"]')
          .first()
          .fill(i ? '68' : '46')
        const date = new Date(
          Date.now() + (i ? 72 : 2) * 3600000 - new Date().getTimezoneOffset() * 60000,
        )
        await p
          .locator('input[name="' + label + 'reset"]')
          .first()
          .fill(date.toISOString().slice(0, 16))
      }
      await click('保存记录')
      await p.locator('dialog details[open]').first().waitFor({ state: 'hidden' })
      await quotaEntry.locator('.quota-value').filter({ hasText: '46%' }).waitFor()
      assert.equal(await quotaEntry.locator('.quota-window').innerText(), '5h')
      assert.equal(
        await quotaEntry.locator('[data-provider=codex] .quota-source').innerText(),
        '记录',
      )
      await p.keyboard.press('Escape')
      await title('账号与剩余额度')
      await shot('quota')
      assert.deepEqual(
        await p.locator('.account-overview [data-provider=codex] .meter b').allTextContents(),
        ['46%', '68%'],
      )
      const bar = await p.getByTitle('账号与剩余额度', { exact: true }).boundingBox()
      const panel = await p.locator('.float').boundingBox()
      assert(Math.abs(bar.y - 8 - panel.y - panel.height) < 2, 'usage menu not anchored')
      await p.screenshot({
        path: path.join(output, 'quota-detail.png'),
        scale: 'css',
        clip: {
          x: panel.x - 12,
          y: panel.y - 12,
          width: panel.width + 22,
          height: panel.height + 52,
        },
      })
      await p.keyboard.press('Escape')
      assert.equal(await quotaEntry.getAttribute('aria-expanded'), 'false')
      assert(await quotaEntry.evaluate((el) => document.activeElement === el))
      await title('切换模型')
      await shot('model')
      const trigger = await p.locator('.tools .model').boundingBox()
      const composeBox = await p.locator('.box').boundingBox()
      const menu = await p.locator('.float').boundingBox()
      assert(
        Math.abs(trigger.x - menu.x) < 2 &&
          menu.x + menu.width <= (await p.evaluate(() => window.innerWidth)) - 9 &&
          Math.abs(composeBox.y - 8 - menu.y - menu.height) < 2,
        'model menu not anchored above composer box',
      )
      await p.screenshot({
        path: path.join(output, 'model-detail.png'),
        scale: 'css',
        clip: { x: menu.x - 12, y: menu.y - 12, width: menu.width + 24, height: menu.height + 70 },
      })
      await p.getByPlaceholder('搜索模型…').fill('sonnet')
      await click('Sonnet')
      await p.locator('.tools .model').getByText('Sonnet').waitFor()
      await p.keyboard.press(process.platform === 'darwin' ? 'Meta+,' : 'Control+,')
      await p.locator('#prefs-claude:focus[aria-selected=true]').waitFor()
      await require('./preferences-win.cjs').verifyProbe(app, p, dir, shot)
      await p.keyboard.press('Escape')
      await title('查看下轮上下文')
      await shot('preflight')
      await p.keyboard.press('Escape')
      await p.locator('.tools .model').click()
      await p.locator('.provider-row[data-provider=codex] .provider-direct').click()
      await p.locator('.compose textarea').fill('保留草稿并检查 429 分支。')
      await p.reload()
      await p.locator('.compose textarea').waitFor()
      assert.equal(await p.locator('.compose textarea').inputValue(), '保留草稿并检查 429 分支。')
      await resize(1152, 720)
      await shot('small')
      await title('新建任务')
      assert.equal(await p.locator('dialog .seg').count(), 0)
      await p.locator('dialog .branch-options').waitFor()
      await shot('create')
      await p.keyboard.press('Escape')
      await resize(960, 650)
      await shot('compact')
      await title('改动与黑板')
      await p.locator('.filetitle').waitFor()
      await click('黑板')
      await click('编辑')
      await p.locator('dialog textarea').fill('请保留冷却期，避免并发请求重复切号。')
      await click('保存')
      await click('进展')
      await click('原始日志')
      await p
        .getByText(/更新任务约束/)
        .first()
        .waitFor()
      await resize(1380, 880)
      await p.locator('.side header button').first().click()
      await shot('final')
      await title('宽屏查看')
      await shot('review')
      await p.keyboard.press('Escape')
      await click('提交到分支')
      await p
        .locator('dialog[open]')
        .getByText(/未识别项目测试/)
        .waitFor()
      await click('取消')

      await p.getByTitle('新建任务').first().click()
      await p.getByPlaceholder('例如，修复并发请求重复切号').fill('自动工作分支')
      await click('创建任务')
      await p.locator('dialog').waitFor({ state: 'detached' })
      await p.locator('main header').getByText('自动工作分支').waitFor()
      await p.locator('.compose textarea').fill('保持这份草稿')
      assert.equal(await p.locator('.compose textarea').inputValue(), '保持这份草稿')
      await p.reload()
      await p.locator('main header').getByText('自动工作分支').waitFor()
      assert.equal(await p.locator('.compose textarea').inputValue(), '保持这份草稿')
      assert.equal(
        await p
          .locator('.tools')
          .getByText(/^(讨论|修改|审阅)$/)
          .count(),
        0,
      )
      await p
        .locator('main header')
        .getByText(/task\//)
        .waitFor()
      assert.equal(await p.locator('.compose textarea').inputValue(), '保持这份草稿')
      await title('任务详情')
      await click('保留分支并清理')
      await p.locator('dialog').getByRole('button', { name: '清理工作树' }).click()
      await p.locator('.tree .task').filter({ hasText: '修复 429' }).first().click()
      await title('查看全部改动')
      await p
        .locator('dialog.review-page .patch-bar')
        .filter({ hasText: 'rotation.ts' })
        .waitFor()
      await p.keyboard.press('Escape')

      assert.equal(errors.length, 0)
      console.log('Desktop smoke OK')
    } catch (e) {
      console.log((await p.locator('body').innerText()).slice(-600))
      await shot('failure')
      throw e
    }
  } finally {
    await app.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})()
