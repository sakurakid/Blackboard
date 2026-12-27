// Runs the desktop flow against a local fixture CLI and real Node tests, with a separate profile.
const { _electron } = require('playwright-core')
const { writeCli, desktopEnv } = require('./fixture-cli.cjs')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const { execFileSync } = require('node:child_process')
;(async () => {
  const base = path.resolve('.local-data/checks')
  fs.mkdirSync(base, { recursive: true })
  const dir = fs.mkdtempSync(path.join(base, 'desktop-workflow-'))
  const project = path.join(dir, '版本甲', 'project')
  const other = path.join(dir, '版本乙', 'project')
  fs.mkdirSync(project, { recursive: true })
  fs.mkdirSync(other, { recursive: true })
  const git = (...args) =>
    execFileSync('git', ['-C', project, '-c', 'core.hooksPath=/dev/null', ...args], {
      stdio: 'pipe',
      encoding: 'utf8',
    }).trim()
  git('init', '-b', 'main')
  git('config', 'user.email', 'test@example.invalid')
  git('config', 'user.name', 'Desk QA')
  git('config', 'commit.gpgsign', 'false')
  for (const name of ['one', 'two'])
    fs.writeFileSync(path.join(project, name + '.mjs'), 'export default 0\n')
  fs.writeFileSync(
    path.join(project, 'sum.test.mjs'),
    "import a from './one.mjs';import b from './two.mjs';import test from 'node:test';import assert from 'node:assert/strict';test('sum',()=>assert.equal(a+b,3))\n",
  )
  fs.writeFileSync(path.join(project, 'legacy.txt'), 'prior')
  git('add', '.')
  git('commit', '-m', 'fixture')
  const head = git('rev-parse', 'HEAD')
  // Compare the repository's own state. The -c argument of the test Git
  // helper applies only to its process, so query the local config explicitly.
  const hooks = () => {
    const folder = path.join(project, '.git', 'hooks')
    const names = fs.existsSync(folder) ? fs.readdirSync(folder).sort() : []
    return {
      local: git('config', '--local', '--list', '-z')
        .split('\0')
        .filter((x) => /^core\.hookspath\n/i.test(x)),
      files: names.map((name) => [name, fs.readFileSync(path.join(folder, name))]),
    }
  }
  const before = hooks()
  const bin = writeCli(
    dir,
    'codex',
    `#!/usr/bin/env node
if(process.argv.includes("--version")){console.log("fixture");process.exit(0)}
const fs=require("fs"),s=fs.readFileSync(0,"utf8")
if (s.includes('版本甲/project') || s.includes('版本乙/project')) process.exit(5)
const mixed=s.endsWith('更新说明并清理旧文件')
if(mixed){
 fs.writeFileSync('README.md','sum=3\\nverified')
 fs.writeFileSync('one.mjs','export default 1 // verified\\n')
 fs.mkdirSync('docs',{recursive:true})
 fs.writeFileSync('docs/发布清单.md','release')
 fs.unlinkSync('legacy.txt')
}
const again=s.endsWith('接着写说明')
if(again)fs.writeFileSync('README.md','sum=3')
const follow=!again && s.includes("继续核对")&&s.includes("diff --git a/one.mjs")
if(!mixed && !follow && !again){
 if(!process.argv.includes('workspace-write')||!fs.existsSync('sum.test.mjs'))process.exit(2)
 fs.writeFileSync('one.mjs','export default 1\\n')
 fs.writeFileSync('two.mjs','export default 2\\n')
}
console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:mixed?'已更新说明和发布清单':follow?"**逻辑** 通过。**测试** 通过。**结果** 两份文件核对完成":"更新两个值"}}))
console.log(JSON.stringify({type:"turn.completed"}))
`,
  )
  for (const name of ['claude', 'agy'])
    writeCli(
      dir,
      name,
      '#!/usr/bin/env node\nif (!process.argv.includes("--version")) process.exit(1)\nconsole.log("fixture")\n',
    )
  const env = desktopEnv(dir)
  const home = path.join(dir, 'mock-home')
  fs.mkdirSync(home)
  env.HOME = env.USERPROFILE = home
  env.CODEX_HOME = path.join(home, '.codex')
  env.CLAUDE_CONFIG_DIR = path.join(home, '.claude')
  env.GEMINI_CLI_HOME = home
  const dpi = process.argv.find((flag) => /^--(100|125|150|175|200)$/.test(flag))
  const app = await _electron.launch({
    args: [
      ...(env.DESK_APP ? [] : ['.']),
      ...(dpi ? ['--force-device-scale-factor=' + Number(dpi.slice(2)) / 100] : []),
    ],
    executablePath: env.DESK_APP,
    env,
    timeout: 25000,
  })
  try {
    const p = await app.firstWindow()
    p.setDefaultTimeout(16000)
    const errors = []
    p.on('pageerror', (err) => errors.push(err.message))
    const click = (label, scope = p) => scope.getByText(label, { exact: true }).first().click()
    const dialog = p.locator('dialog:not(.lightbox)')
    const wait = () => dialog.waitFor({ state: 'detached' })
    const shot = async (name) => {
      const dir = path.resolve('.local-data/screens')
      fs.mkdirSync(dir, { recursive: true })
      await p.screenshot({
        path: path.join(dir, name + '.png'),
        scale: 'css',
        animations: 'disabled',
      })
    }
    const state = () => p.evaluate(() => window.desk.invoke({ action: 'get' }))
    const pick = (files) =>
      app.evaluate(({ dialog }, files) => {
        const open = dialog.showOpenDialog
        dialog.showOpenDialog = async () => {
          dialog.showOpenDialog = open
          return { canceled: false, filePaths: files }
        }
      }, files)
    await pick([project])
    await p.locator('.open-project').click()
    await dialog.locator('input').first().fill('测试两份文件')
    assert.equal(await dialog.locator('.seg').count(), 0)
    await click('创建任务', dialog)
    await wait()
    await pick([other])
    await p.locator('.open-project').click()
    await dialog.locator('input').first().waitFor()
    await p.keyboard.press('Escape')
    await wait()
    await p.locator('.project-greeting h1').getByText('版本甲/project').waitFor()
    const db = await state()
    assert.equal(db.tools.codex.path, bin)
    const t = db.tasks[0]
    assert.equal(t.provider, 'codex')
    const box = p.locator('.compose textarea')
    await box.fill('你们三个人能都给我发一句话吗')
    await click('自动协作')
    await click('仅当前模型')
    await p.locator('.agency').getByText('自动协作').waitFor()
    assert.equal(await box.inputValue(), '你们三个人能都给我发一句话吗')
    await box.press('Shift+Enter')
    assert((await box.inputValue()).includes('\n'))
    await box.fill('')
    await box.evaluate((el) => {
      const canvas = document.createElement('canvas')
      canvas.width = 10
      canvas.height = 10
      const data = new DataTransfer()
      const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), (c) => c.charCodeAt(0))
      data.items.add(new File([bytes], 'test.png', { type: 'image/png' }))
      el.dispatchEvent(
        new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }),
      )
    })
    await p.locator('.attachments img').first().waitFor()
    await p.locator('.project-greeting').waitFor()
    assert.equal(await p.locator('.starters').count(), 0)
    await p.reload()
    await p.locator('.attachments button.thumbnail').click()
    await p.locator('.lightbox[open]').waitFor()
    await p.keyboard.press('Escape')
    await p.getByTitle('移除图片').click()
    await p.locator('.attachments').waitFor({ state: 'detached' })
    assert.equal((await state()).tasks[0].runs.length, 0)
    const run = async (expected) => {
      await p.locator('.test-link').click()
      await dialog.locator('.primary').click()
      await wait()
      await p.locator('.test-link, .triage-badge').filter({ hasText: expected }).waitFor()
    }
    await run('失败')
    assert.equal(await p.locator('.project-greeting').count(), 0)
    await p.locator('main header').getByText('版本甲/project').waitFor()
    await pick(['one.mjs', 'two.mjs'].map((f) => path.join(t.dir, f)))
    await p.getByTitle('添加附件').click()
    await p.getByTitle('引用文本文件').click()
    await p.locator('.chip').nth(1).waitFor()
    await p.locator('.compose textarea').fill('修改两个值')
    await p.getByTitle('发送', { exact: true }).click()
    assert.equal(await dialog.count(), 0)
    await p.locator('.test-link').filter({ hasText: '通过' }).first().waitFor()
    const after = await state()
    assert(!after.tasks[0].proposal)
    assert.equal(after.tasks[0].runs.at(-1).answer, '更新两个值')
    assert.equal(after.detail.changes.length, 2)
    assert.equal(fs.readFileSync(path.join(t.dir, 'two.mjs'), 'utf8'), 'export default 2\n')
    await p.getByTitle('查看下轮上下文').click()
    await p.locator('.context-raw summary').click()
    await click('差异', p.locator('.jump-links'))
    assert((await p.locator('.float .document').textContent()).includes('diff --git a/two.mjs'))
    assert((await p.locator('.float .document').evaluate((el) => el.scrollTop)) > 0)
    await p.keyboard.press('Escape')
    assert.equal((await state()).tasks[0].seen.length, 0)
    assert.equal(await p.locator('.side').count(), 0)
    await p.getByTitle('改动与黑板').click()
    await p.getByRole('button', { name: '已看', pressed: false }).waitFor()
    await click('提交到分支')
    await dialog.locator('.project-check').filter({ hasText: '版本甲/project' }).waitFor()
    await click('确认提交', dialog)
    await wait()
    assert.equal(git('rev-parse', 'main'), head)
    const delivered = await state()
    assert.equal(delivered.detail.committed.length, 2)
    await require('./delivery-summary-win.cjs').summary({
      p,
      shot,
      name: 'delivery-summary',
      expected:
        '本地提交 ' +
        delivered.tasks[0].commit.slice(0, 8) +
        ' · 2 个文件\n提交前 · node --test 通过 1/1',
      checkFailure: true,
    })
    assert.equal(await p.locator('.mark-file, .file [aria-label="已看"]').count(), 0)
    assert.equal(
      await p
        .locator('.tools')
        .getByText(/^(讨论|修改|审阅)$/)
        .count(),
      0,
    )
    await p.getByTitle('任务详情').click()
    await p.locator('.merge-trigger').click()
    await p
      .locator('.merge-prompt .project-check')
      .filter({ hasText: '版本甲/project' })
      .waitFor()
    assert.doesNotMatch(await p.locator('.merge-prompt').innerText(), /复制原项目依赖/)
    await p.keyboard.press('Escape')
    assert.deepEqual(fs.readdirSync(other), [])
    const follow = async () => {
      // Both follow-ups return the same text. Wait for the new turn before
      // checking completion so the previous reply cannot satisfy this wait.
      const next = p.locator('article.turn').nth(await p.locator('article.turn').count())
      await p.locator('.compose textarea').fill('继续核对')
      await p.getByTitle('发送', { exact: true }).click()
      assert.equal(await dialog.count(), 0)
      await wait()
      await next.getByText('两份文件核对完成').waitFor()
      await p.getByTitle('发送', { exact: true }).waitFor()
      const labels = next.locator('.prose strong')
      await labels.nth(2).waitFor()
      assert.deepEqual(await labels.allTextContents(), ['逻辑', '测试', '结果'])
      assert.equal((await state()).detail.committed.length, 2)
    }
    await follow()
    await p.getByTitle('任务详情').click()
    await click('保留分支并清理')
    await p.locator('dialog').getByRole('button', { name: '清理工作树' }).click()
    await wait()
    assert(!fs.existsSync(t.dir))
    await follow()
    assert(fs.existsSync(t.dir))
    assert.equal((await state()).detail.changes.length, 0)
    const receipt = (await state()).tasks[0].commit
    await box.fill('接着写说明')
    await box.press('Enter')
    await p.getByText('提交到分支', { exact: true }).waitFor()
    const second = await state()
    assert.equal(second.tasks[0].head, receipt)
    assert.equal(second.tasks[0].commit, undefined)
    assert.equal(second.tasks[0].test.state, '通过')
    assert.deepEqual(
      second.detail.changes.map((x) => x.path),
      ['README.md'],
    )
    assert.equal(git('rev-parse', 'main'), head)
    // This turn updates a file created one turn earlier. Its cumulative Git status
    // is A, but undo must restore that earlier text, not remove the file.
    await box.fill('更新说明并清理旧文件')
    await box.press('Enter')
    await p.getByText('已更新说明和发布清单', { exact: true }).waitFor()
    const passed = p.locator('.test-link').filter({ hasText: '通过' }).first()
    await passed.waitFor()
    assert.doesNotMatch(await passed.ariaSnapshot(), /跳过|待办/)
    assert.equal(await passed.locator('.test-total').getAttribute('title'), '1/1')
    const draft = '再检查一遍打包脚本'
    await box.fill(draft)
    const side = p.locator('.side')
    if (!(await side.isVisible())) await p.getByTitle('改动与黑板').click()
    const undoAll = side.locator('.undo-turn')
    await undoAll.click()
    const undo = p.getByRole('dialog', { name: '撤回改动' })
    await undo.getByText('撤回最近一次写入？').waitFor()
    assert.match(await undo.locator('.project-check').innerText(), /版本甲\/project/)
    assert.match(await undo.innerText(), /将移除 1 个新文件/)
    assert.match(await undo.innerText(), /撤回后需重测/)
    assert.deepEqual(
      await undo
        .locator('li')
        .evaluateAll((rows) =>
          rows.map((el) => [
            el.querySelector('span').innerText,
            el.querySelector('code').textContent,
          ]),
        ),
      [
        ['移除新文件', 'docs/发布清单.md'],
        ['改回原内容', 'README.md'],
        ['恢复文件', 'legacy.txt'],
        ['改回原内容', 'one.mjs'],
      ],
    )
    assert(
      await undo.evaluate(
        (el) =>
          el.getBoundingClientRect().right <
          document.querySelector('.side').getBoundingClientRect().left,
      ),
    )
    await shot('undo-mixed')
    await undo.getByRole('button', { name: '取消' }).click()
    assert.equal(fs.readFileSync(path.join(t.dir, 'README.md'), 'utf8'), 'sum=3\nverified')
    assert.equal(await box.inputValue(), draft)
    await undoAll.click()
    await undo.getByRole('button', { name: '撤回 4 项改动' }).click()
    const recheck = p.locator('.test-link').filter({ hasText: '需重测' }).first()
    await recheck.waitFor()
    assert.doesNotMatch(await recheck.ariaSnapshot(), /跳过|待办/)
    assert.equal(await recheck.locator('.test-total').count(), 0)
    assert.equal(await passed.count(), 0)
    assert.equal(await undoAll.count(), 0)
    assert.equal(await box.inputValue(), draft)
    assert.equal(fs.readFileSync(path.join(t.dir, 'README.md'), 'utf8'), 'sum=3')
    assert.equal(fs.readFileSync(path.join(t.dir, 'legacy.txt'), 'utf8'), 'prior')
    assert.equal(fs.readFileSync(path.join(t.dir, 'one.mjs'), 'utf8'), 'export default 1\n')
    assert(!fs.existsSync(path.join(t.dir, 'docs', '发布清单.md')))
    const restored = await state()
    assert.equal(restored.tasks[0].test, undefined)
    assert.deepEqual(
      restored.detail.changes.map((c) => c.path),
      ['README.md'],
    )
    assert.equal(git('rev-parse', 'main'), head)
    await shot('undo-retest')
    await recheck.click()
    await dialog.getByRole('button', { name: '开始测试' }).click()
    await wait()
    await passed.waitFor()
    assert.equal((await state()).tasks[0].test.state, '通过')
    assert.equal(await box.inputValue(), draft)
    console.log(
      'Checked undo effects, kept prior edits and draft, cleared old result, tested again',
    )
    assert.deepEqual(hooks(), before)
    for (const folder of [home, project, t.dir])
      for (const sub of ['.claude', '.codex', '.gemini', '.agents', '.husky'])
        assert(
          !fs.existsSync(path.join(folder, sub)),
          'Unexpected integration in ' + folder + ': ' + sub,
        )
    await require('./delivery-layout.cjs')({ app, p, dir: t.dir, box, shot, draft, run })
    await require('./delivery-summary-win.cjs').merged({ p, project, git, pid: t.pid, shot })
    assert.deepEqual(errors, [])
    assert.deepEqual(hooks(), before)
    console.log('Project hooks and provider configuration unchanged with fixture CLIs')
    console.log('Multi-file desktop workflow OK')
  } finally {
    await app.close()
  }
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
