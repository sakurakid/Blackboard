const assert = require('node:assert/strict')

// Deliberately change the width while a long answer with unread results is
// unmounted. Keeping the original scrollTop would put item 36 off screen.
async function verifyLayout(app, page, state, shot) {
  const stream = page.locator('.stream')
  const item = page.locator('.prose li').nth(35)
  const original = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].getSize(),
  )
  const settle = async () =>
    page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))),
          ),
        ),
    )
  const resize = async (width, height) => {
    await app.evaluate(
      ({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size),
      [width, height],
    )
    await settle()
  }
  const distance = () =>
    item.evaluate(
      (el) =>
        el.getBoundingClientRect().top - el.closest('.stream').getBoundingClientRect().top,
    )
  const delta = []
  const check = async () => {
    await settle()
    const top = await distance()
    delta.push(Math.round(top))
    assert(Math.abs(top - 6) < 3, 'Reading position changed ' + JSON.stringify(delta))
    const current = await state()
    assert(current.tasks.find((row) => row.id === current.current).unread)
    const target = await page.locator('.jump-latest').evaluate((button) => {
      const rect = (s) => document.querySelector(s).getBoundingClientRect()
      const r = button.getBoundingClientRect()
      const main = rect('main')
      const stream = rect('.stream')
      const reading = rect('.reading')
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
      return {
        width: main.width,
        height: r.height,
        hit: button.contains(hit),
        inside: r.left >= main.left && r.right <= main.right - 8 && r.bottom <= stream.bottom,
        above: r.bottom <= stream.top,
        beside:
          r.left >= reading.right + 5 && r.top > stream.top && r.bottom >= stream.bottom - 30,
        title: rect('.tab-title').width,
        action: button.getAttribute('aria-label'),
      }
    })
    assert(
      target.hit && target.inside && target.height >= 28 && target.title >= 50,
      JSON.stringify(target),
    )
    assert(target.width >= 890 ? target.beside : target.above, JSON.stringify(target))
    assert.equal(target.action, '有新结果 · 回到底部')
  }
  await resize(1420, 880)
  await item.evaluate((el) => {
    const area = el.closest('.stream')
    area.scrollTop += el.getBoundingClientRect().top - area.getBoundingClientRect().top - 6
  })
  await check()
  const prior = await stream.evaluate((el) => el.scrollTop)
  await page.keyboard.press('Control+Tab')
  await page.locator('.tab').getByText('失败标记').waitFor()
  await resize(860, 600)
  await page.keyboard.press('Control+Tab')
  await item.waitFor()
  await check()
  const moved = await stream.evaluate((el) => el.scrollTop)
  assert(Math.abs(moved - prior) > 300, 'The fixture must cause line wrapping')
  await shot('reading-compact')
  await page.keyboard.press('Control+b')
  await page.locator('aside').waitFor({ state: 'detached' })
  await check()
  await resize(882, 610)
  await check()
  assert.equal(await page.locator('aside').count(), 0)
  await page.getByTitle('黑板与进展').click()
  await page.locator('.side').waitFor()
  await check()
  // A wide right pane must not move the jump target into the inspector.
  await resize(1660, 820)
  await check()
  await shot('reading-board')
  await resize(892, 620)
  assert.equal(await page.locator('aside, .side').count(), 1)
  await page.getByTitle('收起右栏').click()
  await page.locator('aside').waitFor()
  await resize(...original)
  await check()
  assert.equal(await page.locator('.side').count(), 0)
  await shot('reading-wide')

  const paragraph = page.locator('.prose li').nth(48)
  const sentence = (align) =>
    paragraph.evaluate((el, align) => {
      const area = el.closest('.stream')
      const text = el.firstChild
      const start = text.data.indexOf('重点是交付时间')
      if (start < 0) throw Error('Missing long paragraph')
      const range = document.createRange()
      range.setStart(text, start)
      range.setEnd(text, start + 1)
      const top = range.getBoundingClientRect().top - area.getBoundingClientRect().top
      if (align) area.scrollTop += top - 9
      return top
    }, align)
  await sentence(true)
  await settle()
  const before = await sentence(false)
  await resize(860, 600)
  const after = await sentence(false)
  assert(
    Math.abs(after - before) < 36,
    'Long paragraph moved by more than one line: ' + [before, after],
  )
  await resize(...original)
  assert(Math.abs((await sentence(false)) - before) < 3)
  console.log(
    'Single paragraph, target sentence y offsets',
    Math.round(before),
    Math.round(after),
  )

  // Simulate a reader without caret lookup. The old pixel fallback should
  // still work without clearing the unread flag or interrupting the draft.
  await stream.evaluate((el) => {
    Object.defineProperty(document, 'caretPositionFromPoint', {
      configurable: true,
      value: undefined,
    })
    el.scrollTop = 580
  })
  await settle()
  await page.keyboard.press('Control+Tab')
  await page.locator('.tab').getByText('失败标记').waitFor()
  await page.keyboard.press('Control+Tab')
  await item.waitFor()
  await settle()
  assert(Math.abs((await stream.evaluate((el) => el.scrollTop)) - 580) < 3)
  await page.evaluate(() => {
    delete document.caretPositionFromPoint
  })
  assert.equal(await page.locator('.compose textarea').inputValue(), '长回复的下一条草稿')
  console.log(
    'Reading item 36, y offsets and actual scroll delta',
    JSON.stringify(delta),
    Math.round(moved - prior),
  )
}
module.exports = { verifyLayout }
