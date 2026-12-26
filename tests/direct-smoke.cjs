// Native Windows package with isolated local CLI fixtures. Exercise both the
// no-catalog two-provider case and an asynchronously discovered third CLI.
const { _electron } = require('playwright-core')
const { writeCli, desktopEnv } = require('./fixture-cli.cjs')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

const follow = require('./follow-win.cjs')
const fixture = String.raw`#!/usr/bin/env node
const path = require('node:path')
const fs = require('node:fs')
const name = path.basename(process.argv[1])
const args = process.argv.slice(2)
if (args.includes('--version') && name === 'claude' && fs.existsSync(path.join(__dirname, 'unavailable')) &&
    fs.readFileSync(path.join(__dirname, 'unavailable'), 'utf8') === 'yes') process.exit(1)
if (args.includes('--version')) { console.log('fixture'); process.exit() }
if (args[0] === 'models') { console.log('gemini-local Gemini Local'); process.exit() }
if (args[0] === 'login') { console.log('Logged in'); process.exit() }
if (args[0] === 'usage' || args[0] === 'auth') { console.log('{"loggedIn":true}'); process.exit() }
if (args[0] === 'app-server') process.exit()
const raw = fs.readFileSync(0, 'utf8')
if (fs.existsSync(path.join(__dirname,'pairing'))) {
  const record = path.join(__dirname, name + '.pair')
  const first = !fs.existsSync(record)
  fs.appendFileSync(record, 'x')
  if (name === 'claude' && first) process.exit(1)
}
const text = name === 'agy' ? JSON.parse(raw).message.content : raw
${follow.script}
if (fs.existsSync(path.join(__dirname,'pairing')) && text.includes('综合上轮各家')) {
  if (name !== 'claude' || !args.includes('dontAsk')) process.exit(6)
  fs.writeFileSync(path.join(__dirname,'summary.call'), text, {flag:'wx'})
  console.log(JSON.stringify({type:'result', result:'两家都要防止重复预约。'}))
  return
}
if (text.includes('两个 Git 恢复方案')) {
  if (name==='claude' && !fs.existsSync(path.join(__dirname,'last-ready')))process.exit(1)
  if (text.includes('综合上轮各家')) {
    if(name!=='codex'|| !args.includes('read-only'))process.exit(5)
    fs.writeFileSync(path.join(__dirname,'sent-review'),text,{flag:'wx'})
    console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'综合意见已生成。'}}))
    console.log(JSON.stringify({type:'turn.completed'}))
    return
  }
}
if (text.includes('对照长答') || text.includes('继续讨论')) {
  const point = name === 'codex' ? '用数据库约束保证同一时段只写入一次。'
    : name === 'agy' ? '把写入放在事务里，并发失败后提示重试。'
    : '先保留时段，超过五分钟再释放。'
  if(text.includes('综合刚才的三份结论')) fs.writeFileSync(path.join(__dirname,'followup.call'),text,{flag:'wx'})
  const extra = text.includes('综合刚才的三份结论') ? '' : '\n\n开头-'+name+'\n\n'+point.repeat(460)+'\n\n结论-'+name
  const answer = Array.from({length:56}, (_,i)=>point+'示例 '+(i+1)+'。').join('\n\n') + extra
  const done = () => {
    if(name==='codex') {
      console.log(JSON.stringify({type:'item.completed', item:{type:'agent_message',text:answer}}))
      console.log(JSON.stringify({type:'turn.completed'}))
    } else if (name==='claude') console.log(JSON.stringify({type:'result',result:answer}))
    else console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',response:answer}}))
  }
  const deadline = Date.now()+20000
  let streamed=false
  function deliver() {
    if(name==='claude' && !streamed && fs.existsSync(path.join(__dirname,'preview-ready'))) {
      streamed = true
      console.log(JSON.stringify({type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta',text:'正在核对预约冲突'}}}))
    }
    if (name !== 'claude' || fs.existsSync(path.join(__dirname,'last-ready'))) done()
    else if (Date.now() > deadline) process.exit(2)
    else setTimeout(deliver,25)
  }
  deliver()
  return
}
if (!text.includes('预约冲突如何处理') || !text.includes('独立回答')) process.exit(4)
if (!args.includes(name === 'agy' ? '--sandbox' : name === 'claude' ? 'dontAsk' : 'read-only')) process.exit(5)
fs.writeFileSync(path.join(__dirname,name + '.call'),text,{flag:'wx'})
if (name === 'codex') {
  console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'对同一资源和时段建立唯一约束，冲突时提示重新选择。'}}))
  console.log(JSON.stringify({type:'turn.completed'}))
} else if (name === 'claude') {
  console.log(JSON.stringify({type:'result',result:'可以先短暂锁定时段，超时自动释放。注意处理支付回调。'}))
} else {
  console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',response:'把预约写入放在事务里，使用条件更新避免重复占位。'}}))
}
`

// Make the events share a JS turn. This exercises even a very fast machine:
// the main process cannot deliver the reply between the selection and the key.
async function earlyEnter(choice, mode = 'normal') {
  const result = await choice.evaluate((el, mode) => {
    el.focus()
    if (el instanceof HTMLSelectElement) {
      el.selectedIndex = 1 - el.selectedIndex
      el.dispatchEvent(new Event('change', { bubbles: true }))
    } else el.click()
    const input = document.querySelector('.compose textarea')
    const focused = document.activeElement === input
    const enter = (flags = {}) =>
      input.dispatchEvent(
        new KeyboardEvent('keydown', {
          bubbles: true,
          cancelable: true,
          key: 'Enter',
          ...flags,
        }),
      )
    const accepted = [
      enter({ isComposing: true }),
      enter({ keyCode: 229 }),
      enter({ shiftKey: true }),
      enter({ altKey: true }),
      enter({ repeat: true }),
    ]
    if (mode !== 'filtered') accepted.push(enter())
    if (mode === 'leave') document.querySelector('.compose .context-size').focus()
    return { focused, accepted }
  }, mode)
  assert.ok(result.focused, 'The draft should accept input before the reply')
  assert.deepEqual(
    result.accepted,
    mode === 'filtered'
      ? [true, true, true, true, false]
      : [true, true, true, true, false, false],
  )
}

async function exercise(count, pair = false) {
  const base = path.resolve('.local-data/checks')
  const screens = path.resolve('.local-data/screens')
  fs.mkdirSync(base, { recursive: true })
  fs.mkdirSync(screens, { recursive: true })
  const root = fs.mkdtempSync(path.join(base, 'direct-ui-'))
  const bins = ['agy', 'codex', 'claude'].map((name) => writeCli(root, name, fixture))
  const env = desktopEnv(root)
  for (const k of ['HOME', 'USERPROFILE', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR']) env[k] = root
  delete env.ANTHROPIC_BASE_URL
  if (count === 3) env.DESK_TEST_ACCOUNTS = '1'
  const scale = process.argv.find((arg) => /^--(125|150|175|200)$/.test(arg))
  const app = await _electron.launch({
    args: [
      ...(scale ? ['--force-device-scale-factor=' + Number(scale.slice(2)) / 100] : []),
      ...(env.DESK_APP ? [] : ['.']),
    ],
    executablePath: env.DESK_APP,
    env,
    timeout: 25000,
  })
  const p = await app.firstWindow()
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  const state = () => p.evaluate(() => window.desk.invoke({ action: 'get' }))
  const shot = (name) =>
    p.screenshot({
      animations: 'disabled',
      scale: 'css',
      path: path.join(screens, name + '.png'),
    })
  try {
    p.setDefaultTimeout(12000)
    await p.locator('.start-choice').first().waitFor()
    const db = await state()
    assert.deepEqual(
      ['google', 'codex', 'claude'].map((k) => db.tools[k].path),
      bins,
    )
    await p.locator('.start-choice').first().click()
    const box = p.locator('.compose textarea')
    const note = p.locator('.tools .send-note[role=status]')
    const readyAgain = note.filter({ hasText: '未发送，核对后再按 Enter' })
    const checkNote = async () => {
      assert(
        await note.evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth + 1 &&
            el.parentElement.scrollWidth <= el.parentElement.clientWidth + 1,
        ),
      )
    }
    const label = count === 2 ? '两家分别回答' : '三家分别回答'
    await p.locator('.starters').getByText(label).click()
    await p.locator('.direct-recipients').waitFor()
    const names = count === 2 ? ['Codex', 'Claude'] : ['Codex', 'Gemini', 'Claude']
    const footer = p.locator('footer .quota-entry .quota-name')
    assert.deepEqual(await footer.allTextContents(), names)
    await p.locator('.task.active .compared').waitFor()
    assert.equal(await box.inputValue(), '')
    await box.fill('预约冲突如何处理？请比较可靠性和用户体验。')
    await p.getByTitle('取消本轮指定').click()
    await p.locator('.direct-recipients').waitFor({ state: 'hidden' })
    assert.deepEqual(await footer.allTextContents(), names)
    assert.match(await box.inputValue(), /预约冲突/)
    await p.getByTitle('添加附件', { exact: true }).click()
    await p.locator('.attachment-menu').getByText(label).click()
    await p.locator('.direct-recipients').waitFor()
    const initial = (await state()).tasks[0]
    assert.equal(initial.runs.length, 0)
    assert.equal(initial.direct.providers.length, count)
    const checkContext = async (kind, expected) => {
      await p.getByTitle('查看下轮上下文').click()
      const preview = p.locator('.context-panel')
      await preview.locator('.context-mode').filter({ hasText: kind }).waitFor()
      if (kind === '只读审阅') {
        const content = await preview.innerText()
        assert.match(content, /未附原始要求/)
        assert.doesNotMatch(content, /独立审阅/)
      }
      const rows = preview.locator('.context-recipient')
      assert.deepEqual(
        await rows.evaluateAll((list) => list.map((el) => el.dataset.provider)),
        expected,
      )
      assert.deepEqual(
        await rows.locator('.context-access').allInnerTexts(),
        expected.map(() => '只读'),
      )
      assert(await preview.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      await shot('context-' + kind + '-' + count)
      await p.keyboard.press('Escape')
    }
    await checkContext('分别回答', initial.direct.providers)
    if (count === 2) {
      assert.equal(await p.locator('.direct-recipients [aria-pressed]').count(), 0)
      assert.match(await p.locator('.direct-recipients').textContent(), /Codex · Claude/)
    }
    if (pair) {
      await require('./compare-pair.cjs')({
        p,
        app,
        box,
        readyAgain,
        checkNote,
        state,
        shot,
        initial,
        root,
        bins,
        earlyEnter,
      })
      assert.deepEqual(errors, [])
      return
    }
    await shot('direct-' + count)
    await box.press('Enter')
    await p
      .getByText(/对同一资源和时段建立唯一约束/)
      .first()
      .waitFor()
    await p
      .getByText(/超时自动释放/)
      .first()
      .waitFor()
    if (count === 3)
      await p
        .getByText(/使用条件更新/)
        .first()
        .waitFor()
    await p.locator('.send:not(.stopping)').waitFor()
    const t = (await state()).tasks[0]
    assert(!t.branch && !t.direct && !t.draft)
    assert.equal(t.runs.length, count)
    assert.equal(new Set(t.runs.map((r) => r.provider)).size, count)
    assert(
      t.runs.every((r) => r.state === '已完成' && !r.dispatch?.planner && r.mode === '讨论'),
    )
    assert.equal(await p.locator('.question').count(), 1)
    assert.equal(await p.locator('.answer').count(), count)
    assert.equal(await p.locator('.compose .model').count(), 1)
    assert.deepEqual(errors, [])
    await shot('answers-' + count)
    const jumps = p.getByRole('navigation', { name: '本轮回答导航' })
    assert.equal(await jumps.count(), 0)
    const suggestion = p.getByRole('button', { name: '综合意见', exact: true })
    const groupIcon = (root) => root.getByRole('img', { name: '分别回答' })
    const item = p.locator('#task-' + t.id)
    await groupIcon(p.locator('.tab')).waitFor()
    await groupIcon(item).waitFor()
    await suggestion.waitFor()
    assert(await suggestion.isEnabled())
    assert.equal(await p.getByText('长内容已摘录').count(), 0)
    assert.equal(await p.locator('.apply-plan').count(), 0)
    const synthesis = p.getByLabel('综合模型')
    const checkDraft = async (clipped) => {
      await synthesis.waitFor()
      const prompt = await box.inputValue()
      assert.match(prompt, /^只读，/)
      for (const key of ['共识', '关键分歧', '依据不足', '建议']) assert(prompt.includes(key))
      assert.equal(prompt.includes('摘录'), clipped)
      assert(await box.evaluate((el) => el === document.activeElement))
      assert.equal(await suggestion.count(), 0)
      assert.equal(await synthesis.inputValue(), 'codex')
      const current = await state()
      const entry = current.tasks.find((x) => x.id === t.id)
      assert.equal(entry.provider, t.provider)
      assert.equal(entry.access, t.access)
      assert.equal(entry.single, t.single)
      assert.equal(entry.runs.length, clipped ? 6 : count)
      assert.equal(entry.direct.kind, 'synthesis')
      assert.deepEqual(entry.direct.providers, ['codex'])
      assert.equal(await p.locator('.send.stopping').count(), 0)
      return prompt
    }
    if (count === 2) {
      await box.fill('  ')
      assert(await suggestion.isEnabled())
      await suggestion.focus()
      await p.keyboard.press('Enter')
      const prompt = await checkDraft(false)
      await p.locator('.summary-source').filter({ hasText: '来自 Codex · Claude' }).waitFor()
      await p.getByTitle('新建讨论', { exact: true }).click()
      await p.locator('.tab').getByText('新对话').waitFor()
      assert.equal(await suggestion.count(), 0)
      const checkRecipient = async () => {
        await item.waitFor()
        assert.match(await item.getAttribute('title'), / · Codex$/)
        assert.equal(await groupIcon(item).count(), 0)
        assert.equal(await item.locator('img').count(), 0)
      }
      await checkRecipient()
      await p.reload()
      await checkRecipient()
      await item.click()
      await synthesis.waitFor()
      assert.equal(await box.inputValue(), prompt)
      assert.equal(await suggestion.count(), 0)
      await p.getByRole('button', { name: '取消综合' }).click()
      await suggestion.waitFor()
      assert.equal(await box.inputValue(), '')
      await groupIcon(p.locator('.tab')).waitFor()
      // Exactly the same text pasted by a user survives a switch and a reload.
      await box.fill(prompt)
      await suggestion.click()
      await synthesis.selectOption('claude')
      await p.waitForFunction(
        () =>
          document.querySelector('[aria-label="综合模型"]')?.value === 'claude' &&
          !document.querySelector('.cancel-recipients').disabled,
      )
      assert.deepEqual((await state()).tasks.find((x) => x.id === t.id).direct.providers, [
        'claude',
      ])
      await p.reload()
      await synthesis.waitFor()
      assert.equal(await synthesis.inputValue(), 'claude')
      await p.getByRole('button', { name: '取消综合' }).click()
      await suggestion.waitFor()
      assert.equal(await box.inputValue(), prompt)
      await follow.ask({ app, p, box, root, shot, state, earlyEnter })
      // In a real worktree, one failed answer must leave only the retry.
      // Once complete the follow-up stays read-only and requires its own Enter.
      const sample = await p.evaluate(() => window.desk.invoke({ action: 'sample' }))
      await p.reload()
      await p.locator('#task-' + sample.current + '.active').waitFor()
      await box.fill('继续讨论，给出两个 Git 恢复方案。')
      await p.getByTitle('添加附件', { exact: true }).click()
      await earlyEnter(p.locator('.attachment-menu').getByText(label), 'leave')
      await p.locator('.direct-recipients').waitFor()
      await readyAgain.waitFor()
      await checkNote()
      assert(await p.locator('.context-size').evaluate((el) => document.activeElement === el))
      await box.focus()
      await box.dispatchEvent('keydown', {
        key: 'Enter',
        repeat: true,
        bubbles: true,
        cancelable: true,
      })
      await shot('early-compare')
      const beforeSend = (await state()).tasks.find((x) => x.id === sample.current)
      assert.equal(beforeSend.runs.length, 0)
      assert.equal(await box.inputValue(), '继续讨论，给出两个 Git 恢复方案。')
      assert.equal(beforeSend.draft, await box.inputValue())
      await box.press('Enter')
      const retry = p.getByText('重试未完成的步骤', { exact: true })
      await retry.waitFor()
      assert.equal(await suggestion.count(), 0)
      assert.equal(await p.locator('.apply-plan').count(), 0)
      await follow.partial({ p, box, retry })
      fs.writeFileSync(path.join(root, 'last-ready'), '')
      await retry.click()
      await suggestion.waitFor()
      assert.equal(await retry.count(), 0)
      assert.equal(await p.locator('.apply-plan').count(), 0)
      await box.fill('')
      await suggestion.click()
      await synthesis.waitFor()
      const check = await box.inputValue()
      assert.match(check, /^只读，/)
      assert(!fs.existsSync(path.join(root, 'sent-review')))
      await box.press('Enter')
      await p.locator('article').last().getByText('综合意见已生成。', { exact: true }).waitFor()
      assert.equal(await suggestion.count(), 0)
      const now = await state()
      const current = now.tasks.find((x) => x.id === sample.current)
      assert.equal(current.runs.length, 3)
      assert.equal(current.runs.at(-1).mode, '审阅')
      assert(!current.runs.at(-1).native)
      assert(fs.existsSync(path.join(root, 'sent-review')))
      await follow.execute({ p, box, root, shot, state, pid: current.pid })
      assert.deepEqual(errors, [])
      console.log('Partial comparison, retry, read-only Git follow-up and markers OK')
    }
    if (count === 3) {
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].setSize(860, 650),
      )
      await box.fill('对照长答，三种预约方案有哪些边界条件？')
      await p.getByTitle('添加附件', { exact: true }).click()
      await p.locator('.attachment-menu').getByText(label).click()
      await p.locator('.direct-recipients').waitFor()
      await box.press('Enter')
      const marker = p.getByText('用数据库约束保证同一时段只写入一次。示例 16。', {
        exact: true,
      })
      await marker.waitFor()
      await p
        .getByText('把写入放在事务里，并发失败后提示重试。示例 2。', { exact: true })
        .waitFor()
      assert.equal(await jumps.count(), 0)
      // The first turn is complete but its pin action is unavailable while
      // a later group is running. It becomes available again on completion.
      const pin = p.locator('article').first().getByTitle('记到黑板').first()
      await pin.waitFor({ state: 'hidden' })
      // A panel opened from a completed sibling still follows this direct turn.
      const sibling = (await state()).tasks[0].runs.findLast((r) => r.provider === 'codex')
      const opening = app.waitForEvent('window', { timeout: 8000 })
      await p.evaluate((id) => window.desk.openRun(id), sibling.id)
      const panel = await opening
      panel.setDefaultTimeout(8000)
      await panel.locator('nav button').filter({ hasText: 'Claude' }).click()
      fs.writeFileSync(path.join(root, 'preview-ready'), '')
      await panel.locator('.inspect-body .answer').getByText('正在核对预约冲突').waitFor()
      await panel.close()
      await p.bringToFront()
      await box.fill('只讨论支付超时后的处理，列出三家的分歧。')
      await marker.evaluate((el) => el.scrollIntoView({ block: 'center' }))
      const y = (target) => target.evaluate((el) => el.getBoundingClientRect().top)
      await p.waitForFunction(
        () => document.querySelector('.stream').style.overflowAnchor !== 'none',
      )
      const before = await y(marker)
      fs.writeFileSync(path.join(root, 'last-ready'), '')
      await jumps.waitFor()
      await p.locator('.send:not(.stopping)').waitFor()
      await pin.waitFor()
      await p.evaluate(
        () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
      )
      assert(Math.abs((await y(marker)) - before) <= 2, '出现导航后阅读位置发生变化')
      assert(await box.evaluate((el) => el === document.activeElement), '不能从输入框夺走焦点')
      assert.equal(await box.inputValue(), '只讨论支付超时后的处理，列出三家的分歧。')
      assert(await jumps.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      for (const provider of ['Claude', 'Codex', 'Google']) {
        const button = jumps.getByRole('button', { name: provider })
        if (provider === 'Codex') {
          await button.focus()
          await button.press('Enter')
        } else await button.click()
        const target = p.locator('.message:focus')
        assert.equal(await target.locator('.by b').textContent(), provider)
        const offset = (await y(target)) - (await y(jumps))
        assert(offset >= 36 && offset <= 80, '跳转后不能挡住回复 ' + offset)
      }
      await shot('long-compare')
      assert(await suggestion.isEnabled())
      await jumps.getByRole('button', { name: '综合意见' }).waitFor()
      assert.match(await suggestion.getAttribute('title'), /带上草稿/)
      const sections = p.locator('article').last().locator('.message')
      const offsets = () =>
        sections.evaluateAll((all) => all.map((el) => el.getBoundingClientRect().top))
      const positions = await offsets()
      assert.equal(positions.length, 3)
      await earlyEnter(suggestion)
      await synthesis.waitFor()
      await readyAgain.waitFor()
      await p.locator('.summary-source').getByText('已摘录').waitFor()
      assert.equal(await box.inputValue(), '只讨论支付超时后的处理，列出三家的分歧。')
      assert.equal((await state()).tasks[0].runs.length, 6)
      const shifts = (await offsets()).map((top, i) => Math.abs(top - positions[i]))
      assert(
        shifts.length === 3 && shifts.every((d) => d <= 2),
        '准备综合不改变阅读位置 ' + shifts,
      )
      assert(
        await p
          .locator('.summary-source .ellipsis')
          .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      )
      console.log('Summary geometry', await p.evaluate(() => window.devicePixelRatio), shifts)
      await shot('synthesis-draft')
      await p.getByRole('button', { name: '取消综合' }).click()
      await suggestion.waitFor()
      await jumps.getByText('原问题').click()
      assert.match(await p.locator('.question:focus').textContent(), /对照长答/)
      const { detail } = await state()
      assert(detail.log.length > 20000)
      await p.getByTitle('查看下轮上下文').click()
      await p.locator('.context-raw summary').click()
      const preview = p.locator('.float .context-text')
      await preview.waitFor()
      assert.equal(await preview.textContent(), detail.context)
      const recent = detail.context.split('thread-log.md\n').at(-1)
      const sources = ['codex', 'agy', 'claude']
      console.log(
        'Follow-up includes original question and both ends of each answer',
        JSON.stringify({
          length: recent.length,
          question: recent.includes('对照长答，三种预约方案'),
          providers: sources.filter(
            (x) => recent.includes('开头-' + x) && recent.includes('结论-' + x),
          ),
        }),
      )
      assert(recent.length <= 16000)
      assert.equal(recent.split('对照长答，三种预约方案').length, 2)
      for (const source of sources) {
        assert(recent.includes('开头-' + source))
        assert(recent.includes('结论-' + source))
      }
      assert.match(recent, /省略/)
      assert.doesNotMatch(recent, /独立回答用户原始请求/)
      await p.keyboard.press('Escape')
      await preview.waitFor({ state: 'hidden' })
      assert.equal(await box.inputValue(), '只讨论支付超时后的处理，列出三家的分歧。')
      await box.fill('')
      await suggestion.click()
      const prompt = await checkDraft(true)
      await shot('summarize-small')
      await checkContext('综合意见', (await state()).tasks[0].direct.providers)
      assert(
        await p
          .locator('.direct-recipients')
          .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      )
      await p.getByRole('button', { name: '取消综合' }).click()
      await suggestion.waitFor()
      assert.equal(await box.inputValue(), '')
      const focus = '继续讨论，请综合刚才的三份结论。只保留能验证的依据。'
      await box.fill(focus)
      await suggestion.click()
      await synthesis.waitFor()
      assert.equal(await box.inputValue(), focus)
      assert(!fs.existsSync(path.join(root, 'followup.call')))
      await box.press('Enter')
      await p.locator('article').nth(2).locator('.message .prose p').first().waitFor()
      const delivered = fs.readFileSync(path.join(root, 'followup.call'), 'utf8')
      assert(delivered.includes(detail.context) && delivered.includes(focus))
      assert(delivered.includes('按本轮用户要求综合') && !delivered.includes(prompt))
      assert.equal(await jumps.count(), 1)
      assert.equal(await suggestion.count(), 0)
      assert.equal(await groupIcon(p.locator('.tab')).count(), 0)
      await p.waitForFunction(
        () =>
          document.querySelector('.compare-links').getBoundingClientRect().bottom <
          document.querySelector('.stream').getBoundingClientRect().top,
      )
      await p.locator('.send:not(.stopping)').waitFor()
      const sample = await p.evaluate(() => window.desk.invoke({ action: 'sample' }))
      await p.reload()
      await p.locator('#task-' + sample.current + '.active').waitFor()
      const testTask = sample.tasks.find((x) => x.id === sample.current)
      // Reopen a review drafted by versions that used a separate recipient row.
      const review = p.locator('.tools .send-review')
      await review.waitFor()
      await p.evaluate(
        ({ id, version }) =>
          window.desk.invoke({
            action: 'direct',
            value: 'review',
            id,
            recipients: ['codex'],
            version,
          }),
        { id: sample.current, version: sample.detail.version + '/' + (testTask.commit || '') },
      )
      await p.reload()
      const reviewer = p.getByLabel('审阅模型')
      await reviewer.waitFor()
      assert.equal(await note.textContent(), '')
      const original = await reviewer.inputValue()
      await earlyEnter(reviewer)
      await readyAgain.waitFor()
      assert.notEqual(await reviewer.inputValue(), original)
      // The sample edit was created locally and has no named AI writer.
      assert.equal(await p.locator('.review-source').innerText(), '改动来源未记录')
      await checkContext('只读审阅', [await reviewer.inputValue()])
      await checkNote()
      await earlyEnter(p.getByTitle('取消本轮指定'))
      await reviewer.waitFor({ state: 'hidden' })
      await review.waitFor()
      await note.filter({ hasText: /^未发送$/ }).waitFor()
      assert.equal((await state()).tasks.find((x) => x.id === sample.current).runs.length, 0)
      await checkNote()
      assert.equal(await box.inputValue(), testTask.draft)
      await shot('early-cancel')
      await box.press('End')
      await box.press('Shift+Enter')
      assert((await box.inputValue()).includes('\n'))
      assert.equal(await note.textContent(), '')
      await box.fill('核对下最新的变化')
      await review.waitFor()
      // A stale one-click review must not fall back to an ordinary send.
      const changed = path.join(testTask.dir, 'rotation.ts')
      assert.match(fs.realpathSync(changed), /[\\/]smoke-\d+-[0-9a-f]+[\\/]/)
      fs.appendFileSync(changed, '\n// changed externally\n')
      await review.click()
      await p.locator('.error').filter({ hasText: /变化/ }).waitFor()
      assert.equal(await note.textContent(), '')
      assert.equal(await box.inputValue(), '核对下最新的变化')
      assert.equal(await p.locator('.direct-recipients').count(), 0)
      const rejected = (await state()).tasks.find((x) => x.id === sample.current)
      assert(!rejected.direct && !rejected.runs.length)
      console.log(
        'Early Enter, IME, held key, reviewer change, cancellation and stale review OK',
      )
      assert.deepEqual(errors, [])
    }
  } catch (e) {
    await shot('direct-error-' + count).catch(() => {})
    console.error('Evidence', root)
    throw e
  } finally {
    await app.close()
  }
}
exercise(2)
  .then(() => exercise(3))
  .then(() => exercise(3, true))
  .then(() =>
    console.log(
      'Two and three independent answers, review-only permissions and original draft OK',
    ),
  )
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
