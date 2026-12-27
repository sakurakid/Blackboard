// Source / Windows smoke. Only local CLI fixtures and a disposable sample.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { _electron } = require('playwright-core')
const { desktopEnv, writeCli } = require('./fixture-cli.cjs')

;(async () => {
  const base = path.resolve('.local-data/checks')
  const screenshots = path.resolve('.local-data/screens')
  fs.mkdirSync(base, { recursive: true })
  fs.mkdirSync(screenshots, { recursive: true })
  const dir = fs.mkdtempSync(path.join(base, 'history-ui-'))
  const cli = String.raw`#!/usr/bin/env node
if (process.argv.includes('--version')) { console.log('fixture');process.exit() }
const fs = require('node:fs')
fs.readFileSync(0,'utf8')
if (!process.argv.includes('workspace-write')) process.exit(3)
const index = fs.existsSync(__dirname+'/calls') ? 1 : 0
fs.appendFileSync(__dirname+'/calls','1')
if (!index) {
  fs.mkdirSync('docs',{recursive:true})
  fs.writeFileSync('docs/升级说明.md','# 升级前请先备份配置\n完成后请核对版本号。\ntoken=HIDE_ME\n<img src="no" onerror="window.unwanted=1">\n')
  fs.writeFileSync('安装记录.txt',Array.from({length:720},(_,i)=>'第 '+(i+1)+' 项检查').join('\n'))
} else {
  fs.writeFileSync('docs/升级说明.md','先导出设置，再更新客户端。\n')
}
const text = index
  ? '**升级说明**\n\n已补上导出设置的步骤。\n\n| 文件 | 状态 |\n| --- | --- |\n| 升级说明 | 导出顺序已核对 |\n\n请先备份配置。'
  : '补充了升级说明和检查记录。'
console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}))
console.log(JSON.stringify({type:'turn.completed'}))
`
  const codex = writeCli(dir, 'codex', cli)
  for (const name of ['agy', 'claude']) writeCli(dir, name, cli)
  const env = desktopEnv(dir)
  const scale = process.argv.includes('--150') ? 1.5 : 1
  const app = await _electron.launch({
    args: [...(env.DESK_APP ? [] : ['.']), '--force-device-scale-factor=' + scale],
    executablePath: env.DESK_APP,
    env,
    timeout: 25000,
  })
  const p = await app.firstWindow()
  p.setDefaultTimeout(18000)
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  const shot = (name) =>
    p.screenshot({
      path: path.join(screenshots, 'history-' + name + '.png'),
      scale: 'css',
      animations: 'disabled',
    })
  const request = (cmd) => p.evaluate((c) => window.desk.invoke(c), cmd)
  const size = (w, h) =>
    app.evaluate(
      ({ BrowserWindow }, wh) => BrowserWindow.getAllWindows()[0].setSize(...wh),
      [w, h],
    )
  try {
    await p.locator('.open-project').waitFor()
    const init = await request({ action: 'sample' })
    assert.equal(init.tools.codex.path, codex)
    const other = init.tasks[0]
    const created = await request({ action: 'new', id: other.pid, value: '整理升级说明' })
    const task = created.current
    await size(1190, 780)
    await p.reload()
    await p.locator('#task-' + task + '.active').waitFor()
    const box = p.locator('.compose textarea')
    const send = async (value) => {
      await box.fill(value)
      await box.press('Enter')
    }
    const toggle = p.locator('.step-toggle')
    await send('编写升级说明并添加安装记录')
    await toggle.first().waitFor()
    await send('修改说明，补充导出设置')
    await toggle.nth(1).waitFor()
    // Paragraph spacing in a short result must not hide the table or its conclusion.
    const report = p.locator('.answer').filter({ hasText: '导出顺序已核对' })
    await report.locator('td').filter({ hasText: '导出顺序已核对' }).waitFor()
    assert.equal(await report.locator('.excerpt,.unfold').count(), 0)
    await box.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f')
    const find = p.getByLabel('查找当前对话', { exact: true })
    await find.fill('导出顺序已核对')
    await p.locator('.thread-find').getByText('1 / 1', { exact: true }).waitFor()
    await find.press('Escape')
    await shot('short-table')
    await box.fill('待发送的备忘')
    const snapshot = await request({ action: 'get' })
    const state = snapshot.tasks.find((x) => x.id === task)
    assert.equal(state.runs.length, 2)
    assert(!JSON.stringify(state.runs).includes('第 710 项检查'))
    assert.match(await toggle.first().innerText(), /当时改动.*2 个文件/)
    assert.match(await toggle.last().innerText(), /当时改动.*1 个文件/)
    assert.equal(await p.locator('.step-file').count(), 0)
    const data = path.dirname(await app.evaluate(({ app }) => app.getPath('userData')))
    assert.match(path.basename(data), /^smoke-\d+-[\da-f]+$/)
    const record = path.join(data, 'tasks', task, 'runs', state.runs[0].id, 'diffs.json')
    const original = fs.readFileSync(record, 'utf8')
    assert(!original.includes('HIDE_ME'))
    assert(original.includes('升级前请先备份配置'))
    await app.evaluate(({ ipcMain }) => {
      const handle = ipcMain._invokeHandlers.get('desk')
      ipcMain.historyReads = []
      ipcMain.removeHandler('desk')
      ipcMain.handle('desk', async (e, c) => {
        if (c.action !== 'stepDiff') return handle(e, c)
        ipcMain.historyReads.push([c.id, c.step, c.value])
        const result = await handle(e, c)
        if (ipcMain.holdHistory) {
          ipcMain.holdHistory = false
          await new Promise((resolve) => {
            ipcMain.finishHistory = resolve
          })
        }
        return result
      })
    })
    const calls = () => app.evaluate(({ ipcMain }) => ipcMain.historyReads)
    const hold = () =>
      app.evaluate(({ ipcMain }) => {
        ipcMain.holdHistory = true
      })
    const release = () =>
      app.evaluate(({ ipcMain }) => {
        ipcMain.finishHistory()
        delete ipcMain.finishHistory
      })
    const waitHeld = async () => {
      const deadline = Date.now() + 5000
      while (!(await app.evaluate(({ ipcMain }) => !!ipcMain.finishHistory))) {
        if (Date.now() > deadline) throw Error('未能截住历史响应')
        await new Promise((resolve) => setTimeout(resolve, 30))
      }
    }
    const row = (name) => p.locator('.step-file').filter({ hasText: name })
    const preview = p.locator('.step-preview')
    const doc = 'docs/升级说明.md',
      log = '安装记录.txt'
    await toggle.first().click()
    await row(log).waitFor()
    assert.equal((await calls()).length, 0)
    await hold()
    await row(log).click()
    await waitHeld()
    await row(doc).click()
    await preview
      .getByText(/升级前请先备份配置/)
      .first()
      .waitFor()
    await release()
    await p.evaluate(
      () =>
        new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    )
    assert.equal(await preview.count(), 1)
    assert.deepEqual(
      (await calls()).map((c) => c[2]),
      [log, doc],
    )
    assert.doesNotMatch(await preview.innerText(), /先导出设置|HIDE_ME|第 1 项/)
    assert.match(await preview.innerText(), /已隐藏/)
    assert.equal(await preview.locator('img,button,a,input').count(), 0)
    assert.equal(await box.inputValue(), '待发送的备忘')
    await shot('past')
    await require('./reply-copy-win.cjs')(
      p,
      p.getByTitle('复制回复').first(),
      /^补充了升级说明和检查记录。$/,
    )

    await row(log).click()
    await preview
      .getByText(/第 1 项检查/)
      .first()
      .waitFor()
    await row(log)
      .getByText(/仅显示部分/)
      .waitFor()
    assert.doesNotMatch(await preview.innerText(), /第 710 项/)
    assert((await preview.locator('pre > *').count()) <= 240)
    await size(860, 600)
    const visibleLines = () =>
      preview.evaluate((panel) => {
        const region = panel.closest('.stream').getBoundingClientRect()
        const body = panel.closest('.step-body').getBoundingClientRect()
        const top = Math.max(region.top, body.top)
        const bottom = Math.min(region.bottom - 12, body.bottom)
        const heading = panel.previousElementSibling.getBoundingClientRect()
        const lines = [...panel.querySelectorAll('pre .plus')].filter((line) => {
          const rect = line.getBoundingClientRect()
          return rect.top >= top && rect.bottom <= bottom
        })
        return {
          lines: lines.length,
          heading: heading.top >= top - 1 && heading.bottom <= bottom,
        }
      })
    await p.waitForFunction(() => window.innerWidth < 910)
    await p.evaluate(
      () =>
        new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    )
    await shot('compact')
    const afterResize = await visibleLines()
    console.log('Visible after resize', afterResize)
    assert(afterResize.heading && afterResize.lines >= 3)
    await row(log).click()
    await row(log).click()
    await preview
      .getByText(/第 1 项检查/)
      .first()
      .waitFor()
    const clicked = await visibleLines()
    console.log('Visible at compact size', clicked)
    assert(clicked.heading && clicked.lines >= 3)
    await shot('compact-click')
    // A late read must not pull somebody back from the newest answer.
    await row(log).click()
    await hold()
    await row(log).click()
    await waitHeld()
    const thread = p.locator('.stream')
    await thread.evaluate((el) => {
      el.scrollTop = el.scrollHeight
    })
    await p.waitForFunction(() => !document.querySelector('.jump-latest'))
    await release()
    await preview
      .getByText(/第 1 项检查/)
      .first()
      .waitFor()
    await p.evaluate(
      () =>
        new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    )
    const gap = await thread.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)
    console.log('Latest answer gap after late preview', gap)
    assert(gap < 2)
    await row(log).focus()
    await p.keyboard.press('Escape')
    assert(await row(log).evaluate((el) => el === document.activeElement))
    assert.equal(await preview.count(), 0)
    await p.keyboard.press('Escape')
    assert(await toggle.first().evaluate((el) => el === document.activeElement))
    assert.equal(await p.locator('.step-file').count(), 0)
    await size(1190, 780)
    await toggle.last().click()
    await row(doc).click()
    await preview
      .getByText(/先导出设置/)
      .first()
      .waitFor()
    await toggle.first().click()
    assert.equal(await preview.count(), 0)
    assert.equal(await toggle.last().getAttribute('aria-expanded'), 'false')
    await hold()
    await row(doc).click()
    await waitHeld()
    await p.getByTitle('新建讨论', { exact: true }).click()
    await p.locator('.tab').getByText('新对话').waitFor()
    await release()
    await p.evaluate(
      () =>
        new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    )
    assert.equal(await p.locator('.step-toggle,.step-preview').count(), 0)
    assert.notEqual((await request({ action: 'get' })).current, task)
    await p.locator('#task-' + task).click()
    await toggle.first().waitFor()
    assert.equal(await toggle.first().getAttribute('aria-expanded'), 'false')
    assert.equal(await box.inputValue(), '待发送的备忘')
    await toggle.first().click()
    // A late result for A must not overwrite the newer check of A after visiting B.
    await hold()
    await row(doc).click()
    await waitHeld()
    await row(log).click()
    await preview
      .getByText(/第 1 项检查/)
      .first()
      .waitFor()
    fs.writeFileSync(record, original.replace('请先备份', '不要备份'))
    await row(doc).click()
    await preview
      .getByText(/差异.*损坏/)
      .first()
      .waitFor()
    await release()
    await p.evaluate(
      () =>
        new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    )
    assert.match(await preview.innerText(), /差异.*损坏/)
    assert.doesNotMatch(await preview.innerText(), /不要备份|请先备份/)
    assert(await row(log).isVisible())
    await shot('changed')
    fs.writeFileSync(record, original)
    await row(doc).click()
    await row(doc).click()
    await preview
      .getByText(/升级前请先备份配置/)
      .first()
      .waitFor()
    assert.equal(
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
      1,
    )
    assert.equal(await box.inputValue(), '待发送的备忘')
    assert.deepEqual(fs.readFileSync(path.join(dir, 'calls'), 'utf8'), '11')
    assert.deepEqual(errors, [])
    console.log(
      'Step previews: lazy read, delayed file + task switches, clipping, focus and changed evidence OK',
      (await calls()).length,
      'reads',
    )
  } finally {
    await app.close()
  }
})().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
