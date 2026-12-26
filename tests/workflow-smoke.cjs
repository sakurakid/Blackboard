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
  git('add', '.')
  git('commit', '-m', 'fixture')
  const head = git('rev-parse', 'HEAD')
  const bin = writeCli(
    dir,
    'codex',
    `#!/usr/bin/env node
if(process.argv.includes("--version")){console.log("fixture");process.exit(0)}
const fs=require("fs"),s=fs.readFileSync(0,"utf8")
if (s.includes('版本甲/project') || s.includes('版本乙/project')) process.exit(5)
const again=s.endsWith('接着写说明')
if(again)fs.writeFileSync('README.md','sum=3')
const follow=!again && s.includes("继续核对")&&s.includes("diff --git a/one.mjs")
if(!follow && !again){
 if(!process.argv.includes('workspace-write')||!fs.existsSync('sum.test.mjs'))process.exit(2)
 fs.writeFileSync('one.mjs','export default 1\\n')
 fs.writeFileSync('two.mjs','export default 2\\n')
}
console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:follow?"**逻辑** 通过。**测试** 通过。**结果** 两份文件核对完成":"更新两个值"}}))
console.log(JSON.stringify({type:"turn.completed"}))
`,
  )
  const env = desktopEnv(dir)
  const app = await _electron.launch({
    args: env.DESK_APP ? [] : ['.'],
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
      await p.locator('.test-link').filter({ hasText: expected }).waitFor()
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
    await p.getByTitle('查看全部改动').click()
    await p.getByRole('button', { name: '已看', pressed: false }).waitFor()
    await click('提交到分支')
    await dialog.locator('.project-check').filter({ hasText: '版本甲/project' }).waitFor()
    await click('确认提交', dialog)
    await wait()
    assert.equal(git('rev-parse', 'main'), head)
    assert.equal((await state()).detail.committed.length, 2)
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
      assert.equal(await next.locator('.prose strong').count(), 3)
      assert.equal((await state()).detail.committed.length, 2)
    }
    await follow()
    await p.getByTitle('任务详情').click()
    await click('保留分支并清理')
    await click('确认结束')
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
    assert.deepEqual(errors, [])
    console.log('Multi-file desktop workflow OK')
  } finally {
    await app.close()
  }
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
