const assert = require('node:assert/strict')

async function verifySearch(p, shot, state) {
  const trigger = p.getByTitle('切换模型', { exact: true })
  const input = p.getByPlaceholder('搜索模型…')
  const current = async () => {
    const db = await state()
    return db.tasks.find((t) => t.id === db.current)
  }
  const before = await current()
  const box = p.locator('.compose textarea')
  const draft = '保留草稿、只换模型'
  await box.fill(draft)
  await trigger.click()
  await input.waitFor()
  await p
    .locator('.float')
    .evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished.then(() => true))))
  const offsets = []
  const position = async () => {
    await p.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))),
        ),
    )
    const y = (await input.boundingBox()).y
    offsets.push(Math.round(y))
    assert(Math.abs(y - offsets[0]) < 2, JSON.stringify(offsets))
    const panel = await p.locator('.float').boundingBox(),
      button = await trigger.boundingBox()
    assert(
      panel.y + panel.height <= button.y - 6 || panel.y >= button.y + button.height + 6,
      JSON.stringify({ panel, button }),
    )
    assert(await input.evaluate((el) => el === document.activeElement))
  }
  const target = async (name) => {
    await position()
    const option = p.locator('.model-row[data-target]')
    assert.equal(await option.count(), name ? 1 : 0)
    if (!name) {
      assert.equal(await input.getAttribute('aria-activedescendant'), null)
      return
    }
    assert.equal(
      await option.getAttribute('id'),
      await input.getAttribute('aria-activedescendant'),
    )
    assert.equal(await option.locator('span.grow').textContent(), name)
    assert(
      await option.evaluate((el) => {
        const b = el.getBoundingClientRect(),
          area = el.closest('.model-options').getBoundingClientRect()
        return b.top >= area.top - 1 && b.bottom <= area.bottom + 1
      }),
    )
  }
  await target()
  await input.fill('claude')
  await target('Opus')
  await input.press('ArrowDown')
  await target('Sonnet')
  await shot('model-search')
  await input.fill('unknown-model')
  await target()
  await input.press('Enter')
  await p.getByText('没有匹配的模型').waitFor()
  await input.fill('Haiku   anthropic')
  await target('Haiku')
  for (const extra of [
    { key: 'Enter', repeat: true },
    { key: 'Enter', isComposing: true },
    { key: 'Escape', keyCode: 229 },
    { key: 'ArrowDown', isComposing: true },
  ]) {
    await input.dispatchEvent('keydown', { bubbles: true, cancelable: true, ...extra })
  }
  await target('Haiku')
  await input.fill('claude')
  await input.press('ArrowUp')
  await target('默认模型')
  await input.press('ArrowDown')
  await target('Opus')
  await input.press('Escape')
  await p.locator('.float').waitFor({ state: 'detached' })
  assert(await trigger.evaluate((el) => el === document.activeElement))
  assert.equal((await current()).provider, before.provider)
  await trigger.click()
  await input.fill('claude')
  await input.press('ArrowDown')
  await input.press('Enter')
  await trigger.getByText('Sonnet').waitFor()
  assert.equal(await box.inputValue(), draft)
  assert.equal((await current()).runs.length, 0)
  await trigger.click()
  await p.locator('.provider-row[data-provider=codex] .provider-direct').click()
  await p.locator('.float').waitFor({ state: 'detached' })
  assert.equal((await current()).provider, before.provider)
  // Verify Esc layering: Home -> expand provider -> Esc returns to Home -> Esc closes.
  await trigger.click()
  await p.locator('.provider-row[data-provider=codex] .provider-more').click()
  await p.locator('.provider-back').waitFor()
  await p.keyboard.press('Escape')
  await p.locator('.provider-list').waitFor()
  assert.equal(await p.locator('.float').count(), 1)
  await p.keyboard.press('Escape')
  await p.locator('.float').waitFor({ state: 'detached' })
  assert(await trigger.evaluate((el) => el === document.activeElement))
  await box.fill('')
  console.log(
    'Model search: y offsets, focus, IME, wrap, Esc layering, Enter selection and draft',
    JSON.stringify(offsets),
  )
}

// Start with Claude broken, then browse it from Codex. Opening help must
// target the provider being inspected without changing the task model.
async function verifyUnavailable(p, shot) {
  const trigger = p.getByTitle('切换模型', { exact: true })
  const input = p.getByPlaceholder('搜索模型…')
  await p.keyboard.press('Escape')
  await trigger.click()
  await p.locator('.provider-row[data-provider=codex] .provider-direct').click()
  await p.locator('.float').waitFor({ state: 'detached' })
  const box = p.locator('.compose textarea')
  const prior = await box.inputValue()
  await box.fill('保留设置前的草稿')
  await trigger.click()
  await p.locator('.provider-row[data-provider=claude].blocked').waitFor()
  assert.match(
    await p.locator('.provider-row[data-provider=claude] .provider-action').textContent(),
    /检查设置/,
  )
  await input.fill('claude')
  assert.equal(await p.locator('.model-row:disabled').count(), 4)
  await input.press('ArrowDown')
  await input.press('Enter')
  await p.locator('.model-footer').getByText('检查设置').waitFor()
  assert.equal(await input.getAttribute('aria-activedescendant'), null)
  await shot('model-unavailable')
  await p.locator('.model-footer').getByText('检查设置').click()
  await p.locator('#prefs-claude:focus[aria-selected=true]').waitFor()
  assert.equal(await p.locator('.float').count(), 0)
  assert.equal(await box.inputValue(), '保留设置前的草稿')
  assert.equal(await trigger.locator('img').getAttribute('alt'), 'Codex')
  return async () => {
    await p.keyboard.press('Escape')
    await box.fill(prior)
    await trigger.click()
    await input.fill('sonnet')
    await input.press('Enter')
    await trigger.getByText('Sonnet').waitFor()
    await p.keyboard.press(process.platform === 'darwin' ? 'Meta+,' : 'Control+,')
    await p.locator('#prefs-claude:focus[aria-selected=true]').waitFor()
    console.log(
      'Disabled search cannot confirm, settings open on matching tool, draft preserved',
    )
  }
}
module.exports = { verifySearch, verifyUnavailable }
