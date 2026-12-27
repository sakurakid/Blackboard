// Use an actual Git worktree and the compiled Windows renderer. No hosted models.
require('./test-setup.cjs')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const { execFileSync } = require('node:child_process')
const { _electron } = require('playwright-core')
const { desktopEnv, writeCli, windowsLaunch } = require('./fixture-cli.cjs')
const { measureInput } = require('./input-samples.cjs')
const { setTimeout: wait } = require('node:timers/promises')

const files = process.argv.includes('--files') ? require('./review-files.cjs') : undefined
const smoke = process.argv.includes('--smoke')
const scale = process.argv.find((x) => /^--(100|125|150|175|200)$/.test(x))
const factor = scale && Number(scale.slice(2)) / 100
const rows = smoke ? 24 : 768
const primary = '主逻辑.ts'
const other = '辅助.ts'
const text = '请先核对这一段的错误处理，取消和重试时都要保留已有记录。'.repeat(2)
const base = path.resolve('.local-data/checks')
const source = (n) =>
  Array.from(
    { length: rows },
    (_, i) => 'export const value' + i + ' = readCache(' + i + ', ' + n + ')\n',
  ).join('')
const fixture = [
  '#!/usr/bin/env node',
  'if(process.argv.includes("--version")){console.log("fixture");process.exit()}',
  'const fs=require("node:fs"), raw=fs.readFileSync(0,"utf8")',
  'if (raw.includes("只读核对状态") && !raw.includes("不要夹带这句批注") && process.argv.includes("read-only")) {',
  ' console.log(JSON.stringify({type:"response.output_text.delta",delta:"复核进行中"}))',
  ' setTimeout(()=>process.exit(2),20000)',
  '} else { fs.writeFileSync(__dirname+"/unexpected-send","unexpected"); process.exit(1) }',
].join('\n')
function init(dir) {
  const repo = path.join(dir, '评审 sample')
  fs.mkdirSync(repo)
  const git = (...args) =>
    execFileSync('git', ['-C', repo, '-c', 'core.hooksPath=/dev/null', ...args], {
      stdio: 'pipe',
    })
  git('init', '-b', 'main')
  fs.writeFileSync(path.join(repo, primary), source(0))
  fs.writeFileSync(path.join(repo, other), 'export const title = 1\n')
  git('add', '.')
  git(
    '-c',
    'user.name=Review QA',
    '-c',
    'user.email=review@example.invalid',
    'commit',
    '--no-gpg-sign',
    '-m',
    'before',
  )
  return repo
}

async function run() {
  if (process.platform !== 'win32') throw Error('需要 Windows 环境')
  fs.mkdirSync(base, { recursive: true })
  const dir = fs.mkdtempSync(path.join(base, 'review-'))
  let app
  try {
    const repo = init(dir)
    for (const name of ['codex', 'claude', 'agy']) writeCli(dir, name, fixture)
    let build = path.resolve('dist/windows')
    if (process.argv.includes('--prior')) {
      const prior = path.resolve('.local-data/win-prior')
      assert(
        require('../scripts/cleanup.cjs').managed(prior, false),
        '没有可验证的上一版打包目录',
      )
      build = path.join(dir, 'dist', 'windows')
      require('../scripts/copy-tree.cjs').copyTree(prior, build)
    }
    const launch = windowsLaunch(
      path.join(build, 'Blackboard.exe'),
      factor ? ['--force-device-scale-factor=' + factor] : [],
    )
    const manifest = launch.executablePath
      ? path.join(build, 'resources/app/package.json')
      : path.resolve('package.json')
    console.log('Review benchmark', require(manifest).version)
    app = await _electron.launch({
      ...launch,
      env: desktopEnv(dir),
      timeout: 25000,
    })
    const p = await app.firstWindow()
    if (factor) assert.equal(await p.evaluate(() => devicePixelRatio), factor)
    const errors = []
    p.on('pageerror', (e) => errors.push(e.message))
    p.setDefaultTimeout(14000)
    await p.locator('.open-project').waitFor()
    const data = await app.evaluate(({ app, dialog }, repo) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [repo] })
      return app.getPath('userData')
    }, repo)
    await p.locator('.open-project').click()
    const dialog = p.locator('dialog[open]')
    await dialog.locator('input').first().fill('评审改动')
    await dialog.getByText('创建任务', { exact: true }).click()
    await dialog.waitFor({ state: 'detached' })
    const state = () => p.evaluate(() => window.desk.invoke({ action: 'get' }))
    const t = (await state()).tasks[0]
    assert.equal(path.basename(path.dirname(data)).startsWith('smoke-'), true)
    assert.equal(t.dir, path.join(path.dirname(data), 'worktrees', t.pid, t.id))
    const edit = (n) => fs.writeFileSync(path.join(t.dir, primary), source(n))
    edit(1)
    const long = smoke ? ' // ' + '很长的一行'.repeat(40) : ''
    fs.writeFileSync(path.join(t.dir, other), 'export const title = 2' + long + '\n')
    if (files) {
      // Two successive updates arrive before the user has ever opened the panel.
      // A path on the first list must not displace the top of the second list.
      const update = async (n) => {
        await app.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0].webContents.send('refresh'),
        )
        await p.getByTitle('查看全部改动').filter({ hasText: n + ' 个文件' }).waitFor()
      }
      await update(2)
      files.fillChanges(t.dir)
      // At high DPI also exercise reopening before external edits have
      // reached the renderer. The first refresh must still choose row one.
      if (factor !== 1.5) await update(80)
    }
    assert.equal(await p.locator('.side').count(), 0)
    await p.getByTitle('改动与黑板').click()
    await p.locator('.side .filetitle').waitFor()
    await p.getByTitle('刷新改动').click()
    if (files) {
      await files.checkFiles(app, p, t)
      assert.deepEqual(errors, [])
      return
    }
    const file = (name) => p.locator('.file').filter({ hasText: name })
    await file(primary).click()
    assert.equal(await p.getByTitle('查找改动文件').count(), 0)
    const diff = p.locator('.side .diff')
    const added = diff.locator('.added .line-number')
    const deleted = diff.locator('.removed .line-number')
    await added.last().waitFor()
    assert.equal(await added.count(), rows)
    assert.equal(await deleted.count(), rows)
    if (!smoke) assert.equal(await diff.locator('mark').count(), 0)
    const box = p.locator('.compose textarea')
    const note = diff.getByLabel('行批注')
    const session = await p.context().newCDPSession(p)
    const ime = async () => {
      for (let i = 0; i < 8; i++) {
        for (const s of ['j', 'jian', 'jiancha', '检查'])
          await session.send('Input.imeSetComposition', {
            text: s,
            selectionStart: s.length,
            selectionEnd: s.length,
          })
        await session.send('Input.insertText', { text: '检查' })
      }
    }
    await wait(500)
    const sample = async (name, field) => {
      const start = await field.evaluate((el) => el.getBoundingClientRect().top)
      for (let round = 1; round <= (smoke ? 1 : 3); round++)
        console.log(
          JSON.stringify({ name, rows, round, ...(await measureInput(app, p, field, text)) }),
        )
      console.log(
        JSON.stringify({
          name: name + '-ime',
          rows,
          ...(await measureInput(app, p, field, '检查'.repeat(8), ime)),
        }),
      )
      if (name === 'note')
        assert(
          Math.abs((await field.evaluate((el) => el.getBoundingClientRect().top)) - start) < 3,
          '写批注时位置跳动',
        )
    }
    await sample('compose', box)
    await added.nth(7).click()
    await note.waitFor()
    await sample('note', note)
    await box.fill('已有草稿\n保留最新一句')
    await note.press('Control+Enter')
    await note.waitFor({ state: 'detached' })
    const expected = '已有草稿\n保留最新一句\n请修改 ' + primary + ':8，' + '检查'.repeat(8)
    assert.equal(await box.inputValue(), expected)
    assert.equal((await state()).tasks[0].runs.length, 0)
    assert(!fs.existsSync(path.join(dir, 'unexpected-send')))
    assert.deepEqual(errors, [])
    console.log('Compose, IME, review lines and latest draft OK')
    if (!smoke) return
    const screens = path.resolve('.local-data/screens')
    fs.mkdirSync(screens, { recursive: true })
    const shot = async (name) => {
      await p.mouse.move(1, 1)
      await p.screenshot({ path: path.join(screens, name + '.png'), scale: 'css' })
    }
    const dot = p.locator('.file-note-dot')
    const discard = () => diff.getByTitle('取消批注').click()
    await added.first().click()
    await note.fill('    ')
    assert.equal(await dot.count(), 0)
    await note.fill('待补充')
    await added.nth(1).click()
    assert.equal(await note.inputValue(), '')
    await note.fill('第二处意见')
    const jump = diff.getByTitle('下一条批注')
    const batch = p.locator('.add-notes')
    await jump.waitFor()
    assert.equal(await diff.locator('.noted-line').count(), 2)
    assert.equal(await dot.count(), 1)
    assert.equal(await jump.innerText(), '2/2')
    assert.equal(await batch.innerText(), '2 条批注加入草稿')
    await jump.click()
    assert.equal(await note.inputValue(), '待补充')
    assert.equal(await jump.innerText(), '1/2')
    await jump.click()
    assert.equal(await note.inputValue(), '第二处意见')
    await shot('same-file-notes')
    await note.press('Control+Enter')
    await note.waitFor({ state: 'detached' })
    assert.equal(await batch.count(), 0)
    assert.equal(await diff.locator('.noted-line').count(), 1)
    assert.equal(await box.inputValue(), expected + '\n请修改 ' + primary + ':2，第二处意见')
    await box.fill(expected)
    await added.first().click()
    assert.equal(await note.inputValue(), '待补充')
    await note.press('Escape')
    await note.waitFor({ state: 'detached' })
    assert.equal(await box.inputValue(), expected)
    await p.locator('.resume-note').click()
    assert.equal(await note.inputValue(), '待补充')
    await discard()
    await dot.waitFor({ state: 'detached' })
    await added.nth(18).click()
    await note.fill('较后的一处')
    await added.nth(2).click()
    await note.fill('新增第三行')
    await deleted.nth(2).click()
    await note.fill('原第三行')
    await file(other).click()
    await file(primary).click()
    assert.equal(await note.inputValue(), '原第三行')
    assert(!(await note.evaluate((el) => el === document.activeElement)))
    assert.equal(await jump.innerText(), '1/3')
    await batch.click()
    await batch.waitFor({ state: 'detached' })
    assert.equal(
      await box.inputValue(),
      [
        expected,
        '请修改 ' + primary + ':3（旧版已删除行），原第三行',
        '请修改 ' + primary + ':3，新增第三行',
        '请修改 ' + primary + ':19，较后的一处',
      ].join('\n'),
    )
    assert.equal(await diff.locator('.noted-line').count(), 0)
    assert.equal((await state()).tasks[0].runs.length, 0)
    await box.fill(expected)
    await require('./review-ranges.cjs').ranges({
      p,
      diff,
      added,
      deleted,
      note,
      box,
      file,
      primary,
      other,
      expected,
      shot,
    })
    await deleted.nth(4).click()
    await note.fill('兼容旧版')
    await p.locator('.side header button').filter({ hasText: '黑板' }).click()
    await note.waitFor({ state: 'detached' })
    await p.locator('.side header button').filter({ hasText: '改动' }).click()
    assert.equal(await note.inputValue(), '兼容旧版')
    assert.equal(await note.evaluate((el) => document.activeElement === el), false)
    await diff.locator('.removed.selected-line').waitFor()
    await diff.getByRole('button', { name: '加入草稿', exact: true }).click()
    await note.waitFor({ state: 'detached' })
    const older = expected + '\n请修改 ' + primary + ':5（旧版已删除行），兼容旧版'
    assert.equal(await box.inputValue(), older)
    await p.getByTitle('宽屏查看').click()
    const wide = dialog.getByLabel('行批注')
    const firstChange = dialog.locator('.removed').first()
    await firstChange.waitFor()
    assert.equal(await firstChange.locator('code').textContent(), source(0).split('\n')[0])
    assert.equal(await firstChange.locator('mark').innerText(), '0')
    assert.equal(await dialog.locator('.added mark').first().innerText(), '1')
    assert.equal(await dialog.locator('.diff mark').count(), rows * 2)
    assert.match(await firstChange.locator('.line-number').textContent(), /^ 1 {4}$/)
    assert.match(await dialog.locator('.added .line-number').first().textContent(), /^ {5}1$/)
    await shot('review-changes')
    await dialog.getByTitle('下一个文件').click()
    await dialog.locator('.patch-bar .file-label').getByText(other).waitFor()
    const patch = dialog.locator('.diff')
    const gutter = patch.locator('.added .line-number')
    const start = await gutter.boundingBox()
    await patch.evaluate((el) => {
      el.scrollLeft = el.scrollWidth
    })
    assert(await patch.evaluate((el) => el.scrollLeft > 200))
    assert.deepEqual(await gutter.boundingBox(), start, '水平滚动时行号必须保持可见')
    const side = await patch.evaluate((el) => el.clientWidth)
    await gutter.click()
    await wide.waitFor()
    const editor = await dialog.locator('.line-editor').boundingBox()
    assert(
      Math.abs(editor.x - start.x) < 2 && Math.abs(editor.width - side) < 2,
      '批注编辑器保持在可见区域',
    )
    await dialog.getByTitle('取消批注').click()
    await dialog.getByTitle('上一个文件').click()
    await dialog.locator('.patch-bar .file-label').getByText(primary).waitFor()
    assert.equal(await patch.evaluate((el) => el.scrollLeft), 0)
    await dialog.locator('.added .line-number').nth(2).click()
    await wide.fill('先取消')
    await wide.press('Escape')
    await wide.waitFor({ state: 'detached' })
    assert(await dialog.isVisible(), '收起批注不能关闭整个预览')
    await dialog.locator('.resume-note').click()
    assert.equal(await wide.inputValue(), '先取消')
    await dialog.getByTitle('取消批注').click()
    await dialog.locator('.added .line-number').nth(3).click()
    await wide.fill('从宽屏追加')
    await shot('review-selection')
    await wide.press('Control+Enter')
    await dialog.getByText('已加入草稿', { exact: true }).waitFor()
    await wide.waitFor({ state: 'detached' })
    await p.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    const done = older + '\n请修改 ' + primary + ':4，从宽屏追加'
    assert.equal(await box.inputValue(), done)
    await added.first().click()
    await note.fill('不属于另一个文件')
    // Dispatch the next edit in the same turn as the Ctrl+Enter command,
    // before the disk read can complete. Do not rely on machine timings.
    const race = async (target) =>
      note.evaluate((el, target) => {
        el.dispatchEvent(
          new KeyboardEvent('keydown', {
            bubbles: true,
            cancelable: true,
            key: 'Enter',
            ctrlKey: true,
          }),
        )
        if (target === 'file') {
          document.querySelector('.file:not(.active)').click()
          return
        }
        const input = target === 'draft' ? document.querySelector('.compose textarea') : el
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(
          input,
          '核对时继续修改',
        )
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }, target)
    await race('draft')
    await diff.getByText(/草稿或任务已变化/).waitFor()
    assert.equal(await box.inputValue(), '核对时继续修改')
    assert.equal(await note.inputValue(), '不属于另一个文件')
    await box.fill(done)
    await race('note')
    await diff.getByRole('button', { name: '加入草稿', exact: true }).waitFor()
    assert.equal(await note.inputValue(), '核对时继续修改')
    assert.equal(await box.inputValue(), done)
    await note.fill('不属于另一个文件')
    await race('file')
    await note.waitFor({ state: 'detached' })
    assert.equal((await state()).tasks[0].draft, done)
    assert.equal(await box.inputValue(), done)
    await file(primary).locator('.file-note-dot').waitFor()
    await added.first().click()
    await note.fill('辅助文件的意见')
    assert.equal(await dot.count(), 2)
    await file(primary).click()
    assert.equal(await note.inputValue(), '不属于另一个文件')
    await p.getByTitle('宽屏查看').click()
    assert.equal(await wide.inputValue(), '不属于另一个文件')
    assert.equal(await p.getByLabel('行批注').count(), 1)
    await wide.fill('宽屏补充了文字')
    await dialog.getByTitle('收起批注 · Esc').click()
    await p.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    assert.equal(await note.inputValue(), '宽屏补充了文字')
    await file(other).click()
    assert.equal(await note.inputValue(), '辅助文件的意见')
    await discard()
    await file(primary).click()
    await note.fill('旧快照')
    await added.nth(20).click()
    await note.fill('第二条旧快照')
    edit(2)
    await note.press('Control+Enter')
    await note.waitFor({ state: 'detached' })
    await diff.locator('.added').first().filter({ hasText: 'readCache(0, 2)' }).waitFor()
    const stale = p.locator('.older-notes')
    await stale.locator('summary').click()
    const oldTexts = stale.getByLabel('旧批注内容')
    assert.deepEqual(await oldTexts.evaluateAll((items) => items.map((item) => item.value)), [
      '旧快照',
      '第二条旧快照',
    ])
    await stale.getByTitle('放弃旧批注').last().click()
    assert.equal(await oldTexts.inputValue(), '旧快照')
    assert(await stale.getByLabel('旧批注内容').evaluate((el) => el.readOnly))
    // The previous version stays read-only while the same path can take new notes.
    await added.first().click()
    await note.fill('新版仅核对这一处')
    assert.equal(await batch.count(), 0)
    assert.equal(await stale.getByLabel('旧批注内容').inputValue(), '旧快照')
    await note.press('Control+Enter')
    await note.waitFor({ state: 'detached' })
    assert.equal(await box.inputValue(), done + '\n请修改 ' + primary + ':1，新版仅核对这一处')
    await box.fill(done)
    assert.equal(await stale.getByRole('button', { name: '加入草稿', exact: true }).count(), 0)
    assert.equal(await box.inputValue(), done)
    await shot('old-comment')
    await p.evaluate(() => {
      Object.defineProperty(navigator.clipboard, 'writeText', {
        configurable: true,
        value: async (text) => {
          window.copiedNote = text
        },
      })
    })
    await stale.getByText('复制', { exact: true }).click()
    await stale.getByText('已复制').waitFor()
    assert.equal(await p.evaluate(() => window.copiedNote), '旧快照')
    await stale.getByTitle('放弃旧批注').click()
    await stale.waitFor({ state: 'detached' })
    await added.first().click()
    await note.fill('旧任务的批注')
    await file(other).click()
    await added.first().click()
    await note.fill('最近编辑的第二份文件')
    await p.getByTitle('在当前项目新建对话').click()
    await p.locator('.tab').getByText('新对话').waitFor()
    assert.equal(await box.inputValue(), '')
    assert.equal(await dot.count(), 0)
    assert.equal(await note.count(), 0)
    await p.locator('#task-' + t.id).click()
    await p.locator('#task-' + t.id + '.active').waitFor()
    if (await p.evaluate(() => innerWidth < 1100)) await p.getByTitle('改动与黑板').click()
    await added.first().waitFor()
    await file(other).locator('.file-note-dot').waitFor()
    assert.equal(await note.inputValue(), '最近编辑的第二份文件')
    await require('./review-collect.cjs').collect({
      p,
      task: t,
      primary,
      other,
      original: done,
      shot,
      state,
    })
    await box.fill('a'.repeat(39999))
    await added.nth(2).click()
    await note.fill('太长时保留全部内容')
    await box.focus()
    await p.keyboard.press('Control+k')
    await p.keyboard.press('Control+Tab')
    await p.keyboard.press('F8')
    assert.equal(await p.locator('.next-task').count(), 0)
    await p.locator('.compose textarea:focus').waitFor()
    assert.equal(await note.inputValue(), '太长时保留全部内容')
    assert.equal(await p.locator('.task-switcher, .recent-tasks').count(), 0)
    await note.press('Control+Enter')
    await diff.getByText(/草稿过长/).waitFor()
    assert.equal(await note.inputValue(), '太长时保留全部内容')
    await box.fill('缩短后的草稿')
    await note.press('Control+Enter')
    await note.waitFor({ state: 'detached' })
    assert.equal(
      await box.inputValue(),
      '缩短后的草稿\n请修改 ' + primary + ':3，太长时保留全部内容',
    )
    assert.equal((await state()).tasks.find((x) => x.id === t.id).runs.length, 0)
    await added.nth(1).click()
    await note.fill('不要夹带这句批注')
    await box.fill('只读核对状态')
    await box.press('Enter')
    await p.locator('.streaming').getByText('复核进行中').waitFor()
    assert(await diff.isVisible())
    assert.equal(await diff.locator('.line-number').count(), 0)
    assert.equal(await p.locator('.mark-file').count(), 0)
    await p.locator('.send.stopping').click()
    await added.first().waitFor()
    assert.equal(await note.inputValue(), '不要夹带这句批注')
    assert.equal(await box.inputValue(), '只读核对状态')
    await discard()
    assert(!fs.existsSync(path.join(dir, 'unexpected-send')))
    assert.deepEqual(errors, [])
    console.log(
      'Review scope, cancel, deleted lines, wide view, length limit and busy state OK',
    )
  } finally {
    await app?.close()
    if (path.dirname(dir) === base && path.basename(dir).startsWith('review-'))
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
