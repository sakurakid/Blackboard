// Validate rendered controls in the compiled Windows app, using only local fixtures.
const { _electron } = require('playwright-core')
const { desktopEnv, writeCli, windowsLaunch } = require('./fixture-cli.cjs')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

const sample = '团队的读书分享会，怎么让每个人都有机会参与？'
const answer =
  '可以试试 **轮流主持**。每次只读一章，让第一次参加的人也能跟上。\n\n' +
  '1. 会前每人写下一个问题。\n2. 先两人交流，再把分歧带回小组。\n3. 最后留五分钟，选出下次的主持人。'
const cli = [
  '#!/usr/bin/env node',
  'const fs = require("node:fs")',
  'if (process.argv.includes("--version")) { console.log("fixture"); process.exit() }',
  'if (!process.argv.includes("read-only")) process.exit(1)',
  'const input=fs.readFileSync(0,"utf8")',
  'if(input.includes("检查各版本的使用差异")){',
  '  if (process.argv.filter(x => x === "--image").length !== 3) process.exit(1)',
  '  for(let i=0;i<8;i++) if (input.includes("只读资料 "+i) !== (i<7)) process.exit(1)',
  '  fs.writeFileSync(require("node:path").join(__dirname,"reviewed"),"once",{flag:"wx"})',
  '  console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"仅收到七份资料和三张图片。"}}))',
  '  console.log(JSON.stringify({type:"turn.completed"}))',
  '  process.exit(0)',
  '}',
  'if (!input.includes(' + JSON.stringify(sample) + ')) process.exit(1)',
  'fs.writeFileSync(require("node:path").join(__dirname, "sent"), "once", {flag: "wx"})',
  'console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:' +
    JSON.stringify(answer) +
    '}}))',
  'console.log(JSON.stringify({type:"turn.completed"}))',
].join('\n')

// Effective text contrast for the UI's solid and translucent surfaces. This
// checks selected foregrounds only, not icons, images or general conformance.
function inspect(selectors) {
  const channels = (color) => color.match(/[.\d]+/g).map(Number)
  function light(rgb) {
    const [r, g, b] = rgb
      .map((c) => c / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  function background(el) {
    if (!el) return [0, 0, 0]
    const [r, g, b, a = 1] = channels(getComputedStyle(el).backgroundColor)
    const under = a === 1 ? [] : background(el.parentElement)
    return a === 1 ? [r, g, b] : [r, g, b].map((c, i) => c * a + under[i] * (1 - a))
  }
  const contrast = selectors.map((selector) => {
    const el = document.querySelector(selector)
    if (!el || !el.getClientRects().length) throw Error('Missing text ' + selector)
    const fg = light(channels(getComputedStyle(el).color))
    const bg = light(background(el))
    return [selector, (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05)]
  })
  const controls = Array.from(
    document.querySelectorAll(
      'main button,aside button, footer button, .foot select,.preferences button',
    ),
  ).filter((el) => !el.disabled && el.checkVisibility() && el.getClientRects().length)
  const bounds = controls.map((el) => el.getBoundingClientRect())
  const bad = controls
    .filter((el, i) => {
      const { width, height, left, top, right, bottom } = bounds[i]
      return (
        Math.min(width, height) < 23.99 ||
        left < 0 ||
        top < 0 ||
        right > innerWidth + 1 ||
        bottom > innerHeight + 1
      )
    })
    .map((el) => el.title || el.textContent)
  const overflow = Array.from(
    document.querySelectorAll(
      '.tools,.foot,.box,.work-summary,.delivery,.project-path,.usage,.quota-entry,.home-head,.starters,.project,.tab,.find,.sidebar-actions,.filters .seg,.task,.preferences,.preferences [role=tabpanel]',
    ),
  )
    .filter((el) => el.scrollWidth > el.clientWidth + 1)
    .map((el) => el.className)
  return {
    contrast,
    bad,
    overflow,
    count: controls.length,
    width: innerWidth,
    height: innerHeight,
  }
}

async function run() {
  const checks = path.resolve('.local-data/checks')
  fs.mkdirSync(checks, { recursive: true })
  const dir = fs.mkdtempSync(path.join(checks, 'appearance-'))
  for (const name of ['codex', 'claude', 'agy']) writeCli(dir, name, cli)
  const output = process.argv.includes('--capture')
    ? path.resolve('.local-data/screens')
    : undefined
  if (output) fs.mkdirSync(output, { recursive: true })
  const dpi = process.argv.find((flag) => /^--(100|125|150|175|200)$/.test(flag))
  const scale = dpi ? Number(dpi.slice(2)) / 100 : process.argv.includes('--scale') ? 1.25 : 0
  const app = await _electron.launch({
    ...windowsLaunch(
      path.resolve('dist/windows/Blackboard.exe'),
      scale ? ['--force-device-scale-factor=' + scale] : [],
    ),
    env: desktopEnv(dir),
    timeout: 25000,
  })
  try {
    const p = await app.firstWindow()
    const actual = await p.evaluate(() => devicePixelRatio)
    if (scale) assert.equal(actual, scale)
    console.log('Windows UI scale', actual)
    const errors = []
    p.setDefaultTimeout(9000)
    p.on('pageerror', (e) => errors.push(e.message))
    const box = p.locator('.box textarea')
    const state = () => p.evaluate(() => window.desk.invoke({ action: 'get' }))
    const shot = async (name) => {
      if (output) {
        await p.mouse.move(1, 1)
        await p.waitForTimeout(180)
        await p.screenshot({ path: path.join(output, name + '.png'), scale: 'css' })
      }
    }
    const check = async (name, ...selectors) => {
      const result = await p.evaluate(inspect, selectors)
      const minimum = Math.min(...result.contrast.map((x) => x[1]))
      console.log(
        'UI',
        name,
        result.width,
        result.height,
        result.count,
        'controls, minimum contrast',
        minimum.toFixed(2),
      )
      await shot(name)
      assert.deepEqual(result.overflow, [], name + ' horizontal overflow ' + result.overflow)
      assert.deepEqual(result.bad, [], name + ' unreachable or small controls ' + result.bad)
      assert(minimum >= 4.5, JSON.stringify(result.contrast))
    }
    const resize = async (w, h) => {
      await app.evaluate(
        ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h),
        [w, h],
      )
      await p.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))),
          ),
      )
    }
    await p.locator('.home-head').waitFor()
    await p.locator('.welcome textarea:focus').waitFor()
    assert.equal(await p.locator('.welcome .send').isDisabled(), true)
    await check(
      'start',
      '.welcome h1',
      '.welcome .model',
      '.welcome .permission',
      '.welcome .agency',
      '.example',
      '.open-project',
    )
    await p.locator('.start-choice').first().focus()
    for (const target of [
      'textarea',
      '.add-attachment',
      '.model',
      '.agency',
      '.open-project',
    ]) {
      await p.keyboard.press('Tab')
      assert(
        await p.locator('.welcome ' + target).evaluate((el) => document.activeElement === el),
        'Expected focus on ' + target,
      )
    }
    console.log(
      'Keyboard focus',
      await p.locator('.open-project').evaluate((el) => ({
        visible: el.matches(':focus-visible'),
        outline: getComputedStyle(el).outlineWidth,
        scale: devicePixelRatio,
      })),
    )
    assert(
      await p
        .locator('.open-project')
        .evaluate(
          (el) =>
            el.matches(':focus-visible') && parseFloat(getComputedStyle(el).outlineWidth) >= 2,
        ),
    )
    await p.getByTitle('账号与剩余额度', { exact: true }).click()
    await p.locator('.float').waitFor()
    assert(
      await p.locator('.float').evaluate((el) => {
        const b = el.getBoundingClientRect()
        return b.top > 0 && b.bottom < innerHeight && b.right <= innerWidth
      }),
    )
    await p.keyboard.press('Escape')
    await resize(860, 600)
    await check(
      'start-small',
      '.start-choice',
      '.example',
      '.welcome .model',
      '.welcome .agency',
    )
    await require('./preferences-win.cjs').verifyPreferences(p, check, shot, state)
    assert.equal((await state()).tasks.length, 0)
    await p.locator('.start-choice').first().click()
    await p.locator('.starting textarea:focus').waitFor()
    const initial = await state()
    assert.equal(initial.tasks.length, 1)
    await p.keyboard.press('Control+n')
    await p.locator('.starting textarea:focus').waitFor()
    assert.equal((await state()).current, initial.current)
    const emptyChecks = [
      '.greeting h1',
      '.task.active',
      '.task.active .task-title',
      '.project button.grow',
      '.quota-entry',
      '.talk',
      '.sidebar-actions .open-project',
      '.starters button',
      '.model',
    ]
    await check('draft-small', ...emptyChecks)
    assert.equal(await p.locator('.tools .send-review,.tools .review-wait').count(), 0)
    assert.equal(await p.locator('.tools .agency').getAttribute('aria-pressed'), 'true')
    await p.locator('.starting textarea').press('Tab')
    assert.equal(await p.locator('.tools .add-attachment:focus').count(), 1)
    await p.keyboard.press('Tab')
    assert.equal(await p.locator('.tools .model:focus').count(), 1)
    await p.getByTitle('切换模型', { exact: true }).click()
    await p.locator('.model-picker').waitFor()
    assert(
      await p.locator('.float').evaluate((el) => {
        const b = el.getBoundingClientRect()
        return b.top >= 8 && b.bottom <= innerHeight - 8 && b.right < innerWidth
      }),
    )
    await p.keyboard.press('Escape')
    await require('./model-picker-win.cjs').verifySearch(p, shot, state)
    await resize(1380, 880)
    await check('draft', ...emptyChecks)
    const place = () => box.evaluate((el) => el.getBoundingClientRect().top)
    const before = await place()
    await p.getByText('讨论方案', { exact: true }).click()
    assert.match(await box.inputValue(), /先讨论方案/)
    assert(Math.abs((await place()) - before) < 2, 'Entering a short draft moved the editor')
    assert.equal((await state()).tasks[0].runs.length, 0)
    assert(!fs.existsSync(path.join(dir, 'sent')))
    await box.fill(sample)
    await check('compose', '.send', '.model', '.context-size span')
    await box.press('Enter')
    await p.locator('.answer .prose ol').waitFor()
    assert(
      (await place()) > before + 40,
      'The sent conversation should move the editor to the bottom',
    )
    await check('conversation', '.question', '.answer', '.message .by b', '.task.active')
    assert(fs.existsSync(path.join(dir, 'sent')))
    await p.evaluate(() => window.desk.invoke({ action: 'sample' }))
    await p.reload()
    await p.getByTitle('查看全部改动').waitFor()
    assert.equal(await p.locator('.side').count(), 0)
    await check(
      'workspace-clean',
      '.project-path',
      '.change-count',
      '.commit-work',
      '.access-select',
    )
    await p.getByTitle('改动与黑板').click()
    await p.locator('.filetitle').waitFor()
    assert.equal(await p.locator('.side .change-list').count(), 0)
    assert.equal(await p.locator('.side .file-label').count(), 1)
    assert.equal(await p.locator('.file-label').first().getAttribute('title'), 'rotation.ts')
    assert.match(await p.locator('.side .path').innerText(), /修改.*相对/s)
    assert.match(await p.locator('.intro').innerText(), /本地示例.*尚未调用模型/)
    const projectChecks = [
      '.project-path',
      '.change-count',
      '.commit-work',
      '.send-review',
      '.intro p',
      '.filetitle .file-label',
      '.task.active',
      '.access-select',
      '.foot button',
      '.added code',
      '.removed code',
    ]
    await check('workspace', ...projectChecks)
    await require('./panels-win.cjs').verifyPanels(p, check, resize, state)
    await resize(860, 600)
    await check(
      'workspace-small',
      '.task.active',
      '.access-select',
      '.commit-work',
      '.send-review',
      '.tools .model',
      '.tools .agency',
      '.tools .context-size',
    )
    const side = p.locator('.side')
    await side.waitFor({ state: 'detached' })
    await resize(1380, 880)
    await side.waitFor()
    await p.getByTitle('收起右栏').click()
    await resize(1360, 860)
    assert.equal(await side.count(), 0)
    await resize(860, 600)
    await resize(1380, 880)
    assert.equal(await side.count(), 0)
    await p.getByTitle('改动与黑板').click()
    await side.waitFor()
    await resize(860, 600)
    await p.getByTitle('改动与黑板').click()
    await side.waitFor()
    assert.equal(await p.locator('aside').count(), 0)
    await resize(1380, 880)
    await p.getByTitle('新建任务').first().waitFor()
    assert.equal(await side.count(), 1)
    await p.getByTitle('收起任务栏').click()
    await resize(860, 600)
    await resize(1380, 880)
    assert.equal(await p.locator('aside').count(), 0)
    assert.equal(await side.count(), 1)
    await require('./project-start-win.cjs').verifyReadOnly(p, app, dir, shot, resize)
    assert.deepEqual(errors, [])
  } finally {
    await app.close()
  }
}
run().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
