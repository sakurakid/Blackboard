// Verify the boundary between a casual chat and two independent repositories.
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { _electron } = require('playwright-core')
const fs = require('node:fs')
const path = require('node:path')
const { writeCli, desktopEnv } = require('./fixture-cli.cjs')

;(async () => {
  const base = path.resolve('.local-data/checks')
  fs.mkdirSync(base, { recursive: true })
  const root = fs.mkdtempSync(path.join(base, 'discussion-'))
  const screenshot = path.resolve('.local-data/screens')
  fs.mkdirSync(screenshot, { recursive: true })
  const bin = writeCli(
    root,
    'codex',
    `#!/usr/bin/env node
if(process.argv.includes('--version')){console.log('fixture');process.exit()}
const fs=require('node:fs')
const prompt=fs.readFileSync(0,'utf8')
if(!process.argv.includes('read-only') || !process.argv.includes('--image') ||
!prompt.includes('本周读书计划') || prompt.includes('rotation.ts'))process.exit(2)
console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'先选两本书，再安排阅读时间。'}}))
console.log(JSON.stringify({type:'turn.completed'}))
`,
  )
  const repos = [
    'server-data/团队甲/客户端/frontend',
    'server',
    'server-data/团队乙/客户端/frontend',
  ].map((name) => {
    const dir = path.join(root, name)
    fs.mkdirSync(dir, { recursive: true })
    const git = (...args) =>
      execFileSync('git', ['-C', dir, '-c', 'core.hooksPath=/dev/null', ...args], {
        stdio: 'pipe',
      })
    git('init', '-b', 'main')
    git(
      '-c',
      'user.name=Desktop QA',
      '-c',
      'user.email=local@example.invalid',
      'commit',
      '--no-gpg-sign',
      '--allow-empty',
      '-m',
      'init',
    )
    return dir
  })
  const env = desktopEnv(root)
  const app = await _electron.launch({
    executablePath: env.DESK_APP,
    args: env.DESK_APP ? [] : ['.'],
    env,
    timeout: 25000,
  })
  const p = await app.firstWindow()
  try {
    const errors = []
    p.on('pageerror', (e) => errors.push(e))
    p.setDefaultTimeout(14000)
    const box = p.locator('.compose textarea')
    const search = p.locator('.find input')
    const snapshot = () => p.evaluate(() => window.desk.invoke({ action: 'get' }))
    const focusBox = () => p.locator('.compose textarea:focus').waitFor()
    const shot = (name) =>
      p.screenshot({ path: path.join(screenshot, name + '.png'), scale: 'css' })
    const key = process.platform === 'darwin' ? 'Meta' : 'Control'
    await p.locator('.start-choice').first().waitFor()
    assert.equal((await snapshot()).tools.codex.path, bin)
    await p.keyboard.press(key + '+n')
    await focusBox()
    assert.equal(
      await p.locator('.side, .access-select, .branch-link, .foot .lucide-git-branch').count(),
      0,
    )
    await p.getByTitle('添加附件', { exact: true }).click()
    assert.equal(await p.getByTitle('引用文本文件').count(), 0)
    await p.keyboard.press('Escape')
    await p.getByText('整理要点', { exact: true }).click()
    assert.match(await box.inputValue(), /梳理/)
    assert.equal((await snapshot()).tasks[0].runs.length, 0)
    await box.fill('本周读书计划')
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
    await box.press('Enter')
    await p.getByText('先选两本书，再安排阅读时间。', { exact: true }).waitFor()
    await box.fill('保留读书草稿')
    await shot('talk')
    await app.evaluate(({ dialog }, folders) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folders.shift()] })
    }, repos)
    for (const title of ['修改界面', '评审接口']) {
      await p.locator('.open-project').click()
      const modal = p.locator('dialog[open]')
      await modal.locator('input').first().fill(title)
      await modal.getByText('创建任务', { exact: true }).click()
      await modal.waitFor({ state: 'detached' })
      await p.locator('.tab').getByText(title, { exact: true }).waitFor()
      await p.getByText('代码评审', { exact: true }).click()
      assert.match(await box.inputValue(), /^只读/)
      await box.fill('保留' + title)
    }
    const jump = async (term) => {
      await p.keyboard.press(key + '+k')
      await p.locator('.find input:focus').waitFor()
      await search.fill(term)
      await p.locator('.task.highlight').waitFor()
      await search.press('Enter')
      await focusBox()
      assert.equal(await search.inputValue(), '')
    }
    await jump('frontend 界面')
    assert.equal(await box.inputValue(), '保留修改界面')
    await p.keyboard.press(key + '+k')
    await p.locator('.find input:focus').waitFor()
    await search.fill('读书')
    await search.press('Escape')
    await focusBox()
    assert.equal(await box.inputValue(), '保留修改界面')
    await p.keyboard.press(key + '+k')
    await p.locator('.find input:focus').waitFor()
    await search.fill('task/')
    await p.locator('.task.highlight').waitFor()
    const first = await p.locator('.task.highlight').getAttribute('id')
    await search.press('ArrowDown')
    assert.notEqual(await p.locator('.task.highlight').getAttribute('id'), first)
    await shot('switch')
    await search.press('ArrowUp')
    assert.equal(await p.locator('.task.highlight').getAttribute('id'), first)
    await search.press('Escape')
    await jump('评审接口')
    assert.equal(await box.inputValue(), '保留评审接口')
    await p.keyboard.press(key + '+n')
    await p.locator('.tab').getByText('新对话').waitFor()
    assert.equal(await box.inputValue(), '')
    await p.locator('.open-project').click()
    const create = p.locator('dialog[open]')
    await create.locator('input').first().fill('修改界面')
    const select = create.locator('select').first()
    assert.deepEqual(await select.locator('option').allTextContents(), [
      '团队甲/客户端/frontend',
      'server',
      '团队乙/客户端/frontend',
    ])
    const selected = await select.inputValue()
    await create.getByText('创建任务', { exact: true }).click()
    await create.waitFor({ state: 'detached' })
    await p.locator('.foot').getByText('团队乙/客户端/frontend').waitFor()
    assert.deepEqual(await p.locator('.project-identity small').allTextContents(), [
      '团队甲/客户端',
      '团队乙/客户端',
    ])
    await box.fill('团队乙的草稿')
    await jump('server')
    const preferred = await snapshot()
    assert.equal(
      preferred.tasks.find((t) => t.id === preferred.current).pid,
      preferred.projects.find((p) => p.name === 'server').id,
    )
    await jump('团队甲\\客户端 修改界面')
    assert.equal(await box.inputValue(), '保留修改界面')
    await p.locator('.foot').getByText('团队甲/客户端/frontend').waitFor()
    await jump('团队乙/客户端/FrontEnd 界面')
    assert.equal(await box.inputValue(), '团队乙的草稿')
    const current = await snapshot()
    assert.equal(current.tasks.find((t) => t.id === current.current).pid, selected)
    assert.equal(current.projects.find((p) => p.id === selected).name, 'frontend')
    assert(!current.detail.context.includes('团队乙/客户端/frontend'))
    await shot('same-projects')
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setSize(860, 600),
    )
    await p.waitForFunction(() => innerWidth < 900 && !document.querySelector('.side'))
    await shot('same-narrow')
    assert(
      await p
        .locator('.foot')
        .getByText('团队乙/客户端/frontend')
        .evaluate((el) => el.clientWidth >= 50),
    )
    assert(
      await p
        .locator('.project-identity small')
        .evaluateAll(
          (items) => items.length === 2 && items.every((el) => el.clientWidth >= 50),
        ),
    )
    await jump('读书')
    assert.equal(await box.inputValue(), '保留读书草稿')
    assert(!/界面|评审接口/.test((await snapshot()).detail.context))
    await p.getByTitle('黑板与进展').click()
    await p.locator('.side header').getByText('黑板').waitFor()
    assert(!/改动/.test(await p.locator('.side header').textContent()))
    assert.deepEqual(errors, [])
    console.log(
      'Standalone discussion, pasted image, shortcuts, duplicate project names and isolated drafts OK',
    )
  } catch (e) {
    console.error(
      await p.evaluate(() => ({
        focus: document.activeElement?.tagName,
        active: document.hasFocus(),
        alert: document.querySelector('.error')?.textContent,
      })),
    )
    await p
      .screenshot({ scale: 'css', path: path.join(screenshot, 'discussion-failure.png') })
      .catch(() => {})
    throw e
  } finally {
    await app.close()
  }
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
