// Exercise the normal account readers using local CLIs. There are no requests
// for model replies or real credentials in this test.
const assert = require('node:assert/strict')
const { _electron } = require('playwright-core')
const fs = require('node:fs')
const path = require('node:path')
const { desktopEnv, writeCli } = require('./fixture-cli.cjs')

const mock = String.raw`#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
const args = process.argv.slice(2)
const mode = fs.readFileSync(path.join(__dirname, 'mode'), 'utf8')
const expired = mode === 'logout'
function reply(data) { console.log(JSON.stringify(data)) }
if (args.includes('--version')) return console.log('fixture')
if (args[0] === 'models') return console.log('gemini-local-high Gemini Local (High)\ngemini-local-low Gemini Local (Low)\ngemini-test Gemini Test')
if (args[0] === 'login') {
  if (expired) process.exit(1)
  return console.log('example@example.org')
}
if (args[0] === 'auth') return reply({loggedIn: mode === 'three'})
const now = Date.now()
if (args[0] === 'usage') {
  const bucket = (window, remaining_fraction) => ({
    window, remaining_fraction, reset_time: new Date(now + (window === '5h' ? 1 : 60)*3600000).toISOString(),
  })
  return reply({command:{data:{groups:[
    {name:'Claude and GPT models', buckets:[bucket('weekly', 0.03)]},
    {name:'Gemini Models', buckets:[bucket('weekly', 0.76), bucket('5h',mode === 'three'? 0 : 0.93)]},
  ]}}})
}
if (args[0] !== 'app-server') {
  fs.writeFileSync(path.join(__dirname,'unexpected-call'),'unexpected')
  process.exit(2)
}
const second = path.basename(process.env.CODEX_HOME) === '个人'
const limit = (windowDurationMins, usedPercent) => ({
  windowDurationMins, usedPercent, resetsAt: Math.floor(now/1000) + windowDurationMins*30
})
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const {id, method} = JSON.parse(line)
  if (method === 'initialized') return
  const account = expired ? null : { type:'chatgpt', email:second ? 'me@example.org':'test@example.org',planType:'plus' }
  if (method === 'account/rateLimits/read' && mode === 'cache') return reply({id,error:{message:'429'}})
  const result = {
    initialize:{},
    'account/read':{account},
    'model/list':{data:['GPT Local','GPT Test','GPT Preview','GPT Development','GPT Review'].map((displayName,i)=>({id:'gpt-local-'+i,displayName}))},
    'account/rateLimits/read':{rateLimits:{primary:limit(300,second ? 0 : 38),secondary:limit(10080,second ? 0 : 13)}}
  }[method]
  reply({id,result})
})
`

async function run() {
  const base = path.resolve('.local-data/checks')
  const screens = path.resolve('.local-data/screens')
  for (const dir of [base, screens]) fs.mkdirSync(dir, { recursive: true })
  const root = fs.mkdtempSync(path.join(base, 'quota-test-'))
  const bins = ['codex', 'agy', 'claude'].map((name) => writeCli(root, name, mock))
  const env = desktopEnv(root)
  for (const key of ['HOME', 'USERPROFILE', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME']) env[key] = root
  env.DESK_TEST_ACCOUNTS = '1'
  delete env.ANTHROPIC_BASE_URL
  const mode = (value) => fs.writeFileSync(path.join(root, 'mode'), value)
  mode('two')
  const scale =
    Number(process.argv.find((arg) => /^--(100|125|150|175|200)$/.test(arg))?.slice(2) ?? 125) /
    100
  const app = await _electron.launch({
    executablePath: env.DESK_APP || path.resolve('dist/windows/Blackboard.exe'),
    args: ['--force-device-scale-factor=' + scale],
    env,
    timeout: 25000,
  })
  try {
    const p = await app.firstWindow()
    const errors = []
    p.on('pageerror', (e) => errors.push(e.message))
    p.setDefaultTimeout(12000)
    const footer = p.locator('footer .quota-entry')
    const value = (key) => footer.locator('[data-provider=' + key + '] .quota-value')
    const sources = footer.locator('.quota-name')
    const panel = p.locator('.account-overview')
    const refresh = panel.getByTitle('刷新本机账号与额度')
    const capture = (name) =>
      p.screenshot({
        path: path.join(screens, name + '.png'),
        scale: 'css',
        animations: 'disabled',
      })
    const state = () => p.evaluate(() => window.desk.invoke({ action: 'get' }))
    const resize = () =>
      app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(860, 600))
    await value('google').filter({ hasText: '76%' }).waitFor()
    await value('codex').filter({ hasText: '62%' }).waitFor()
    const db = await state()
    assert.deepEqual(
      ['codex', 'google', 'claude'].map((key) => db.tools[key].path),
      bins,
    )
    assert.equal(await p.evaluate(() => devicePixelRatio), scale)
    await footer.locator('[data-provider=claude]').waitFor({ state: 'detached' })
    assert.deepEqual(await sources.allTextContents(), ['Codex', 'Gemini'])
    assert.deepEqual(await footer.locator('.quota-window').allTextContents(), ['5h', '7d'])
    await p.locator('.start-choice').first().click()
    const box = p.locator('.compose textarea')
    await box.fill('对比两个方案的实施成本，先列出需要验证的假设。')
    await p.mouse.move(60, 30)
    assert.match(
      await footer.getAttribute('aria-label'),
      /Codex 5 小时剩余 62%.*Gemini 7 天剩余 76%/,
    )
    assert.deepEqual(
      await footer
        .locator('.quota-track i')
        .evaluateAll((items) => items.map((i) => i.style.width)),
      ['62%', '76%'],
    )
    await footer.screenshot({ path: path.join(screens, 'quota-summary.png'), scale: 'css' })
    await capture('quota-workspace')
    await resize()
    await p.getByTitle('收起任务栏').click()
    assert.deepEqual(await sources.allTextContents(), ['Codex', 'Gemini'])
    await p.getByTitle('展开任务栏').click()
    await footer.focus()
    await p.keyboard.press('Enter')
    await panel.waitFor()
    await panel.locator('[data-provider=claude]').filter({ hasText: '未登录' }).waitFor()
    assert.deepEqual(await panel.locator('.meter b').allTextContents(), [
      '62%',
      '87%',
      '93%',
      '76%',
    ])
    assert(
      await panel.evaluate((el) => {
        const popover = el.closest('.float')
        const b = popover.getBoundingClientRect()
        return (
          b.top > 0 &&
          b.right <= innerWidth &&
          b.bottom < innerHeight - 30 &&
          popover.scrollHeight <= popover.clientHeight + 1 &&
          el.scrollWidth <= el.clientWidth + 1
        )
      }),
    )
    await capture('quota-popover')
    const models = panel.locator('[data-provider=google] summary')
    assert.match(await models.innerText(), /2 个型号/)
    const codex = panel.locator('[data-provider=codex]')
    await codex.locator('summary').click()
    await codex.locator('details p').filter({ hasText: 'GPT Review' }).waitFor()
    await p.keyboard.press('Escape')
    assert(await footer.evaluate((el) => el === document.activeElement))
    const refreshAs = async (next) => {
      mode(next)
      await footer.click()
      await refresh.click()
      await p.locator('.account-overview button[title^=刷新]:enabled').waitFor()
    }
    await refreshAs('three')
    await value('google').filter({ hasText: '0%' }).waitFor()
    await footer
      .locator('[data-provider=claude] .quota-source')
      .filter({ hasText: '未知' })
      .waitFor()
    assert.deepEqual(await sources.allTextContents(), ['Codex', 'Gemini', 'Claude'])
    assert.equal(await value('google').locator('[role=img]').count(), 1)
    assert.equal(await value('claude').count(), 0)
    await p.keyboard.press('Escape')
    await p.mouse.move(60, 30)
    assert(
      await footer.evaluate((el) => {
        const r = el.getBoundingClientRect()
        const ws = document.querySelector('main').getBoundingClientRect()
        return (
          el.scrollWidth <= el.clientWidth + 1 &&
          r.right <= innerWidth &&
          r.right >= innerWidth - 20 &&
          r.bottom <= innerHeight &&
          r.bottom >= innerHeight - 8 &&
          r.top >= ws.bottom
        )
      }),
    )
    await box.focus()
    await capture('quota-three')
    await refreshAs('cache')
    await footer
      .locator('[data-provider=codex] .quota-source')
      .filter({ hasText: '缓存' })
      .waitFor()
    assert.equal(await value('codex').textContent(), '62%')
    await p.keyboard.press('Escape')
    await refreshAs('logout')
    await sources.first().waitFor({ state: 'detached' })
    assert.match(await footer.innerText(), /模型与额度/)
    assert.equal(await panel.locator('.meter').count(), 0)
    await p.keyboard.press('Escape')
    await footer.click()
    await panel.waitFor()
    await p.keyboard.press('Escape')
    await refreshAs('two')
    await value('codex').filter({ hasText: '62%' }).waitFor()
    await p.keyboard.press('Escape')
    await p.evaluate(() =>
      window.desk.invoke({ action: 'profile', provider: 'codex', value: '个人' }),
    )
    await value('codex').filter({ hasText: '100%' }).waitFor()
    assert.equal(await value('google').innerText(), '76%')
    assert.equal(await box.inputValue(), '对比两个方案的实施成本，先列出需要验证的假设。')
    assert.equal((await state()).tasks[0].runs.length, 0)
    assert(!fs.existsSync(path.join(root, 'unexpected-call')))
    assert.deepEqual(errors, [])
    console.log('Global quota, account change, cache, logout and zero verified at', scale)
  } finally {
    await app.close()
  }
}
run().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
