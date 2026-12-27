// Desktop output links, including the step inspector. Native launches are intercepted
// in the main process so this test can never navigate the user's browser or Finder.
const { _electron } = require('playwright-core')
const { writeCli, desktopEnv } = require('./fixture-cli.cjs')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const { pathToFileURL } = require('node:url')
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')

;(async () => {
  const base = path.resolve('.local-data/checks')
  fs.mkdirSync(base, { recursive: true })
  const dir = fs.mkdtempSync(path.join(base, 'output-links-'))
  const repo = path.join(dir, 'project')
  fs.mkdirSync(repo)
  const git = (...args) =>
    execFileSync('git', ['-C', repo, '-c', 'core.hooksPath=/dev/null', ...args], {
      stdio: 'pipe',
      encoding: 'utf8',
    }).trim()
  git('init', '-b', 'main')
  git('config', 'user.name', 'Desk QA')
  git('config', 'user.email', 'test@example.invalid')
  fs.writeFileSync(path.join(repo, 'README.md'), 'Preview fixture\n')
  fs.writeFileSync(path.join(repo, '.gitignore'), 'dist/\n')
  git('add', '.')
  git(
    '-c',
    'user.name=Desk QA',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '--no-gpg-sign',
    '-m',
    'fixture',
  )
  const url = 'https://example.invalid/guide?a=1#demo'
  const pkg = require('./package-preview-win.cjs')
  const docs = require('./document-preview-win.cjs')
  const scale = [100, 125, 150, 175, 200].find((n) => process.argv.includes('--' + n))
  const reply = [
    '[项目文档](' + url + ') 和 https://example.invalid/demo，localhost:4173。',
    '打开 `index.html` 或 [说明](说明%20文档.md)，参见 src/entry.js:2 和 [图片](logo.png)。',
    '打包结果在 dist/' + pkg.name + ' 和 `dist\\小黑板 测试.exe`。',
    '另外检查 dist/empty.7z、dist/large.zip、dist/missing.zip。',
    '[越界](../outside.md) [禁用](javascript:alert) ![远程图片](https://example.invalid/image.png)',
    '```text',
    'https://example.invalid/snippet',
    '```',
  ].join('\n')
  const cli = String.raw`#!/usr/bin/env node
if(process.argv.includes('--version')){console.log('fixture');process.exit(0)}
const fs = require('node:fs')
fs.readFileSync(0)
if (!process.argv.includes(fs.existsSync('index.html') ? 'read-only' : 'workspace-write') || !fs.existsSync('README.md')) process.exit(2)
if (fs.existsSync('index.html')) {
  console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'页面入口还是 index.html'}}))
  console.log(JSON.stringify({type:'turn.completed'}))
  process.exit(0)
}
fs.writeFileSync('index.html', '<main>本地预览</main>\n')
fs.writeFileSync('说明 文档.md', '# 桌面预览测试\n\n[查看源码](./src/entry.js#L2)\n\n[查看安装包](./dist/${pkg.name})\n')
fs.mkdirSync('src')
fs.writeFileSync('src/entry.js', '// demo\nexport const title = "预览内容"\n')
fs.copyFileSync(__dirname + '/fixture.png','logo.png')
console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:${JSON.stringify(reply)}}}))
console.log(JSON.stringify({type:'turn.completed'}))
`
  const codex = writeCli(dir, 'codex', cli)
  for (const name of ['claude', 'agy']) writeCli(dir, name, cli)
  const env = desktopEnv(dir)
  const app = await _electron.launch({
    args: [
      ...(env.DESK_APP ? [] : ['.']),
      ...(scale ? ['--force-device-scale-factor=' + scale / 100] : []),
    ],
    executablePath: env.DESK_APP,
    env,
    timeout: 25000,
  })
  try {
    const main = await app.firstWindow()
    await main.locator('.open-project').waitFor()
    const initialURL = main.url()
    const errors = []
    const external = []
    const monitor = (page) => {
      page.setDefaultTimeout(12000)
      page.on('pageerror', (error) => errors.push(error.message))
      page.on('request', (request) => {
        if (/^https?:/.test(request.url())) external.push(request.url())
      })
    }
    monitor(main)
    await app.evaluate(({ dialog, shell }, repo) => {
      globalThis.launches = []
      for (const name of ['openExternal', 'openPath', 'showItemInFolder']) {
        const mock = (value) => {
          globalThis.launches.push([name, value])
          if (name !== 'showItemInFolder')
            return Promise.resolve(name === 'openPath' ? '' : undefined)
        }
        shell[name] = mock
        if (shell[name] !== mock) throw Error('Unable to intercept ' + name)
      }
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [repo] })
    }, repo)
    const launched = () => app.evaluate(() => globalThis.launches)
    const expected = []
    const checkLaunch = async (name, value) => {
      expected.push([name, value])
      for (let i = 0; i < 70 && (await launched()).length < expected.length; i++) await delay(40)
      assert.deepEqual(await launched(), expected)
    }
    const png = await main.evaluate(() => {
      const canvas = document.createElement('canvas')
      canvas.width = 40
      canvas.height = 24
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#335987'
      ctx.fillRect(0, 0, 40, 24)
      return canvas.toDataURL().split(',')[1]
    })
    fs.writeFileSync(path.join(dir, 'fixture.png'), Buffer.from(png, 'base64'))
    const state = () => main.evaluate(() => window.desk.invoke({ action: 'get' }))
    await main.locator('.open-project').click()
    const dialog = main.locator('dialog[open]')
    await dialog.locator('input').first().fill('查看生成的网页和文档')
    await dialog.getByText('创建任务', { exact: true }).click()
    await dialog.waitFor({ state: 'detached' })
    const db = await state()
    assert.equal(db.tools.codex.path, codex)
    assert.equal(db.tasks[0].provider, 'codex')
    const box = main.locator('.compose textarea')
    await box.fill('请创建网页、图片和帮助文档并给出链接。')
    await box.press('Enter')
    const link = (page, name) =>
      page.locator('.answer .prose .output-link').filter({ hasText: name })
    await link(main, '项目文档').waitFor()
    const task = (await state()).tasks[0]
    assert(task.branch && task.dir !== repo)
    assert.equal(task.runs[0].state, '已完成')
    assert.equal(task.runs[0].files.length, 4)
    assert.deepEqual(await launched(), [])
    const preview = (page) => page.locator('dialog.output-preview[open]')
    const checkText = async (page, anchor, content) => {
      await link(page, anchor).click()
      const modal = preview(page)
      await modal
        .locator(anchor === 'src/entry.js' ? 'pre mark' : '.prose h1')
        .filter({ hasText: content })
        .waitFor()
      if (anchor === '说明') {
        await modal.getByTitle('查看原文').click()
        await modal.locator('pre').filter({ hasText: '# 桌面预览测试' }).waitFor()
        await modal.getByTitle('预览文档').click()
        await modal.getByText('查看安装包').click()
        await modal
          .locator('.package-path')
          .getByText('dist/' + pkg.name)
          .waitFor()
        await modal.getByTitle('返回上一份文件').click()
        await modal.getByText('查看源码').click()
        await modal.locator('pre mark').filter({ hasText: '预览内容' }).waitFor()
        await modal.getByTitle('返回上一份文件').click()
        await modal.locator('.prose h1').waitFor()
      }
      if (anchor === 'src/entry.js')
        await page.screenshot({ path: path.join(dir, 'line.png'), scale: 'css' })
      await page.keyboard.press('Escape')
      await modal.waitFor({ state: 'hidden' })
    }
    await box.fill('保留这条草稿')
    await pkg.check({ main, task, link, preview, launched, checkLaunch, box })
    await docs.check({ main, task, link, preview, launched, box })
    await main.screenshot({ path: path.join(dir, 'links.png'), scale: 'css' })
    await link(main, '项目文档').click()
    await checkLaunch('openExternal', url)
    await link(main, 'https://example.invalid/demo').click()
    await checkLaunch('openExternal', 'https://example.invalid/demo')
    await link(main, 'localhost:4173').click()
    await checkLaunch('openExternal', 'http://localhost:4173/')
    const html = path.join(task.dir, 'index.html')
    await link(main, 'index.html').click()
    await checkLaunch('openPath', html)
    const webShortcut = main.locator('.output-link.page-link').filter({ hasText: '打开网页' })
    await webShortcut.click()
    await checkLaunch('openPath', html)
    await main.getByTitle('改动与黑板').click()
    await main.locator('.side .file').filter({ hasText: 'index.html' }).click()
    await main.locator('.side .filetitle').getByTitle('打开或预览 index.html').press('Enter')
    await checkLaunch('openPath', html)
    const actions = main.locator('.side .filetitle').getByTitle('文件操作')
    await main.evaluate(() => {
      Object.defineProperty(navigator.clipboard, 'writeText', {
        value: async (text) => {
          window.lastCopy = text
        },
      })
    })
    await actions.press('Enter')
    const group = main.getByRole('group', { name: '文件操作', exact: true })
    await group.getByTitle('复制路径').click()
    await group.getByTitle('已复制').waitFor()
    assert.equal(await main.evaluate(() => window.lastCopy), html)
    await group.getByTitle('在文件夹中显示此文件').click()
    await main.keyboard.press('Escape')
    await group.waitFor({ state: 'hidden' })
    assert(await actions.evaluate((el) => el === document.activeElement))
    assert.equal(await box.inputValue(), '保留这条草稿')
    await checkLaunch('showItemInFolder', html)
    await main.evaluate(
      ([id, file]) => window.desk.output(id, file, 'reveal'),
      [task.id, pathToFileURL(html).href],
    )
    await checkLaunch('showItemInFolder', html)
    await checkText(main, '说明', '桌面预览测试')
    await checkText(main, 'src/entry.js', '预览内容')
    await link(main, /^图片$/).click()
    const image = preview(main).locator('img')
    await image.waitFor()
    assert.equal(
      await image.evaluate(async (el) => {
        await el.decode()
        return el.naturalWidth
      }),
      40,
    )
    await main.screenshot({ path: path.join(dir, 'preview.png'), scale: 'css' })
    await docs.imageUpdates({ main, task, launched, preview })
    await preview(main).getByTitle('在文件夹中显示').click()
    await checkLaunch('showItemInFolder', path.join(task.dir, 'logo.png'))
    await preview(main).getByTitle('关闭预览').click()
    await preview(main).waitFor({ state: 'hidden' })
    assert.equal(await main.locator('.code-block .output-link').count(), 0)
    assert.equal(await link(main, '禁用').count(), 0)
    await link(main, '越界').click()
    await main.locator('.output-error').waitFor()
    assert.equal(await box.inputValue(), '保留这条草稿')
    assert.equal(main.url(), initialURL)
    const denied = async (page, id, value) => {
      await assert.rejects(
        page.evaluate(([id, value]) => window.desk.output(id, value), [id, value]),
      )
    }
    await denied(main, randomUUID(), 'index.html')
    await denied(main, task.id, '../outside.md')
    const outside = path.join(dir, 'outside.md')
    fs.writeFileSync(outside, '# This exists but is outside the task tree')
    await denied(main, task.runs[0].id, pathToFileURL(outside).href)
    await denied(main, task.runs[0].id, 'javascript:alert(1)')
    await denied(main, task.runs[0].id, '.env')
    await main.locator('article .message .by').hover()
    const opened = app.waitForEvent('window', { timeout: 8000 })
    await main.getByTitle('在子窗口查看', { exact: true }).click()
    const child = await opened
    monitor(child)
    await checkText(child, '说明', '桌面预览测试')
    const childWindow = await app.browserWindow(child)
    await childWindow.evaluate((win) => win.setSize(380, 600))
    await docs.check({ main: child, task, link, preview, launched, narrow: true })
    await link(child, '项目文档').click()
    await checkLaunch('openExternal', url)
    await link(child, 'index.html').click()
    await checkLaunch('openPath', html)
    await denied(child, task.id, 'index.html')
    await denied(child, randomUUID(), url)
    await denied(child, task.runs[0].id, '../outside.md')
    await child.close()
    await main.reload()
    await checkText(main, '说明', '桌面预览测试')
    assert.equal(await box.inputValue(), '保留这条草稿')
    assert.equal(await main.locator('.side').count(), 0)
    await main.getByTitle('查看全部改动').click()
    const review = main.getByRole('dialog', { name: '审阅改动' })
    await review.locator('.file').filter({ hasText: 'logo.png' }).click()
    await main.getByText('预览图片', { exact: true }).click()
    await image.waitFor()
    assert.equal(
      await image.evaluate(async (el) => {
        await el.decode()
        return el.naturalWidth
      }),
      40,
    )
    await main.keyboard.press('Escape')
    await preview(main).waitFor({ state: 'detached' })
    assert(await review.isVisible())
    await review.locator('.file').filter({ hasText: '说明 文档.md' }).click()
    await review.getByTitle('打开或预览 说明 文档.md').click()
    await preview(main).waitFor()
    await main.keyboard.press('Escape')
    await preview(main).waitFor({ state: 'detached' })
    assert(await review.isVisible())
    await review.locator('.file').filter({ hasText: 'logo.png' }).click()
    await main.keyboard.press('Escape')
    await review.waitFor({ state: 'detached' })
    assert.equal(await box.inputValue(), '保留这条草稿')
    await main.getByTitle('改动与黑板').click()
    await main.locator('.side .file.active').filter({ hasText: 'logo.png' }).waitFor()
    const changes = (await state()).detail.changes
    assert.equal(changes.length, 4)
    assert(!changes.some((c) => c.kind === '?'))
    await main.getByText('提交到分支', { exact: true }).first().click()
    await dialog.getByText('确认提交', { exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    const committed = await state()
    assert.equal(committed.detail.committed.length, 4)
    assert.equal(git('rev-parse', task.branch), committed.tasks[0].commit)
    assert.equal(git('ls-tree', '--name-only', 'main'), '.gitignore\nREADME.md')
    await webShortcut.click()
    await checkLaunch('openPath', html)
    await main.screenshot({ path: path.join(dir, 'committed.png'), scale: 'css' })
    await box.fill('刚才的入口在哪儿？')
    await box.press('Enter')
    await main.locator('.project-links .output-link.page-link').click()
    await checkLaunch('openPath', html)
    assert.equal(await webShortcut.count(), 1)
    assert.equal(await main.locator('.apply-plan, .compare-follow').count(), 0)
    // The image preview shares the shortcut style and stays on the selected file.
    await main.locator('.side .file.active').filter({ hasText: 'logo.png' }).waitFor()
    await main.getByText('预览图片', { exact: true }).click()
    await image.waitFor()
    await image.evaluate((el) => el.decode())
    assert.equal(await image.evaluate((el) => el.naturalWidth), 40)
    await main.keyboard.press('Escape')
    assert.equal((await state()).tasks[0].commit, committed.tasks[0].commit)
    assert.deepEqual(await launched(), expected)
    assert.deepEqual(errors, [])
    assert.deepEqual(external, [])
    assert.equal(git('status', '--porcelain'), '')
    console.log('Output links, native routing and previews OK', dir)
  } catch (e) {
    await app
      .windows()[0]
      ?.screenshot({ path: path.join(dir, 'failure.png'), scale: 'css' })
      .catch(() => {})
    console.error('Output links evidence', dir)
    throw e
  } finally {
    await app.close()
  }
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
