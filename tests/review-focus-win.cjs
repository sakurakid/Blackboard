// From quick-review-win --focus. Read actual fixture input, never the
// renderer snapshot's deliberately stripped copies of historical contexts.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { waitForDesk } = require('./wait-for-desk.cjs')

module.exports = async function reviewFocus({
  p,
  dir,
  box,
  choose,
  read,
  shot,
  id,
  pid,
  sample,
}) {
  const heading = p.locator('#project-' + pid)
  const dialog = p.getByRole('dialog', { name: '审查重点', exact: true })
  const edit = dialog.locator('textarea')
  const save = dialog.getByRole('button', { name: '保存', exact: true })
  const context = p.locator('.tools .context-size')
  const panel = p.locator('.context-panel')
  const material = panel.locator('.focus-material')
  const note = material.locator('.focus-text')
  const include = material.getByRole('checkbox', { name: '本轮附带项目重点' })
  const quick = p.getByRole('button', { name: '发送审查', exact: true })
  const message = '检查一处升级风险。'
  const first = '覆盖安装前须保留本地配置。\n还要验证升级失败时能否还原。'
  const second = '审查时核对升级和回滚两种路径，列出实测证据。'
  const third = '下次审查请看清单里有没有签名。'
  const project = async (value) =>
    waitForDesk(
      p,
      '项目重点已保存',
      (db) => db.projects.find((x) => x.id === pid)?.reviewFocus?.text === value,
    )
  const open = async () => {
    await heading.focus()
    await p.keyboard.press('Shift+F10')
    const item = p.getByRole('menuitem', { name: '审查重点…' })
    await item.waitFor()
    assert(await item.evaluate((el) => el === document.activeElement))
    await p.keyboard.press('Enter')
    await edit.waitFor()
    assert(await edit.evaluate((el) => el === document.activeElement))
  }
  const close = async () => {
    await p.keyboard.press('Escape')
    await panel.waitFor({ state: 'hidden' })
  }
  const update = async (value) => {
    await edit.fill(value)
    await save.click()
    await dialog.waitFor({ state: 'hidden' })
    await project(value || undefined)
  }
  const hidden = async () => {
    await dialog.waitFor({ state: 'hidden' })
    await p.locator('#project-' + pid + ':focus').waitFor()
  }
  const fit = async (target) => {
    const reason = await target.evaluate((node) => {
      const r = node.getBoundingClientRect()
      if (r.x < 0 || r.y < 0 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1)
        return ['off-screen', r.toJSON(), innerWidth, innerHeight]
      if (node.scrollWidth > node.clientWidth + 1)
        return ['overflow', node.scrollWidth, node.clientWidth]
      const editor = document.querySelector('.box')
      if (editor.scrollWidth > editor.clientWidth + 1)
        return ['editor', editor.scrollWidth, editor.clientWidth]
    })
    assert(!reason, JSON.stringify(reason))
  }
  await box.fill(message)
  await open()
  assert(await save.isDisabled())
  await edit.fill('api_key = not-a-real-credential')
  assert(await save.isDisabled())
  assert.match(await dialog.innerText(), /凭据/)
  await edit.fill('审'.repeat(601))
  assert(await save.isDisabled())
  assert.match(await dialog.innerText(), /601 \/ 600/)
  await edit.fill(first)
  await edit.evaluate((el) =>
    el.dispatchEvent(
      new KeyboardEvent('keydown', {
        bubbles: true,
        key: 'Enter',
        isComposing: true,
        ctrlKey: true,
      }),
    ),
  )
  assert(await dialog.isVisible())
  await fit(dialog)
  await shot('focus-editor')
  await edit.press('Control+Enter')
  await hidden()
  await project(first)
  assert.equal(await box.inputValue(), message)
  await open()
  await dialog.getByRole('button', { name: '清空' }).click()
  assert.equal(await edit.inputValue(), '')
  await p.keyboard.press('Escape')
  await hidden()
  await project(first)
  await p.reload()
  await p.locator('#task-' + id + '.active').waitFor()
  assert.equal(await box.inputValue(), message)
  await choose('Google')
  await quick.waitFor()
  assert.match(await p.locator('.tools .review-help').textContent(), /覆盖安装前须保留本地配置/)
  await context.click()
  await panel.waitFor()
  assert.equal(await material.count(), 0)
  assert.doesNotMatch(await panel.textContent(), /覆盖安装前须保留本地配置|项目审查重点/)
  await panel.getByRole('button', { name: '看审查资料' }).click()
  await note.waitFor()
  assert.equal(await note.innerText(), first)
  assert(await include.isChecked())
  assert(await include.evaluate((el) => el.parentElement.clientHeight < 32))
  await include.focus()
  await p.keyboard.press('Space')
  assert(!(await include.isChecked()))
  assert(await include.evaluate((el) => el === document.activeElement))
  await p.keyboard.press('Space')
  assert(await include.isChecked())
  await fit(panel)
  await shot('focus-material')
  await panel.locator('.context-raw summary').click()
  const raw = panel.locator('pre.context-text')
  assert((await raw.textContent()).includes('> 还要验证升级失败时能否还原。'))
  await include.click()
  assert.match(await material.innerText(), /本轮已排除/)
  assert.doesNotMatch(await raw.textContent(), /覆盖安装前须保留本地配置|项目审查重点/)
  await panel.locator('.context-raw summary').click()
  await shot('focus-omit')
  await close()
  assert.match(await p.locator('.tools .review-help').textContent(), /不附项目重点/)
  assert.equal(read('calls'), 'claude\n')
  // A task switch must clear the one-turn exclusion. Switching back cannot send.
  await p.locator('#task-' + sample).click()
  await p.locator('#task-' + sample + '.active').waitFor()
  await p.locator('#task-' + id).click()
  await p.locator('#task-' + id + '.active').waitFor()
  await quick.waitFor()
  assert.match(await p.locator('.tools .review-help').textContent(), /覆盖安装前须保留本地配置/)
  await context.click()
  await panel.getByRole('button', { name: '看审查资料' }).click()
  await include.click()
  await close()
  await quick.click()
  await p.getByText('升级会覆盖用户配置。', { exact: true }).first().waitFor()
  assert.doesNotMatch(read('first'), /覆盖安装前须保留本地配置|项目审查重点/)
  await box.fill('再核对一下')
  await quick.click()
  await p.getByText('仍需补充备份和还原步骤。', { exact: true }).first().waitFor()
  assert(read('second').includes('> 覆盖安装前须保留本地配置。'))
  assert.equal(read('calls'), 'claude\nagy\nagy\n')
  fs.writeFileSync(path.join(dir, 'dual'), '1', { flag: 'wx' })
  const start = async () => {
    await p.locator('.tools .add-attachment').click()
    await p.locator('.attachment-menu').getByRole('button', { name: '两人独立审查' }).click()
    await p.locator('.tools .dual-send:enabled').waitFor()
  }
  await start()
  await context.click()
  assert.equal(await note.innerText(), first)
  await include.click()
  await close()
  await p.getByLabel('取消本轮指定').click()
  await start()
  await context.click()
  await note.waitFor()
  assert.equal(await note.innerText(), first)
  await material.getByRole('button', { name: '编辑' }).click()
  const send = p.locator('.tools .dual-send')
  await update(third)
  await p.locator('.tools .focus-changed').waitFor()
  await context.click()
  await material.getByRole('button', { name: '本轮不带' }).click()
  await panel.waitFor({ state: 'hidden' })
  assert(await send.isEnabled())
  await context.click()
  assert(!(await include.isChecked()))
  assert.equal(await note.count(), 0)
  await material.getByRole('button', { name: '编辑' }).click()
  await update('')
  await p.locator('.tools .focus-changed').waitFor()
  assert(await send.isDisabled())
  await context.click()
  await material.getByRole('button', { name: '确认不带' }).click()
  await panel.waitFor({ state: 'hidden' })
  assert(await send.isEnabled())
  assert.equal(read('calls'), 'claude\nagy\nagy\n')
  await open()
  await update(second)
  await p.locator('.tools .focus-changed').waitFor()
  assert(await send.isDisabled())
  await box.press('Enter')
  assert.equal(read('calls'), 'claude\nagy\nagy\n')
  await fit(p.locator('.tools'))
  await context.getByText(/重点已变.*核对/).waitFor()
  assert(
    await context.evaluate((el) => {
      const label = el.querySelector('span')
      const send = document.querySelector('.tools .dual-send')
      return (
        el.getBoundingClientRect().right <= send.getBoundingClientRect().left &&
        label.getBoundingClientRect().width > 0 &&
        label.scrollWidth <= label.clientWidth + 1
      )
    }),
  )
  await shot('focus-changed')
  await context.click()
  await material.getByText('项目审查重点已变').waitFor()
  assert.equal(await note.innerText(), second)
  await fit(panel)
  await shot('focus-confirm')
  await material.getByRole('button', { name: '本轮使用' }).click()
  await panel.waitFor({ state: 'hidden' })
  assert(await context.evaluate((el) => el === document.activeElement))
  assert(await send.isEnabled())
  await send.click()
  const retry = p.getByRole('button', { name: '只重试 Gemini', exact: true })
  await retry.waitFor()
  for (const name of ['first-review', 'second-review']) {
    assert(read(name).includes(second))
    assert.doesNotMatch(read(name), /覆盖安装前须保留本地配置/)
  }
  await box.fill('下次的草稿不能夹进本次重试')
  await open()
  await update(third)
  const calls = read('calls')
  await retry.click()
  const prompt = p.locator('dialog[open]:has(.focus-retry)')
  await prompt.waitFor()
  assert.equal(await prompt.locator('.focus-text').innerText(), second)
  assert.match(await prompt.innerText(), /只重试 Gemini/)
  assert.doesNotMatch(await prompt.innerText(), /下次审查请看清单/)
  assert.equal(await prompt.locator('button:focus').innerText(), '取消')
  await fit(prompt)
  await shot('focus-retry')
  await p.keyboard.press('Escape')
  await prompt.waitFor({ state: 'hidden' })
  assert(await retry.evaluate((el) => el === document.activeElement))
  assert.equal(read('calls'), calls)
  await retry.click()
  await prompt.getByRole('button', { name: '按原材料重试' }).click()
  await prompt.waitFor({ state: 'hidden' })
  await p.getByText('升级失败后缺少还原说明。', { exact: true }).first().waitFor()
  assert.equal(read('retry-review'), read('second-review'))
  assert.equal(await box.inputValue(), '下次的草稿不能夹进本次重试')
  assert.equal(read('calls'), calls + 'agy\n')
  await open()
  await dialog.getByRole('button', { name: '清空' }).click()
  await save.click()
  await hidden()
  await project(undefined)
  assert.equal(read('calls'), calls + 'agy\n')
  // Keep a large change off the wire. Check that the option, preview and
  // send affordance agree without starting another CLI or changing the draft.
  const snap = await p.evaluate(
    (id) =>
      window.desk.invoke({
        action: 'new',
        id,
        value: '核对升级手册',
        base: 'refs/heads/main',
        branch: 'review/files',
      }),
    pid,
  )
  const task = snap.tasks.find((x) => x.id === snap.current)
  assert(task.branch && task.id !== id)
  fs.writeFileSync(path.join(task.dir, '手册.md'), '仅限工作树的正文\n'.repeat(6000), {
    flag: 'wx',
  })
  const hint = p.locator('.tools .review-help')
  const check = async (label, short) => {
    await p.reload()
    await p.locator('#task-' + task.id + '.active').waitFor()
    await quick.focus()
    await hint.waitFor()
    assert((await hint.textContent()).includes(short))
    await context.click()
    await panel.getByText('看审查资料', { exact: true }).click()
    await panel
      .getByText(/未附原始要求/)
      .first()
      .waitFor()
    const option = panel.getByRole('checkbox', { name: label, exact: true })
    await option.waitFor()
    assert(await option.isChecked())
    await fit(panel)
    await shot(short === '仅附文件摘要' ? 'summary-only' : 'summary-mixed')
    await panel.locator('.context-raw summary').click()
    const raw = panel.locator('.context-raw')
    await raw
      .getByText(/手册\.md/)
      .first()
      .waitFor()
    assert.doesNotMatch(await raw.innerText(), /仅限工作树的正文/)
    assert.match(
      await raw.innerText(),
      short === '仅附文件摘要' ? /未附行级差异/ : /部分文件仅显示摘要/,
    )
    await close()
    assert.equal(await box.inputValue(), task.draft || '')
  }
  await check('附带文件摘要 · 1 个文件', '仅附文件摘要')
  fs.writeFileSync(path.join(task.dir, '兼容性.md'), '升级前请先备份\n', { flag: 'wx' })
  await check('附带差异 1 份、摘要 1 份', '部分文件仅附摘要')
  assert.equal(read('calls'), calls + 'agy\n')
  console.log('Whole and partial omissions match the pre-send hint and review material')
  console.log(
    'Project focus: keyboard, IME, guard, save/cancel/reload, private regular send, omit/reset, changed choice and original retry OK',
  )
}
