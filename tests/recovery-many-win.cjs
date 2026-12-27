// Run the same temporary Windows executable twice with its own durable
// profile. The instrumented worker, CLI fixtures and Git projects are all
// scoped to the suite's own copy. Never identify a process by name.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { _electron } = require('playwright-core')
const { portableEnv, writeCli } = require('./fixture-cli.cjs')

function hold(dir, key) {
  const fs = require('node:fs')
  fs.appendFileSync(dir + '/started', key)
  fs.writeFileSync(dir + '/' + key + '.pid', String(process.pid))
  const deadline = Date.now() + 45000
  function running() {
    if (Date.now() < deadline && !fs.existsSync(dir + '/done')) setTimeout(running, 50)
  }
  running()
}

function cli() {
  const fs = require('node:fs')
  const args = process.argv.slice(2)
  if (args.includes('--version')) return console.log('fixture')
  if (args[0] !== 'exec') return
  const input = fs.readFileSync(0, 'utf8')
  const key = input.includes('第二版说明') ? 'D' : input.includes('第一版说明') ? 'A' : 'C'
  if (key === 'C') {
    if (!input.includes('读书计划') || !args.includes('read-only')) process.exit(3)
  } else {
    if (!args.includes('workspace-write') || !fs.lstatSync('.git').isFile()) process.exit(4)
    fs.writeFileSync('说明.md', key + ' 未写完')
  }
  console.log(JSON.stringify({ type: 'response.output_text.delta', delta: '正在整理资料' }))
  hold(__dirname, key)
}

function project(folder, script) {
  fs.mkdirSync(folder, { recursive: true })
  const git = (...args) =>
    execFileSync('git', ['-C', folder, '-c', 'core.hooksPath=/dev/null', ...args], {
      windowsHide: true,
      stdio: 'pipe',
    })
  git('init', '-b', 'main')
  fs.writeFileSync(path.join(folder, '说明.md'), '未修改')
  if (script) fs.writeFileSync(path.join(folder, 'local.test.cjs'), script)
  git('add', '.')
  git('commit', '-m', 'fixture')
}

async function verifyConcurrentRecovery({
  dir,
  windows,
  screens,
  nonce,
  until,
  observe,
  sentinel,
}) {
  const fixture = path.join(dir, '多项目')
  const data = path.join(dir, '.local-data', 'desktop')
  const executablePath = path.join(windows, 'Blackboard.exe')
  assert.equal(windows, path.join(dir, 'dist/windows'))
  assert.equal(process.env.DESK_TEST, '1')
  assert(!fs.existsSync(data))
  fs.mkdirSync(fixture)
  const env = portableEnv(fixture)
  const git = execFileSync('where.exe', ['git.exe'], {
    encoding: 'utf8',
    windowsHide: true,
  }).split(/\r?\n/)[0]
  env.PATH += path.delimiter + path.dirname(git)
  const files = (name) => path.join(fixture, name)
  const program = '#!/usr/bin/env node\n' + hold.toString() + '\n(' + cli.toString() + ')()'
  const bins = ['codex', 'agy', 'claude'].map((name) => writeCli(fixture, name, program))
  const repo = files('甲/商店'),
    test = files('乙/商店'),
    read = files('读书会')
  project(repo)
  project(test, '(' + hold.toString() + ')(' + JSON.stringify(fixture) + ',"B")')
  project(read)
  const alive = (key) => observe(files(key + '.pid'))
  const called = () => fs.readFileSync(files('started'), 'utf8').split('').sort().join('')
  const index = () => JSON.parse(fs.readFileSync(path.join(data, 'state.json'), 'utf8'))
  const notes = (dir) => fs.readFileSync(path.join(dir, '说明.md'), 'utf8')
  const errors = []
  let app, p
  const launch = async () => {
    app = await _electron.launch({ executablePath, env, cwd: dir, args: [], timeout: 25000 })
    p = await app.firstWindow()
    p.setDefaultTimeout(9000)
    p.on('pageerror', (e) => errors.push(e.message))
    const home = await app.evaluate(({ app, Notification }) => {
      Notification.isSupported = () => false
      return app.getPath('userData')
    })
    assert.equal(home, path.join(data, 'userData'))
  }
  const invoke = (action, extra = {}) =>
    p.evaluate((c) => window.desk.invoke(c), { action, ...extra })
  const state = () => invoke('get')
  const shot = (name) =>
    p.screenshot({ path: path.join(screens, 'many-' + name + '.png'), scale: 'css' })
  const make = async (name, branch) => {
    const project = (await invoke('folder')).projects.at(-1)
    const db = await invoke('new', { id: project.id, value: name, base: project.base, branch })
    return db.tasks.find((t) => t.id === db.current)
  }
  const send = async (id, value) => {
    await invoke('single', { id, value: 'yes' })
    await invoke('draft', { id, value })
    const version = (await state()).detail.contextKey
    await invoke('send', { id, value, version })
  }
  const draft = (id, value) => invoke('draft', { id, value })
  const row = (id) => p.locator('#task-' + id)
  try {
    await launch()
    await p.locator('.welcome textarea').waitFor()
    const db = await state()
    assert.deepEqual(
      ['codex', 'google', 'claude'].map((k) => db.tools[k].path),
      bins,
    )
    await app.evaluate(
      ({ dialog, BrowserWindow }, folders) => {
        BrowserWindow.getAllWindows()[0].setSize(860, 600)
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folders.shift()] })
      },
      [repo, test, read],
    )
    const a = await make('修改说明', 'docs-change')
    assert.notEqual(a.dir, repo)
    await send(a.id, '修改说明.md，写入第一版说明')
    await draft(a.id, '甲的下一条草稿')
    const b = await make('运行测试', 'local-check')
    const before = await state()
    assert.equal(before.detail.testPlan.command, 'node --test')
    const { version, testKey } = before.detail
    assert(testKey)
    await invoke('test', { id: b.id, version, testKey })
    await draft(b.id, '乙的下一条草稿')
    const c = await make('讨论安排', '')
    await send(c.id, '只读，请讨论读书计划')
    await draft(c.id, '读书会的下一条草稿')
    await until(() => ['A', 'B', 'C'].every(alive), '并发项目未全部启动')
    await until(
      () => index().tasks.every((t) => t.draft.endsWith('下一条草稿')),
      '并发草稿没有全部刷盘',
    )
    assert.equal(called(), 'ABC')
    assert.equal(notes(repo), '未修改')
    assert.equal(notes(a.dir), 'A 未写完')
    await p.reload()
    const running = p.locator('.filters button').filter({ hasText: '进行中' })
    await running.click()
    assert.equal(await running.getAttribute('aria-label'), '进行中 3')
    const start = Date.now()
    await invoke('get', { value: nonce }).catch(() => null)
    await p.locator('.reconnect').waitFor()
    await until(() => !['A', 'B', 'C'].some(alive), '工作进程退出后仍有子进程', 3000)
    const offlineMs = Date.now() - start
    assert(offlineMs < 10000)
    assert.equal(sentinel.exitCode, null)
    assert.equal(await p.locator('.task,.compose,.spin').count(), 0)
    const projects = await p.locator('.offline-projects').allTextContents()
    console.log('Concurrent disconnect', { offlineMs, projects })
    await shot('disconnected')
    await p.locator('.reconnect').click()
    await p.locator('.compose textarea').waitFor()
    const recovered = await state()
    const elapsed = Date.now() - start
    const current = recovered.tasks.find((t) => t.id === c.id)
    assert.equal(recovered.current, c.id)
    for (const id of [a.id, b.id])
      assert.equal(recovered.tasks.find((t) => t.id === id).summary.status, '已中断')
    assert.equal(current.runs[0].state, '已中断')
    assert.equal(await running.getAttribute('aria-pressed'), 'true')
    assert.equal(await running.getAttribute('aria-label'), '进行中 0')
    const empty = p.locator('.tree .empty-list')
    console.log('Concurrent recovery', { elapsed, empty: await empty.innerText() })
    assert(elapsed < 10000)
    await shot('restored')
    assert.equal(projects.length, 1)
    for (const label of ['甲/商店', '乙/商店', '读书会']) assert(projects[0].includes(label))
    assert(!projects[0].includes(dir))
    assert(!projects[0].includes('下一条草稿'))
    assert.equal(await empty.textContent(), '暂无进行中任务 · 待查看 3')
    assert(
      await empty.evaluate(
        (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().height <= 42,
      ),
    )
    await p.keyboard.press('F8')
    assert.equal((await state()).current, c.id)
    assert.equal(await running.getAttribute('aria-pressed'), 'true')
    await empty.click()
    await p.locator('.next-task').waitFor()
    assert.equal(await p.locator('.next-task small').innerText(), '待处理 3')
    assert.equal((await state()).current, c.id)
    await shot('attention')
    for (const [task, name] of [
      [c, '读书会'],
      [b, '乙'],
      [a, '甲'],
    ]) {
      await row(task.id).click()
      await p.locator('#task-' + task.id + '.active').waitFor()
      const view = await state()
      assert.equal(view.current, task.id)
      assert.equal(await p.locator('.compose textarea').inputValue(), name + '的下一条草稿')
      const selected = view.tasks.find((t) => t.id === task.id)
      if (task === b) assert.equal(selected.test.state, '已中断')
      if (task === a) assert.equal(view.detail.changes[0].path, '说明.md')
    }
    assert.equal(called(), 'ABC')
    // A second interruption takes down this exact disposable main process.
    await send(a.id, '修改说明.md，写入第二版说明')
    await until(() => alive('D'), '第二次写入未启动')
    await draft(a.id, '重启后还要核对')
    await until(
      () => index().tasks.find((t) => t.id === a.id).draft === '重启后还要核对',
      '退出前草稿没有刷盘',
    )
    const closed = app.waitForEvent('close', { timeout: 7500 })
    await app.evaluate(
      ({ app }, [exe, profile]) => {
        if (process.execPath !== exe || app.getPath('userData') !== profile)
          throw Error('非临时测试程序')
        setImmediate(() => process.kill(process.pid, 'SIGKILL'))
      },
      [executablePath, path.join(data, 'userData')],
    )
    await closed
    app = undefined
    await until(() => !alive('D'), '主程序退出后仍有项目进程', 3000)
    const relaunch = Date.now()
    await launch()
    await p.locator('.compose textarea').waitFor()
    const after = await state()
    assert.equal(after.current, a.id)
    const task = after.tasks.find((t) => t.id === a.id)
    assert.equal(task.runs.at(-1).state, '已中断')
    assert.equal(task.draft, '重启后还要核对')
    assert.equal(await p.locator('.compose textarea').inputValue(), task.draft)
    assert(!after.tasks.some((t) => ['执行中', '测试中'].includes(t.summary?.status)))
    assert.equal(notes(a.dir), 'D 未写完')
    assert.equal(notes(repo), '未修改')
    assert.equal(notes(test), '未修改')
    assert.equal(notes(read), '未修改')
    assert.equal(called(), 'ABCD')
    assert.equal(sentinel.exitCode, null)
    assert.deepEqual(errors, [])
    const relaunchMs = Date.now() - relaunch
    assert(relaunchMs < 10000)
    console.log('Three projects retained distinct drafts, relaunch and partial edits', {
      offlineMs,
      elapsed,
      relaunchMs,
      calls: called(),
    })
  } catch (e) {
    await shot('error').catch(() => {})
    throw e
  } finally {
    fs.writeFileSync(files('done'), 'done')
    if (app) await app.close().catch(() => {})
  }
}
module.exports = { verifyConcurrentRecovery }
