const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

// Keep a real record in each independent CLI, including unexpected planner calls.
module.exports = async function pair({
  p,
  app,
  box,
  readyAgain,
  checkNote,
  state,
  shot,
  initial,
  root,
  bins,
  earlyEnter,
}) {
  fs.writeFileSync(path.join(root, 'pairing'), '', { flag: 'wx' })
  const counts = () =>
    ['codex', 'agy', 'claude'].map((name) => {
      const file = path.join(root, name + '.pair')
      return fs.existsSync(file) ? fs.statSync(file).size : 0
    })
  const bar = p.locator('.direct-recipients')
  const toggle = (name, pressed) => bar.getByRole('button', { name, exact: true, pressed })
  const task = async () => (await state()).tasks.find((t) => t.id === initial.id)
  const pair = ['google', 'claude']
  const draft = await box.inputValue()
  assert.equal(initial.provider, 'codex')
  await toggle('Codex', true).waitFor()
  await earlyEnter(toggle('Codex', true))
  await toggle('Codex', false).waitFor()
  await readyAgain.waitFor()
  await checkNote()
  assert.deepEqual((await task()).direct.providers, pair)
  assert.equal(await box.inputValue(), draft)
  await toggle('Google', true).press('Enter')
  await bar.getByRole('status').filter({ hasText: '至少选两家' }).waitFor()
  assert.deepEqual((await task()).direct.providers, pair)
  await toggle('Codex', false).press('Space')
  await toggle('Codex', true).waitFor()
  assert.deepEqual((await task()).direct.providers, initial.direct.providers)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(860, 620))
  await toggle('Codex', true).press('Enter')
  await toggle('Codex', false).waitFor()
  assert(
    await bar.evaluate((el) =>
      [el, ...el.querySelectorAll('.row,button')].every(
        (n) =>
          n.scrollWidth <= n.clientWidth + 1 &&
          n.getBoundingClientRect().right <= el.getBoundingClientRect().right + 1,
      ),
    ),
  )
  const group = (root) => root.getByRole('img', { name: '分别回答' })
  await group(p.locator('.tab')).waitFor()
  await group(p.locator('#task-' + initial.id)).waitFor()
  await shot('compare-pair')
  await box.evaluate((el) => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 16
    const data = new DataTransfer()
    const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), (c) =>
      c.charCodeAt(0),
    )
    data.items.add(new File([bytes], 'test.png', { type: 'image/png' }))
    el.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }),
    )
  })
  await p.locator('.attachments img').first().waitFor()
  await p.getByTitle('新建讨论', { exact: true }).click()
  await bar.waitFor({ state: 'detached' })
  assert.equal(await box.inputValue(), '')
  const other = await state()
  assert.notEqual(other.current, initial.id)
  assert(!other.tasks.find((t) => t.id === other.current).direct)
  await p.reload()
  const restored = p.locator('#task-' + initial.id)
  await group(restored).waitFor()
  await restored.locator('.task-indicator').filter({ hasText: '草稿' }).waitFor()
  await restored.hover()
  const [draftIcon, groupIcon, more] = await Promise.all([
    restored.locator('.task-symbol svg').boundingBox(),
    group(restored).boundingBox(),
    restored.locator('..').locator('.task-more').boundingBox(),
  ])
  assert(draftIcon.x + draftIcon.width < groupIcon.x && groupIcon.x + groupIcon.width < more.x)
  await shot('compare-draft')
  await restored.click()
  await toggle('Codex', false).waitFor()
  await p.locator('.attachments img').first().waitFor()
  assert.deepEqual((await task()).direct.providers, pair)
  assert.equal(await box.inputValue(), draft)

  const probe = async (offline) => {
    fs.writeFileSync(path.join(root, 'unavailable'), offline ? 'yes' : 'no')
    const tool = await p.evaluate(async () => {
      const db = await window.desk.invoke({ action: 'probe', provider: 'claude' })
      return db.tools.claude
    })
    assert.equal(tool.path, bins[2])
    assert.equal(!!tool.version, !offline)
    await p.reload()
  }
  await probe(true)
  await bar.getByRole('status').filter({ hasText: 'Claude 暂不可用' }).waitFor()
  assert(await p.getByRole('button', { name: '发送', exact: true }).isDisabled())
  await box.press('Enter')
  assert.deepEqual((await task()).direct.providers, pair)
  assert.deepEqual(counts(), [0, 0, 0])
  await shot('compare-unavailable')
  await bar.getByRole('button', { name: '改为 Codex · Google' }).click()
  await bar.getByText('Codex · Google', { exact: true }).waitFor()
  assert.deepEqual((await task()).direct.providers, ['codex', 'google'])
  assert.equal(await bar.locator('[aria-pressed]').count(), 0)
  await probe(false)
  await toggle('Claude', false).waitFor()
  assert.deepEqual((await task()).direct.providers, ['codex', 'google'])
  await toggle('Claude', false).click()
  await toggle('Claude', true).waitFor()
  await toggle('Codex', true).click()
  await toggle('Codex', false).waitFor()
  assert.equal(await box.inputValue(), draft)
  assert.equal((await task()).attachments.length, 1)
  await p.getByTitle('移除图片').click()
  await p.locator('.attachments').waitFor({ state: 'detached' })
  assert.deepEqual(counts(), [0, 0, 0])
  await box.press('Enter')
  const retry = p.getByText('重试未完成的步骤', { exact: true })
  await retry.waitFor()
  assert.deepEqual(counts(), [0, 1, 1])
  assert.deepEqual((await task()).direct.providers, pair)
  assert.equal(await p.getByText('换模型重试', { exact: true }).count(), 0)
  await retry.click()
  await p
    .getByText(/超时自动释放/)
    .first()
    .waitFor()
  await p.locator('.send:not(.stopping)').waitFor()
  const result = await task()
  assert.equal(result.provider, initial.provider)
  assert.deepEqual(result.preferences, initial.preferences)
  assert(!result.direct)
  assert.deepEqual(result.runs.map((r) => r.provider).sort(), ['claude', 'google'])
  assert(result.runs.every((r) => r.state === '已完成' && !r.dispatch.planner && !r.native))
  assert.deepEqual(counts(), [0, 1, 2])
  await shot('compare-retry')
  console.log(
    'Explicit pair preserved over reload, missing CLI and retry. Calls Codex 0, Google 1, Claude 2.',
  )
  const suggestion = p.getByRole('button', { name: '综合各家意见', exact: true })
  await p.getByText('交给 Google', { exact: true }).waitFor()
  // User input in the same JS turn as the request must outlive the worker reply.
  await suggestion.evaluate((button) => {
    button.click()
    const input = document.querySelector('.compose textarea')
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
    setter.call(input, '保留我的输入')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await p.getByLabel('综合模型').waitFor()
  assert.equal(await box.inputValue(), '保留我的输入')
  assert.equal((await task()).draft, '保留我的输入')
  await p.getByRole('button', { name: '取消综合' }).click()
  await suggestion.waitFor()
  await box.fill('')
  await earlyEnter(suggestion)
  const selected = p.getByLabel('综合模型')
  const cancel = p.getByRole('button', { name: '取消综合' })
  await selected.waitFor()
  await readyAgain.waitFor()
  assert.equal(await selected.inputValue(), 'google')
  assert.deepEqual(await selected.locator('option').allTextContents(), ['Google', 'Claude'])
  const prompt = await box.inputValue()
  assert.match(prompt, /综合上轮各家/)
  await box.fill(prompt + '只分析冲突。')
  await cancel.click()
  await suggestion.waitFor()
  assert.equal(await box.inputValue(), prompt + '只分析冲突。')
  await box.fill('')
  await suggestion.click()
  await selected.waitFor()
  await earlyEnter(selected)
  await readyAgain.waitFor()
  await checkNote()
  assert.equal(await selected.inputValue(), 'claude')
  await probe(true)
  await bar.getByRole('status').filter({ hasText: 'Claude 暂不可用' }).waitFor()
  assert(await p.getByRole('button', { name: '发送', exact: true }).isDisabled())
  await box.press('Enter')
  assert.deepEqual((await task()).direct.providers, ['claude'])
  assert.deepEqual(await selected.locator('option:enabled').allTextContents(), ['Google'])
  await probe(false)
  await selected.waitFor()
  assert.equal(await selected.inputValue(), 'claude')
  assert.deepEqual(counts(), [0, 1, 2])
  assert.equal(await box.inputValue(), prompt)
  await shot('pair-synthesis')
  await box.press('Enter')
  await p.getByText('两家都要防止重复预约。', { exact: true }).waitFor()
  await p.locator('.send:not(.stopping)').waitFor()
  const summary = await task()
  assert.deepEqual(counts(), [0, 1, 3])
  assert.equal(summary.provider, 'codex')
  assert.equal(summary.runs.length, 3)
  assert.equal(summary.runs[2].dispatch.direct.kind, 'synthesis')
  assert(!summary.runs[2].dispatch.planner)
  const raw = fs.readFileSync(path.join(root, 'summary.call'), 'utf8')
  for (const phrase of [draft, '使用条件更新', '超时自动释放', prompt])
    assert(raw.includes(phrase))
  console.log('Synthesis invited only Claude, without a Codex call or a second planner.')
}
