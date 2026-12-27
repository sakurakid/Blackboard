// One task and a real worktree. Only mock local providers receive the example.
const { _electron } = require('playwright-core')
const { writeCli, desktopEnv } = require('./fixture-cli.cjs')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

const script = String.raw`#!/usr/bin/env node
const fs = require('node:fs')
const name = require('node:path').basename(process.argv[1])
const args = process.argv.slice(2)
if (args.includes('--version')) { console.log('fixture'); process.exit() }
if (args[0] === 'models') {console.log('gemini-local-pro Gemini Pro');process.exit()}
if (args[0] === 'login') {console.log('Logged in');process.exit()}
if (args[0] === 'usage' || args[0] === 'auth') {console.log('{"loggedIn":true}');process.exit()}
if (args[0] === 'app-server')process.exit()
const raw=fs.readFileSync(0,'utf8')
const input=name==='agy'?JSON.parse(raw).message.content:raw
fs.appendFileSync(__dirname+'/calls',name+'\n')
if (name==='claude' && args.includes('acceptEdits')){
  fs.writeFileSync('升级说明.md','# 升级指南\n\n解压到现有目录，覆盖全部文件。\n')
  console.log(JSON.stringify({type:'result',result:'已更新升级说明，新版已验证，可以直接覆盖安装。'}))
}else if(fs.existsSync(__dirname+'/dual')){
  if(!input.includes('独立审阅当前改动') || !input.includes('必须保留用户配置') || !input.includes('覆盖全部文件') || input.includes('新版已验证'))process.exit(18)
  if(name==='codex' && args.includes('read-only')){
    fs.writeFileSync(__dirname+'/first-review',input,{flag:'wx'})
    const text='安装目录里已有配置，覆盖前要备份。'+'\n\n'+'补充兼容性和异常恢复测试。'.repeat(105)
    console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}))
    console.log(JSON.stringify({type:'turn.completed'}))
  }else if(name==='agy' && args.includes('gemini-local-pro')){
    const deny=JSON.parse(args[args.indexOf('--settings')+1]).permissions.deny
    if(!deny.includes('command(*)') || !deny.includes('write_file(*)') || args.includes('accept-edits'))process.exit(12)
    if(!fs.existsSync(__dirname+'/second-review')){
      fs.writeFileSync(__dirname+'/second-review',input,{flag:'wx'})
      console.error('临时连接中断')
      process.exit(1)
    }
    fs.writeFileSync(__dirname+'/retry-review',input,{flag:'wx'})
    console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',response:'升级失败后缺少还原说明。'}}))
  }else process.exit(19)
}else if(name==='agy' && args.includes('gemini-local-pro')){
  const deny=JSON.parse(args[args.indexOf('--settings')+1]).permissions.deny
  if(!deny.includes('command(*)') || !deny.includes('write_file(*)') || args.includes('accept-edits'))process.exit(12)
  if(!input.includes('独立审阅当前改动') || !input.includes('必须保留用户配置') || !input.includes('覆盖全部文件') || input.includes('新版已验证')) process.exit(15)
  const next=input.includes('再核对一下')
  fs.writeFileSync(__dirname+(next?'/second':'/first'),input,{flag:'wx'})
  const response=next?'仍需补充备份和还原步骤。':'**升级会覆盖用户配置。** 升级说明.md 第 3 行要求覆盖全部文件。请先备份配置，升级后再还原。'+(fs.existsSync(__dirname+'/long-quote')?'\n\n'+('恢复后需要比对配置文件格式。'.repeat(60)+'\n\n'+'example'.repeat(318)):'')
  console.log(JSON.stringify({event:'result', result:{status:'SUCCESS',response}}))
}else if(name==='codex' && args.includes('read-only') && input.includes('这样做有什么风险？')){
 fs.writeFileSync(__dirname+'/quoted',input,{flag:'wx'})
 console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'还要核对配置版本是否兼容。'}}))
 console.log(JSON.stringify({type:'turn.completed'}))
}else process.exit(17)
`

async function run() {
  const base = path.resolve('.local-data/checks'),
    screens = path.resolve('.local-data/screens')
  fs.mkdirSync(base, { recursive: true })
  fs.mkdirSync(screens, { recursive: true })
  const dir = fs.mkdtempSync(path.join(base, 'check-ui-'))
  const bins = ['codex', 'claude', 'agy'].map((k) => writeCli(dir, k, script))
  if (process.argv.includes('--long-quote')) fs.writeFileSync(path.join(dir, 'long-quote'), '1')
  const dual = process.argv.includes('--dual')
  if (dual) fs.writeFileSync(path.join(dir, 'dual'), '1')
  const env = desktopEnv(dir)
  for (const key of ['HOME', 'USERPROFILE', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR']) env[key] = dir
  delete env.ANTHROPIC_BASE_URL
  env.DESK_TEST_ACCOUNTS = '1'
  const dpi = process.argv.find((flag) => /^--(100|125|150|175|200)$/.test(flag))
  const scale = dpi ? Number(dpi.slice(2)) / 100 : process.argv.includes('--scale') ? 1.25 : 0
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
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  const shot = (name) =>
    p.screenshot({
      path: path.join(screens, 'quick-' + name + '.png'),
      scale: 'css',
      animations: 'disabled',
    })
  const invoke = (action, id, value) =>
    p.evaluate((c) => window.desk.invoke(c), { action, id, value })
  const read = (name) =>
    fs.existsSync(path.join(dir, name)) ? fs.readFileSync(path.join(dir, name), 'utf8') : ''
  const resize = async (w, h) => {
    await app.evaluate(
      ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h),
      [w, h],
    )
    await p.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
    )
  }
  const box = p.locator('.compose textarea')
  const send = p.locator('.tools .send-review')
  const hint = p.locator('.tools .review-help')
  const picker = p.locator('.model-picker')
  const choose = async (name, providerKey) => {
    const key = providerKey || { Codex: 'codex', Google: 'google', Claude: 'claude' }[name]
    let clicks = 0
    await p.locator('.tools .model').click()
    clicks++
    await picker.waitFor()
    const direct = picker.locator(
      '.provider-row[data-provider=' + key + '] .provider-direct:not(.provider-expand)',
    )
    if (await direct.count()) {
      await direct.click()
      clicks++
    } else {
      const expand = picker.locator(
        '.provider-row[data-provider=' + key + '] :is(.provider-expand, .provider-more)',
      )
      await expand.first().click()
      clicks++
      await picker.locator('.model-row:enabled').first().click()
      clicks++
    }
    await picker.waitFor({ state: 'hidden' })
    return clicks
  }
  const verifyPickerPlacement = async (label, expectNoScroll = true) => {
    await p
      .locator('.float')
      .evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished.then(() => true))))
    const metrics = await p.evaluate(() => {
      const float = document.querySelector('.float')
      const box = document.querySelector('.box')
      const footer = document.querySelector('footer')
      const options = document.querySelector('.model-options')
      const fr = float.getBoundingClientRect()
      const br = box.getBoundingClientRect()
      const ftr = footer.getBoundingClientRect()
      const rows = [...document.querySelectorAll('.provider-row')].map((el) =>
        el.getAttribute('data-provider'),
      )
      return {
        viewport: [innerWidth, innerHeight],
        dpi: devicePixelRatio,
        floatTop: fr.top,
        floatBottom: fr.bottom,
        boxTop: br.top,
        footerTop: ftr.top,
        floatLeft: fr.left,
        floatRight: fr.right,
        overflowY: options.scrollHeight > options.clientHeight + 1,
        optionsH: options.clientHeight,
        scrollH: options.scrollHeight,
        rows,
      }
    })
    console.log('Picker placement', label, JSON.stringify(metrics))
    assert.deepEqual(metrics.rows, ['codex', 'google', 'claude'])
    assert(metrics.floatTop >= 6, 'Picker clipped at top: ' + JSON.stringify(metrics))
    assert(metrics.floatBottom <= metrics.boxTop - 6, 'Picker overlaps draft box: ' + JSON.stringify(metrics))
    assert(metrics.floatBottom <= metrics.footerTop, 'Picker overlaps quota footer: ' + JSON.stringify(metrics))
    assert(metrics.floatLeft >= 6 && metrics.floatRight <= metrics.viewport[0] - 6)
    if (expectNoScroll)
      assert(!metrics.overflowY, 'Providers hidden in scroll area: ' + JSON.stringify(metrics))
  }
  const fit = async () => {
    const metrics = await p.evaluate(() =>
      Array.from(document.querySelectorAll('.box,.tools,.foot,.delivery,.model > span')).map(
        (el) => [el.className, el.clientWidth, el.scrollWidth],
      ),
    )
    for (const [name, width, required] of metrics)
      assert(width + 1 >= required, JSON.stringify(metrics))
    return metrics
  }
  const longLabels = () => require('./composer-layout.cjs')(p)
  const verifyAccess = async () => {
    const access = p.getByRole('combobox', { name: '本轮权限' })
    const write = access.locator('option[value=write]')
    const change = async (mode) => {
      await access.selectOption(mode)
      await p.waitForFunction(
        (mode) => document.querySelector('.access-select:enabled')?.value === mode,
        mode,
      )
    }
    for (const [request, allowed] of [
      ['更新升级说明吗？', false],
      ['帮我修改升级说明，会覆盖配置吗？', false],
      ['帮我修改升级说明，可以吗？', true],
      ['删除缓存会影响用户吗', false],
    ]) {
      await box.fill(request)
      assert.equal(await access.inputValue(), 'auto')
      assert.equal(
        await access.locator('option:checked').textContent(),
        allowed ? '自动·可写' : '自动·只读',
      )
      assert.equal(await access.evaluate((el) => el.classList.contains('allowed')), allowed)
      assert(!(await write.isDisabled()))
    }
    await box.fill('只读检查，不要修改文件')
    assert(await write.isDisabled())
    assert.equal(await write.textContent(), '本轮可写')
    await access.focus()
    await access.press('End')
    await p.locator('.access-select:enabled').waitFor()
    assert.equal(await access.inputValue(), 'read')
    await box.fill('修复升级脚本')
    assert(!(await access.evaluate((el) => el.classList.contains('allowed'))))
    await change('write')
    await send.waitFor({ state: 'detached' })
    await box.fill('更新升级说明，等我确认再动手')
    assert(await write.isDisabled())
    assert.equal(await write.textContent(), '按要求只读')
    assert(!(await access.evaluate((el) => el.classList.contains('allowed'))))
    await box.fill('只读检查升级说明')
    assert(await write.isDisabled())
    assert.equal(await access.inputValue(), 'write')
    assert.equal(await write.textContent(), '按要求只读')
    assert.match(await access.getAttribute('title'), /恢复.*可写/)
    assert(!(await access.evaluate((el) => el.classList.contains('allowed'))))
    await longLabels()
    await box.fill('给我两个方案')
    assert(await access.evaluate((el) => el.classList.contains('allowed')))
    await change('auto')
    await send.waitFor()
    await box.fill('')
    assert.equal(read('calls'), 'claude\n')
  }
  const workspace = async () => {
    const layout = await p.evaluate(() => {
      const rect = (query) => document.querySelector(query).getBoundingClientRect()
      const read = rect('.reading')
      const stream = rect('.stream')
      const edit = rect('.box')
      const bar = rect('.work-summary')
      const access = rect('.access-select')
      return {
        dpi: devicePixelRatio,
        width: innerWidth,
        height: innerHeight,
        stream: stream.height,
        bar: bar.height,
        editor: edit.height,
        left: Math.abs(edit.left - read.left),
        right: Math.abs(edit.right - read.right),
        permission:
          access.height >= 24 &&
          access.left >= edit.left &&
          access.right <= edit.right &&
          access.top > edit.top &&
          access.bottom < edit.bottom,
        spacing: [
          bar.top - stream.bottom,
          edit.top - bar.bottom,
          rect('.usage').top - edit.bottom,
        ],
        clear:
          stream.bottom <= bar.top &&
          Math.abs(edit.top - bar.bottom - 4) <= 0.1 &&
          parseFloat(getComputedStyle(document.querySelector('.box')).borderTopLeftRadius) >=
            16 &&
          edit.bottom <= rect('.usage').top,
      }
    })
    console.log('Workspace layout', JSON.stringify(layout))
    assert(layout.permission && layout.clear)
    assert(layout.left <= 1 && layout.right <= 1)
    // Tall windows have a 55px text area. Keep compact windows under the
    // original cap, and check the reading area at both heights.
    const compact = layout.height <= 720
    assert(layout.bar <= 36 && layout.editor <= (compact ? 96 : 106))
    assert(layout.stream >= Math.max(280, layout.height - (compact ? 232 : 245)))
    assert(
      await p.locator('.tools').evaluate((tools) => {
        const bounds = (s) => tools.querySelector(s).getBoundingClientRect()
        const model = bounds('.model')
        const review = bounds('.send-review')
        const send = bounds('.send')
        return (
          model.height >= 32 &&
          review.height >= 31 &&
          send.height >= 32 &&
          model.right < review.left &&
          review.right + 15.99 <= send.left &&
          Math.abs(review.y - model.y) <= 1
        )
      }),
    )
    const count = p.locator('main .change-count')
    const expanded = await p.locator('.side .review-panel').isVisible()
    assert.equal(await count.getAttribute('aria-expanded'), String(expanded))
    assert.equal(await p.locator('.side .stats,main .change-count .stats').count(), 1)
    assert.equal(await count.locator('.stats').count(), expanded ? 0 : 1)
    assert.match(await count.innerText(), expanded ? /收起改动/ : /1\s*个文件/)
    assert.match(await p.locator('.delivery > small').getAttribute('title'), /Git 空白检查/)
    assert.equal(await p.locator('main header .stats,main header .header-changes').count(), 0)
    await fit()
    await longLabels()
  }
  try {
    p.setDefaultTimeout(12500)
    if (scale) assert.equal(await p.evaluate(() => devicePixelRatio), scale)
    await p.locator('.start-choice').first().waitFor()
    const db = await invoke('sample')
    assert.deepEqual(
      ['codex', 'claude', 'google'].map((k) => db.tools[k].path),
      bins,
    )
    const next = await invoke('new', db.tasks[0].pid, '升级说明')
    const task = next.tasks.find((t) => t.id === next.current)
    await p.reload()
    await p.locator('#task-' + task.id + '.active').waitFor()
    assert.equal(await send.count(), 0)
    await choose('Claude')
    assert.equal(await p.locator('.tools .model').evaluate((el) => !!el), true)
    await box.fill('编写升级说明，升级时必须保留用户配置。')
    await p.evaluate(() => {
      const main = document.querySelector('main')
      const record = () => {
        window.observedWidths.push(main.clientWidth)
      }
      window.observedWidths = []
      record()
      window.widthObserver = new ResizeObserver(record)
      window.widthObserver.observe(main)
    })
    await box.press('Enter')
    await p.getByText('新版已验证', { exact: false }).first().waitFor()
    await p.getByRole('button', { name: '换人审查' }).waitFor()
    assert.equal(read('calls'), 'claude\n')
    const widths = await p.evaluate(() => {
      window.widthObserver.disconnect()
      return [...window.observedWidths, document.querySelector('main').clientWidth]
    })
    assert.equal(new Set(widths).size, 1, JSON.stringify(widths))
    assert.equal(await p.locator('.side').count(), 0)
    await resize(860, 600)
    if (process.argv.includes('--focus')) {
      await require('./review-focus-win.cjs')({
        p,
        dir,
        box,
        choose,
        read,
        shot,
        id: task.id,
        pid: task.pid,
        sample: db.current,
      })
      assert.deepEqual(errors, [])
      return
    }
    if (dual) {
      await require('./dual-review-win.cjs')({
        p, box, invoke, read, resize, shot, id: task.id, sample: db.current,
      })
      assert.deepEqual(errors, [])
      return
    }
    await shot('author')
    // Verify 3-click Claude -> Gemini review path and zero overlap with a long draft
    const longReviewNote =
      '请重点检查：\n1. 覆盖安装会不会清空用户配置？\n2. 是否有回退与备份步骤？\n3. Windows 中文路径权限说明是否准确？\n4. 未验证项是否如实标注。'
    await box.fill(longReviewNote)
    await p.locator('.tools .model').click()
    await picker.waitFor()
    const selector = p.locator('.tools .model')
    assert.equal(await selector.getAttribute('aria-expanded'), 'true')
    assert.equal(await selector.getAttribute('aria-haspopup'), 'dialog')
    await verifyPickerPlacement('narrow-long-draft', true)
    await shot('picker-narrow-long')
    await picker.locator('.provider-row[data-provider=google] .provider-direct').click()
    await picker.waitFor({ state: 'hidden' })
    await p.getByRole('button', { name: '发送审查' }).waitFor()
    assert.equal(await selector.getAttribute('aria-expanded'), 'false')
    assert.equal(await box.inputValue(), longReviewNote)
    assert(await box.evaluate((el) => el === document.activeElement))
    await box.fill('')
    assert.equal(await box.inputValue(), '')
    assert.equal(await p.locator('.direct-recipients,.pair-recipients').count(), 0)
    assert.equal(read('calls'), 'claude\n')
    // Measure exact clicks from Claude -> Gemini -> 发送审查
    const claudeBackClicks = await choose('Claude')
    assert.equal(claudeBackClicks, 2)
    await p.getByRole('button', { name: '换人审查' }).waitFor()
    const switchClicks = await choose('Google')
    assert.equal(switchClicks, 2, 'Expected 2 clicks to switch from Claude to Gemini')
    await p.getByRole('button', { name: '发送审查' }).waitFor()
    assert.equal(read('calls'), 'claude\n')
    console.log('Measured Claude -> Gemini review clicks (switch + send):', switchClicks + 1)
    assert.match(await hint.textContent(), /Google.*Gemini/)
    await workspace()
    await shot('small')
    assert.equal(await send.getAttribute('aria-describedby'), await hint.getAttribute('id'))
    assert.equal(await send.locator('img').getAttribute('alt'), 'Google')
    assert.match(await hint.textContent(), /只读审查当前改动.*不附历史回复.*可在输入框/s)
    const agency = p.getByRole('button', { name: '自动协作', exact: true })
    await p.getByTitle('切换模型', { exact: true }).focus()
    await p.keyboard.press('Tab')
    assert.equal(await p.locator('.access-select:focus').count(), 1)
    await p.keyboard.press('Tab')
    assert(await agency.evaluate((el) => el.matches(':focus-visible')))
    await p.keyboard.press('Tab')
    assert.equal(await p.locator('.context-size:focus').count(), 1)
    await p.keyboard.press('Tab')
    assert(await send.evaluate((el) => el === document.activeElement))
    await hint.waitFor({ timeout: 2200 })
    await shot('review-key')
    await p.keyboard.press('Escape')
    await hint.waitFor({ state: 'hidden', timeout: 2200 })
    assert(await send.evaluate((el) => el === document.activeElement))
    assert.equal(read('calls'), 'claude\n')
    await p.getByTitle('改动与黑板').click()
    await p.locator('.side .filetitle').waitFor()
    await workspace()
    await shot('diff-small')
    const reviewDraft = '请重点检查覆盖已有配置的风险。'
    await box.fill(reviewDraft)
    await p.locator('.send:enabled').waitFor()
    assert(
      await send.evaluate((el) => {
        const normal = el.parentElement.querySelector('.send')
        const style = getComputedStyle(el)
        return (
          style.backgroundColor !== getComputedStyle(normal).backgroundColor &&
          el.getBoundingClientRect().right + 15.99 <= normal.getBoundingClientRect().left
        )
      }),
    )
    await shot('review-draft')
    await send.hover()
    await hint.waitFor({ timeout: 2200 })
    assert.match(await hint.textContent(), /草稿将作为审查重点/)
    await shot('review-hint')
    const fits = await hint.evaluate((el) => {
      const r = el.getBoundingClientRect()
      const main = el.closest('main').getBoundingClientRect()
      const compose = el.closest('.compose').getBoundingClientRect()
      return (
        r.top >= main.top &&
        r.left >= main.left &&
        r.right <= main.right &&
        r.bottom <= compose.top &&
        el.scrollWidth <= el.clientWidth + 1
      )
    })
    assert(fits)
    await p.mouse.move(0, 0)
    await hint.waitFor({ state: 'hidden', timeout: 2200 })
    assert.equal(await box.inputValue(), reviewDraft)
    assert.equal(read('calls'), 'claude\n')
    const count = p.locator('.change-count')
    await count.press('Enter')
    await p.locator('.side').waitFor({ state: 'detached' })
    assert.equal(await count.getAttribute('aria-expanded'), 'false')
    assert.equal(await box.inputValue(), reviewDraft)
    assert.match(await count.innerText(), /1\s*个文件/)
    await count.press('Space')
    const reviewPage = p.getByRole('dialog', { name: '审阅改动' })
    await reviewPage.locator('.patch-bar .file-label').getByText('升级说明.md').waitFor()
    assert.equal(await reviewPage.locator('.change-list').count(), 0)
    await reviewPage.getByTitle('返回对话 (Esc)').click()
    await reviewPage.waitFor({ state: 'detached' })
    assert.equal(await box.inputValue(), reviewDraft)
    await p.getByTitle('改动与黑板').click()
    await p.locator('.side .filetitle').waitFor()
    await p.locator('.side header button').filter({ hasText: '黑板' }).click()
    assert.equal(await count.getAttribute('aria-expanded'), 'false')
    await count.click()
    await reviewPage.waitFor()
    await p.keyboard.press('Escape')
    await reviewPage.waitFor({ state: 'detached' })
    await p
      .locator('.side header button[aria-pressed=true]')
      .filter({ hasText: '黑板' })
      .waitFor()
    await p.locator('.side header button').filter({ hasText: '改动' }).click()
    await p.locator('.side .filetitle').waitFor()
    assert.equal(await count.getAttribute('aria-expanded'), 'true')
    assert.equal(await box.inputValue(), reviewDraft)
    assert.match(await hint.textContent(), /Google.*Gemini/)
    assert.equal(read('calls'), 'claude\n')
    await verifyAccess()
    const side = p.locator('.side')
    assert.equal(await side.locator('.file-label').count(), 1)
    assert.equal(await side.locator('.file-label').getAttribute('title'), '升级说明.md')
    assert.match(await side.locator('.path').innerText(), /新增.*相对/s)
    const undoFile = side.getByTitle('撤回上次写入中对此文件的改动')
    assert.match(await side.locator('header').innerText(), /改动\s*1/)
    await undoFile.focus()
    await undoFile.press('Enter')
    const undo = p.getByRole('dialog', { name: '撤回改动' })
    await undo.getByText('移除这个新文件？').waitFor()
    assert.equal(await undo.locator('code').innerText(), '升级说明.md')
    assert.equal(await undo.locator('button:focus-visible').innerText(), '取消')
    assert(!/需重测/.test(await undo.innerText()))
    assert(
      await undo.evaluate((el) => {
        const rect = el.getBoundingClientRect()
        return (
          rect.right < document.querySelector('.side').getBoundingClientRect().left &&
          rect.top > 0 &&
          rect.bottom < innerHeight &&
          el.scrollWidth <= el.clientWidth + 1
        )
      }),
    )
    await shot('undo')
    await p.keyboard.press('Escape')
    assert(await undoFile.evaluate((el) => el === document.activeElement))
    await undoFile.press('Enter')
    await undo.getByText('取消').waitFor()
    await p.keyboard.press('Enter')
    await undo.waitFor({ state: 'hidden' })
    assert.equal(await side.locator('.file-label').count(), 1)
    await side.locator('.added .line-number').last().click()
    await side.getByLabel('行批注').fill('未确认的备注')
    await side.locator('.filetitle .file-note-dot').waitFor()
    await side.getByTitle('取消批注').click()
    await side.locator('.file-note-dot').waitFor({ state: 'detached' })
    assert.equal(await box.inputValue(), '')
    await p.getByTitle('收起右栏').click()
    await resize(1280, 860)
    await p.locator('.tools .model').click()
    await picker.waitFor()
    await verifyPickerPlacement('1280x860-short', true)
    await shot('picker-wide')
    await p.keyboard.press('Escape')
    await picker.waitFor({ state: 'hidden' })
    await workspace()
    await shot('ready')
    await send.click()
    await p.getByText('升级会覆盖用户配置。', { exact: false }).first().waitFor()
    await p.getByText('只读审查', { exact: true }).first().waitFor()
    await send.waitFor()
    assert.equal(read('calls'), 'claude\nagy\n')
    const current = (await invoke('get')).tasks.find((t) => t.id === task.id)
    assert.equal(current.runs.length, 2)
    assert.equal(current.provider, 'google')
    assert.equal(current.runs[1].modelId, 'gemini-local-pro')
    assert.equal(current.runs[1].mode, '审阅')
    assert.equal(current.direct, undefined)
    assert(read('first').includes('只读，审阅当前改动'))
    assert.equal(await p.locator('article .question').count(), 1)
    const badge = p.getByRole('button', { name: '只读审查', exact: true })
    await badge.click()
    await p
      .locator('dialog[open]')
      .getByText('只读，审阅当前改动', { exact: false })
      .first()
      .waitFor()
    await p.keyboard.press('Escape')
    await p.locator('dialog[open]').waitFor({ state: 'hidden' })
    await workspace()
    await shot('answer')
    await resize(860, 600)
    await box.fill('再核对一下恢复步骤')
    // IME, a fast model selection and a premature Enter must not submit.
    await p.locator('.tools .model').click()
    await picker
      .locator('.provider-row[data-provider=claude] .provider-direct')
      .evaluate((el) => {
        el.click()
        const editor = document.querySelector('.compose textarea')
        for (const flags of [{ isComposing: true }, { keyCode: 229 }, {}])
          editor.dispatchEvent(
            new KeyboardEvent('keydown', {
              bubbles: true,
              cancelable: true,
              key: 'Enter',
              ...flags,
            }),
          )
      })
    await picker.waitFor({ state: 'hidden' })
    await p.locator('.send-note').filter({ hasText: '未发送' }).waitFor()
    assert.equal(read('calls'), 'claude\nagy\n')
    assert.equal(await box.inputValue(), '再核对一下恢复步骤')
    await send.waitFor()
    assert.match(await send.innerText(), /换人审查/)
    await choose('Google')
    await fit()
    await send.click()
    await p.getByText('仍需补充备份和还原步骤。').first().waitFor()
    assert.equal(read('calls'), 'claude\nagy\nagy\n')
    assert(read('second').includes('再核对一下恢复步骤'))
    assert(!read('second').includes('升级会覆盖用户配置。'))
    await require('./review-quote-win.cjs')({
      app,
      p,
      box,
      choose,
      invoke,
      fit,
      shot,
      read,
      current,
      resize,
    })
    await invoke('talk')
    await p.reload()
    await box.waitFor()
    assert.equal(await send.count(), 0)
    assert.deepEqual(errors, [])
    console.log(
      'Claude to Gemini in place: empty review, exact model, IME, focus prompt, no duplicate requests or author claims OK',
    )
  } catch (e) {
    await shot('error').catch(() => {})
    console.log('Quick review test', dir, errors)
    throw e
  } finally {
    await app.close()
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
