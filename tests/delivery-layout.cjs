// Exercise the real delivery row. This worktree already has one edited README,
// a real passing test and a draft from the undo scenario.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

module.exports = async function checkDelivery({ app, p, dir, box, shot, draft, run }) {
  const row = p.locator('.result.work-summary .delivery')
  const refresh = p.getByTitle('刷新改动')
  const count = row.locator('.change-count')
  const plan = path.join(dir, 'batch.test.cjs')
  const code = (fail) =>
    "const test = require('node:test')\n" +
    "for(let i=0;i<2303;i++)test('item '+i, () => { if(i===" +
    (fail ? 0 : -1) +
    ")throw Error('first failed') })\n"
  const add = (name, content) => fs.writeFileSync(path.join(dir, name), content, { flag: 'wx' })
  add('index.html', '<title>发布页</title>')
  add('batch.test.cjs', code(true))
  const sum = path.join(dir, 'sum.test.mjs')
  fs.appendFileSync(sum, '// second test file\n')
  for (let n = 1; n <= 76; n++) add('说明-' + n + '.md', '一次发布记录。\n'.repeat(70))
  await refresh.click()
  await row.locator('.test-link').filter({ hasText: '需重测' }).waitFor()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(860, 600))
  await p.waitForFunction(() => innerWidth < 900)
  await row.locator('.page-link').waitFor()
  // The app can already be compact at higher DPI. Wait for the layout to settle.
  await p.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  )
  const panel = p.getByTitle('改动与黑板')
  if ((await count.getAttribute('aria-expanded')) === 'false') await panel.click()
  await p.locator('.side .filetitle').waitFor()
  const check = async (name, failed) => {
    await row.locator(failed ? '.fix-tests' : '.commit-work').waitFor()
    assert.equal(await row.locator(failed ? '.commit-work' : '.fix-tests').count(), 0)
    const value = failed ? '2303/2304' : '2304/2304'
    const total = failed ? p.locator('.triage-summary') : row.locator('.test-total')
    assert.equal(await total.getAttribute('title'), value)
    const layout = await row.evaluate(
      (el, label) => {
        const region = label.closest('.triage-bar, .delivery')
        const good =
          el.clientHeight <= 32 &&
          el.scrollWidth <= el.clientWidth + 1 &&
          Array.from(el.querySelectorAll('button')).every(
            (b) =>
              b.offsetWidth >= 24 && b.offsetHeight >= 24 && b.scrollWidth <= b.clientWidth + 1,
          )
        const visible = label.scrollWidth <= label.clientWidth + 1
        const cells = label.lastChild.nodeValue
        try {
          label.lastChild.nodeValue = '9'.repeat(40) + '/' + '9'.repeat(40)
          return {
            name: el.innerText.split('\n')[0],
            width: el.clientWidth,
            scale: devicePixelRatio,
            good,
            visible,
            shortened:
              label.scrollWidth > label.clientWidth &&
              region.scrollWidth <= region.clientWidth + 1 &&
              el.scrollWidth <= el.clientWidth + 1,
          }
        } finally {
          label.lastChild.nodeValue = cells
        }
      },
      await total.elementHandle(),
    )
    assert(layout.good && layout.visible && layout.shortened, JSON.stringify(layout))
    const model = p.locator('.tools .model > span')
    assert.match(await model.innerText(), /Codex 默认/)
    assert.match(await model.getAttribute('title'), /Codex · 默认模型/)
    assert(
      await model.evaluate((label) => label.scrollWidth <= label.clientWidth + 1),
      'Truncated default model',
    )
    assert.equal(await box.inputValue(), draft)
    await shot(name)
    console.log('Delivery', name, JSON.stringify(layout))
  }
  await run('失败')
  await check('delivery-failed', true)
  fs.writeFileSync(plan, code(false))
  await refresh.click()
  await row.locator('.test-link').filter({ hasText: '需重测' }).waitFor()
  await run('通过')
  await check('delivery-passed', false)
  await p.locator('.side header button').filter({ hasText: '黑板' }).click()
  await check('delivery-board', false)
  await p.locator('.side header button').filter({ hasText: '改动' }).click()
  await p.locator('.side .filetitle').waitFor()
  await count.click()
  await p.locator('.side').waitFor({ state: 'hidden' })
  assert.match(await count.innerText(), /80\s*个文件/)
  await check('delivery-compact', false)
  await row.locator('.test-link').click()
  await p
    .locator('dialog[open]')
    .getByText(/2304\/2304/)
    .first()
    .waitFor()
  await p.keyboard.press('Escape')
  assert.equal(await box.inputValue(), draft)
  await panel.click()
  await p.locator('.side .filetitle').waitFor()
  // Real spec output includes misleading application logs before its summary.
  fs.writeFileSync(
    plan,
    "console.log('1 passed previously');require('node:test').skip('x',()=>{})\n",
  )
  fs.writeFileSync(sum, "import test from 'node:test';test.skip('sum',()=>{})\n")
  await refresh.click()
  await row.locator('.test-link').filter({ hasText: '需重测' }).waitFor()
  // An in-flight read can contain the old batch file and the new sum diff.
  // Wait for the line counts of *both* edits, not the first stale badge.
  const batch = p.locator('.side .file').filter({ hasText: 'batch.test.cjs' })
  const sumRow = p.locator('.side .file').filter({ hasText: 'sum.test.mjs' })
  await batch.locator('.stats.green').filter({ hasText: /^\+1$/ }).waitFor()
  await sumRow.locator('.stats.red').filter({ hasText: /^−1$/ }).waitFor()

  // Now deliberately change a file *after* opening a long test report.
  const dialog = p.locator('dialog[open]')
  await row.locator('.test-link').click()
  const retry = dialog.getByRole('button', { name: '重新测试' })
  await retry.click({ trial: true })
  fs.appendFileSync(plan, '// changed while open\n')
  await retry.click()
  await dialog
    .getByRole('alert')
    .getByText(/未启动测试/)
    .waitFor()
  await batch.locator('.stats.green').filter({ hasText: /^\+2$/ }).waitFor()
  const history = dialog.locator('.previous-test')
  const toggle = history.locator('summary')
  await toggle.getByText('上次结果已过期', { exact: true }).waitFor()
  assert.doesNotMatch(await toggle.innerText(), /node --test/)
  assert.match(
    await dialog.getByRole('alert').innerText(),
    /新增 batch.test.cjs、修改 sum.test.mjs/,
  )
  assert.equal(await dialog.getByText(/batch\.test\.cjs/).count(), 1)
  assert.equal(await history.locator('pre').isVisible(), false)
  assert.doesNotMatch(await dialog.locator('.test-command').innerText(), /需重测|\d+ s/)
  const confirm = dialog.getByRole('button', { name: '确认并重测' })
  assert(await confirm.isEnabled())
  await shot('delivery-stale')
  await toggle.focus()
  await p.keyboard.press('Enter')
  await history.locator('pre').waitFor()
  assert.match(await history.innerText(), /上次命令 · node --test/)
  assert(await toggle.evaluate((el) => el === document.activeElement))
  assert(
    await dialog.evaluate((modal) => {
      const action = modal.querySelector('.end .primary')
      const report = modal.querySelector('.test-scroll')
      const visible = () => {
        const r = action.getBoundingClientRect()
        const el = document.elementFromPoint(r.left + 3, r.bottom - 4)
        return action.contains(el) && r.bottom <= modal.getBoundingClientRect().bottom
      }
      if (!visible() || report.scrollHeight <= report.clientHeight) return false
      report.scrollTop = report.scrollHeight
      const ok =
        report.scrollTop > 0 && visible() && modal.scrollHeight <= modal.clientHeight + 1
      report.scrollTop = 0
      return ok
    }),
    'Both the alert and the retry action must fit around the scrollable report',
  )
  await shot('delivery-stale-open')
  await toggle.focus()
  await p.keyboard.press('Space')
  await history.locator('pre').waitFor({ state: 'hidden' })
  await confirm.click()
  await dialog.waitFor({ state: 'detached' })
  await p.locator('.triage-badge').filter({ hasText: '无有效用例' }).waitFor()
  assert.match(await row.locator('.fix-tests').innerText(), /排查/)
  assert.equal(await row.locator('.commit-work').count(), 0)
  assert.equal(await p.locator('.triage-summary').innerText(), '0/2')
  assert.equal(await row.locator('.test-link').count(), 0)
  assert.equal(await box.inputValue(), draft)
  await p.locator('.triage-action[data-action="test"]').click()
  const detail = p.locator('dialog[open] .test-detail')
  await detail.getByText(/未执行有效用例/).waitFor()
  assert.match(await detail.innerText(), /退出码 0/)
  await shot('delivery-skipped')
  await detail.locator('.fix-tests').click()
  await detail.waitFor({ state: 'detached' })
  await p.waitForFunction(() =>
    document.querySelector('.compose textarea').value.includes('排查测试范围'),
  )
  assert((await box.inputValue()).startsWith(draft))
}
