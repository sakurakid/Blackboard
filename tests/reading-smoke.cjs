// Two conversations, one background completion, one failure. All replies are local.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { _electron } = require('playwright-core')
const { desktopEnv, writeCli } = require('./fixture-cli.cjs')

;(async () => {
  const base = path.resolve('.local-data/checks')
  fs.mkdirSync(base, { recursive: true })
  const dir = fs.mkdtempSync(path.join(base, 'reading-'))
  const screenshots = path.resolve('.local-data/screens')
  fs.mkdirSync(screenshots, { recursive: true })
  const cli = writeCli(
    dir,
    'codex',
    `#!/usr/bin/env node
if(process.argv.includes('--version')){console.log('fixture');process.exit()}
const fs=require('node:fs')
const raw=fs.readFileSync(0,'utf8')
if(raw.includes('失败标记')) {
  console.log(JSON.stringify({type:'turn.failed',error:{message:'login required'}}))
  process.exit()
}
const third=raw.includes('再补一条')
const delayed=raw.includes('继续补充')
const text=third?'第三条也到了。':delayed?'这是最后一条新回复。':Array.from({length:70},(_,i)=>(i+1)+'. 记录讨论结论和下一步，保留位置供后续阅读。先收集三个团队的意见，再核对相关项目的使用场景、交付周期和测试范围。不能把上一个仓库的假设照搬到另一个仓库。'+(i===48?'每个项目的具体约定要由负责人复核，分开记录，避免混淆。'.repeat(21)+'重点是交付时间。'+'因地制宜，保留原话。'.repeat(38):'')+(i===35?' API-**v2** 处理 [42]，复核 a+b。':'')).join('\\n')
function answer(){
  if(delayed&&!fs.existsSync(__dirname+(third?'/third':'/go')))return setTimeout(answer,80)
  console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}))
  console.log(JSON.stringify({type:'turn.completed'}))
}
answer()`,
  )
  const env = desktopEnv(dir)
  const scale = process.argv.includes('--scale')
    ? 1.25
    : process.argv.includes('--150')
      ? 1.5
      : process.argv.includes('--200')
        ? 2
        : process.argv.includes('--100')
          ? 1
          : 0
  const app = await _electron.launch({
    args: [
      ...(env.DESK_APP ? [] : ['.']),
      ...(scale ? ['--force-device-scale-factor=' + scale] : []),
    ],
    executablePath: env.DESK_APP,
    env,
    timeout: 25000,
  })
  const p = await app.firstWindow()
  p.setDefaultTimeout(12000)
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  const shot = async (name) =>
    p.screenshot({ path: path.join(screenshots, name + '.png'), scale: 'css' })
  try {
    if (scale) assert.equal(await p.evaluate(() => devicePixelRatio), scale)
    const box = p.locator('.compose textarea')
    const stream = p.locator('.stream')
    const project = p.locator('.project button.grow')
    const chat = (text) => p.locator('.tree .task').filter({ hasText: text })
    const jump = p.locator('.jump-latest')
    const hasFade = () =>
      p.locator('.compose').evaluate((el) => getComputedStyle(el, '::before').content !== 'none')
    const state = () => p.evaluate(() => window.desk.invoke({ action: 'get' }))
    const send = async (text) => {
      await box.fill(text)
      await box.press('Enter')
    }
    await p.locator('.start-choice').first().click()
    await box.waitFor()
    assert.equal((await state()).tools.codex.path, cli)
    await send('阅读长回复')
    await p.locator('.prose li').last().waitFor()
    await p.waitForFunction(() => {
      const el = document.querySelector('.stream')
      return (
        el.scrollHeight > el.clientHeight * 2 &&
        el.scrollHeight - el.scrollTop - el.clientHeight < 3
      )
    })
    await p.getByTitle('发送', { exact: true }).waitFor()
    const toolbar = p.locator('.message .msg-tools').first()
    await toolbar.waitFor()
    const footer = await toolbar.evaluate((el) => {
      const r = el.getBoundingClientRect()
      const body = el.closest('.message').querySelector('.answer').getBoundingClientRect()
      const pane = el.closest('.stream').getBoundingClientRect()
      return r.top >= body.bottom && r.bottom <= pane.bottom && body.top < pane.top
    })
    assert(footer, '读完长文要能直接复制整条回复')
    await require('./reply-copy-win.cjs')(
      p,
      toolbar.getByTitle('复制回复'),
      /^1\. 记录讨论结论[\s\S]*API-\*\*v2\*\*[\s\S]*70\. 记录讨论结论/,
    )
    const open = toolbar.getByTitle('在子窗口查看')
    await open.focus()
    await p.mouse.move(12, 20)
    assert.equal(await open.evaluate((el) => getComputedStyle(el.parentElement).opacity), '1')
    await p.keyboard.press('Tab')
    assert(
      await toolbar
        .getByTitle('发送时的上下文')
        .evaluate((el) => el === document.activeElement),
    )
    await box.focus()
    assert.equal(
      await toolbar.locator('.reply-extra').evaluate((el) => getComputedStyle(el).opacity),
      await p.evaluate(() =>
        matchMedia('(hover:hover) and (pointer:fine)').matches ? '0' : '1',
      ),
    )
    assert.equal(await jump.count(), 0)
    assert.equal(await hasFade(), false)
    await send('继续补充')
    await chat('阅读长回复').locator('.task-indicator').filter({ hasText: '执行中' }).waitFor()
    await stream.evaluate((el) => {
      el.scrollTop = 190
    })
    await jump.waitFor()
    assert.equal(await hasFade(), true)
    const previous = await stream.evaluate((el) => el.scrollTop)
    await box.fill('长回复的下一条草稿')
    await p.getByTitle('新建讨论', { exact: true }).click()
    await p.locator('.tab').getByText('新对话').waitFor()
    await project.click()
    await p.locator('.project-counts .working-label').waitFor()
    fs.writeFileSync(path.join(dir, 'go'), 'ok')
    await p.locator('.project-counts .unread-dot').waitFor()
    assert.equal(await p.locator('.project-counts small').count(), 0)
    await project.click()
    await chat('阅读长回复').locator('.unread-dot').waitFor()
    await send('失败标记')
    await chat('失败标记').locator('.task-indicator.red').waitFor()
    await p
      .getByText(/登录已失效/)
      .first()
      .waitFor()
    assert.equal(await p.locator('.triage-summary').innerText(), '登录失效')
    assert.equal(await p.getByText(/登录已失效/).count(), 1)
    assert.match(await p.locator('.message .issue').last().innerText(), /先在本机 CLI 登录/)
    await project.click()
    await p.locator('.project-counts .gold').waitFor()
    assert.equal(await p.locator('.project-counts .gold').textContent(), '1')
    await project.click()
    await chat('阅读长回复').click()
    await p.getByText('这是最后一条新回复。', { exact: true }).waitFor()
    await p.getByRole('button', { name: '有新结果 · 回到底部', exact: true }).waitFor()
    assert.equal(await box.inputValue(), '长回复的下一条草稿')
    assert(Math.abs((await stream.evaluate((el) => el.scrollTop)) - previous) < 3)
    const snapshot = await state()
    assert(snapshot.tasks.find((t) => t.id === snapshot.current).unread)
    await shot('unread')
    const failed = chat('失败标记')
    await failed.hover()
    const warning = failed.locator('.task-indicator.red')
    const menu = failed.locator('..').locator('.task-more')
    const mark = await warning.boundingBox()
    assert.equal(await warning.innerText(), '失败')
    assert(mark.x + mark.width <= (await menu.boundingBox()).x - 1, '操作按钮遮挡了失败提示')
    await p.mouse.move(260, 100)
    await require('./reading-layout.cjs').verifyLayout(app, p, state, shot)
    const key = process.platform === 'darwin' ? 'Meta+f' : 'Control+f'
    const query = p.getByLabel('查找当前对话', { exact: true })
    const status = (text) =>
      p.locator('.thread-find').getByText(text, { exact: true }).waitFor()
    await box.focus()
    await p.keyboard.press(key)
    await query.fill('记录讨论结论')
    await status('1 / 70')
    await query.press('Shift+Enter')
    await status('70 / 70')
    await query.press('Enter')
    await status('1 / 70')
    await p.keyboard.press(key)
    assert(
      await query.evaluate(
        (el) => el.selectionStart === 0 && el.selectionEnd === el.value.length,
      ),
    )
    await query.fill('api-V2')
    await status('1 / 1')
    assert.equal(
      await p.evaluate(() => Array.from(CSS.highlights.get('thread-current'))[0].toString()),
      'API-v2',
    )
    assert.equal(await p.locator('.prose strong').first().textContent(), 'v2')
    await shot('thread-find')
    await query.fill('a+b')
    await status('1 / 1')
    await query.fill('下一条草稿')
    await status('无匹配')
    await query.fill('阅读长回复')
    await status('1 / 1')
    await query.press('Escape')
    await p.locator('.compose textarea:focus').waitFor()
    assert.equal(await box.inputValue(), '长回复的下一条草稿')
    assert(
      await p.evaluate(
        () => !CSS.highlights.has('thread-results') && !CSS.highlights.has('thread-current'),
      ),
    )
    await jump.click()
    assert(await box.evaluate((el) => el === document.activeElement))
    await p.waitForFunction(() => {
      const el = document.querySelector('.stream')
      return el.scrollHeight - el.scrollTop - el.clientHeight < 3
    })
    await chat('阅读长回复').locator('.unread-dot').waitFor({ state: 'detached' })
    assert.equal(await hasFade(), false)
    await chat('失败标记').click()
    await chat('阅读长回复').locator('.task-indicator').filter({ hasText: '草稿' }).waitFor()
    const background = (await state()).tasks.find((t) => t.title === '阅读长回复')
    assert.equal(background.draft, '')
    assert(background.summary.hasDraft && !background.runs.length)
    await chat('阅读长回复').click()
    await send('再补一条')
    await chat('阅读长回复').locator('.task-indicator').filter({ hasText: '执行中' }).waitFor()
    await stream.evaluate((el) => {
      el.scrollTop = 240
    })
    await jump.waitFor()
    await box.focus()
    await p.keyboard.press(key)
    await query.fill('第三条也到了')
    await status('无匹配')
    fs.writeFileSync(path.join(dir, 'third'), 'ok')
    await p.getByText('第三条也到了。', { exact: true }).waitFor()
    await p.getByRole('button', { name: '有新结果 · 回到底部', exact: true }).waitFor()
    await status('1 / 1')
    assert(await query.evaluate((el) => el === document.activeElement))
    assert(Math.abs((await stream.evaluate((el) => el.scrollTop)) - 240) < 3)
    await query.press('Escape')
    await jump.press('Enter')
    assert(await box.evaluate((el) => el === document.activeElement))
    await chat('阅读长回复').locator('.unread-dot').waitFor({ state: 'detached' })
    await box.fill('   ')
    await p.getByTitle('任务详情').click()
    await p.getByText('查找当前对话').first().click()
    await query.fill('下一步')
    await status('1 / 70')
    await chat('失败标记').click()
    await query.waitFor({ state: 'detached' })
    assert(
      await p.evaluate(
        () => !CSS.highlights.has('thread-results') && !CSS.highlights.has('thread-current'),
      ),
    )
    await chat('阅读长回复').locator('.task-indicator').waitFor({ state: 'detached' })
    assert.deepEqual(errors, [])
    console.log(
      'Long conversation, read position, background state, collapsed totals and draft indicator OK',
    )
  } catch (e) {
    await shot('reading-failure').catch(() => {})
    throw e
  } finally {
    fs.writeFileSync(path.join(dir, 'third'), 'ok')
    fs.writeFileSync(path.join(dir, 'go'), 'ok')
    await app.close()
  }
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
