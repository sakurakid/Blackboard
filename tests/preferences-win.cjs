const assert = require('node:assert/strict')
async function verifyPreferences(p, check, shot, state) {
  const trigger = p.getByTitle('设置', { exact: true })
  await trigger.click()
  const tabs = p.getByRole('tablist', { name: '模型服务' })
  const panel = p.getByRole('tabpanel')
  const selected = async (id) => {
    await p.locator('#prefs-' + id + ':focus[aria-selected=true]').waitFor()
    assert.equal(await panel.count(), 1)
    assert.equal(await panel.getAttribute('id'), 'connection-' + id)
    const bounds = await tabs.evaluate((el) =>
      Array.from(el.children, (button) => {
        const b = button.getBoundingClientRect()
        return [b.y, button.scrollWidth <= button.clientWidth + 1, b.width]
      }),
    )
    assert.equal(bounds.length, 3)
    assert(bounds.every(([y, fits, w]) => fits && w >= 120 && y === bounds[0][0]))
    return bounds[0][0]
  }
  const y = await selected('codex')
  await check(
    'settings-small',
    '.preferences [aria-selected=true] b',
    '.preferences [aria-selected=true] small',
    '.setting-account p',
    '.setting-cli button',
    '.preferences summary',
  )
  const shortcut = async (key, id) => {
    await p.keyboard.press(key)
    assert.equal(await selected(id), y)
  }
  await shortcut('ArrowLeft', 'claude')
  await shortcut('ArrowRight', 'codex')
  await shortcut('End', 'claude')
  await shortcut('Home', 'codex')
  await shortcut('ArrowRight', 'google')
  assert.equal(await panel.getByText('记录剩余额度').count(), 0)
  await shot('settings-google')
  await shortcut('ArrowLeft', 'codex')
  await panel.getByText('记录剩余额度').click()
  const input = panel.locator('input[name="5 小时"]')
  await input.fill('73')
  await shot('settings-limits')
  assert(
    await panel.getByText('保存记录').evaluate((el) => {
      const b = el.getBoundingClientRect(),
        area = el.closest('[role=tabpanel]').getBoundingClientRect()
      return el.checkVisibility() && b.top >= area.top && b.bottom <= area.bottom + 1
    }),
  )
  await p.locator('#prefs-claude').click()
  assert.equal(await selected('claude'), y)
  await p.locator('#prefs-codex').click()
  assert.equal(await input.inputValue(), '73')
  assert.equal((await state()).tools.codex.profiles[0].windows.length, 0)
  await panel.getByText('记录剩余额度').click()
  await panel.getByText('登录命令').click()
  const command = await panel.locator('.command-help code').textContent()
  assert(command.includes('CODEX_HOME') && command.includes(' login'))
  await shot('settings-login')
  // Intercept both success and denial without reading or modifying the OS clipboard.
  await p.evaluate(() => {
    Object.defineProperty(navigator.clipboard, 'writeText', {
      configurable: true,
      value: async (value) => {
        window.mockCopy = value
      },
    })
  })
  try {
    await panel.getByText('复制命令').click()
    await panel.getByText('已复制').waitFor()
    assert.equal(await p.evaluate(() => window.mockCopy), command)
    await p.evaluate(() => {
      Object.defineProperty(navigator.clipboard, 'writeText', {
        configurable: true,
        value: async () => {
          throw Error('denied')
        },
      })
    })
    await panel.locator('.command-help button').click()
    await panel.getByText('请手动复制').waitFor()
  } finally {
    await p.evaluate(() => {
      delete navigator.clipboard.writeText
      delete window.mockCopy
    })
  }
  await p.keyboard.press('Escape')
  await trigger.click()
  await selected('codex')
  await panel.getByText('记录剩余额度').click()
  assert.equal(await input.inputValue(), '')
  await p.keyboard.press('Escape')
  assert.equal((await state()).tasks.length, 0)
  console.log(
    'Provider tabs stay aligned, private form survives only within dialog, clipboard copy and denial OK',
  )
}

async function verifyProbe(app, p, dir, shot) {
  // Both the selected executable and the default on PATH are controlled fixtures.
  const { writeCli } = require('./fixture-cli.cjs')
  const bad = writeCli(dir, 'version-error', '#!/usr/bin/env node\nprocess.exit(2)\n')
  await app.evaluate(({ dialog }, path) => {
    const original = [dialog.showOpenDialog, dialog.showMessageBox]
    globalThis.undoBinaryTest = () => {
      ;[dialog.showOpenDialog, dialog.showMessageBox] = original
    }
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
    dialog.showMessageBox = async (_, opts) => {
      if (opts.detail?.startsWith(path + '\n') && opts.buttons?.[1] === '信任程序')
        return { response: 1 }
      throw Error('Unexpected confirmation')
    }
  }, bad)
  try {
    const panel = p.getByRole('tabpanel')
    await panel.getByText('指定路径').click()
    await p.locator('#prefs-claude').getByText('检测失败').waitFor()
    assert.equal(await panel.getByText('登录命令').count(), 0)
    assert.equal(await panel.locator('.setting-cli > .setting-path').textContent(), bad)
    await p.keyboard.press('Escape')
    await p.locator('.login-note').getByText('配置方法').click()
    await p.locator('#prefs-claude:focus[aria-selected=true]').waitFor()
    await shot('settings-failed')
    const restore = await require('./model-picker-win.cjs').verifyUnavailable(p, shot)
    await panel.getByText('恢复自动探测').click()
    await p.locator('#prefs-claude').getByText('已检测').waitFor()
    await panel.getByText('登录命令').waitFor()
    assert((await panel.locator('.setting-cli > .setting-path').textContent()).startsWith(dir))
    assert.equal(await p.locator('.login-note').count(), 0)
    await restore()
    console.log('Custom executable, failed version, direct help and automatic discovery OK')
  } finally {
    await app.evaluate(() => {
      globalThis.undoBinaryTest()
      delete globalThis.undoBinaryTest
    })
  }
}
module.exports = { verifyPreferences, verifyProbe }
