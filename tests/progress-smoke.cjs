// A real project, two tasks and two inspector windows. Only synthetic replies
// are used. Each progress event waits for the test to release it separately.
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const { setTimeout: wait } = require('node:timers/promises')
const { _electron } = require('playwright-core')
const { desktopEnv, writeCli } = require('./fixture-cli.cjs')

const base = path.resolve('.local-data/checks')
const mock = [
  '#!/usr/bin/env node',
  'if(process.argv.includes("--version")){console.log("fixture");process.exit()}',
  'const fs=require("node:fs"),raw=fs.readFileSync(0,"utf8")',
  'const emit=x=>console.log(JSON.stringify(x))',
  'function finish(text){emit({type:"item.completed",item:{type:"agent_message",text}});emit({type:"turn.completed"})}',
  'const closing=raw.includes("升级时怎么保留我的本地配置")?"ok":raw.match(/收尾预览 (exit|cancel|fail)/)?.[1]',
  'if(raw.includes("只读，重新查看"))finish("再次检查完成。")',
  'else if(closing){',
  '  finish(closing==="ok"?"先备份本地配置。更新程序时保留配置目录，首次启动后再核对账号、快捷键和项目列表。":"建议先备份，再覆盖安装。 token=NOT_FOR_DISPLAY")',
  '  const deadline=Date.now()+20000',
  '  function waitFor(key,fn){',
  '    if(Date.now()>=deadline)process.exit(3)',
  '    if(!fs.existsSync(__dirname+"/"+key))return setTimeout(()=>waitFor(key,fn),20)',
  '    fn()',
  '  }',
  '  waitFor(closing,()=>{',
  '    if(closing==="exit")process.exitCode=2',
  '    if(closing==="fail"){emit({type:"turn.failed"});waitFor("late-close",()=>{})}',
  '  })',
  '}',
  'else if(raw.includes("手动收尾")){emit({type:"response.output_text.delta",delta:"等待停止 [检查文档](notes.md) token=LOCAL_FIXTURE_ONLY"});setTimeout(()=>process.exit(1),20000)}',
  'else if(!raw.includes("验收流"))finish("第一次检查完成。")',
  'else {',
  ' let i=1',
  ' function next(){',
  '   if(!fs.existsSync(__dirname+"/step-"+i))return setTimeout(next,30)',
  '   if(i<=4)emit({type:"response.output_text.delta",delta:"片段"+i+"。"+(i===4?" token=LOCAL_FIXTURE_ONLY":"")})',
  '   else if(i<=8)emit({type:"item.started",item:{type:"command_execution",command:"cat part-"+i+".ts"}})',
  '   else return finish("当前步骤已完成。")',
  '   i++; next()',
  ' }',
  ' next()',
  '}',
].join('\n')

async function run() {
  fs.mkdirSync(base, { recursive: true })
  const dir = fs.mkdtempSync(path.join(base, 'progress-'))
  const cli = writeCli(dir, 'codex', mock)
  for (const tool of ['claude', 'agy']) writeCli(dir, tool, mock)
  const env = desktopEnv(dir)
  const app = await _electron.launch({
    args: env.DESK_APP ? [] : ['.'],
    executablePath: env.DESK_APP,
    env,
    timeout: 25000,
  })
  try {
    const p = await app.firstWindow()
    p.setDefaultTimeout(10000)
    const db = () => p.evaluate(() => window.desk.invoke({ action: 'get' }))
    const box = p.locator('.compose textarea')
    const open = async (id) => {
      const opening = app.waitForEvent('window', { timeout: 8000 })
      await p.evaluate((id) => window.desk.openRun(id), id)
      const panel = await opening
      panel.setDefaultTimeout(8000)
      await panel.locator('.inspector').waitFor()
      return panel
    }
    const send = async (text) => {
      await box.fill(text)
      await box.press('Enter')
    }
    await p.locator('.open-project').waitFor()
    const sample = await p.evaluate(() => window.desk.invoke({ action: 'sample' }))
    assert.equal(sample.tools.codex.path, cli)
    await p.reload()
    await p.getByTitle('在当前项目新建对话').click()
    await p.locator('.tab').getByText('新对话').waitFor()
    await send('只读，请列出配置核对方案')
    await p.getByText('第一次检查完成。', { exact: true }).waitFor()
    const task = async () => {
      const state = await db()
      return state.tasks.find((t) => t.id === state.current)
    }
    await p.getByText('按方案开发', { exact: true }).click()
    assert.equal(await box.inputValue(), '请实现上面的方案，并验证改动。')
    assert.equal((await task()).runs.length,1)
    const previous = await open((await task()).runs[0].id)
    await send('只读，验收流')
    await p.locator('.send.stopping').waitFor()
    const running = await task()
    const active = await open(running.runs.at(-1).id)
    // While the provider is silent, keep the current action and timer legible
    // without continuously repainting the main thread or the inspector.
    for (const panel of [p, active]) {
      const status = panel.locator('.work-status')
      await status.waitFor()
      for (const reducedMotion of ['no-preference', 'reduce']) {
        await panel.emulateMedia({ reducedMotion })
        assert(await status.evaluate((el) => {
          const style = getComputedStyle(el)
          return el.textContent.trim() && style.color !== 'rgba(0, 0, 0, 0)' &&
            el.getAnimations({ subtree: true }).length === 0
        }))
      }
    }
    await p.locator('.working small').filter({ hasText: /\d+ 秒/ }).waitFor()
    assert(await p.locator('.send.stopping').isVisible())
    const row = (id) => p.locator('#task-' + id)
    await box.fill('检查的草稿')
    const toOther = async () => {
      await row(sample.current).click()
      await p.waitForFunction(
        (id) => document.getElementById('task-' + id)?.classList.contains('active'),
        sample.current,
      )
    }
    assert.equal(await p.locator('.side').count(), 0)
    await toOther()
    assert.equal(await p.locator('.side').count(), 0)
    await p.getByTitle('改动与黑板').click()
    await p.locator('.side header button').filter({ hasText: '黑板' }).click()
    const board = p.locator('.side header [aria-pressed=true]')
    await box.fill('前台任务的草稿')
    const windows = [p, previous, active]
    for (const w of windows)
      await w.evaluate(() => {
        window.signals = 0
        window.previews = []
        window.desk.subscribe((_lost, frame) => {
          window.signals++
          if (frame) window.previews.push(frame)
        })
      })
    const counts = () => Promise.all(windows.map((w) => w.evaluate(() => window.signals)))
    const next = async (n) => {
      if (n <= 4) await wait(250)
      fs.writeFileSync(path.join(dir, 'step-' + n), 'go')
      if (n <= 4)
        await active
          .locator('.inspect-body .answer')
          .getByText('片段' + n, { exact: false })
          .waitFor()
      else if (n <= 8)
        await active
          .locator('.tool-actions')
          .getByText('读取 part-' + n + '.ts')
          .waitFor()
    }
    for (let n = 1; n <= 3; n++) await next(n)
    await row(running.id).locator('.task-indicator').filter({ hasText: '执行中' }).waitFor()
    assert.equal(await box.inputValue(), '前台任务的草稿')
    const background = await counts()
    assert.match(await board.textContent(), /黑板/)
    await row(running.id).click()
    await p.locator('.answer.streaming').getByText('片段3', { exact: false }).waitFor()
    assert.equal(await p.locator('.work-status').count(), 0)
    const cursor = p.locator('.answer.streaming .prose > *:last-child')
    assert.equal(await cursor.evaluate((el) => getComputedStyle(el, '::after').animationName), 'none')
    for (const panel of [p, active]) await panel.emulateMedia({ reducedMotion: 'no-preference' })
    assert.equal(await cursor.evaluate((el) => getComputedStyle(el, '::after').animationName), 'pulse')
    assert.equal(await box.inputValue(), '检查的草稿')
    await next(4)
    await p.locator('.answer.streaming').getByText('片段4', { exact: false }).waitFor()
    const foreground = await counts()
    assert.equal(await p.locator('.side').count(), 0)
    await toOther()
    for (let n = 5; n <= 8; n++) await next(n)
    const actions = await counts()
    assert.equal(await box.inputValue(), '前台任务的草稿')
    await next(9)
    await active
      .locator('.inspect-body')
      .getByText('当前步骤已完成。', { exact: true })
      .waitFor()
    await row(running.id).locator('.unread-dot').waitFor()
    assert.match(await board.textContent(), /黑板/)
    await p.keyboard.down('Control')
    await p.keyboard.press('Tab')
    await p.locator('.switch-row[aria-selected=true] .unread-dot').waitFor()
    assert.equal((await task()).id, sample.current)
    await p.keyboard.press('Escape')
    await p.keyboard.up('Control')
    await p.locator('.task-switcher').waitFor({ state: 'detached' })
    await row(running.id).locator('.unread-dot').waitFor()
    assert.equal(await box.inputValue(), '前台任务的草稿')
    await row(running.id).click()
    await p.getByText('当前步骤已完成。', { exact: true }).waitFor()
    await previous.getByText('第一次检查完成。', { exact: true }).waitFor()
    assert.equal(await box.inputValue(), '检查的草稿')
    const final = await counts()
    console.log(
      'Progress notifications [main, other inspector, active inspector]',
      JSON.stringify({ background, foreground, actions, final }),
    )
    const live = running.runs.at(-1)
    assert.deepEqual(await Promise.all(windows.map((w) => w.evaluate(() => window.previews))), [
      [
        {
          task: running.id,
          root: live.dispatch?.planner?.id ?? live.dispatch?.id ?? live.id,
          run: live.id,
          sequence: 4,
          text: '片段1。片段2。片段3。片段4。 token=[已隐藏]',
        },
      ],
      [],
      [],
    ])
    assert.deepEqual(background, [0, 0, 3])
    assert.deepEqual(foreground, [1, 0, 4])
    assert.deepEqual(actions, [1, 0, 8])
    assert(
      final.every((n, i) => n > actions[i]),
      '最终结果应刷新全部窗口',
    )
    await send('只读，手动收尾')
    await p.locator('.answer.streaming').getByText('等待停止').waitFor()
    const stopped = await open((await task()).runs.at(-1).id)
    await stopped.locator('.answer').getByText('等待停止').waitFor()
    await box.fill('停止后仍保留')
    await p.locator('.send.stopping').click()
    await stopped.locator('.inspect-body .gold').filter({ hasText: '停止' }).waitFor()
    await p.locator('.send:not(.stopping)').waitFor()
    assert.equal((await task()).runs.at(-1).state, '已中断')
    assert.equal(await box.inputValue(), '停止后仍保留')
    await assert.rejects(
      p.evaluate(
        (id) => window.desk.invoke({ action: 'inspect', id }),
        (await task()).runs.at(-1).id,
      ),
      /请在步骤窗口/,
    )
    const fragment = stopped.locator('.interrupted-reply')
    await fragment.locator('summary').filter({ hasText: '未完成的回复' }).waitFor()
    assert(!(await fragment.locator('pre').isVisible()))
    await fragment.locator('summary').click()
    assert.equal(
      await fragment.locator('pre').innerText(),
      '等待停止 [检查文档](notes.md) token=[已隐藏]',
    )
    assert.equal(await fragment.locator('a,button').count(), 0)
    assert(!(await p.locator('main').innerText()).includes('等待停止'))
    assert(!JSON.stringify(await task()).includes('等待停止'))
    const captureDir = path.resolve('.local-data/screens')
    fs.mkdirSync(captureDir, { recursive: true })
    await stopped.screenshot({
      path: path.join(captureDir, 'interrupted-preview.png'),
      scale: 'css',
      animations: 'disabled',
    })
    console.log('Stopped turn and inspector agree, draft OK')
    const release = (name) => fs.writeFileSync(path.join(dir, name), 'go')
    let cancelledPanel
    for (const kind of ['ok', 'exit', 'fail', 'cancel']) {
      await p.locator('aside .talk').click()
      await p.locator('.tab').getByText('新对话').waitFor()
      const text =
        kind === 'ok'
          ? '先备份本地配置。更新程序时保留配置目录，首次启动后再核对账号、快捷键和项目列表。'
          : '建议先备份，再覆盖安装。 token=[已隐藏]'
      await send(
        kind === 'ok'
          ? '升级时怎么保留我的本地配置？'
          : '只读，如何避免升级覆盖配置？收尾预览 ' + kind,
      )
      const pending = p.locator('.message').filter({ has: p.locator('.answer.streaming') })
      await pending.getByText('预览', { exact: true }).waitFor()
      await pending.locator('.answer').filter({ hasText: text }).waitFor()
      const before = await task()
      const run = before.runs.at(-1)
      assert.equal(run.state, '执行中')
      assert.equal(run.answer, '')
      assert.equal(run.preview, text)
      assert.equal(await pending.getByTitle('记到黑板').count(), 0)
      assert.equal(await pending.getByText('沿这条继续').count(), 0)
      assert(!JSON.stringify(before).includes('NOT_FOR_DISPLAY'))
      const draft = '如果启动失败，怎么恢复到上一版？'
      await box.fill(draft)
      if (kind === 'ok') {
        const screens = path.resolve('.local-data/screens')
        fs.mkdirSync(screens, { recursive: true })
        await p.screenshot({
          path: path.join(screens, 'reply-preview.png'),
          scale: 'css',
          animations: 'disabled',
        })
        await toOther()
        assert.equal(await p.locator('.answer.streaming').count(), 0)
        await row(before.id).click()
        await pending.waitFor()
        assert.equal(await box.inputValue(), draft)
      }
      if (kind === 'cancel') await p.locator('.send.stopping').click()
      else release(kind)
      if (kind === 'fail') {
        await pending.waitFor({ state: 'detached' })
        assert.equal((await task()).runs.at(-1).state, '执行中')
        assert(await p.locator('.send.stopping').isVisible())
        release('late-close')
      }
      await p.locator('.send:not(.stopping)').waitFor()
      const done = (await task()).runs.at(-1)
      assert.equal(done.state, kind === 'ok' ? '已完成' : kind === 'cancel' ? '已中断' : '失败')
      assert.equal(done.preview, undefined)
      assert.equal(done.previewSequence, undefined)
      assert.equal(done.answer, kind === 'ok' ? text : '')
      if (kind !== 'ok') {
        // No inspector was open when this request stopped.
        const panel = await open(done.id)
        const note = panel.locator('.interrupted-reply')
        if (kind === 'cancel') {
          cancelledPanel = panel
          await note.locator('summary').click()
          assert.equal(await note.locator('pre').innerText(), text)
          assert(
            !JSON.stringify(await panel.evaluate(() => window.desk.inspect())).includes(
              'NOT_FOR_DISPLAY',
            ),
          )
        } else assert.equal(await note.count(), 0)
      }
      assert.equal(await box.inputValue(), draft)
      assert.equal(await p.locator('.message .answer.streaming').count(), 0)
      assert.equal(
        await p.getByTitle('记到黑板', { exact: true }).count(),
        kind === 'ok' ? 1 : 0,
      )
      assert.equal(
        await p.locator('.answer').filter({ hasText: text }).count(),
        kind === 'ok' ? 1 : 0,
      )
    }
    await send('只读，重新查看')
    await p.getByText('再次检查完成。', { exact: true }).waitFor()
    await cancelledPanel.locator('.interrupted-reply').waitFor({ state: 'detached' })
    assert.equal(await fragment.count(), 1)
    console.log('Post-result preview, switch, draft, stop, late failure and nonzero exit OK')
  } finally {
    await app.close()
    if (path.dirname(dir) === base && path.basename(dir).startsWith('progress-'))
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 })
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
