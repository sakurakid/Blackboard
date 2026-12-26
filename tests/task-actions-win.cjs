const assert = require('node:assert/strict')

const focused = (locator) => locator.evaluate((el) => document.activeElement === el)

async function runningTaskMenu(p, id) {
  const row = p.locator('#' + id)
  await row.click({ button: 'right' })
  const menu = p.getByRole('menu')
  await menu.getByText('任务进行中，结束后可整理').waitFor()
  const commands = menu.getByRole('menuitem')
  assert.equal(await commands.count(), 2)
  for (const command of await commands.all()) {
    assert(await command.isDisabled())
    assert.equal(await command.getAttribute('aria-describedby'), 'task-blocked')
  }
  await menu.press('Escape')
  await menu.waitFor({ state: 'detached' })
}

async function organize({ p, sample, state, screenshot, box, group }) {
  const row = (id) => p.locator('#task-' + id)
  const more = (id) => p.locator('#task-' + id + ' + .task-more')
  const menu = p.getByRole('menu')
  const rename = menu.getByRole('menuitem', { name: '重命名任务' })
  const archive = menu.getByRole('menuitem', { name: '归档任务' })
  const archived = p.locator('.archive-toggle')
  const editor = p.locator('.rename-task input')
  const before = await state()
  const cli = before.tasks.find((t) => t.branch === 'review/cli').id
  const cache = before.tasks.find((t) => t.branch === 'review/cache').id
  const unread = before.tasks.find((t) => t.unread)
  const draft = await box.inputValue()
  const unchanged = async () => {
    const now = await state()
    assert.equal(now.current, sample)
    assert.equal(await box.inputValue(), draft)
    assert.equal(now.tasks.find((t) => t.id === unread.id).unread, unread.unread)
    assert.equal(now.tasks.find((t) => t.id === cache).title, '回归测试')
    assert.equal(await p.locator('.error').count(), 0)
    return now.tasks.find((t) => t.id === cli)
  }
  assert(unread)
  assert.equal(await archived.count(), 0)
  const layout = () => row(cli).locator('.task-title').boundingBox()
  const original = await layout()
  assert.equal(await more(cli).evaluate((el) => getComputedStyle(el).opacity), '0')
  await row(cli).hover()
  assert.equal(await more(cli).evaluate((el) => getComputedStyle(el).opacity), '1')
  assert.deepEqual(await layout(), original)
  await more(cli).click()
  await rename.waitFor()
  assert(await focused(rename))
  assert.equal(await more(cli).getAttribute('aria-expanded'), 'true')
  assert.equal(await menu.getAttribute('aria-label'), '回归测试 · review/cli · 任务操作')
  await p.keyboard.press('End')
  assert(await focused(archive))
  await p.keyboard.press('ArrowDown')
  assert(await focused(rename))
  await p.keyboard.press('ArrowUp')
  assert(await focused(archive))
  await p.keyboard.press('Home')
  assert(await focused(rename))
  await menu.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
  await screenshot('sidebar-menu')
  await p.keyboard.press('Escape')
  assert(await focused(more(cli)))
  await row(cli).focus()
  await p.keyboard.press('Shift+F10')
  await rename.waitFor()
  await p.keyboard.press('Escape')
  assert(await focused(row(cli)))
  await p.keyboard.press('Shift+F10')
  await rename.waitFor()
  await p.keyboard.press('Enter')
  await editor.waitFor()
  assert.equal(await editor.inputValue(), '回归测试')
  await editor.fill('   ')
  assert(await p.getByTitle('保存名称').isDisabled())
  await editor.press('Enter')
  const session = await p.context().newCDPSession(p)
  await editor.fill('')
  await session.send('Input.imeSetComposition', {
    text: 'jian',
    selectionStart: 4,
    selectionEnd: 4,
  })
  await editor.evaluate((el) => el.form.requestSubmit())
  assert.equal((await unchanged()).title, '回归测试')
  await session.send('Input.insertText', { text: '检查' })
  await session.detach()
  assert.equal(await editor.inputValue(), '检查')
  await editor.press('Control+Enter')
  assert.equal((await unchanged()).title, '回归测试')
  await editor.fill('不保存')
  await editor.press('Escape')
  assert.equal((await unchanged()).title, '回归测试')
  await row(cli).click({ button: 'right' })
  await rename.click()
  await editor.fill('命令行回归测试')
  await editor.evaluate((el) =>
    Promise.all(
      el
        .closest('.float')
        .getAnimations()
        .map((a) => a.finished),
    ),
  )
  await screenshot('sidebar-rename')
  await editor.press('Enter')
  await row(cli).locator('.task-title').filter({ hasText: '命令行回归测试' }).waitFor()
  assert.equal((await unchanged()).title, '命令行回归测试')
  await row(cli).click({ button: 'right' })
  // A frame may run after the IPC reply, before React commits the removed
  // row and menu. Exercise that edge without delaying the Windows test.
  const restore = await archive.evaluateHandle((button, id) => {
    const panel = button.closest('[role=menu]')
    const frame = window.requestAnimationFrame
    let early
    window.requestAnimationFrame = (fn) => {
      if (!early && panel.isConnected && panel.contains(document.activeElement)) {
        early = { menu: panel.isConnected, row: !!document.getElementById('task-' + id) }
        queueMicrotask(() => fn(performance.now()))
        return 0
      }
      return frame.call(window, fn)
    }
    button.focus()
    button.click()
    return () => {
      window.requestAnimationFrame = frame
      return { early, focused: document.activeElement.id || document.activeElement.tagName }
    }
  }, cli)
  try {
    await row(cli).waitFor({ state: 'detached' })
    await archived.waitFor()
    assert((await unchanged()).archived)
  } finally {
    console.log('After closing row menu', await restore.evaluate((fn) => fn()))
    await restore.dispose()
  }
  await p.waitForFunction((id) => document.activeElement.id === 'task-' + id, cache)
  await group.locator('button.grow').click()
  await p.locator('.tree').evaluate((el) => {
    el.scrollTop = 0
  })
  await row(unread.id).click({ button: 'right' })
  await rename.waitFor()
  const tree = p.locator('.tree')
  await tree.evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  assert(
    await row(unread.id).evaluate(
      (el) =>
        el.getBoundingClientRect().bottom < el.closest('.tree').getBoundingClientRect().top,
    ),
  )
  await menu.waitFor({ state: 'detached' })
  await row(unread.id).click({ button: 'right' })
  await archive.evaluate((button) => {
    button.click()
    document.querySelector('.compose textarea').focus()
  })
  await row(unread.id).waitFor({ state: 'detached' })
  await unchanged()
  assert(await focused(box), '归档回执不能抢走草稿焦点')
  await p.locator('.tree').evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  assert(
    await archived.evaluate((el) => {
      const b = el.getBoundingClientRect()
      return (
        b.y >= document.querySelector('.tree').getBoundingClientRect().bottom - 1 &&
        b.bottom <= document.querySelector('.usage').getBoundingClientRect().top + 1
      )
    }),
  )
  await archived.click()
  await row(unread.id).locator('.unread-dot').waitFor()
  await screenshot('sidebar-archive')
  for (const id of [cli, unread.id]) {
    await row(id).click({ button: 'right' })
    await menu.getByRole('menuitem', { name: '取消归档' }).click()
  }
  await archived.waitFor({ state: 'detached' })
  await row(sample).waitFor()
  assert(!(await unchanged()).archived)
  await row(sample).click({ button: 'right' })
  await archive.click()
  await p.getByTitle('归档任务仍保留工作目录，点此恢复').waitFor()
  await row(sample).locator('.task-indicator').filter({ hasText: '已归档' }).waitFor()
  await unchanged()
  await row(cli).click()
  await row(sample).waitFor({ state: 'detached' })
  await archived.click()
  await row(sample).click({ button: 'right' })
  await menu.getByRole('menuitem', { name: '取消归档' }).click()
  await archived.waitFor({ state: 'detached' })
  await row(sample).click()
  await row(sample).locator('..').locator('.task.active').waitFor()
  assert.equal((await unchanged()).title, '命令行回归测试')
  // Simulate another command winning the race while the inline editor is open.
  await row(cli).click({ button: 'right' })
  await rename.click()
  await editor.fill('迟到的覆盖')
  await p.evaluate(
    (id) => window.desk.invoke({ id, action: 'rename', value: '另一次修改' }),
    cli,
  )
  await editor.press('Enter')
  await p.locator('.error').filter({ hasText: '任务' }).waitFor()
  await row(cli).locator('.task-title').filter({ hasText: '另一次修改' }).waitFor()
  await editor.waitFor({ state: 'detached' })
  await p.getByRole('button', { name: '关闭提示' }).click()
  assert.equal((await unchanged()).title, '另一次修改')
  console.log('Row menu, IME-safe rename, archive, unread, keyboard and independent drafts OK')
}

module.exports = { runningTaskMenu, organize }
