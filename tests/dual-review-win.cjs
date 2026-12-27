// Loaded by quick-review-win.cjs --dual. Every call goes to a fixture CLI.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { waitForDesk } = require('./wait-for-desk.cjs')

module.exports = async function dualReview({ p, box, invoke, read, resize, shot, id, sample }) {
  const plus = p.locator('.tools .add-attachment')
  const menu = p.locator('.attachment-menu')
  const entry = menu.getByRole('button', { name: '两人独立审查' })
  const bar = p.locator('.dual-review')
  const cancel = bar.getByLabel('取消本轮指定')
  const select = bar.getByLabel('审查组合')
  const send = p.getByRole('button', { name: '发给 2 家', exact: true })
  const ready = () => p.locator('.tools .dual-send:enabled').waitFor()
  const open = async () => {
    await plus.click()
    await entry.click()
    await ready()
  }
  const task = (db) => db.tasks.find((t) => t.id === db.current)
  const actors = () =>
    bar.locator('.review-person img').evaluateAll((items) => items.map((img) => img.alt))
  const fit = async () => {
    const layout = await bar.evaluate((node) => {
      const rect = (s) => document.querySelector(s).getBoundingClientRect()
      const button = rect('.tools .dual-send')
      const context = rect('.tools .context-size')
      const add = rect('.tools .add-attachment')
      const names = rect('.dual-review .review-names')
      const x = rect('.dual-review .cancel-recipients')
      return {
        width: node.clientWidth,
        overflow: node.scrollWidth - node.clientWidth,
        visible: [...node.querySelectorAll('.review-person span')].map((s) => [
          s.clientWidth,
          s.scrollWidth,
        ]),
        safe:
          x.left >= names.right &&
          context.right < button.left &&
          button.right <= innerWidth &&
          Math.abs(button.y - add.y) <= 1 &&
          button.bottom <= innerHeight &&
          button.height >= 31,
        composer:
          document.querySelector('.compose .box').scrollWidth -
          document.querySelector('.compose .box').clientWidth,
      }
    })
    assert(
      layout.safe &&
        layout.overflow <= 1 &&
        layout.composer <= 1 &&
        layout.visible.length === 2 &&
        layout.visible.every(([w, natural]) => natural > 0 && w >= Math.min(42, natural)),
      JSON.stringify(layout),
    )
    assert.equal(await p.locator('.tools .model, .tools .send-review').count(), 0)
  }
  const author = await invoke('get')
  assert.equal(task(author).id, id)
  assert.equal(task(author).provider, 'claude')
  const choice = p.locator('.tools .agency')
  await choice.click()
  await p.locator('.tools .agency[aria-pressed="false"]').waitFor()
  await plus.click()
  await menu.waitFor()
  assert.equal(await entry.count(), 0)
  await p.keyboard.press('Escape')
  await choice.click()
  await p.locator('.tools .agency[aria-pressed="true"]').waitFor()
  await resize(860, 600)
  const draft = '检查覆盖、回滚和异常退出。'
  await box.fill(draft)
  await plus.click()
  await entry.waitFor()
  await shot('dual-menu')
  await entry.evaluate((button) => {
    button.click()
    const editor = document.querySelector('.compose textarea')
    for (const flags of [{ isComposing: true }, { keyCode: 229 }, {}])
      editor.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          bubbles: true,
          cancelable: true,
          ...flags,
        }),
      )
  })
  await ready()
  await p.locator('.send-note').filter({ hasText: '未发送' }).waitFor()
  assert.equal(await select.count(), 0)
  assert.deepEqual(await actors(), ['Codex', 'Google'])
  assert.match(await p.locator('.dual-source').innerText(), /只读.*已附差异.*1 个文件/)
  assert.equal(await box.inputValue(), draft)
  assert.equal(read('calls'), 'claude\n')
  await cancel.click()
  await bar.waitFor({ state: 'hidden' })
  assert.equal(await box.inputValue(), draft)
  await open()
  await p.reload()
  await ready()
  await fit()
  assert.equal(await box.inputValue(), draft)
  await shot('dual-pair')
  await p.getByTitle('查看下轮上下文').click()
  const panel = p.locator('.context-panel')
  await panel.getByText('两人独立审查', { exact: true }).waitFor()
  assert.deepEqual(await panel.locator('.context-access').allInnerTexts(), ['只读', '只读'])
  assert.deepEqual(
    await panel
      .locator('.context-recipient')
      .evaluateAll((rows) => rows.map((row) => row.dataset.provider)),
    ['codex', 'google'],
  )
  await shot('dual-context')
  await p.keyboard.press('Escape')
  await panel.waitFor({ state: 'hidden' })
  await box.fill('')
  await ready()
  await fit()
  await shot('dual-empty')
  assert.equal(read('calls'), 'claude\n')
  await send.click()
  const retry = p.getByRole('button', { name: '只重试 Gemini', exact: true })
  await retry.waitFor()
  await p
    .locator('#task-' + id + '.active')
    .getByText('审查 1/2', { exact: true })
    .waitFor()
  await p
    .locator('.triage-bar')
    .getByText(/Gemini 未完成/)
    .waitFor()
  const first = task(await invoke('get'))
  assert.equal(first.runs.length, 3)
  assert.equal(first.provider, 'claude')
  assert.equal(first.runs[1].context, first.runs[2].context)
  assert.deepEqual(
    first.runs.slice(1).map((r) => r.state),
    ['已完成', '失败'],
  )
  const reply = p.locator('#run-' + first.runs[1].id)
  assert(await reply.isVisible())
  assert(read('first-review').includes('只读，审阅当前改动'))
  assert(read('second-review').includes('只读，审阅当前改动'))
  assert(!read('first-review').includes(draft))
  assert.equal(read('calls').trim().split('\n').sort().join(','), 'agy,claude,codex')
  await shot('dual-failed')
  await box.fill('下一件事，先不要发送。')
  await retry.click()
  await p.getByText('升级失败后缺少还原说明。', { exact: true }).first().waitFor()
  assert.equal(await box.inputValue(), '下一件事，先不要发送。')
  assert.equal(read('second-review'), read('retry-review'))
  assert(!read('retry-review').includes('安装目录里已有配置'))
  assert(!read('retry-review').includes('下一件事'))
  assert.equal(read('calls').trim().split('\n').sort().join(','), 'agy,agy,claude,codex')
  const finished = task(await invoke('get'))
  assert.equal(finished.runs.length, 3)
  assert.equal(finished.runs[1].id, first.runs[1].id)
  const links = p.getByRole('navigation', { name: '本轮回答导航' })
  await links.waitFor()
  assert.equal(await links.locator('button').count(), 2)
  assert.equal(await links.getByTitle('回到本轮问题').count(), 0)
  await links.getByTitle('跳到 Gemini 的回答').click()
  assert.equal(await p.evaluate(() => document.activeElement.id), 'run-' + finished.runs[2].id)
  assert.equal(await p.getByRole('button', { name: '只读审查', exact: true }).count(), 2)
  await links.getByTitle('跳到 Codex 的回答').click()
  assert(await reply.evaluate((node) => node === document.activeElement))
  await shot('dual-result')
  const opinion = p.locator('.compose .opinion')
  const second = p.locator('#run-' + finished.runs[2].id)
  await reply.getByLabel('引用这条意见').click()
  await opinion.locator('.opinion-label').filter({ hasText: 'Codex' }).waitFor()
  await second.getByLabel('改引整条意见').click()
  await opinion.locator('.opinion-label').filter({ hasText: 'Gemini' }).waitFor()
  const chosen = task(await invoke('get'))
  assert.equal(chosen.quote?.id, finished.runs[2].id)
  assert.equal(chosen.quote?.text, '升级失败后缺少还原说明。')
  assert.equal(chosen.provider, finished.provider)
  assert.equal(chosen.model, finished.model)
  assert.equal(chosen.access, finished.access)
  assert.equal(chosen.draft, '下一件事，先不要发送。')
  assert.equal(await box.inputValue(), chosen.draft)
  assert.equal(await opinion.count(), 1)
  assert.equal(read('calls').trim().split('\n').sort().join(','), 'agy,agy,claude,codex')
  await shot('dual-quote-replace')
  await opinion.getByLabel('移除引用').click()
  await opinion.waitFor({ state: 'hidden' })

  // A manual, unattributed edit permits three combinations but never hides the uncertainty.
  await p.locator('#task-' + sample).click()
  await p.locator('#task-' + sample + '.active').waitFor()
  const original = task(await waitForDesk(p, '手工写入示例', (db) => db.current === sample))
  assert.equal(original.sample, true)
  await open()
  assert.equal(await select.locator('option').count(), 3)
  await fit()
  await shot('dual-options')
  await bar.locator('.review-person span').evaluateAll((labels) => {
    for (const item of labels) {
      item.dataset.real = item.textContent
      item.textContent += ' · 超长测试型号和独立的团队账号别名'.repeat(4)
    }
  })
  await fit()
  await shot('dual-long')
  await bar.locator('.review-person span').evaluateAll((labels) => {
    for (const item of labels) item.textContent = item.dataset.real
  })
  assert.match(await p.locator('.dual-source .gold').first().innerText(), /缺来源与要求/)
  const value = await select.inputValue()
  const other = (
    await select.locator('option').evaluateAll((options) => options.map((o) => o.value))
  ).find((v) => v !== value)
  await select.selectOption(other)
  await waitForDesk(
    p,
    '切换两人，等待确认',
    (db) => task(db).direct?.providers.join('/') === other,
  )
  await ready()
  assert.equal(await select.inputValue(), other)
  assert.equal(await box.inputValue(), original.draft)
  await fit()
  await shot('dual-other')
  fs.appendFileSync(path.join(original.dir, 'rotation.ts'), '\n// 新的本地改动\n')
  await p.reload()
  await bar.getByText(/改动已变化/).waitFor()
  assert(await send.isDisabled())
  await box.press('Enter')
  await shot('dual-stale')
  await cancel.click()
  await bar.waitFor({ state: 'hidden' })
  assert.equal(await box.inputValue(), original.draft)
  assert.equal(read('calls').trim().split('\n').sort().join(','), 'agy,agy,claude,codex')
  console.log(
    'Independent reviews: 2 recipients, preserved draft, cancel/IME, explicit send, identical material, 1 retry, 3 choices and stale guard OK',
  )
}
