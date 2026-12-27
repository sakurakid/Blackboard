// Reuse the local two-review fixture and its real Git worktree. No OS clipboard writes.
const fs = require('node:fs')
const assert = require('node:assert/strict')
const path = require('node:path')
const { waitForDesk } = require('./wait-for-desk.cjs')

module.exports = async function quoteTest({
  app,
  p,
  box,
  choose,
  invoke,
  fit,
  shot,
  read,
  current,
  resize,
}) {
  const review = p.locator('.stream .message[data-review]')
  const first = review.first()
  const text = '请先备份配置，升级后再还原。'
  const prompt = '这样做有什么风险？'
  const draft = p.locator('.box .opinion')
  const submit = p.locator('.tools .send')
  const mark = p.locator('.quote-selected')
  const calls = 'claude\nagy\nagy\n'
  const drag = async (across = false) => {
    await first.locator('.prose').evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await p.evaluate(
      ({ text, across }) => {
        const list = document.querySelectorAll('.stream .message[data-review] .prose')
        const walk = document.createTreeWalker(list[0], NodeFilter.SHOW_TEXT)
        const range = document.createRange()
        let node
        while ((node = walk.nextNode())) {
          const i = node.textContent.indexOf(text)
          if (i < 0) continue
          range.setStart(node, i)
          range.setEnd(node, i + text.length)
          if (across) range.setEndAfter(list[1])
          document.activeElement.blur()
          const sel = getSelection()
          sel.removeAllRanges()
          sel.addRange(range)
          return
        }
        throw Error('找不到模拟选中的意见')
      },
      { text, across },
    )
  }
  assert.equal(await review.count(), 2)
  assert.equal(await p.locator('[aria-label="引用这条意见"]').count(), 2)
  await drag(true)
  await p.keyboard.press('r')
  assert.equal(await draft.count(), 0)
  await drag()
  await mark.waitFor()
  const allowed = await p.evaluate(() => {
    const inputs = [
      { key: 'c', ctrlKey: true },
      { key: 'r', altKey: true },
      { key: 'r', ctrlKey: true },
      { key: 'r', isComposing: true },
      { key: 'r', keyCode: 229 },
      { key: 'r', repeat: true },
    ]
    const keys = inputs.map((flags) =>
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...flags }),
      ),
    )
    const copy = document.body.dispatchEvent(
      new ClipboardEvent('copy', { bubbles: true, cancelable: true }),
    )
    return { ok: keys.every(Boolean) && copy, selection: getSelection().toString() }
  })
  assert.deepEqual(allowed, { ok: true, selection: text })
  await shot('quote-selection')
  await mark.click()
  await draft.waitFor()
  assert.equal(await draft.locator('.opinion-label').innerText(), 'Gemini Pro 审查')
  assert.equal(await draft.locator('.ellipsis.grow').innerText(), text)
  assert.equal(await box.inputValue(), '')
  assert.equal(await submit.isDisabled(), true)
  assert.equal(await p.locator('.tools .send-review, .tools .review-wait').count(), 0)
  assert.match(await p.locator('.agency').innerText(), /^(单模型|仅当前模型)$/)
  assert.equal(await p.locator('.agency').isDisabled(), true)
  assert.equal(await p.locator('.agency').getAttribute('aria-label'), '仅当前模型')
  assert.equal(await p.locator('.compose textarea:focus').count(), 1)
  assert(await review.last().getByLabel('改引整条意见').isEnabled())
  assert.equal(await first.getByText('已引片段', { exact: true }).count(), 1)
  assert.equal(await review.last().locator('.quoted-part').count(), 0)
  await box.press('Enter')
  assert.equal(read('calls'), calls)
  await box.press('r')
  assert.equal(await box.inputValue(), 'r')
  await box.fill(prompt)
  // The worker has saved the replacement but the renderer still shows the first
  // quote. Enter must not send either version or discard more recent typing.
  const other = review.last()
  const otherText = '仍需补充备份和还原步骤。'
  await app.evaluate(({ ipcMain }) => {
    const desk = ipcMain._invokeHandlers.get('desk')
    ipcMain.removeHandler('desk')
    ipcMain.handle('desk', async (event, c) => {
      if (c.action !== 'quote' || !c.step || !c.directKey) return desk(event, c)
      ipcMain.removeHandler('desk')
      ipcMain.handle('desk', desk)
      const result = await desk(event, c)
      await new Promise((resolve) => {
        ipcMain.releaseQuote = resolve
      })
      return result
    })
  })
  await other.getByLabel('改引整条意见').click()
  try {
    await waitForDesk(
      p,
      '更换引用',
      (db) => db.tasks.find((t) => t.id === current.id).quote?.text === otherText,
    )
    assert.equal(await draft.locator('.ellipsis.grow').innerText(), text)
    await box.fill(prompt + '先解释。')
    await box.press('Enter')
    assert.equal(read('calls'), calls)
  } finally {
    await app.evaluate(({ ipcMain }) => {
      ipcMain.releaseQuote?.()
      delete ipcMain.releaseQuote
    })
  }
  await draft.locator('.ellipsis.grow').filter({ hasText: otherText }).waitFor()
  assert.equal(await box.inputValue(), prompt + '先解释。')
  assert(await other.getByLabel('已引用整条意见').isDisabled())
  assert.equal(await review.locator('.quoted-part').count(), 0)
  assert.equal(
    await other.getByLabel('已引用整条意见').evaluate((el) => getComputedStyle(el).opacity),
    '1',
  )
  assert(await first.getByLabel('改引整条意见').isEnabled())
  await box.fill(prompt)
  await drag()
  await mark.waitFor()
  assert.match(await mark.innerText(), /替换引用/)
  await p.keyboard.press('Escape')
  await mark.waitFor({ state: 'hidden' })
  await p.keyboard.press('r')
  assert.equal(await draft.locator('.ellipsis.grow').innerText(), otherText)
  await drag()
  await mark.waitFor()
  await shot('quote-replace')
  await mark.click()
  await draft.locator('.ellipsis.grow').filter({ hasText: text }).waitFor()
  assert.equal(await box.inputValue(), prompt)
  assert(await first.getByLabel('改引整条意见').isEnabled())
  assert.equal(read('calls'), calls)
  await draft.getByLabel('移除引用').click()
  await draft.waitFor({ state: 'detached' })
  await p.locator('.tools .send-review:enabled').waitFor({ timeout: 2200 })
  assert.equal(await box.inputValue(), prompt)
  const whole = first.getByLabel('引用这条意见')
  await whole.focus()
  await whole.press('Enter')
  await draft.locator('.ellipsis.grow').filter({ hasText: '升级会覆盖用户配置' }).waitFor()
  await draft.locator('.opinion-preview').click()
  const body = await draft.locator('.opinion-text').innerText()
  assert(body.includes(text) && body.includes('第 3 行'))
  assert(!body.includes('**'))
  if (process.argv.includes('--long-quote')) {
    await p.getByTitle('查看全部改动').click()
    await p.locator('.side .filetitle').waitFor()
    const layout = await p.evaluate(() => {
      const q = (s) => document.querySelector(s)
      const rect = (s) => q(s).getBoundingClientRect()
      const panel = q('.box .opinion-text')
      const preview = rect('.box .opinion')
      const edit = rect('.box textarea')
      const send = rect('.tools .send')
      const overflow = Math.max(
        ...[
          ...document.querySelectorAll(
            '.box,.tools,.opinion,.message .by,.opinion-text,.opinion-preview',
          ),
        ].map((el) => el.scrollWidth - el.clientWidth),
      )
      return {
        scrolls: panel.scrollHeight > panel.clientHeight,
        fits:
          preview.bottom <= edit.top + 1 &&
          edit.bottom <= send.top + 2 &&
          send.bottom < innerHeight,
        stream: Math.round(rect('.stream').height),
        overflow,
      }
    })
    console.log('Long quote in compact review', JSON.stringify(layout))
    assert(layout.scrolls && layout.fits && layout.stream > 90 && layout.overflow <= 1)
    await fit()
    await shot('quote-long')
    await p.getByTitle('收起右栏').click()
  }
  assert(await first.getByLabel('已引用整条意见').isDisabled())
  await drag()
  await mark.waitFor()
  await p.keyboard.press('r')
  await draft.locator('.ellipsis.grow').filter({ hasText: text }).waitFor()
  assert.equal(await draft.locator('.ellipsis.grow').innerText(), text)
  await choose('Codex')
  assert.equal(await draft.locator('.ellipsis.grow').innerText(), text)
  assert.equal(await box.inputValue(), prompt)
  await p.getByTitle('查看下轮上下文').click()
  const context = p.locator('.context-panel')
  await context.getByText('仅当前模型', { exact: true }).waitFor()
  assert.equal(await context.locator('.context-switch').count(), 0)
  assert.match(await context.innerText(), /只附选中的意见/)
  await context.locator('.context-raw summary').click()
  const info = await context.locator('.context-text').innerText()
  assert(info.includes(text))
  assert(
    !info.includes('新版已验证') &&
      !info.includes('仍需补充备份') &&
      !info.includes('升级会覆盖用户配置'),
  )
  await p.keyboard.press('Escape')
  await fit()
  assert(await first.getByText('已引片段', { exact: true }).isVisible())
  assert(
    await first.locator('.msg-tools').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  )
  await shot('quote-small')
  await resize(1270, 820)
  await shot('quote')
  await invoke('talk')
  await p.reload()
  await box.waitFor()
  assert.equal(await draft.count(), 0)
  await invoke('select', current.id)
  await p.reload()
  await draft.waitFor()
  assert.equal(await box.inputValue(), prompt)
  assert.equal(await draft.locator('.ellipsis.grow').innerText(), text)
  const guide = path.join(current.dir, '升级说明.md')
  const saved = fs.readFileSync(guide)
  const extra = '\n升级前请备份。\n'
  fs.appendFileSync(guide, extra)
  await p.reload()
  await draft.getByText('旧版', { exact: true }).waitFor()
  await draft.locator('.opinion-preview').click()
  assert.equal(await draft.locator('.opinion-text').innerText(), text)
  await shot('quote-old')
  assert.equal(read('calls'), calls)
  await box.press('Enter')
  await p.getByText('还要核对配置版本是否兼容。').first().waitFor()
  assert.equal(read('calls'), calls + 'codex\n')
  const sent = read('quoted')
  assert(sent.includes(prompt) && sent.includes(text) && sent.includes('针对旧版'))
  assert(
    !sent.includes('新版已验证') &&
      !sent.includes('仍需补充备份') &&
      !sent.includes('升级会覆盖用户配置'),
  )
  assert.equal(await draft.count(), 0)
  assert.equal(await p.locator('.agency').getAttribute('aria-label'), '自动协作')
  await p.locator('.question .opinion .gold').filter({ hasText: '旧版' }).waitFor()
  assert.equal(await p.locator('.question .opinion-label').innerText(), 'Gemini Pro 审查')
  await p.locator('.question .opinion-preview').click()
  assert.equal(await p.locator('.question .opinion-text').innerText(), text)
  await shot('quote-sent')

  // Restore exactly the reviewed bytes. Earlier sent quotes retain their
  // original labels, but both reviews now describe the local commit.
  assert.deepEqual(fs.readFileSync(guide), Buffer.concat([saved, Buffer.from(extra)]))
  fs.writeFileSync(guide, saved)
  await p.reload()
  await first.getByText('只读审查', { exact: true }).waitFor()
  await p.getByText('提交到分支', { exact: true }).first().click()
  await p.locator('dialog[open]').getByText('确认提交', { exact: true }).click()
  const stamped = review.locator('.review-badge.review-before')
  await stamped.nth(1).waitFor()
  assert.deepEqual(await stamped.allTextContents(), ['提交前审查', '提交前审查'])
  assert.equal(await p.locator('.question .opinion .gold').innerText(), '旧版')
  await p.reload()
  await stamped.nth(1).waitFor()
  await resize(860, 600)
  await review.last().hover()
  await review.last().getByLabel('引用这条意见').click()
  await draft.getByText('提交前', { exact: true }).waitFor()
  await fit()
  await shot('quote-before-commit')
  assert.equal(read('calls'), calls + 'codex\n')
  await draft.getByLabel('移除引用').click()
  await draft.waitFor({ state: 'detached' })
  console.log(
    'Selection, R, IME guard, copy, full reply, switching, stale quote, preview and one receiver OK',
  )
}
