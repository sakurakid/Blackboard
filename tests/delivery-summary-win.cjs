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
  // Advance the base with extra cases. Skips and todos belong only to the merge.
  const invoke = (c) => p.evaluate((x) => window.desk.invoke(x), c)
  const target = process.argv.includes('--150')
    ? 'release/desktop/long-term-maintenance-for-the-windows-offline-editor/中文分支'
    : 'main'
  if (target !== 'main') {
    git('switch', '-c', target)
    await invoke({ action: 'refresh', id: pid })
  }
  const created = await invoke({
    action: 'new',
    id: pid,
    base: 'refs/heads/' + target,
    branch: 'feature/summary',
    value: '核对打包清单',
  })
  const id = created.current
  const task = created.tasks.find((t) => t.id === id)
  assert.equal(task.branch, 'feature/summary')
  fs.writeFileSync(path.join(task.dir, 'one.mjs'), 'export default 3\n')
  const { version, testKey } = (await invoke({ action: 'get' })).detail
  const started = await invoke({ action: 'test', id, version, testKey })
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
    "import test from 'node:test';test('added on main',()=>{});test.skip('external');test.todo('later')\n",
    { flag: 'wx' },
  )
  git('add', 'merge.test.mjs')
  git('commit', '-m', 'Another real test in this fixture')
  await p.reload()
  const link = p.locator('.receipt .summary-link')
  const cleanup = p.locator('.merge-status .cleanup-link')
  await link.waitFor()
  assert.equal(await cleanup.count(), 0)
  await link.click()
  const preview = p.locator('.delivery-preview')
  await preview.waitFor()
  assert.equal(
    await preview.locator('pre').innerText(),
    '本地提交 ' + source.slice(0, 8) + ' · 1 个文件\n提交前 · node --test 通过 1/1',
  )
  await invoke({ action: 'merge', id, version: source, base: target })
  await preview.waitFor({ state: 'detached' })
  await p.locator('.merge-status .green').first().waitFor()
  const commit = git('rev-parse', target)
  assert.notEqual(source, commit)
  const expected = [
    '本地提交 ' + source.slice(0, 8) + ' · 1 个文件',
    '提交前 · node --test 通过 1/1',
    '本地合并 ' + commit.slice(0, 8) + ' · node --test 通过 2/4 · 跳过 1 · 待办 1',
  ].join('\n')
  await summary({ p, expected, shot, name: 'delivery-summary-merged' })
  const notes = path.join(task.dir, 'notes.md')
  fs.writeFileSync(notes, 'new local notes\n', { flag: 'wx' })
  await p.reload()
  await link.click()
  await preview.getByText('未包含提交后的工作树改动').waitFor()
  assert.equal(await preview.locator('pre').textContent(), expected)
  await p.keyboard.press('Escape')
  assert.equal(await cleanup.count(), 0, 'Hide cleanup while a new edit exists')
  assert.equal(fs.readFileSync(notes, 'utf8'), 'new local notes\n')
  fs.unlinkSync(notes)
  await invoke({ action: 'draft', id, value: '之后核对打包文档' })
  await p.reload()
  await cleanup.waitFor()
  assert.equal(await p.locator('.intro').count(), 0)
  await cleanup.scrollIntoViewIfNeeded()
  const btn = await cleanup.evaluate((el) => {
    const b = el.getBoundingClientRect()
    const row = el.closest('.merge-status')
    const info = row.querySelector('.inspect-merge small').getBoundingClientRect()
    return {
      width: Math.round(b.width),
      height: b.height,
      fits:
        row.scrollWidth <= row.clientWidth && b.right <= innerWidth && b.bottom <= innerHeight,
      overlap:
        b.left < info.right &&
        info.left < b.right &&
        b.top < info.bottom &&
        info.top < b.bottom,
      clickable: document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2) === el,
    }
  })
  console.log('Cleanup link', JSON.stringify(btn))
  assert(btn.fits && btn.clickable && !btn.overlap && btn.height >= 26 && btn.width >= 66)
  await p.locator('.inspect-merge small').getByText(commit.slice(0, 8)).waitFor()
  await shot('cleanup-link')
  await cleanup.focus()
  await cleanup.press('Enter')
  const confirmation = p.getByRole('dialog', { name: '清理工作树？' })
  const cancel = confirmation.getByRole('button', { name: '取消' })
  const proceed = confirmation.getByRole('button', { name: '清理工作树' })
  await confirmation.waitFor()
  await confirmation.getByText(task.branch, { exact: true }).waitFor()
  assert.match(await confirmation.innerText(), /保留本地分支、对话和草稿/)
  assert(await cancel.evaluate((el) => document.activeElement === el))
  await shot('cleanup-prompt')
  await p.keyboard.press('Escape')
  await confirmation.waitFor({ state: 'detached' })
  assert(fs.existsSync(task.dir))
  assert.equal(git('rev-parse', task.branch), source)
  await cleanup.click()
  await confirmation.waitFor()
  fs.appendFileSync(path.join(project, '.git/info/exclude'), '\n*.local-cache\n')
  const local = path.join(task.dir, 'notes.local-cache')
  fs.writeFileSync(local, 'preserve', { flag: 'wx' })
  await proceed.click()
  await confirmation
    .getByRole('alert')
    .getByText(/忽略文件「notes.local-cache」/)
    .waitFor()
  assert.equal(fs.readFileSync(local, 'utf8'), 'preserve')
  await shot('cleanup-retained')
  await cancel.click()
  await confirmation.waitFor({ state: 'detached' })
  fs.unlinkSync(local)
  await cleanup.click()
  await proceed.click()
  await confirmation.waitFor({ state: 'detached' })
  const badge = p.locator('.merge-status').getByText('工作树已清理')
  await badge.waitFor()
  assert(!fs.existsSync(task.dir))
  assert.equal(await cleanup.count(), 0)
  await p.reload()
  await badge.waitFor()
  await badge.scrollIntoViewIfNeeded()
  await p.locator('#task-' + id + '.active').waitFor()
  const after = (await invoke({ action: 'get' })).tasks.find((t) => t.id === id)
  assert(after.closed && !after.archived)
  assert.equal(after.draft, '之后核对打包文档')
  assert.equal(await p.locator('.compose textarea').inputValue(), after.draft)
  assert.equal(git('rev-parse', task.branch), source)
  assert.equal(git('rev-parse', target), commit)
  await shot('cleanup-done')
  await summary({ p, expected, shot, name: 'delivery-summary-closed' })
  console.log(
    'Cleanup cancelled, ignored edit retained, retry kept branch, task, draft and receipt',
  )
  assert.equal(git('status', '--porcelain'), '')
  console.log(
    'Local summary kept original tests 1/1 separate from merge tests 2/4 (one skipped, one todo) and closed the stale preview',
  )
}
module.exports = { summary, merged }
