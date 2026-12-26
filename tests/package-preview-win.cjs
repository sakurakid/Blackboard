// The ZIP and installer never leave the disposable checkout. All shell calls are
// intercepted in outputs-smoke. Replace the test renderer's clipboard as well.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')

const arg = process.argv.indexOf('--release-zip')
const release = arg > 0 ? process.argv[arg + 1] : ''
const name = release ? path.basename(release) : 'Desk-1.2.3-win-x64.zip'
assert(/^[\w.-]+\.zip$/i.test(name))
const checksum = (bytes) => createHash('sha256').update(bytes).digest('hex')

async function check({ main, task, link, preview, launched, checkLaunch, box }) {
  const dist = path.join(task.dir, 'dist')
  fs.mkdirSync(dist)
  const pkg = path.join(dist, name)
  const side = pkg + '.sha256'
  const installer = path.join(dist, '小黑板 测试.exe')
  const empty = path.join(dist, 'empty.7z')
  const large = path.join(dist, 'large.zip')
  const sample = Buffer.alloc(2 * 1024 * 1024 + 13, 55)
  let digest
  if (release) {
    const manifest = fs
      .readFileSync(release + '.sha256', 'utf8')
      .trim()
      .split(/\s+/)
    assert.equal(manifest[1], name)
    digest = manifest[0].toLowerCase()
    assert.match(digest, /^[0-9a-f]{64}$/)
    fs.copyFileSync(release, pkg, fs.constants.COPYFILE_EXCL)
    fs.copyFileSync(release + '.sha256', side, fs.constants.COPYFILE_EXCL)
  } else {
    fs.writeFileSync(pkg, sample)
    digest = checksum(sample)
    fs.writeFileSync(side, digest + '  ' + name + '\r\n')
  }
  fs.writeFileSync(installer, 'test data, not executable')
  fs.utimesSync(installer, 1000000000, 1000000000)
  fs.writeFileSync(empty, '')
  fs.writeFileSync(large, '')
  fs.truncateSync(large, 32 * 1024 * 1024)
  const modal = preview(main)
  const shot = async (label) => {
    const dir = path.resolve('.local-data/screens')
    fs.mkdirSync(dir, { recursive: true })
    await main.screenshot({
      path: path.join(dir, 'package-' + label + '.png'),
      scale: 'css',
      animations: 'disabled',
    })
  }
  const close = async () => {
    await main.keyboard.press('Escape')
    await modal.waitFor({ state: 'hidden' })
  }
  const hash = modal.getByRole('button', { name: '核对 SHA-256' })
  const copy = modal.getByRole('button', { name: '复制 SHA-256' })
  const value = modal.locator('code[aria-label="SHA-256 校验值"]')
  const info = modal.locator('.package-details')
  const status = info.getByRole('status')
  const size = fs.statSync(pkg).size
  const checkSize = async () =>
    assert((await info.innerText()).includes(size.toLocaleString('zh-CN') + ' 字节'))
  await main.evaluate(() => {
    if (Object.hasOwn(navigator, 'clipboard')) throw Error('Unexpected clipboard override')
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (v) => (window.testClipboard = v) },
    })
  })
  try {
    await link(main, name).click()
    await modal
      .locator('.package-path')
      .getByText('dist/' + name)
      .waitFor()
    await hash.waitFor()
    await checkSize()
    assert.equal(await status.count(), 0)
    assert.equal(await value.count(), 0)
    assert.equal(
      await info.locator('.gold').count(),
      Number(fs.statSync(pkg).mtimeMs < task.runs[0].startedAt),
    )
    await shot('details')
    const before = performance.now()
    await hash.click()
    await value.waitFor()
    assert.equal(await value.textContent(), digest)
    console.log(
      'Local package SHA-256 OK',
      name,
      size,
      digest,
      Math.round(performance.now() - before),
      'ms including UI',
    )
    await status.filter({ hasText: '与同目录 .sha256 一致' }).waitFor()
    await shot('verified')
    const lines = await value.evaluate((element) => {
      const range = document.createRange()
      const rows = new Map()
      for (let i = 0; i < 64; i++) {
        range.setStart(element.firstChild, i)
        range.setEnd(element.firstChild, i + 1)
        const y = range.getBoundingClientRect().top
        rows.set(y, (rows.get(y) || 0) + 1)
      }
      return [...rows.values()]
    })
    assert.deepEqual(lines, [32, 32])
    // Change only the checksum. Copy and refresh must both recheck it without
    // letting it supply a single byte of clipboard data.
    const refresh = modal.getByTitle('刷新文件信息')
    fs.writeFileSync(side, '0'.repeat(64) + '  ' + name + '\n')
    await copy.click()
    await modal.getByText('已复制', { exact: true }).waitFor()
    await status.filter({ hasText: '与同目录 .sha256 不一致' }).waitFor()
    assert.equal(await main.evaluate(() => window.testClipboard), digest)
    assert.equal(await value.textContent(), digest)
    await refresh.click()
    await copy.waitFor()
    await shot('mismatch')
    fs.unlinkSync(side)
    await refresh.click()
    await status.filter({ hasText: '未找到同名 .sha256' }).waitFor()
    fs.writeFileSync(side, digest + '  ../' + name + '\n')
    await refresh.click()
    await status.filter({ hasText: '无法核对同名 .sha256' }).waitFor()
    assert.match(await info.locator('dd').last().getAttribute('title'), /需为单行校验值/)
    fs.writeFileSync(side, digest + '  ' + name + '\n')
    fs.utimesSync(side, 1000000000, 1000000000)
    await refresh.click()
    await status.filter({ hasText: '与同目录 .sha256 一致' }).waitFor()
    await info.getByText(/校验文件.*早于本轮/).waitFor()
    assert.equal(await value.textContent(), digest)
    await main.evaluate(() => (window.testClipboard = 'unchanged'))
    // Replace this copy, not the original release, then check the same button.
    fs.writeFileSync(pkg, 'updated contents')
    await modal.locator('.package-actions button').click()
    await info.getByRole('alert').filter({ hasText: '文件已变化' }).waitFor()
    assert.equal(await main.evaluate(() => window.testClipboard), 'unchanged')
    assert.equal(await value.count(), 0)
    assert.equal(await status.count(), 0)
    await shot('changed')
    await hash.click()
    assert.equal(await value.textContent(), checksum('updated contents'))
    await status.filter({ hasText: '与同目录 .sha256 不一致' }).waitFor()
    fs.unlinkSync(pkg)
    await copy.click()
    await info.getByText('重新读取').waitFor()
    assert.equal(await value.count(), 0)
    assert.equal(await main.evaluate(() => window.testClipboard), 'unchanged')
    fs.writeFileSync(pkg, sample)
    await info.getByText('重新读取').click()
    await hash.waitFor()
    await close()
    await link(main, 'empty.7z').click()
    await info.getByText(/空文件/).waitFor()
    assert(await hash.isDisabled())
    await close()
    await link(main, 'large.zip').click()
    // Trigger cancellation in the next microtask so a fast drive cannot win.
    await hash.evaluate(async (btn) => {
      btn.click()
      await Promise.resolve()
      const cancel = document.querySelector('.package-actions button')
      if (!cancel?.innerText.includes('取消计算')) throw Error('No cancel button')
      cancel.click()
    })
    await hash.waitFor()
    assert.equal(await value.count(), 0)
    await hash.evaluate(async (btn) => {
      btn.click()
      await Promise.resolve()
      btn.closest('dialog').requestClose()
    })
    await modal.waitFor({ state: 'hidden' })
    await link(main, 'large.zip').click()
    await hash.click()
    assert.equal(await value.textContent(), checksum(Buffer.alloc(32 * 1024 * 1024)))
    await status.filter({ hasText: '未找到同名 .sha256' }).waitFor()
    await close()
    await link(main, 'missing.zip').click()
    await main.locator('.output-error').waitFor()
    assert.equal(await modal.count(), 0)
    await link(main, /\.exe$/).click()
    await info.getByText(/早于本轮/).waitFor()
    await shot('older')
    assert.equal(await main.locator('body > .output-error').count(), 0)
    await hash.click()
    await value.waitFor()
    fs.appendFileSync(installer, 'new')
    await modal.getByTitle('在文件夹中显示').click()
    await info.getByRole('alert').filter({ hasText: '文件已变化' }).waitFor()
    assert.equal(await value.count(), 0)
    assert.deepEqual(await launched(), [])
    await modal.getByTitle('在文件夹中显示').click()
    await checkLaunch('showItemInFolder', installer)
    await close()
    assert.equal(await box.inputValue(), '保留这条草稿')
  } catch (error) {
    await shot('failure').catch(() => {})
    throw error
  } finally {
    await main.evaluate(() => {
      delete navigator.clipboard
      delete window.testClipboard
    })
  }
}
module.exports = { name, check }
