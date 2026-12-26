// Ignore the host clipboard. Deny the first write and verify the exact text on retry.
const assert = require('node:assert/strict')
module.exports = async (page, target, expected) => {
  await page.evaluate(() => {
    const writes = []
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writes,
        async writeText(text) {
          writes.push(text)
          if (writes.length === 1) throw new DOMException('Unavailable', 'NotAllowedError')
        },
      },
    })
  })
  try {
    await target.click()
    const retry = page.getByTitle('复制失败，请选中文字后手动复制', { exact: true })
    await retry.waitFor({ timeout: 2500 })
    assert.equal(
      await retry.evaluate((el) => getComputedStyle(el, '::after').content),
      '"复制失败"',
    )
    await retry.press('Enter')
    await page.getByTitle('已复制', { exact: true }).waitFor({ timeout: 2500 })
    const writes = await page.evaluate(() => navigator.clipboard.writes)
    assert.equal(writes.length, 2)
    assert.equal(writes[0], writes[1])
    assert.match(writes[1], expected)
  } finally {
    await page.evaluate(() => {
      delete navigator.clipboard
    })
  }
}
