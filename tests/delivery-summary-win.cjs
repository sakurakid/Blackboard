// Exercise native local commits and the real test runner. Only the clipboard
// is replaced. Never read from or write to the system clipboard in this suite.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

async function summary({ p, expected, shot, name, checkFailure = false }) {
  const link = p.locator('.receipt .summary-link')
  const dialog = p.getByRole('dialog', { name: '交付摘要' })
  await p.evaluate(() => {
    if (Object.hasOwn(navigator, 'clipboard')) throw Error('Unexpected clipboard override')
    window.copiedReceipts = []
    window.denyCopy = false
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text) => {
          if (window.denyCopy) throw Error('test rejection')
          window.copiedReceipts.push(text)
        },
      },
    })
  })
  try {
    await link.focus()
    await link.press('Enter')
    await dialog.waitFor()
    const button = dialog.locator('button')
    assert(await button.evaluate((el) => document.activeElement === el))
    assert.equal(await dialog.locator('pre').textContent(), expected)
    assert.deepEqual(await p.evaluate(() => window.copiedReceipts), [])
    const fits = await dialog.evaluate((el) => {
      const r = el.getBoundingClientRect()
      return (
        r.top >= 0 &&
        r.bottom <= innerHeight &&
        r.left >= 0 &&
        r.right <= innerWidth &&
        el.scrollWidth <= el.clientWidth &&
        el.scrollHeight <= el.clientHeight
      )
    })
    assert(fits)
    await shot(name)
    if (checkFailure) {
      await p.evaluate(() => {
        window.denyCopy = true
      })
      await button.click()
      await dialog.getByText(/复制失败/).waitFor()
      assert.equal(await dialog.locator('pre').textContent(), expected)
      assert.deepEqual(await p.evaluate(() => window.copiedReceipts), [])
      await p.evaluate(() => {
        window.denyCopy = false
      })
    }
    await button.click()
    await dialog.getByText('已复制').waitFor()
    assert.deepEqual(await p.evaluate(() => window.copiedReceipts), [expected])
    await p.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    assert(await link.evaluate((el) => document.activeElement === el))
  } finally {
    await p.evaluate(() => {
      delete navigator.clipboard
      delete window.copiedReceipts
      delete window.denyCopy
    })
  }
}

async function merged({ p, project, git, pid, shot }) {
  // Use another task in the disposable project after the original workflow.
  // Advance the base with another test. The merge must report 2/2 independently.
  const invoke = (c) => p.evaluate((x) => window.desk.invoke(x), c)
  const created = await invoke({
    action: 'new',
    id: pid,
    base: 'refs/heads/main',
    branch: 'feature/summary',
    value: '不应复制的提问',
  })
  const id = created.current
  const task = created.tasks.find((t) => t.id === id)
  assert.equal(task.branch, 'feature/summary')
  fs.writeFileSync(path.join(task.dir, 'one.mjs'), 'export default 3\n')
  const version = (await invoke({ action: 'get' })).detail.version
  const started = await invoke({ action: 'test', id, version })
  assert.equal(started.current, id)
  assert.equal(started.tasks.find((t) => t.id === id).test?.state, '测试中')
  await p.reload()
  await p.locator('#task-' + id + '.active').waitFor()
  await p.locator('.test-link').filter({ hasText: '通过' }).first().waitFor()
  const checked = await invoke({ action: 'get' })
  assert.equal(checked.current, id)
  assert.equal(checked.tasks.find((t) => t.id === id).test.state, '通过')
  const delivered = await invoke({ action: 'deliver', id, version })
  const source = delivered.tasks.find((t) => t.id === id).commit
  assert.equal(git('rev-parse', 'feature/summary'), source)
  fs.writeFileSync(
    path.join(project, 'merge.test.mjs'),
    "import test from 'node:test';test('added on main',()=>{})\n",
    { flag: 'wx' },
  )
  git('add', 'merge.test.mjs')
  git('commit', '-m', 'Another real test in this fixture')
  await p.reload()
  const link = p.locator('.receipt .summary-link')
  await link.click()
  const preview = p.locator('.delivery-preview')
  await preview.waitFor()
  assert.equal(
    await preview.locator('pre').innerText(),
    '本地提交 ' + source.slice(0, 8) + ' · 1 个文件\n提交前 · node --test 通过 1/1',
  )
  await invoke({ action: 'merge', id, version: source, base: 'main' })
  await preview.waitFor({ state: 'detached' })
  await p.locator('.merge-status .green').first().waitFor()
  const commit = git('rev-parse', 'main')
  assert.notEqual(source, commit)
  const expected = [
    '本地提交 ' + source.slice(0, 8) + ' · 1 个文件',
    '提交前 · node --test 通过 1/1',
    '本地合并 ' + commit.slice(0, 8) + ' · node --test 通过 2/2',
  ].join('\n')
  await summary({ p, expected, shot, name: 'delivery-summary-merged' })
  fs.writeFileSync(path.join(task.dir, 'notes.md'), 'new local notes\n', { flag: 'wx' })
  await p.reload()
  await link.click()
  await preview.getByText('未包含提交后的工作树改动').waitFor()
  assert.equal(await preview.locator('pre').textContent(), expected)
  await p.keyboard.press('Escape')
  assert.equal(git('status', '--porcelain'), '')
  console.log(
    'Local summary kept original tests 1/1 separate from merge tests 2/2 and closed the stale preview',
  )
}
module.exports = { summary, merged }
