const assert = require('node:assert/strict')

// Refuse a single local asset in a disposable app. Both windows must be
// usable without the other view, including after retrying the same URL.
module.exports = async function checkWindowEntries(app, page) {
  const snapshot = () => page.evaluate(() => window.desk.invoke({ action: 'get' }))
  const before = await snapshot()
  const task = before.tasks.find((t) => t.id === before.current)
  const step = task.runs.at(-1).id
  const refuse = (file) =>
    app.evaluate(({ session }, file) => {
      const network = session.defaultSession.webRequest
      if (!file) return network.onBeforeRequest(null)
      network.onBeforeRequest((details, done) => {
        const name = details.url.split('/').pop()
        done({ cancel: name.startsWith(file) && name.endsWith('.js') })
      })
    }, file)
  const retry = async (p, text, other) => {
    await p.getByRole('alert').filter({ hasText: text }).waitFor({ timeout: 6000 })
    assert.equal(await p.locator('.compose, .inspector').count(), 0)
    await refuse(other)
    await Promise.all([
      p.waitForEvent('load'),
      p.getByRole('button', { name: '重新加载' }).click(),
    ])
  }
  try {
    await refuse('src-')
    await page.reload()
    await retry(page, '小黑板加载失败', 'run-window-')
    await page.locator('.answer .prose table').waitFor()
    assert.equal(await page.locator('.compose textarea').inputValue(), task.draft)

    const [inspector] = await Promise.all([
      app.waitForEvent('window', { timeout: 8000 }),
      page.evaluate((id) => window.desk.openRun(id), step),
    ])
    await retry(inspector, '步骤详情加载失败', 'src-')
    await inspector.locator('.inspect-body .answer table').waitFor({ timeout: 8000 })
    assert.equal(new URL(inspector.url()).hash, '#run=' + step)
    await assert.rejects(
      inspector.evaluate(() => window.desk.invoke({ action: 'get' })),
      /只能查看/,
    )
    await inspector.close()
    const after = await snapshot()
    assert.equal(after.current, task.id)
    const current = after.tasks.find((t) => t.id === task.id)
    assert.equal(current.draft, task.draft)
    assert.deepEqual(
      current.runs.map((r) => r.id),
      task.runs.map((r) => r.id),
    )
    console.log(
      'Independent main and step views, missing scripts, local reload and read-only scope OK',
    )
  } finally {
    await refuse(null)
  }
}
