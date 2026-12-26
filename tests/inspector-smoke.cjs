// Exercise an inspector held open during a retry. All model replies are local fixtures.
const { _electron } = require('playwright-core')
const { writeCli, desktopEnv } = require('./fixture-cli.cjs')
const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict')
;(async () => {
  const root = path.resolve('.local-data/checks')
  fs.mkdirSync(root, { recursive: true })
  const dir = fs.mkdtempSync(path.join(root, 'inspector-'))
  const plan = JSON.stringify({
    dispatch: [{ provider: 'claude', id: 'one', instruction: '请列出两项', after: [] }],
  })
  const bin = String.raw`#!/usr/bin/env node
if(process.argv.includes('--version')){console.log('fixture');process.exit()}
const fs=require('node:fs'), name=require('node:path').basename(process.argv[1])
fs.readFileSync(0)
if(name==='codex'){console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:${JSON.stringify(plan)}}}))
console.log(JSON.stringify({type:'turn.completed'}))}
else {
 const file=__dirname+'/seen'
 if(!fs.existsSync(file)) {fs.writeFileSync(file,'1');process.exit(1)}
 console.log(JSON.stringify({type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta',text:'重试中的预览'}}}))
 const deadline=Date.now()+15000
 function finish() {
 if(!fs.existsSync(__dirname+'/done')) {
  if(Date.now()>deadline)process.exit(1)
  return setTimeout(finish,30)
 }
 console.log(JSON.stringify({type:'result',result:'重试成功。\n\n'+'\x60\x60\x60js\nconst x=42\n\x60\x60\x60'}))
 }
 finish()
}
`
  const claude = writeCli(dir, 'claude', bin)
  const codex = writeCli(dir, 'codex', bin)
  const env = desktopEnv(dir)
  const app = await _electron.launch({
    executablePath: env.DESK_APP,
    args: env.DESK_APP ? [] : ['.'],
    env,
    timeout: 25000,
  })
  try {
    const p = await app.firstWindow()
    p.setDefaultTimeout(15000)
    const db = () => p.evaluate(() => window.desk.invoke({ action: 'get' }))
    await p.locator('.open-project').waitFor()
    await p.evaluate(() => window.desk.invoke({ action: 'sample' }))
    await p.reload()
    await p.getByTitle('在当前项目新建对话').click()
    await p.locator('.tab').getByText('新对话').waitFor()
    const box = p.locator('.compose textarea')
    assert.equal((await db()).tools.claude.path, claude)
    assert.equal((await db()).tools.codex.path, codex)
    // Deliberately coalesce all refreshes while the fixture hands off and
    // fails. The first dispatched snapshot rendered must be the final one.
    await app.evaluate(({ BrowserWindow }) => {
      const web = BrowserWindow.getAllWindows()[0].webContents
      const send = web.send
      web.send = function (channel, ...args) {
        if (channel === 'refresh') return
        return send.call(this, channel, ...args)
      }
      web.resumeRefresh = () => {
        web.send = send
        delete web.resumeRefresh
        web.send('refresh')
      }
    })
    const active = p.locator('.side header button.active')
    assert.equal(await p.locator('.side').count(), 0, 'No change or handoff on a new task')
    await p.evaluate(async () => {
      const state = await window.desk.invoke({ action: 'get' })
      await window.desk.invoke({ action: 'draft', id: state.current, value: '列出两项' })
      await window.desk.invoke({
        action: 'send',
        id: state.current,
        value: '列出两项',
        version: state.detail.contextKey,
      })
    })
    await p.waitForFunction(
      async () => {
        const state = await window.desk.invoke({ action: 'get' })
        return state.tasks[0].runs.some((r) => r.dispatch && r.state === '失败')
      },
      null,
      { polling: 60 },
    )
    assert.equal(await p.locator('.question').count(), 0, 'Intermediate refresh leaked')
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].webContents.resumeRefresh(),
    )
    await p.locator('button.retry-step').waitFor()
    assert.equal(await p.locator('dialog[open]').count(), 0)
    const step = p.locator('.substep').first()
    assert.equal(
      await p.locator('.side').count(),
      0,
      'A failure should not take over the workspace',
    )
    await p.getByTitle('改动与黑板').click()
    await step.waitFor({ timeout: 5000 })
    assert.match(await active.textContent(), /进展/)
    assert.match(await step.getAttribute('title'), /按住 Alt/)
    await p.locator('.side header button').filter({ hasText: '改动' }).click()
    for (const value of ['核对手动选择', '列出两项']) {
      await p.evaluate(async (value) => {
        const state = await window.desk.invoke({ action: 'get' })
        await window.desk.invoke({ action: 'rename', id: state.current, value })
      }, value)
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].webContents.send('refresh'),
      )
      await p.locator('.tab').getByText(value, { exact: true }).waitFor()
      assert.match(await active.textContent(), /改动/)
    }
    await p.locator('.side header button').filter({ hasText: '进展' }).click()
    const [panel] = await Promise.all([
      app.waitForEvent('window', { timeout: 7000 }),
      step.click(),
    ])
    await panel.locator('.inspect-body .answer .gold').waitFor({ timeout: 5500 })
    const before = (await db()).tasks[0]
    const failed = before.runs.find((r) => r.state === '失败')
    assert(failed && before.runs.every((r) => r.context === ''))
    const context = (id, step) =>
      p.evaluate(([id, step]) => window.desk.runContext(id, step), [id, step])
    const original = await context(before.id, failed.id)
    assert(original.includes('列出两项'))
    await assert.rejects(
      panel.evaluate(([id, step]) => window.desk.runContext(id, step), [before.id, failed.id]),
      /只能查看/,
    )
    await p.locator('button.retry-step').click()
    await panel
      .locator('.inspect-body .answer')
      .getByText('重试中的预览')
      .waitFor({ timeout: 9000 })
    await p.locator('.side header button').filter({ hasText: '黑板' }).click()
    fs.writeFileSync(path.join(dir, 'done'), 'ok')
    await panel
      .locator('.inspect-body .answer')
      .getByText('重试成功。')
      .waitFor({ timeout: 6800 })
    await p.getByTitle('复制代码').waitFor()
    await require('./reply-copy-win.cjs')(p, p.getByTitle('复制代码'), /^const x=42\s*$/)
    assert.match(
      await active.textContent(),
      /黑板/,
      'A completed handoff must not replace an explicit tab',
    )
    assert.equal(
      await p
        .locator('.code-block pre')
        .innerText()
        .then((t) => t.trim()),
      'const x=42',
    )
    assert.equal((await db()).tasks[0].title, '列出两项')
    assert.equal(await p.locator('.question').count(), 1)
    assert.equal(await box.inputValue(), '')
    await assert.rejects(context(before.id, failed.id), /已变化/)
    const after = (await db()).tasks[0]
    const last = after.runs.at(-1)
    const exact = await context(after.id, last.id)
    assert(exact.includes('列出两项'))
    const view = await panel.evaluate(() => window.desk.inspect())
    assert.equal(view.runs.find((r) => r.id === last.id).context, exact)
    await box.fill('回看时保留这份草稿')
    const answer = p.locator('#run-' + last.id)
    await answer.hover()
    await answer.getByTitle('发送时的上下文').click()
    const record = p.locator('dialog[open] pre.document')
    await record.waitFor()
    assert.equal(await record.textContent(), exact)
    await p.keyboard.press('Escape')
    assert.equal(await box.inputValue(), '回看时保留这份草稿')
    console.log('Retry inspector, snapshot scope, original context and quick chat OK')
  } finally {
    await app.close()
  }
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
