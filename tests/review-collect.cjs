// The two unsent notes have already survived a task switch. Exercise the
// batch action using the real packaged diff and editor.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

async function collect({ p, task, primary, other, original: initial, shot, state }) {
  const original = '保留现有接口，先补回归测试，再处理下面的改动。'
  const batch = p.locator('.add-notes')
  const box = p.locator('.compose textarea')
  const dot = p.locator('.file-note-dot')
  const diff = p.locator('.side .diff')
  const note = diff.getByLabel('行批注')
  const file = (name) =>
    p.locator('.side .file').filter({ has: p.getByText(name, { exact: true }) })
  const stale = p.locator('.older-notes')
  const dismiss = () => p.getByRole('button', { name: '关闭提示' }).click()
  const unchanged = async (value = original) => {
    assert.equal(await box.inputValue(), value)
    const item = (await state()).tasks.find((row) => row.id === task.id)
    assert.equal(item.draft, value)
    assert.equal(item.runs.length, 0)
  }
  const both = async () => {
    await batch.waitFor()
    assert.equal(await dot.count(), 2)
    if (await note.count())
      await diff.getByRole('button', { name: '本条加入草稿', exact: true }).waitFor()
    assert.equal(await batch.getAttribute('aria-label'), '将 2 条批注加入草稿')
  }
  await both()
  await unchanged(initial)
  await box.fill(original)
  const list = p.locator('.change-list')
  const top = (await list.boundingBox()).y
  await note.fill('')
  await batch.waitFor({ state: 'detached' })
  assert.equal(await note.inputValue(), '')
  assert(Math.abs((await list.boundingBox()).y - top) < 1)
  await note.fill('补上文档用例')
  await both()
  await file(primary).click()
  assert.equal(await note.inputValue(), '旧任务的批注')
  await unchanged()
  await diff.getByTitle('取消批注').click()
  await diff.locator('.removed .line-number').nth(2).click()
  await note.fill('这条旧逻辑需要保留')
  await both()
  await shot('review-collect')
  // Switch while the file recheck is awaiting IPC. The current draft and
  // both unsent notes must remain with the original task.
  const another = (await state()).tasks.find((item) => item.id !== task.id)
  await batch.evaluate(async (button, id) => {
    button.click()
    if (innerWidth < 1100) {
      // The left and right panels share space at high display scales.
      document.querySelector('[title="展开任务栏"]').click()
      await Promise.resolve()
    }
    document.getElementById('task-' + id).click()
  }, another.id)
  await p.locator('#task-' + another.id + '.active').waitFor()
  assert.equal(await box.inputValue(), another.draft || '')
  assert.equal(await batch.count(), 0)
  await p.locator('#task-' + task.id).click()
  await p.locator('#task-' + task.id + '.active').waitFor()
  if (!(await diff.isVisible())) await p.getByTitle('改动与黑板').click()
  await both()
  await unchanged()
  assert.equal(await note.inputValue(), '这条旧逻辑需要保留')
  assert.equal(await p.locator('.error').count(), 0)
  const race = async (draft) =>
    batch.evaluate((button, draft) => {
      button.click()
      const input = document.querySelector(
        draft ? '.compose textarea' : '.line-editor textarea',
      )
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(
        input,
        '核对期间修改',
      )
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }, draft)
  await race(true)
  await p
    .locator('.error')
    .filter({ hasText: /草稿或任务已变化/ })
    .waitFor()
  await unchanged('核对期间修改')
  await both()
  await dismiss()
  await box.fill(original)
  await race(false)
  await p
    .locator('.error')
    .filter({ hasText: /已变化/ })
    .waitFor()
  await unchanged()
  assert.equal(await note.inputValue(), '核对期间修改')
  await both()
  await dismiss()
  await note.fill('这条旧逻辑需要保留')
  await box.fill('a'.repeat(39998))
  await batch.click()
  await p.locator('.error').filter({ hasText: '草稿过长' }).waitFor()
  await both()
  await unchanged('a'.repeat(39998))
  await dismiss()
  await box.fill(original)
  await batch.focus()
  await p.keyboard.press('Enter')
  await batch.waitFor({ state: 'detached' })
  await note.waitFor({ state: 'detached' })
  await p.locator('.compose textarea:focus').waitFor()
  assert.equal(await dot.count(), 0)
  const expected =
    original +
    '\n请修改 ' +
    primary +
    ':3（旧版已删除行），这条旧逻辑需要保留\n请修改 ' +
    other +
    ':1，补上文档用例'
  await unchanged(expected)
  await shot('review-collected')
  // Close an editor without discarding it, then rename another file between
  // the last refresh and collection. No part of the requested set may move.
  await diff.locator('.added .line-number').first().click()
  await note.fill('仍然有效')
  await file(other).click()
  await diff.locator('.added .line-number').first().click()
  await note.fill('旧文件上的问题')
  await note.press('Escape')
  await both()
  const from = path.join(task.dir, other)
  const renamed = '改名后的辅助.ts'
  fs.renameSync(from, path.join(task.dir, renamed))
  await batch.click()
  await stale.locator('summary').waitFor()
  await p
    .locator('.error')
    .filter({ hasText: /文件已变化/ })
    .waitFor()
  await unchanged(expected)
  assert.equal(await batch.count(), 0)
  await dismiss()
  await stale.locator('summary').click()
  assert.equal(await stale.getByLabel('旧批注内容').inputValue(), '旧文件上的问题')
  await stale.locator('summary').click()
  await file(renamed).click()
  await diff.locator('.added .line-number').first().click()
  await note.fill('改名后再次核验')
  await note.press('Escape')
  await batch.waitFor()
  assert.equal(await batch.getAttribute('aria-label'), '将 2 条批注加入草稿')
  await p.locator('.resume-note').waitFor()
  await batch.evaluate((button) => {
    button.click()
    button.click()
  })
  await batch.waitFor({ state: 'detached' })
  assert.equal(await p.locator('.resume-note').count(), 0)
  const combined =
    expected + '\n请修改 ' + primary + ':1，仍然有效\n请修改 ' + renamed + ':1，改名后再次核验'
  await unchanged(combined)
  await stale.locator('summary').click()
  assert.equal(await stale.getByLabel('旧批注内容').inputValue(), '旧文件上的问题')
  await stale.getByTitle('放弃旧批注').click()
  await stale.waitFor({ state: 'detached' })
  fs.renameSync(path.join(task.dir, renamed), from)
  await p.getByTitle('刷新改动').click()
  await file(renamed).waitFor({ state: 'detached' })
  await file(other).waitFor()
  await file(primary).click()
  await box.fill(initial)
  await unchanged(initial)
  console.log(
    'Collect current notes: stale rename, simultaneous edits, deleted line, size, double click and keyboard OK',
  )
}
module.exports = { collect }
