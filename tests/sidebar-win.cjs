// A live filter changes under the keyboard. Exercise a real packaged window
// and three independent, gated local replies. No model account is used.
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const { _electron } = require('playwright-core')
const { desktopEnv, writeCli } = require('./fixture-cli.cjs')
const { titleBox, inspectTitles, projectActions } = require('./sidebar-layout.cjs')

async function run() {
  const base = path.resolve('.local-data/checks')
  const screens = path.resolve('.local-data/screens')
  fs.mkdirSync(base, { recursive: true })
  fs.mkdirSync(screens, { recursive: true })
  const dir = fs.mkdtempSync(path.join(base, 'navigation-'))
  const mock = String.raw`#!/usr/bin/env node
if (process.argv.includes('--version')) { console.log('test'); process.exit() }
const fs = require('node:fs')
const m = fs.readFileSync(0,'utf8').match(/发版检查 ([ABC])/)
if (!m || !process.argv.includes('read-only')) process.exit(2)
const gate = __dirname + '/' + m[1]
const end = Date.now() + 30000
fs.writeFileSync(gate + '.started', '', {flag:'wx'})
function finish() {
  if (Date.now() > end) process.exit(2)
  if (!fs.existsSync(gate)) return setTimeout(finish, 60)
  console.log(JSON.stringify({type:'item.completed', item:{type:'agent_message',text:'完成检查 ' + m[1]}}))
  console.log(JSON.stringify({type:'turn.completed'}))
}
finish()
`
  const bins = ['codex', 'agy', 'claude'].map((name) => writeCli(dir, name, mock))
  const env = desktopEnv(dir)
  const scale = ['100', '125', '150', '175', '200'].find((x) => process.argv.includes('--' + x))
  const factor = scale ? Number(scale) / 100 : process.argv.includes('--scale') ? 1.25 : 0
  const app = await _electron.launch({
    executablePath: env.DESK_APP || path.resolve('dist/windows/Blackboard.exe'),
    args: factor ? ['--force-device-scale-factor=' + factor] : [],
    env,
    timeout: 25000,
  })
  const p = await app.firstWindow()
  p.setDefaultTimeout(12000)
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  const screenshot = (name) =>
    p.screenshot({
      path: path.join(screens, name + '.png'),
      scale: 'css',
      animations: 'disabled',
    })
  const release = (name) => fs.writeFileSync(path.join(dir, name), 'go')
  const state = () => p.evaluate(() => window.desk.invoke({ action: 'get' }))
  const box = p.locator('.compose textarea')
  const search = p.locator('.find input')
  const selected = () => search.getAttribute('aria-activedescendant')
  const row = (text) => p.locator('.tree .task').filter({ hasText: text })
  const group = p.locator('.tree .project').first()
  const active = p.locator('.filters button').filter({ hasText: '进行中' })
  try {
    await p.locator('.start-choice').first().click()
    await box.waitFor()
    const initial = await state()
    assert.deepEqual(
      ['codex', 'google', 'claude'].map((p) => initial.tools[p].path),
      bins,
    )
    if (factor) assert.equal(await p.evaluate(() => devicePixelRatio), factor)
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setSize(860, 600),
    )
    if (process.argv.includes('--projects')) {
      await require('./project-visibility-win.cjs')({
        app,
        p,
        dir,
        box,
        state,
        search,
        screenshot,
        release,
      })
      assert.deepEqual(errors, [])
      return
    }
    // Seed saved titles through the normal desktop command handler.
    await p.evaluate(async (id) => {
      for (let i = 1; i <= 12; i++) {
        await window.desk.invoke({ action: 'rename', id, value: '历史讨论 ' + i })
        const next = await window.desk.invoke({ action: 'talk', id })
        id = next.current
      }
    }, initial.current)
    await p.reload()
    await row('历史讨论 12').waitFor()
    const open = p.locator('aside .open-project')
    const locate = () =>
      open.evaluate((el) => {
        const tree = document.querySelector('.tree')
        const area = tree.getBoundingClientRect()
        const button = el.getBoundingClientRect()
        return {
          y: button.y,
          top: area.top,
          reachable: button.top >= 0 && button.bottom <= area.bottom,
        }
      })
    const projectButton = p.getByRole('button', { name: '打开项目', exact: true })
    assert.equal(await projectButton.count(), 1)
    await p.getByTitle('收起任务栏').click()
    await p.locator('main header').getByText('打开项目').waitFor()
    assert.equal(await projectButton.count(), 1)
    await p.getByTitle('展开任务栏').click()
    await open.waitFor()
    assert.equal(await projectButton.count(), 1)
    const newTask = p.getByTitle('新建任务', { exact: true })
    assert.equal(await newTask.count(), 0, '纯讨论时不重复打开项目')
    assert.equal(await p.getByTitle('新建讨论', { exact: true }).count(), 1)
    assert.equal(await group.locator('button').count(), 1)
    assert.equal(await p.locator('main header .new-chat').count(), 0)
    const before = await locate()
    const ids = {}
    for (const suffix of ['A', 'B', 'C']) {
      await box.fill('发版检查 ' + suffix)
      await box.press('Enter')
      const item = row('发版检查 ' + suffix)
      await item.locator('.task-indicator').filter({ hasText: '执行中' }).waitFor()
      ids[suffix] = await item.getAttribute('id')
      await p.locator('aside .talk').click()
      await p.locator('.tab').getByText('新对话').waitFor()
    }
    const after = await locate()
    const draft = '先留在这个讨论里'
    await box.fill(draft)
    const original = (await state()).current
    await require('./task-actions-win.cjs').runningTaskMenu(p, ids.A)
    await active.click()
    await search.click()
    const clear = p.getByRole('button', { name: '清除搜索', exact: true })
    assert.equal(await clear.count(), 0)
    await search.fill('发版检查 B')
    assert.equal(await selected(), ids.B)
    const x = await clear.boundingBox()
    assert(x.width >= 24 && x.height >= 24)
    await clear.click()
    assert.equal(await clear.count(), 0)
    assert(await search.evaluate((el) => document.activeElement === el))
    assert.equal(await search.inputValue(), '')
    assert.equal(await active.getAttribute('aria-pressed'), 'true')
    assert.equal((await state()).current, original)
    assert.equal(await box.inputValue(), draft)
    await search.fill('发版检查')
    assert.equal(await selected(), ids.C)
    for (const event of [
      { key: 'ArrowDown', isComposing: true },
      { key: 'ArrowDown', keyCode: 229 },
      { key: 'Enter', isComposing: true },
      { key: 'Enter', keyCode: 229 },
      { key: 'Escape', isComposing: true },
      { key: 'Escape', keyCode: 229 },
      { key: 'Enter', repeat: true },
    ])
      await search.dispatchEvent('keydown', { bubbles: true, cancelable: true, ...event })
    await search.press('Control+Enter')
    assert.equal(await selected(), ids.C)
    const unchanged = await state()
    assert.equal(unchanged.current, original)
    assert.equal(unchanged.tasks.find((t) => t.id === original).runs.length, 0)
    await search.press('ArrowDown')
    assert.equal(await selected(), ids.B)
    const live = row('发版检查 B')
    const running = await titleBox(live)
    assert((await live.getAttribute('aria-label')).includes('执行中'))
    assert(await live.locator('.task-symbol svg').isVisible())
    assert.equal(
      await live
        .locator('.task-symbol')
        .evaluate((el) => el.getAnimations({ subtree: true }).length),
      0,
    )
    assert(await group.locator('.grow').first().isDisabled())
    await screenshot('sidebar-running')
    release('C')
    await row('发版检查 C').waitFor({ state: 'detached' })
    const survivor = await selected()
    const focus = () => search.evaluate((el) => document.activeElement === el)
    assert(await focus())
    // The first match after typing is also a fixed Enter target.
    await search.fill('发版检')
    assert.equal(await selected(), ids.B)
    release('B')
    await row('发版检查 B').waitFor({ state: 'detached' })
    const gone = await selected()
    await search.press('Enter')
    await p.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
    )
    const remaining = await state()
    const data = {
      before,
      after,
      survives: survivor === ids.B,
      gone: gone === null,
      stillHere: remaining.current === original,
    }
    console.log('Sidebar', JSON.stringify(data))
    assert(data.survives, '后台完成时高亮跳到了其他任务')
    assert(data.gone && data.stillHere, '已离场的结果不应触发切换')
    assert(before.reachable && after.reachable)
    assert(
      Math.abs(before.top - after.top) < 1 && Math.abs(before.y - after.y) < 1,
      '工作开始时常用入口或列表位移',
    )
    assert(await focus())
    assert.equal(await box.inputValue(), draft)
    assert.equal(await search.inputValue(), '发版检')
    const reselect = p.locator('.find .reselect')
    await reselect.waitFor()
    assert(await clear.isVisible())
    assert(
      (await reselect.boundingBox()).x + (await reselect.boundingBox()).width <=
        (await clear.boundingBox()).x,
    )
    await screenshot('sidebar-reselect')
    await search.press('ArrowDown')
    assert.equal(await selected(), ids.A)
    await search.press('Enter')
    await p.locator('.tab').getByText('发版检查 A').waitFor()
    release('A')
    await p.getByText('完成检查 A', { exact: true }).waitFor()
    assert((await state()).tasks.find((t) => t.id === original).summary.hasDraft)
    await p.locator('.filters button').filter({ hasText: '全部' }).click()
    await group.waitFor()
    await p.locator('.tree').evaluate((el) => {
      el.scrollTop = el.scrollHeight
    })
    assert(Math.abs((await locate()).y - before.y) < 1)
    await screenshot('sidebar-long')
    assert(
      await p.evaluate(() => {
        const tree = document.querySelector('.tree')
        if (tree.scrollTop < 40) return false
        return [
          ...document.querySelectorAll(
            '.filters .seg, .filters button, .sidebar-actions, .sidebar-actions button, .find',
          ),
        ].every(
          (el) =>
            el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().height >= 24,
        )
      }),
    )
    const fullRows = await p.locator('.tree').evaluate((el) => {
      const { top, bottom } = el.getBoundingClientRect()
      return [...el.querySelectorAll('.task')].filter((task) => {
        const rect = task.getBoundingClientRect()
        return rect.top >= top && rect.bottom <= bottom
      }).length
    })
    console.log('Visible tasks', fullRows, 'at', await p.evaluate(() => devicePixelRatio))
    assert(fullRows >= 8)
    assert.equal(await p.locator('.task img').count(), 0)
    await active.click()
    await p.locator('.empty-list').filter({ hasText: '暂无进行中任务' }).click()
    // Distinguish identically named reviews. All test records go through the
    // normal command handler, including a valid zero and a three-digit limit.
    const record = (remaining) =>
      p.evaluate(async (remaining) => {
        const windows = [
          { label: '5 小时', remaining, reset: new Date(Date.now() + 7200000).toISOString() },
        ]
        await window.desk.invoke({
          action: 'limit',
          provider: 'codex',
          value: JSON.stringify(windows),
        })
      }, remaining)
    const sample = await p.evaluate(async () => {
      const work = await window.desk.invoke({ action: 'sample' })
      const project = work.projects.find((p) => !p.discussion)
      for (const branch of ['review/cache', 'review/cli']) {
        await window.desk.invoke({
          action: 'new',
          id: project.id,
          value: '回归测试',
          base: project.base,
          branch,
        })
      }
      await window.desk.invoke({
        action: 'new',
        id: project.id,
        value: '整理接口文档并补齐多语言错误提示的验收标准',
      })
      await window.desk.invoke({ action: 'select', id: work.current })
      return work.current
    })
    await record(0)
    await p.reload()
    const entry = p.locator('footer .quota-entry')
    await entry.locator('.quota-value.low').waitFor()
    assert.match(await entry.locator('.quota-value').innerText(), /\b0%$/)
    assert.equal(await entry.locator('.quota-window').innerText(), '5h')
    assert.equal(await entry.locator('[data-provider=codex] .quota-source').innerText(), '记录')
    assert.match(await entry.getAttribute('aria-label'), /Codex 记录.*0%，额度偏低/)
    await entry.click()
    assert.equal(await p.locator('.account-overview .meter b').innerText(), '0%')
    await p.keyboard.press('Escape')
    assert(await entry.evaluate((el) => el === document.activeElement))
    await record(100)
    await p.reload()
    await p.locator('#task-' + sample + '.active').waitFor()
    await entry.locator('.quota-value').filter({ hasText: '100%' }).waitFor()
    assert.equal(await entry.locator('.low').count(), 0)
    assert(await entry.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await newTask.waitFor()
    const other = row('整理接口文档')
    assert(await other.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    assert((await other.getAttribute('title')).includes('验收标准'))
    assert.deepEqual(await row('回归测试').locator('.task-hint').allTextContents(), [
      'review/cli',
      'review/cache',
    ])
    await group.locator('button.grow').click()
    await p.locator('.project-counts .unread-dot').waitFor()
    await p.mouse.move(260, 100)
    await screenshot('sidebar-compact')
    const project = (await state()).tasks.find((item) => item.id === sample).pid
    await projectActions(p, project)
    assert.equal((await state()).current, sample)
    const gap = await p.locator('.tree .task.active').evaluate((item) => {
      const parent = item.closest('.tree').getBoundingClientRect()
      const rect = item.getBoundingClientRect()
      return Math.min(rect.top - parent.top, parent.bottom - rect.bottom)
    })
    console.log('Active row clearance after folding', gap)
    assert(gap >= 3, '折叠上方分组后，当前任务不能被顶栏或底栏遮住')

    await search.fill('review/cache')
    assert.equal(await p.locator('.task.highlight .task-hint').innerText(), 'review/cache')
    assert(await newTask.isVisible())
    await search.press('Tab')
    assert(await clear.evaluate((el) => document.activeElement === el))
    await clear.press('Enter')
    assert(await focus())
    assert.equal(await search.inputValue(), '')
    await search.press('Escape')
    assert(await box.evaluate((el) => document.activeElement === el))
    assert.equal((await state()).current, sample)
    await require('./task-actions-win.cjs').organize({
      p,
      sample,
      state,
      screenshot,
      box,
      group,
    })
    await inspectTitles(p, screenshot, sample, running)
    assert.deepEqual(
      fs
        .readdirSync(dir)
        .filter((f) => f.endsWith('.started'))
        .sort(),
      ['A.started', 'B.started', 'C.started'],
    )
    assert.deepEqual(errors, [])
  } catch (error) {
    await screenshot('sidebar-error').catch(() => {})
    throw error
  } finally {
    for (const key of ['A', 'B', 'C']) release(key)
    await app.close()
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
