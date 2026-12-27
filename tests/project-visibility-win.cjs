// sidebar-win.cjs --projects. The file chooser and all providers are local fixtures.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { waitForDesk } = require('./wait-for-desk.cjs')

module.exports = async function projectVisibility({
  app,
  p,
  dir,
  box,
  state,
  search,
  screenshot,
  release,
}) {
  const invoke = (action, id, value) =>
    p.evaluate((c) => window.desk.invoke(c), { action, id, value })
  const folders = ['产品组', '工具组'].map((name) => path.join(dir, name, '安装说明'))
  for (const folder of folders) fs.mkdirSync(folder, { recursive: true })
  await app.evaluate(
    ({ dialog }, paths) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [paths.shift()] })
    },
    [...folders, folders[0]],
  )
  const first = (await invoke('folder')).projects.at(-1)
  const second = (await invoke('folder')).projects.at(-1)
  const next = await invoke('new', first.id, '保留草稿的任务')
  const active = next.current
  const primary = p.locator('#project-' + first.id)
  const secondary = p.locator('#project-' + second.id)
  const menu = p.getByRole('menuitem', { name: '从「全部」隐藏' })
  const undo = p.locator('.hidden-notice').getByText('撤销')
  const hidden = async (id, expected = true) =>
    waitForDesk(
      p,
      '隐藏状态同步',
      (db) => !!db.projects.find((item) => item.id === id)?.hiddenFromSidebar === expected,
    )
  const draft = '升级之前要备份数据，还没有准备好发送'
  await p.reload()
  await primary.waitFor()
  await box.fill(draft)
  await waitForDesk(
    p,
    '当前草稿已保存',
    (db) => db.tasks.find((x) => x.id === active)?.draft === draft,
  )
  await primary.focus()
  await p.keyboard.press('Shift+F10')
  await menu.waitFor()
  assert.equal(await menu.getAttribute('aria-disabled'), 'false')
  await screenshot('projects-menu')
  const hint = p.locator('#project-visibility-hint')
  assert(
    await hint.evaluate(
      (el) =>
        el.clientHeight -
          parseFloat(getComputedStyle(el).paddingTop) -
          parseFloat(getComputedStyle(el).paddingBottom) <
        2.5 * parseFloat(getComputedStyle(el).lineHeight),
    ),
    '提示孤字换行',
  )
  await p.keyboard.press('Escape')
  await menu.waitFor({ state: 'hidden' })
  assert(await primary.evaluate((el) => el === document.activeElement))
  await primary.click({ button: 'right' })
  await menu.click()
  await primary.waitFor({ state: 'detached' })
  const post = await hidden(first.id)
  assert.equal(post.current, active)
  assert.equal(await box.inputValue(), draft)
  assert(await secondary.isVisible())
  assert.equal(post.tasks.find((x) => x.id === active).archived, undefined)
  assert(!(await undo.evaluate((el) => el === document.activeElement)))
  await screenshot('projects-undo')
  await undo.click()
  await primary.waitFor()
  await hidden(first.id, false)
  assert.equal(await box.inputValue(), draft)
  // The background folder has no tasks. It must still be recoverable by keyboard.
  const remove = async (locator) => {
    const header = locator.locator('..')
    await header.hover()
    await header.getByTitle('项目操作 · Shift+F10', { exact: true }).click()
    await menu.click()
    await locator.waitFor({ state: 'detached' })
  }
  await secondary.focus()
  await p.keyboard.press('Shift+F10')
  await menu.waitFor()
  await p.keyboard.press('End')
  await p.keyboard.press('Enter')
  await secondary.waitFor({ state: 'detached' })
  await p.locator('.hidden-notice button:focus').waitFor()

  assert(await undo.evaluate((el) => el === document.activeElement))
  await p.keyboard.press('Enter')
  await secondary.waitFor()
  assert(await secondary.evaluate((el) => el === document.activeElement))
  await remove(secondary)
  await remove(primary)
  await p.reload()
  await box.waitFor()
  assert.equal(await box.inputValue(), draft)
  assert.equal(await primary.count(), 0)
  assert.equal(await secondary.count(), 0)
  const recover = p.locator('.hidden-projects button')
  await p.keyboard.press('Control+k')
  await recover.first().waitFor()
  assert.equal(await recover.count(), 2)
  assert.match(await recover.first().innerText(), /产品组/)
  assert.match(await recover.last().innerText(), /工具组/)
  await screenshot('projects-hidden')
  await search.fill('工具组')
  await recover.filter({ hasText: '工具组' }).waitFor()
  assert.equal(await recover.count(), 1)
  await search.fill('')
  await recover.last().filter({ hasText: '工具组' }).waitFor()
  assert.equal(await recover.count(), 2)
  await search.press('ArrowUp')
  await p.locator('.hidden-projects button.highlight').filter({ hasText: '工具组' }).waitFor()
  await search.press('Enter')
  await hidden(second.id, false)
  await secondary.waitFor()
  assert.equal(await primary.count(), 0)
  assert.equal((await state()).current, active)
  assert.equal(await box.inputValue(), draft)
  await p.keyboard.press('Control+k')
  await search.fill('保留草稿的任务')
  await p.locator('#task-' + active).waitFor()
  await screenshot('projects-search')
  await search.press('Enter')
  await p.locator('.find input:placeholder-shown').waitFor()
  await hidden(first.id)
  assert.equal(await box.inputValue(), draft)
  const reopened = await invoke('folder')
  assert.equal(reopened.projects.at(-1).id, first.id)
  assert.equal(reopened.projects.filter((x) => x.path === first.path).length, 1)
  assert(!reopened.projects.at(-1).hiddenFromSidebar)
  await p.reload()
  await primary.waitFor()
  await remove(primary)
  await box.fill('只读发版检查 A')
  await box.press('Enter')
  await primary.waitFor()
  await p.locator('.tools .send.stopping').waitFor()
  await primary.click({ button: 'right' })
  await menu.waitFor()
  assert.equal(await menu.getAttribute('aria-disabled'), 'true')
  await screenshot('projects-busy')
  await p.keyboard.press('End')
  await p.keyboard.press('Enter')
  await menu.waitFor()
  await hidden(first.id, false)
  await p.keyboard.press('Escape')
  await menu.waitFor({ state: 'hidden' })
  const talk = await invoke('talk')
  await p.reload()
  await p.locator('#task-' + talk.current + '.active').waitFor()
  release('A')
  await waitForDesk(
    p,
    '后台结果仍未读',
    (db) => !!db.tasks.find((x) => x.id === active)?.unread,
  )
  await remove(primary)
  await hidden(first.id)
  const filter = p.locator('.filters button').filter({ hasText: '待查看' })
  assert.match(await filter.innerText(), /1/)
  await filter.click()
  const unread = p.locator('#task-' + active)
  await unread.waitFor()
  assert((await state()).tasks.find((x) => x.id === active)?.unread)
  assert.match(await primary.innerText(), /已隐藏.*产品组/)
  await screenshot('projects-attention')
  await p.keyboard.press('F8')
  await p.locator('#task-' + active + '.active').waitFor()
  await hidden(first.id)
  await primary.locator('..').hover()
  await primary
    .locator('..')
    .getByRole('button', { name: /项目操作/ })
    .click()
  await p.getByRole('menuitem', { name: '重新显示项目' }).click()
  await hidden(first.id, false)
  await p.getByRole('menuitem', { name: '重新显示项目' }).waitFor({ state: 'detached' })
  assert.doesNotMatch(await primary.innerText(), /已隐藏/)
  await p.getByText('完成检查 A', { exact: true }).first().waitFor()
  const final = await state()
  assert.equal(final.tasks.find((item) => item.id === active).runs.length, 1)
  assert.deepEqual(
    fs.readdirSync(dir).filter((f) => f.endsWith('.started')),
    ['A.started'],
  )
  for (const folder of folders) assert.deepEqual(fs.readdirSync(folder), [])
  console.log(
    'Projects: menu, undo, same names, empty folder, reload, draft, search, resume, busy, unread, F8 and preserved directories OK',
  )
}
