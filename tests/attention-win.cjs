// Reproduce a busy local workspace without opening real repositories or
// sending account traffic. Gate replies so the pass starts with known states.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { _electron } = require('playwright-core')
const { desktopEnv, writeCli } = require('./fixture-cli.cjs')
const script = String.raw`#!/usr/bin/env node
if (process.argv.includes('--version')) {console.log('fixture');process.exit()}
const fs=require('node:fs')
const raw=fs.readFileSync(0,'utf8')
const m=raw.match(/核对模块 (D1)/)||raw.match(/核对模块 ([ABC][012])/)
if(!m || !process.argv.includes('read-only')) process.exit(2)
const id=m[1], gate=__dirname+'/'+id
fs.writeFileSync(gate+'.started','x',{flag:'wx'})
const end=Date.now()+45000
function finish(){
 if(Date.now()>end)process.exit(3)
 if(!fs.existsSync(gate))return setTimeout(finish,40)
 if(id==='A1'||id==='C0')process.exit(2)
 console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'核对完成 '+id+'，清单已检查。'}}))
 console.log(JSON.stringify({type:'turn.completed'}))
}
finish()
`

async function run() {
  const base = path.resolve('.local-data/checks')
  const screens = path.resolve('.local-data/screens')
  fs.mkdirSync(base, { recursive: true })
  fs.mkdirSync(screens, { recursive: true })
  const dir = fs.mkdtempSync(path.join(base, 'attention-ui-'))
  const bins = ['codex', 'agy', 'claude'].map((name) => writeCli(dir, name, script))
  const factor = ['100', '125', '150', '175', '200'].find((x) =>
    process.argv.includes('--' + x),
  )
  const env = desktopEnv(dir)
  assert(env.DESK_APP)
  const app = await _electron.launch({
    executablePath: env.DESK_APP,
    env,
    args: factor ? ['--force-device-scale-factor=' + Number(factor) / 100] : [],
    timeout: 25000,
  })
  const p = await app.firstWindow()
  p.setDefaultTimeout(10000)
  const errors = []
  p.on('pageerror', (error) => errors.push(error.message))
  const invoke = (action, options = {}) =>
    p.evaluate((c) => window.desk.invoke(c), { action, ...options })
  const state = () => invoke('get')
  const ids = {}
  const row = (name) => p.locator('#task-' + ids[name])
  const box = p.locator('.compose textarea')
  const status = p.locator('.next-task [role=status]')
  const next = p.locator('.next-task button')
  const pending = p.locator('.filters button').filter({ hasText: '待查看' })
  const breakdown = async (text, progress) => {
    assert.equal(await status.innerText(), text)
    assert.equal(await status.getAttribute('aria-label'), text + '。' + progress)
    assert((await status.getAttribute('title')).includes(progress))
    const fits = await status.evaluate((el) => {
      const button = el.parentElement.querySelector('button')
      const a = el.getBoundingClientRect(),
        b = button.getBoundingClientRect()
      return (
        a.right <= b.left &&
        a.height < 24 &&
        el.scrollWidth <= el.clientWidth + 1 &&
        b.right <= el.closest('aside').getBoundingClientRect().right
      )
    })
    assert(fits, 'Overlapping task total: ' + text)
  }
  const shot = (name) =>
    p.screenshot({ path: path.join(screens, 'attention-' + name + '.png'), scale: 'css' })
  const release = (name) => fs.writeFileSync(path.join(dir, name), 'go')
  const active = async (name) => {
    await p.locator('#task-' + ids[name] + '.active').waitFor()
    assert.equal((await state()).current, ids[name])
    await p.waitForFunction(
      (value) => document.querySelector('.compose textarea').value === value,
      '草稿 ' + name,
    )
  }
  try {
    await p.locator('.start-choice').first().waitFor()
    const initial = await state()
    assert.deepEqual(
      ['codex', 'google', 'claude'].map((k) => initial.tools[k].path),
      bins,
    )
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setSize(860, 600),
    )
    if (factor) assert.equal(await p.evaluate(() => devicePixelRatio), Number(factor) / 100)
    const paths = ['接口服务', '主应用/商店', '测试环境/商店'].map((name) =>
      path.resolve(dir, name),
    )
    for (const folder of paths) {
      fs.mkdirSync(folder, { recursive: true })
      fs.writeFileSync(path.join(folder, 'README.md'), '本地示例')
    }
    await app.evaluate(({ dialog }, folders) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folders.shift()] })
    }, paths)
    const titles = ['需求复核', '接口边界', '交付清单']
    for (const key of ['A', 'B', 'C']) {
      const project = (await invoke('folder')).projects.at(-1)
      for (let n = 0; n < 3; n++) {
        const code = key + n
        const { current: id } = await invoke('new', { id: project.id, value: titles[n] })
        ids[code] = id
        if (code !== 'C2') {
          const value = '只读，请核对模块 ' + code
          await invoke('draft', { id, value })
          const { detail } = await state()
          await invoke('send', { id, value, version: detail.contextKey })
        }
        await invoke('draft', { id, value: '草稿 ' + code })
      }
    }
    const all = Object.keys(ids)
    const waiting = all.filter((key) => key !== 'C2')
    const deadline = Date.now() + 12000
    while (waiting.some((key) => !fs.existsSync(path.join(dir, key + '.started')))) {
      assert(Date.now() < deadline, '模拟 CLI 未全部启动')
      await delay(35)
    }
    await invoke('stop', { id: ids.B2 })
    for (const key of waiting) if (key !== 'C0' && key !== 'B2') release(key)
    const settled = all.filter((key) => !['C0', 'C2'].includes(key))
    let db = await state()
    while (
      settled.some((key) =>
        ['执行中', '测试中'].includes(db.tasks.find((t) => t.id === ids[key]).summary.status),
      )
    ) {
      assert(Date.now() < deadline, '后台任务未完成')
      await delay(35)
      db = await state()
    }
    assert.equal(db.tasks.length, 9)
    assert.equal(db.projects.length, 3)
    assert.equal(db.tasks.find((t) => t.id === ids.A1).summary.status, '失败')
    assert.equal(db.tasks.find((t) => t.id === ids.B2).summary.status, '已中断')
    assert.equal(db.tasks.find((t) => t.id === ids.C0).summary.status, '执行中')
    await p.reload()
    await active('C2')
    await box.focus()
    assert.equal(await pending.getAttribute('aria-label'), '待查看 7，待处理 2 · 仅未读 5')
    const current = async (key) => assert.equal((await state()).current, ids[key])
    for (const params of [
      { isComposing: true },
      { repeat: true },
      { keyCode: 229 },
      { altKey: true },
      { shiftKey: true },
    ]) {
      await box.dispatchEvent('keydown', {
        key: 'F8',
        bubbles: true,
        cancelable: true,
        ...params,
      })
    }
    await current('C2')
    await p.locator('.find input').press('F8')
    await current('C2')
    await p.keyboard.press('Escape')
    await p.getByTitle('新建任务', { exact: true }).first().click()
    await p.locator('dialog[open]').waitFor()
    await p.keyboard.press('F8')
    await current('C2')
    await p.keyboard.press('Escape')
    await p.locator('dialog[open]').waitFor({ state: 'detached' })
    await box.focus()
    // Twenty events in one renderer turn have a single accepted destination.
    await box.evaluate((el) => {
      for (let i = 0; i < 20; i++)
        el.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'F8', bubbles: true, cancelable: true }),
        )
    })
    await active('A1')
    assert.equal(await pending.getAttribute('aria-pressed'), 'true')
    await status.waitFor()
    await breakdown('待处理 2 · 仅未读 5', '本轮还剩 6 条')
    assert(await next.locator('kbd').isVisible())
    await p.mouse.move(270, 130)
    const inView = (key) =>
      row(key).evaluate((el) => {
        const clip = el.closest('.tree').getBoundingClientRect()
        const header = el.closest('section').querySelector('.project').getBoundingClientRect()
        const row = el.getBoundingClientRect()
        return {
          gap: Math.min(header.top - clip.top, clip.bottom - row.bottom),
          fits: row.bottom - header.top <= clip.height - 12,
        }
      })
    const initialPosition = await inView('A1')
    assert(!initialPosition.fits || initialPosition.gap >= -1, JSON.stringify(initialPosition))
    // Short parent hints share the project row; longer ones wrap as a whole
    // without pushing the task title, icons or actions sideways.
    const identity = await p
      .locator('.project-identity')
      .first()
      .evaluate((el) => {
        const name = el.querySelector('b')
        const hint = el.querySelector('small')
        const short = hint.getBoundingClientRect()
        const title = name.getBoundingClientRect()
        const row = el.closest('section').querySelector('.task-title').getBoundingClientRect()
        const value = hint.firstChild.nodeValue
        try {
          hint.firstChild.nodeValue = '开发环境和生产环境的另一个很长的父目录'.repeat(4)
          const long = hint.getBoundingClientRect()
          return {
            aligned: Math.abs(title.x - row.x) < 1,
            inline: Math.abs(short.top - title.top) < 2 && short.left > title.right,
            wraps: long.top >= title.bottom - 1 && Math.abs(long.left - title.left) < 1,
            fits:
              el.scrollWidth <= el.clientWidth + 1 &&
              el.closest('.tree').scrollWidth <= el.closest('.tree').clientWidth + 1,
          }
        } finally {
          hint.firstChild.nodeValue = value
        }
      })
    assert(Object.values(identity).every(Boolean), JSON.stringify(identity))
    const error = 'CLI 未发出完成事件，回答可能不完整，请重试。'
    const bar = p.locator('.triage-bar')
    assert.equal(await bar.locator('.triage-summary').innerText(), '未确认完成')
    assert.equal(await bar.locator('.triage-evidence').innerText(), '无本地改动')
    assert.equal(await p.getByText(error, { exact: true }).count(), 1)
    const failed = p.locator('.message').filter({ hasText: error })
    assert.equal(await failed.locator('.issue').innerText(), error)
    await failed.getByRole('button', { name: '取回提问' }).waitFor()
    await shot('initial')
    const opening = app.waitForEvent('window', { timeout: 8000 })
    const firstRun = (await state()).tasks.find((t) => t.id === ids.A1).runs.at(-1)
    await p.evaluate((id) => window.desk.openRun(id), firstRun.id)
    const inspector = await opening
    await inspector.locator('.inspector').waitFor({ timeout: 8000 })
    await inspector.keyboard.press('F8')
    await current('A1')
    assert.equal(await inspector.locator('.next-task').count(), 0)
    await inspector.close()
    await box.click()
    const late = ids.C0
    const archive = async (key) => {
      await row(key).click({ button: 'right' })
      await p.locator('.task-commands').getByText('归档任务', { exact: true }).click()
      await row(key).waitFor({ state: 'detached' })
    }
    await archive('B0')
    await current('A1')
    await box.focus()
    release('C0')
    await row('C0').waitFor()
    await current('A1')
    assert(await box.evaluate((el) => el === document.activeElement))
    await breakdown('待处理 3 · 仅未读 4', '本轮还剩 6 条')
    assert.equal((await state()).tasks.find((t) => t.id === late).summary.status, '失败')
    await next.click()
    await active('B2')
    await p.keyboard.press('F8')
    await active('A2')
    await row('A2').getByText('当前', { exact: true }).waitFor()
    assert.equal(await pending.getAttribute('aria-pressed'), 'true')
    const pendingBefore = await pending.getAttribute('aria-label')
    await shot('reading')
    // Follow up on a visited item without losing the filter. Its new result
    // belongs to the next pass, even when it arrives before this one ends.
    await box.fill('只读，请核对模块 D1')
    await box.press('Enter')
    await row('A2').locator('.task-symbol').getByTitle('执行中').waitFor()
    assert.equal(await pending.getAttribute('aria-pressed'), 'true')
    await box.fill('草稿 A2')
    await row('B1').click()
    await active('B1')
    await row('A2').waitFor({ state: 'detached' })
    await row('B1').getByText('当前', { exact: true }).waitFor()
    assert.notEqual(await pending.getAttribute('aria-label'), pendingBefore)
    await box.fill('更新过的草稿 B1')
    await next.click()
    await active('A0')
    await p.keyboard.press('F8')
    await active('C1')
    release('D1')
    await row('A2').locator('.unread-dot').waitFor()
    await breakdown('待处理 3 · 仅未读 1', '本轮还剩 1 条')
    await p.keyboard.press('F8')
    await active('C0')
    await breakdown('待处理 3 · 仅未读 1', '已到最后一条')
    assert.match(await next.innerText(), /再看一轮/)
    await shot('end')
    const after = await state()
    assert(after.tasks.find((t) => t.id === ids.B1).summary.hasDraft)
    assert(after.tasks.find((t) => t.id === ids.A1).summary.hasDraft)
    assert(after.tasks.find((t) => t.id === ids.B0).unread)
    assert.equal(await pending.getAttribute('aria-label'), '待查看 4，待处理 3 · 仅未读 1')
    const layout = await p.locator('.next-task').evaluate((bar) => {
      const { width } = bar.getBoundingClientRect()
      const row = bar.querySelector('button')
      return {
        width,
        content: bar.scrollWidth,
        clipped: row.scrollWidth > row.clientWidth + 1,
        top: bar.getBoundingClientRect().top,
        bottom: bar.getBoundingClientRect().bottom,
        filter: document.querySelector('.filters').getBoundingClientRect().bottom,
        list: document.querySelector('.tree').getBoundingClientRect().top,
      }
    })
    assert(
      layout.content <= layout.width + 1 &&
        !layout.clipped &&
        layout.top >= layout.filter &&
        layout.bottom <= layout.list + 1,
    )
    await next.click()
    await active('A1')
    await archive('A1')
    await p.keyboard.press('F8')
    await active('B2')
    await archive('B2')
    await p.keyboard.press('F8')
    await active('A2')
    await row('A2').getByText('当前', { exact: true }).waitFor()
    await p.keyboard.press('F8')
    await active('C0')
    await breakdown('待处理 1', '仅当前任务')
    await archive('C0')
    await breakdown('暂无待查看任务', '查看全部')
    await p.keyboard.press('F8')
    await current('C0')
    await next.click()
    await row('B1').click()
    await p.waitForFunction(
      () => document.querySelector('.compose textarea').value === '更新过的草稿 B1',
    )
    await current('B1')
    await row('C2').click()
    await active('C2')
    assert.equal(await p.locator('.next-task').count(), 0)
    await p.reload()
    await active('C2')
    assert.equal(await p.locator('.next-task').count(), 0)
    assert.equal(fs.readdirSync(dir).filter((name) => name.endsWith('.started')).length, 9)
    // Inflate only the final read-only view. Reuse actual sidebar summaries
    // without creating hundreds of fake histories or starting extra models.
    await app.evaluate(({ ipcMain }) => {
      const original = ipcMain._invokeHandlers.get('desk')
      ipcMain.removeHandler('desk')
      ipcMain.handle('desk', async (e, c) => {
        const result = await original(e, c)
        if (c.action !== 'get' || !result?.tasks) return result
        const source = result.tasks.find((row) => !row.archived && row.summary)
        const rows = Array.from({ length: 246 }, (_, i) => ({
          ...source,
          id: 'preview-' + i,
          title: '侧栏示例 ' + (i + 1),
          unread: 'new',
          summary: { ...source.summary, status: i < 101 ? '待写入' : '已回复' },
        }))
        return { ...result, tasks: [...result.tasks, ...rows] }
      })
    })
    await p.reload()
    await pending.waitFor()
    assert.equal(
      await pending.getAttribute('aria-label'),
      '待查看 246，待处理 101 · 仅未读 145',
    )
    assert.equal(await pending.locator('.filter-count').innerText(), '99+')
    await pending.click()
    assert.equal(await status.innerText(), '待处理 99+ · 仅未读 99+')
    assert.match(await status.getAttribute('title'), /待处理 101 · 仅未读 145/)
    const large = await p.locator('.next-task').evaluate((bar) => {
      const width = bar.getBoundingClientRect().width
      const x = bar.querySelector('small')
      const action = bar.querySelector('button')
      const a = x.getBoundingClientRect(),
        b = action.getBoundingClientRect()
      return {
        width,
        used: bar.scrollWidth,
        legend: a.width,
        next: b.width,
        fits:
          bar.scrollWidth <= width + 1 &&
          x.scrollWidth <= x.clientWidth + 1 &&
          a.right <= b.left &&
          a.height < 24 &&
          b.right <= bar.closest('aside').getBoundingClientRect().right &&
          Array.from(document.querySelectorAll('.filters button')).every(
            (el) => el.scrollWidth <= el.clientWidth + 1,
          ),
      }
    })
    console.log('Attention totals with 101 unresolved and 145 unread only', large)
    assert(large.fits, JSON.stringify(large))
    await shot('large')
    assert.deepEqual(errors, [])
    console.log(
      'Attention: 3 projects, 9 tasks, one pass, gated interruption, late arrival, identical names, archive, empty and focus OK',
      layout,
    )
  } catch (err) {
    await shot('error').catch(() => {})
    const db = await state().catch(() => null)
    console.error(
      'Task state',
      db?.tasks.map((t) => [
        Object.keys(ids).find((k) => ids[k] === t.id),
        t.summary?.status || t.runs.at(-1)?.state,
        !!t.unread,
        !!t.archived,
      ]),
      errors.slice(0, 2),
    )
    throw err
  } finally {
    await app.close()
  }
}
run().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
