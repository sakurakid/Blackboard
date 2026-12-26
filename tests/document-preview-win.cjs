// Replace documents only inside this suite's disposable task, before the
// normal Git delivery checks. Never use the user's clipboard or shell.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const screens = path.resolve('.local-data/screens')
async function shot(page, label) {
  fs.mkdirSync(screens, { recursive: true })
  await page.screenshot({
    path: path.join(screens, 'document-' + label + '.png'),
    scale: 'css',
    animations: 'disabled',
  })
}

async function check({ main, task, link, preview, launched, box, narrow = false }) {
  const here = path.join(task.dir, '说明 文档.md')
  const original = fs.readFileSync(here, 'utf8')
  const file = 'dist/版本资料/研发项目/交付说明/windows/Win64/README.md'
  const other = path.join(task.dir, file)
  fs.mkdirSync(path.dirname(other), { recursive: true })
  const start = '# 发布准备\n\n'
  const source =
    '# 核对范围\n\n请在独立目录解压，升级前保留当前任务和草稿。\n\n## Windows 安装说明\n\n1. 检查下载文件的名称和校验值。\n2. 解压后启动小黑板，确认原来的任务仍能打开。\n\n[返回一级说明](../../../../../../说明%20文档.md)\n\n[打开安装包](../../../../../large.zip)\n'
  const long =
    start +
    '请保留草稿，并核实安装说明中列出的平台和版本。\n\n'.repeat(38) +
    '[核对操作说明](' +
    file +
    ')\n\n[看第二行](' +
    file +
    '#L2)\n\n[看源码](src/entry.js:2)\n\n' +
    '其他材料\n\n'.repeat(10)
  const write = (body) => {
    fs.writeFileSync(other, body)
    fs.utimesSync(other, 1100000000, 1100000000)
  }
  const before = await launched()
  const modal = preview(main)
  const back = modal.getByTitle('返回上一份文件')
  const refresh = modal.getByTitle('刷新预览')
  const copy = modal.getByTitle('复制 Markdown 原文')
  const doc = modal.locator(':scope > .prose')
  const content = modal.locator('.preview-location')
  const anchor = doc.getByText('核对操作说明', { exact: true })
  const status = modal.getByRole('status')
  const clip = () => main.evaluate(() => window.testDocClipboard)
  const close = async () => {
    await main.keyboard.press('Escape')
    await modal.waitFor({ state: 'hidden' })
  }
  const open = async () => {
    await link(main, '说明').click()
    await anchor.waitFor()
  }
  await main.evaluate(() => {
    if (Object.hasOwn(navigator, 'clipboard')) throw Error('Unexpected clipboard override')
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text) => {
          if (window.docDenyCopy) throw Error('denied')
          window.testDocClipboard = text
        },
      },
    })
    window.testDocClipboard = 'preserved'
  })
  try {
    fs.writeFileSync(here, long)
    write(source)
    await open()
    await anchor.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    const position = await doc.evaluate((el) => el.scrollTop)
    assert(position > 150)
    await anchor.click()
    await content.getByText('README.md', { exact: true }).waitFor()
    assert.equal(await content.getAttribute('title'), file)
    await doc.getByText('核对范围', { exact: true }).waitFor()
    const layout = async () =>
      await modal.evaluate((el) => {
        const bar = el.querySelector('header')
        const [parent, name] = bar.querySelector('.preview-location').children
        const controls = Array.from(bar.querySelectorAll('button,small'))
        const mid = controls.map((b) => {
          const r = b.getBoundingClientRect()
          return r.top + r.height / 2
        })
        return {
          width: innerWidth,
          scale: devicePixelRatio,
          align: Math.max(...mid) - Math.min(...mid),
          overflow: bar.scrollWidth - bar.clientWidth,
          parent: parent.clientWidth,
          missing: name.scrollWidth - name.clientWidth,
          beyond:
            Math.max(...controls.map((b) => b.getBoundingClientRect().right)) - innerWidth,
        }
      })
    const checkHeader = async () => {
      const result = await layout()
      console.log('Document header', JSON.stringify(result))
      assert(
        result.align < 2 &&
          result.overflow <= 1 &&
          result.beyond < 0 &&
          result.parent >= 62 &&
          result.missing <= 1,
      )
    }
    await checkHeader()
    if (narrow) await shot(main, 'narrow')
    await back.click()
    await anchor.waitFor()
    assert.equal(await anchor.evaluate((el) => el === document.activeElement), true)
    assert(Math.abs((await doc.evaluate((el) => el.scrollTop)) - position) < 2)
    await doc.getByText('看第二行', { exact: true }).click()
    await modal.getByText('第 2 行', { exact: true }).waitFor()
    assert.equal(await modal.locator('pre').textContent(), source)
    const line = await modal.locator('pre mark').evaluate((mark) => ({
      empty: !mark.textContent,
      width: mark.getBoundingClientRect().width,
      available: mark.parentElement.clientWidth,
    }))
    assert(line.empty && line.width > 0.75 * line.available && line.width < line.available)
    await checkHeader()
    if (narrow) {
      await shot(main, 'line')
      await close()
      return
    }
    write('仅剩一行\n')
    await refresh.click()
    await modal.getByText(/找不到第 2 行/).waitFor()
    assert.equal(await modal.locator('header small, pre mark').count(), 0)
    await modal.locator('pre').filter({ hasText: '仅剩一行' }).waitFor()
    write('')
    await refresh.click()
    await modal.getByText('文件为空', { exact: true }).waitFor()
    assert(await copy.isDisabled())
    await back.click()
    await anchor.waitFor()
    write(source)
    await anchor.click()
    await doc.getByText('打开安装包', { exact: true }).click()
    await modal.locator('.package-path').getByText('dist/large.zip').waitFor()
    const second = source.replace('核对范围', '变更范围')
    write(second)
    await back.click()
    await doc.getByText('变更范围', { exact: true }).waitFor()
    await status.filter({ hasText: '已显示新版' }).waitFor()
    const final = source.replace('核对范围', '核对版本')
    assert.equal(Buffer.byteLength(final), Buffer.byteLength(second))
    write(final)
    await copy.click()
    await status.filter({ hasText: '未复制' }).waitFor()
    await doc.getByText('核对版本', { exact: true }).waitFor()
    assert.equal(await clip(), 'preserved')
    await shot(main, 'changed')
    await copy.click()
    await modal.getByTitle('已复制').waitFor()
    assert.equal(await clip(), final)
    assert.equal(await status.count(), 0)
    await main.evaluate(() => (window.docDenyCopy = true))
    await modal.getByTitle('已复制').click()
    await modal.getByRole('alert').filter({ hasText: '手动复制' }).waitFor()
    await main.evaluate(() => (window.docDenyCopy = false))
    fs.unlinkSync(other)
    await copy.click()
    await modal.getByRole('alert').filter({ hasText: '不存在' }).waitFor()
    assert.equal(await modal.locator('.prose,pre,img').count(), 0)
    assert.equal(await copy.count(), 0)
    write(source)
    await refresh.click()
    await doc.getByText('核对范围', { exact: true }).waitFor()
    await doc.getByText('打开安装包', { exact: true }).click()
    await modal.locator('.package-path').waitFor()
    fs.unlinkSync(other)
    await back.click()
    await modal.getByRole('alert').filter({ hasText: '不存在' }).waitFor()
    await back.click()
    await anchor.waitFor()
    await close()
    assert.equal(await clip(), final)
    assert.equal(await box.inputValue(), '保留这条草稿')
    assert.deepEqual(await launched(), before)
    console.log(
      'Document position, nested back, unavailable file, fresh clipboard and out-of-range source OK',
    )
  } catch (error) {
    await shot(main, 'failure').catch(() => {})
    throw error
  } finally {
    fs.writeFileSync(here, original)
    await main.evaluate(() => {
      delete navigator.clipboard
      delete window.docDenyCopy
      delete window.testDocClipboard
    })
  }
}
async function imageUpdates({ main, task, launched, preview }) {
  const file = path.join(task.dir, 'logo.png')
  const original = fs.readFileSync(file)
  const modal = preview(main)
  const before = await launched()
  const refresh = modal.getByTitle('刷新预览')
  try {
    const different = await main.evaluate(() => {
      const next = document.createElement('canvas')
      next.width = 64
      next.height = 40
      return next.toDataURL().split(',')[1]
    })
    assert.equal(await modal.getByTitle('复制内容').count(), 0)
    fs.writeFileSync(file, Buffer.from(different, 'base64'))
    await refresh.click()
    await modal.getByText('64 × 40').waitFor()
    await modal.getByRole('status').filter({ hasText: '已显示新版' }).waitFor()
    fs.writeFileSync(file, 'not an image')
    await refresh.click()
    await modal.getByRole('alert').filter({ hasText: '图片格式无效' }).waitFor()
    assert.equal(await modal.locator('img').count(), 0)
    fs.writeFileSync(file, original)
    await refresh.click()
    await modal.getByText('40 × 24').waitFor()
    assert.deepEqual(await launched(), before)
  } finally {
    fs.writeFileSync(file, original)
  }
}

module.exports = { check, imageUpdates }
