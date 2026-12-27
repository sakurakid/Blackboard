// Work entirely in the active review. All checks precede the first CLI call.
const assert = require('node:assert/strict')

async function ranges({
  p,
  diff,
  added,
  deleted,
  note,
  box,
  file,
  primary,
  other,
  expected,
  shot,
}) {
  const extend = (row) => row.click({ modifiers: ['Shift'] })
  const batch = p.locator('.add-notes')
  const selected = diff.locator('.selected-line')
  async function check(label, value, count) {
    const editor = diff.locator('.line-editor')
    await editor.getByText(label, { exact: true }).waitFor()
    assert.equal(await note.inputValue(), value)
    assert.equal(await selected.count(), count)
    assert.equal(await diff.locator('.selected-line + .line-editor').count(), 1)
    assert.equal(await box.inputValue(), expected)
    assert(await editor.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  }

  const first = '缓存命中时也要检查过期时间'
  await added.nth(3).click()
  await diff.getByText('按住 Shift 点另一行可选多行').waitFor()
  await note.fill(first)
  await extend(added.nth(7))
  await check('第 4–8 行', first, 5)
  await extend(added.nth(1))
  await check('第 2–4 行', first, 3)
  await added.nth(7).press('Shift+Enter')
  await check('第 4–8 行', first, 5)
  await extend(deleted.nth(5))
  await diff.getByText(/请分开批注/).waitFor()
  await check('第 4–8 行', first, 5)
  await note.press('Escape')
  await note.waitFor({ state: 'detached' })
  assert.equal(await diff.locator('.noted-line').count(), 1)
  assert.equal(await diff.locator('.noted-range').count(), 4)
  await added.nth(5).click()
  await check('第 4–8 行', first, 5)
  await extend(added.nth(6))
  await check('第 4–7 行', first, 4)
  await shot('range-note')

  const second = '单独保留空值检查'
  await added.nth(13).click()
  await note.fill(second)
  await extend(added.nth(6))
  await diff.getByText(/已有其他批注/).waitFor()
  await check('第 14 行', second, 1)
  await extend(added.nth(11))
  await check('第 12–14 行', second, 3)
  await file(other).click()
  await file(primary).click()
  await check('第 12–14 行', second, 3)
  await diff.getByTitle('下一条批注').click()
  await check('第 4–7 行', first, 4)

  const original = '旧版本的超时处理需要保留'
  await deleted.nth(10).click()
  await extend(deleted.nth(8))
  await note.fill(original)
  await check('旧版第 9–11 行（已删除）', original, 3)
  await note.press('Control+Enter')
  await note.waitFor({ state: 'detached' })
  const pending = expected + '\n请修改 ' + primary + ':9-11（旧版已删除行），' + original
  assert.equal(await box.inputValue(), pending)
  assert.equal(await batch.innerText(), '2 条批注加入草稿')
  await batch.click()
  await batch.waitFor({ state: 'detached' })
  assert.equal(
    await box.inputValue(),
    [
      pending,
      '请修改 ' + primary + ':4-7，' + first,
      '请修改 ' + primary + ':12-14，' + second,
    ].join('\n'),
  )
  assert.equal(await diff.locator('.noted-line,.noted-range,.line-editor').count(), 0)
  await box.fill(expected)
  console.log('Shift ranges, reverse, keyboard, mixed sides, overlap, restoration and order OK')
}

module.exports = { ranges }
