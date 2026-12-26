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
 setTimeout(()=>console.log(JSON.stringify({type:'result',result:'重试成功。\n\n'+'\x60\x60\x60js\nconst x=42\n\x60\x60\x60'})),650)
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
    await box.fill('列出两项')
    await box.press('Enter')
    await p.locator('button.retry-step').waitFor()
    assert.equal(await p.locator('dialog[open]').count(), 0)
    const opening = app.waitForEvent('window', { timeout: 7000 })
    await p.locator('.substep').first().click()
    const panel = await opening
    await panel.locator('.inspect-body .answer .gold').waitFor({ timeout: 5500 })
    await p.locator('button.retry-step').click()
    await panel.locator('.inspect-body .answer').getByText('重试成功。').waitFor({ timeout: 6800 })
    await p.getByTitle('复制代码').waitFor()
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
    console.log('Retry inspector and quick chat OK')
  } finally {
    await app.close()
  }
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
