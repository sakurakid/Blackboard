// A read-only request fails between pasting its image and finishing another draft.
const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict')
const { writeCli, desktopEnv } = require('./fixture-cli.cjs')
const { _electron } = require('playwright-core')

;(async () => {
  const base = path.resolve('.local-data/checks'),
    folder = path.resolve('.local-data/screens')
  for (const d of [base, folder]) fs.mkdirSync(d, { recursive: true })
  const dir = fs.mkdtempSync(path.join(base, 'recall-'))
  const bin = writeCli(
    dir,
    'codex',
    `#!/usr/bin/env node
if(process.argv.includes('--version')){console.log('fixture');process.exit()}
const fs=require('fs')
const body=fs.readFileSync(0,'utf8')
if(!process.argv.includes('read-only'))process.exit(2)
if(body.includes('补充检查一下这两张图')){
 if(process.argv.filter(x=>x==='--image').length!==2)process.exit(5)
 console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'已核对两张图'}}))
 console.log(JSON.stringify({type:'turn.completed'}))
}else if(body.includes('请核对会议场地')){
 fs.writeFileSync(__dirname+'/meeting.json',JSON.stringify({image:process.argv.includes('--image'),body}),{flag:'wx'})
 console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'已核对会议场地'}}))
 console.log(JSON.stringify({type:'turn.completed'}))
}else if(body.includes('两天一夜')){
 const key=body.includes('延迟输入')?'text':body.includes('延迟图片')?'paste':body.includes('延迟确认')?'ack':''
 if(!process.argv.includes('--image'))process.exit(3)
 fs.writeFileSync(__dirname+'/sent'+key+'.txt',body,{flag:'wx'})
 const until=Date.now()+8000
 const wait=setInterval(()=>{
   if(Date.now()<until&&!fs.existsSync(__dirname+'/go'+key))return
   clearInterval(wait)
   if (key) console.error('连接中断，请检查网络后重试。')
   else console.log(JSON.stringify({
     type:'turn.failed',
     error:{message:'HTTP 429 Too Many Requests: retry later',code:'rate_limit_exceeded'}
   }))
   process.exitCode=1
 },30)
}else{
 console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'先定预算，再选目的地。周六早上出发，周日傍晚前回来，留点时间休息。'}}))
 console.log(JSON.stringify({type:'turn.completed'}))
}
`,
  )
  const claude = writeCli(
    dir,
    'claude',
    `#!/usr/bin/env node
const fs=require('node:fs')
if(process.argv.includes('--version')){console.log('fixture');process.exit()}
if(process.argv[2]==='auth'){console.log('{"loggedIn":true}');process.exit()}
if(process.argv.includes('acceptEdits'))process.exit(12)
fs.writeFileSync(__dirname+'/retry.json',fs.readFileSync(0,'utf8'),{flag:'wx'})
console.log(JSON.stringify({type:'result',result:'周六八点四十分出发，上午九点三十六分到。'}))
`,
  )
  const dpi = process.argv.find((flag) => /^--(100|125|150|175|200)$/.test(flag))
  const app = await _electron.launch({
    executablePath: process.env.DESK_APP,
    env: desktopEnv(dir),
    args: [
      ...(process.env.DESK_APP ? [] : ['.']),
      ...(dpi ? ['--force-device-scale-factor=' + Number(dpi.slice(2)) / 100] : []),
    ],
    timeout: 25000,
  })
  let p
  try {
    p = await app.firstWindow()
    const errors = []
    p.on('pageerror', (e) => errors.push(e.message))
    p.setDefaultTimeout(12000)
    const snap = () => p.evaluate(async () => await window.desk.invoke({ action: 'get' }))
    const box = p.locator('.compose textarea')
    const shot = async (name) => {
      await p.evaluate(
        () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
      )
      await p.screenshot({ path: path.join(folder, name + '.png'), scale: 'css' })
    }
    await p.locator('.start-choice').first().waitFor()
    assert.equal((await snap()).tools.codex.path, bin)
    assert.equal((await snap()).tools.claude.path, claude)
    const question = '两天一夜，结合图里的车次做个安排。'
    const begin = async (label = '', hold = false) => {
      await p.keyboard.press('Control+n')
      await p.locator('.compose textarea:focus').waitFor()
      await box.fill('周末想出去走走，怎么安排比较轻松？')
      await box.press('Enter')
      const para = p.locator('.stream .answer .prose p').last()
      await para.waitFor()
      await para.evaluate((el) => {
        const range = document.createRange()
        range.setStart(el.firstChild, 0)
        range.setEnd(el.firstChild, 10)
        document.activeElement.blur()
        const s = getSelection()
        s.removeAllRanges()
        s.addRange(range)
      })
      await p.locator('button.quote-selected').click()
      await p.locator('.box .opinion').waitFor()
      await box.fill(question + label)
      await paste()
      await p.locator('.attachments img').first().waitFor()
      await box.press('Enter')
      if (!hold) await p.locator('.send.stopping').waitFor()
    }
    const paste = () =>
      box.evaluate((el) => {
        const c = document.createElement('canvas')
        c.width = 220
        c.height = 80
        const ctx = c.getContext('2d')
        ctx.fillStyle = '#232b44'
        ctx.fillRect(0, 0, 220, 80)
        ctx.fillStyle = '#bfcaff'
        ctx.font = '16px "Microsoft YaHei"'
        ctx.fillText('上海    →    杭州', 20, 30)
        ctx.fillText('08:40          09:36', 20, 60)
        const data = new DataTransfer()
        data.items.add(
          new File(
            [Uint8Array.from(atob(c.toDataURL().split(',')[1]), (x) => x.charCodeAt(0))],
            '车次.png',
            { type: 'image/png' },
          ),
        )
        el.dispatchEvent(
          new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }),
        )
      })
    await require('./recall-race.cjs')({ app, p, dir, begin, paste, box, snap })
    await begin()
    const draft =
      '另外，帮我准备下周的会议提纲。' +
      (dpi === '--175' ? '包括整理开发测试建议和团队工作安排。'.repeat(32) : '')
    await box.fill(draft)
    await p.waitForFunction(
      async (d) => (await window.desk.invoke({ action: 'get' })).tasks[0].draft === d,
      draft,
    )
    fs.writeFileSync(path.join(dir, 'go'), '1', { flag: 'wx' })
    await p.locator('.stream .issue').waitFor()
    await p.locator('.send.stopping').waitFor({ state: 'hidden' })
    const orig = (await snap()).tasks[0]
    const last = orig.runs.at(-1)
    assert.equal(last.state, '失败')
    assert.equal(last.limitReason, 'request')
    const change = p.locator('.triage-action[data-action="model"]')
    await change.waitFor()
    assert.equal(await change.innerText(), '换模型')
    const row = p.locator('#task-' + orig.id)
    assert.match(await row.getAttribute('title'), /Codex 请求受限/)
    assert.equal(await row.getAttribute('aria-label'), await row.getAttribute('title'))
    assert.doesNotMatch(await row.getAttribute('title'), /Codex.*Codex|HTTP 429/)
    assert.equal(await p.locator('.triage-badge').innerText(), 'Codex 请求受限')
    assert.match(await p.locator('.issue').last().innerText(), /HTTP 429/)
    assert.equal(await p.locator('.triage-action[data-action="step"]').count(), 1)
    assert.equal(last.quote.text, '先定预算，再选目的地')
    assert.equal(last.attachments.length, 1)
    assert.equal(orig.draft, draft)
    const recall = p.getByRole('button', { name: '取回提问', exact: true })
    const back = p.getByRole('button', { name: '返回草稿', exact: true })
    const held = p.locator('.held-draft')
    const answer = path.join(dir, 'retry.json')
    const ready = async () => {
      await back.waitFor()
      await p.locator('.box .attachments img').first().waitFor()
      await p.locator('.box .opinion').waitFor()
      assert.equal(await box.inputValue(), question)
      assert((await held.innerText()).includes(draft))
      assert(await p.locator('.box .agency').isDisabled())
      assert.equal((await p.locator('.box .agency').innerText()).trim(), '仅当前模型')
      assert.equal(await recall.count(), 0)
      assert.equal(await p.locator('.retry-actions,.send-review').count(), 0)
      assert(!fs.existsSync(answer))
    }
    await recall.waitFor()
    await shot('recall-start')
    await change.focus()
    await p.keyboard.press('Enter')
    await p.locator('.model-picker').waitFor()
    await shot('limit-picker')
    await p.keyboard.press('Escape')
    await p.locator('.model-picker').waitFor({ state: 'hidden' })
    assert(await change.evaluate((b) => b === document.activeElement))
    assert.equal(await box.inputValue(), draft)
    assert.equal((await snap()).tasks[0].provider, 'codex')
    assert(!fs.existsSync(answer))
    await recall.click()
    await ready()
    await p.locator('.compose textarea:focus').waitFor()
    await shot('recall-held')
    await back.click()
    await recall.waitFor()
    assert.equal(await box.inputValue(), draft)
    assert.equal(await p.locator('.box .opinion,.box .attachments').count(), 0)
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setSize(860, 600),
    )
    await p.waitForFunction(() => innerWidth < 905)
    await shot('recall-small')
    await recall.focus()
    await p.keyboard.press('Enter')
    await ready()
    await p.reload()
    await ready()
    await box.fill('这次编辑先保留')
    await back.click()
    const confirm = p.locator('dialog[open]').filter({ hasText: '返回暂存的草稿' })
    await confirm.getByText('继续编辑').waitFor()
    assert.equal(await confirm.locator(':focus').innerText(), '继续编辑')
    await p.keyboard.press('Escape')
    assert.equal(await box.inputValue(), '这次编辑先保留')
    await box.fill(question)
    await p.locator('.box .opinion .remove-opinion').click()
    await p.locator('.box .opinion').waitFor({ state: 'hidden' })
    await back.click()
    await confirm.getByText('放弃修改并返回').click()
    await recall.waitFor()
    assert.equal(await box.inputValue(), draft)
    // Switch both before and after recalling. In either order it is just a selection.
    const recallFirst = dpi === '--175'
    if (recallFirst) {
      await recall.click()
      await ready()
      await p.locator('.tools .model').click()
    } else await change.click()
    const picker = p.locator('.model-picker')
    await picker.waitFor()
    const claudeDirect = picker.locator(
      '.provider-row[data-provider=claude] .provider-direct:not(.provider-expand)',
    )
    if (await claudeDirect.count()) await claudeDirect.click()
    else {
      await picker
        .locator('.provider-row[data-provider=claude] :is(.provider-expand, .provider-more)')
        .first()
        .click()
      await picker.locator('.model-row:enabled').first().click()
    }
    await picker.waitFor({ state: 'hidden' })
    await p.waitForFunction(
      async () => (await window.desk.invoke({ action: 'get' })).tasks[0].provider === 'claude',
    )
    assert.match(await p.locator('.tools .model > span').getAttribute('title'), /Claude/)
    await change.waitFor({ state: 'detached' })
    assert.equal(await p.locator('.triage-badge').innerText(), '上次 Codex 请求受限')
    assert.equal(await box.inputValue(), recallFirst ? question : draft)
    assert.equal((await snap()).tasks[0].runs.length, orig.runs.length)
    assert(!fs.existsSync(answer))
    if (!recallFirst) await recall.click()
    await ready()
    const placed = await p.evaluate(() => {
      const boxes = ['.held-draft', '.box', '.tools', '.compose textarea', '.send'].map((q) =>
        document.querySelector(q),
      )
      return {
        width: innerWidth,
        dpi: devicePixelRatio,
        fits: boxes.every(
          (el) =>
            el.clientWidth + 1 >= el.scrollWidth &&
            el.getBoundingClientRect().bottom <= innerHeight,
        ),
        // Fractional Windows scaling reports a shared border at -0.000015 CSS px.
        // Check each visible item too, including the return button's 4px gutter.
        cssGap: boxes[1].getBoundingClientRect().top - boxes[0].getBoundingClientRect().bottom,
        contentGap:
          boxes[1].getBoundingClientRect().top -
          Math.max(...Array.from(boxes[0].children, (el) => el.getBoundingClientRect().bottom)),
      }
    })
    assert(
      placed.fits && placed.cssGap >= -0.01 && placed.contentGap >= 3.9,
      JSON.stringify(placed),
    )
    await shot('recall-ready')
    await p.getByTitle('查看下轮上下文').click()
    const context = p.locator('.context-panel')
    await context.locator('summary').click()
    const text = await context.locator('.context-text').innerText()
    assert(text.includes('先定预算'))
    assert(!text.includes(draft))
    await p.keyboard.press('Escape')
    const pixels = await p.locator('.box .attachments img').first().getAttribute('src')
    await box.press('Enter')
    await p.getByText('周六八点四十分出发，上午九点三十六分到。', { exact: true }).waitFor()
    assert.equal(await held.count(), 0)
    assert.equal(await box.inputValue(), draft)
    assert.equal(await recall.count(), 0)
    assert.equal(await p.locator('.box .opinion,.box .attachments').count(), 0)
    const after = (await snap()).tasks[0]
    assert.equal(after.provider, 'claude')
    assert(!after.single)
    assert(await p.locator('.box .agency[aria-label="自动协作"]').isEnabled())
    assert.equal(after.runs.length, 3)
    assert.equal(after.runs.at(-1).state, '已完成')
    assert.equal(after.runs.at(-1).provider, 'claude')
    assert.equal(after.runs.at(-1).mode, '讨论')
    assert.equal(await p.locator('.triage-bar').count(), 0)
    assert.equal(after.runs.at(-1).solo, true)
    const body = JSON.parse(fs.readFileSync(answer, 'utf8')).message.content
    assert.equal(body.length, 2)
    assert.equal(body[0].source.data, pixels.split(',')[1])
    assert(body[1].text.includes(question) && body[1].text.includes(last.quote.text))
    assert.doesNotMatch(
      body[1].text,
      /会议提纲|周六早上出发|周末想出去|连接中断|Too Many Requests/,
    )
    await shot('recall-sent')
    assert.deepEqual(errors, [])
    console.log(
      'Question recall, draft isolation, edit guard, image and quote, one read-only receiver OK',
      JSON.stringify(placed),
    )
  } catch (e) {
    if (p)
      await p
        .screenshot({ path: path.join(folder, 'recall-failure.png'), scale: 'css' })
        .catch(() => {})
    throw e
  } finally {
    await app.close()
  }
})().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
