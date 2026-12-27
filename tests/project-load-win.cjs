// Three projects, ten tasks each. Use the packaged app or compiled sources
// with independent, local CLI processes. All files live in the disposable copy.
require('./test-setup.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { setTimeout: wait } = require('node:timers/promises')
const { _electron } = require('playwright-core')
const { desktopEnv, writeCli } = require('./fixture-cli.cjs')
const { inCopy, composition } = require('./sidebar-bench.cjs')

const long = Array.from(
  { length: 80 },
  (_, i) =>
    i +
    1 +
    '. **核对计划**　先核对目标分支和文件内容，再看命令和测试的结果。把需要人来确认的决定写清楚，其他进度留在原任务。',
).join('\n')
const keys = ['code', 'docs', 'chat']
const repeats = 20
const gitLoad = process.argv.includes('--git-load')
  ? require('./project-git-load.cjs')
  : undefined
const historyLoad = process.argv.includes('--step-load')
  ? require('./project-history-load.cjs')
  : undefined
const fromSource = process.argv.includes('--source')
const threads = process.argv.includes('--thread-load')
const soak =
  process.argv.includes('--soak') || process.argv.includes('--soak-smoke')
    ? require('./project-soak.cjs')
    : undefined

// This function is serialized as the actual Node CLI in each fixture.
function fixture(text) {
  const fs = require('node:fs')
  if (process.argv.includes('--version')) return console.log('fixture')
  const emit = (v) => console.log(JSON.stringify(v))
  const finish = (answer) => {
    emit({ type: 'item.completed', item: { type: 'agent_message', text: answer } })
    emit({ type: 'turn.completed' })
  }
  const input = fs.readFileSync(0, 'utf8')
  if (!process.argv.includes('read-only')) process.exit(2)
  if (input.includes('生成长回复')) return finish(text)
  const key = input.match(/后台处理 (code|docs|chat)/)?.[1]
  if (!key) process.exit(3)
  const prefix = __dirname + '/' + key
  fs.writeFileSync(prefix + '.pid', String(process.pid), { flag: 'wx' })
  const end = Date.now() + 90000
  let count = 0
  function burst() {
    if (Date.now() > end) process.exit(4)
    if (fs.existsSync(__dirname + '/stop')) {
      fs.writeFileSync(prefix + '.count', String(count))
      return finish('完成 ' + key)
    }
    for (let i = 0; i < 4; i++)
      emit({
        type: 'response.output_text.delta',
        delta: key + '-' + ++count + ' 正在核对最新内容。',
      })
    setTimeout(burst, 100)
  }
  burst()
}
function stats(samples) {
  const x = samples.slice().sort((a, b) => a - b)
  assert(x.length && x.every(Number.isFinite))
  return {
    n: x.length,
    median: +((x[Math.floor(x.length / 2)] + x[Math.ceil(x.length / 2) - 1]) / 2).toFixed(2),
    p95: +x[Math.ceil(x.length * 0.95) - 1].toFixed(2),
  }
}
async function until(check) {
  const end = Date.now() + 12000
  while (!(await check())) {
    assert(Date.now() < end, 'Waiting for local replies')
    await wait(40)
  }
}
async function seed(app, act, dir) {
  const groups = {}
  const sample = await act('sample')
  const code = sample.tasks.find((t) => t.id === sample.current)
  const file = path.join(code.dir, 'rotation.ts')
  assert.equal(sample.detail.changes[0].path, 'rotation.ts')
  const original = fs.readFileSync(file, 'utf8')
  const docs = soak
    ? path.join(dir, '发版资料', sample.projects.find((x) => x.id === code.pid).name)
    : path.join(dir, '发版资料')
  fs.mkdirSync(docs, { recursive: true })
  fs.writeFileSync(path.join(docs, 'notes.md'), '交付说明\n')
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })
  }, docs)
  for (const key of keys) {
    let pid, first
    if (key === 'docs') pid = (await act('folder')).projects.at(-1).id
    else {
      const db = key === 'chat' ? await act('talk') : sample
      first = db.current
      pid = db.tasks.find((t) => t.id === first).pid
    }
    let last
    for (let i = first ? 1 : 0; i < 10; i++) {
      last = (await act('new', { id: pid, value: key + ' 待办 ' + i })).current
      first ??= last
    }
    groups[key] = { id: first, background: last, draft: '在这里继续 ' + key }
  }
  const db = await act('get')
  assert.equal(db.projects.length, 3)
  assert.equal(db.tasks.length, 30)
  for (const project of db.projects)
    assert.equal(db.tasks.filter((t) => t.pid === project.id).length, 10)
  return { groups, file, original, docs }
}
async function ask(act, id, value) {
  await act('select', { id })
  await act('single', { id, value: 'yes' })
  await act('draft', { id, value })
  const db = await act('get')
  assert.equal(db.current, id)
  assert(!db.detail.warning, db.detail.warning)
  await act('send', { id, value, version: db.detail.contextKey })
}
function cliMiB(dir) {
  const ids = keys.map((key) => Number(fs.readFileSync(path.join(dir, key + '.pid'), 'utf8')))
  assert.equal(new Set(ids).size, 3)
  assert(ids.every((n) => Number.isSafeInteger(n) && n > 0))
  const output = execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      'Get-Process -Id ' +
        ids.join(',') +
        ' -ErrorAction Stop | ForEach-Object { $_.PrivateMemorySize64 }',
    ],
    { encoding: 'utf8', windowsHide: true },
  )
  const values = output.trim().split(/\r?\n/).map(Number)
  assert.equal(values.length, 3)
  assert(values.every((n) => n > 0))
  return +(values.reduce((a, b) => a + b, 0) / 1048576).toFixed(1)
}
// Count traffic at the process boundary without changing the build on disk.
// Do not issue any test IPC while measuring clicks or text composition.
async function counters(app) {
  await app.evaluate(({ ipcMain, BrowserWindow }) => {
    const desk = ipcMain._invokeHandlers.get('desk')
    ipcMain.removeHandler('desk')
    ipcMain.handle('desk', async (e, c) => {
      const m = ipcMain.bench
      if (!m) return desk(e, c)
      m.calls[c.action] = (m.calls[c.action] || 0) + 1
      const t = performance.now()
      const reply = await desk(e, c)
      if (c.action === 'select') (m.select[c.id] ??= []).push(performance.now() - t)
      if (c.action === 'stepDiff') (m.stepMs ??= []).push(performance.now() - t)
      if (c.action === 'draft') (m.draftMs ??= []).push(performance.now() - t)
      return reply
    })
    const view = BrowserWindow.getAllWindows()[0].webContents
    const send = view.send.bind(view)
    view.send = (channel, ...args) => {
      if (channel === 'refresh' && ipcMain.bench) ipcMain.bench.refresh++
      return send(channel, ...args)
    }
  })
  return (start = false) =>
    app.evaluate(({ app, ipcMain }, start) => {
      const m = ipcMain.bench
      ipcMain.bench = start ? { calls: {}, select: {}, refresh: 0 } : undefined
      const processes = app.getAppMetrics()
      const privateKiB = {}
      for (const x of processes) {
        const name = x.name === 'Blackboard tasks' ? 'worker' : x.type
        privateKiB[name] = (privateKiB[name] || 0) + x.memory.privateBytes
      }
      const memory = Object.fromEntries(
        Object.entries(privateKiB).map(([key, value]) => [key, +(value / 1024).toFixed(1)]),
      )
      return {
        ...m,
        memory,
        time: performance.now(),
        pids: processes
          .map((x) => x.pid)
          .sort()
          .join(','),
        appMiB: +(processes.reduce((n, x) => n + x.memory.privateBytes, 0) / 1024).toFixed(1),
        cpu: processes.reduce((n, x) => n + x.cpu.cumulativeCPUUsage, 0),
      }
    }, start)
}
function elapsed(a, b) {
  assert.equal(a.pids, b.pids)
  return { elapsedMs: Math.round(b.time - a.time), cpuMs: Math.round((b.cpu - a.cpu) * 1000) }
}
async function switchTasks(p, groups, n) {
  return p.evaluate(
    async ({ groups, n }) => {
      const timings = {}
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
      for (let i = 0; i < n; i++)
        for (const [key, { id, draft }] of Object.entries(groups)) {
          const target = document.getElementById('task-' + id)
          if (!target || target.classList.contains('active'))
            throw Error('Unexpected target ' + key)
          const start = performance.now()
          target.click()
          for (;;) {
            await frame()
            const field = document.querySelector('.compose textarea')
            if (
              document.getElementById('task-' + id)?.classList.contains('active') &&
              field &&
              document.activeElement === field &&
              field.value === draft &&
              !field.readOnly &&
              !field.disabled
            )
              break
            if (performance.now() - start > 5000)
              throw Error('Switch timed out: ' + key + ' ' + field?.value)
          }
          ;(timings[key] ??= []).push(performance.now() - start)
          await frame()
        }
      return timings
    },
    { groups, n },
  )
}
async function input(p, session) {
  const box = p.locator('.compose textarea')
  await box.focus()
  // End alone moves to the edge of the first soft-wrapped line.
  await box.press('Control+End')
  const ime = await composition(session, box, 25)
  const record = await box.evaluateHandle((el) => {
    const times = []
    const onInput = (e) =>
      requestAnimationFrame(() => times.push(performance.now() - e.timeStamp))
    el.addEventListener('input', onInput)
    return { times, done: () => el.removeEventListener('input', onInput) }
  })
  await ime.enter()
  await p.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  )
  const times = await record.evaluate(({ times, done }) => {
    done()
    return times
  })
  await record.dispose()
  await ime.verify()
  assert(times.length >= 50)
  return { suffix: ime.expected, frames: stats(times) }
}
async function measure(app, p, session, meter, groups, dir, active, sample) {
  if (!sample) await p.reload()
  await p.locator('#task-' + groups.chat.id + '.active').waitFor()
  if (!sample) await switchTasks(p, groups, 2)
  const cli = active ? cliMiB(dir) : 0
  await wait(500)
  const idle = await meter(true)
  await wait(2000)
  const a = await meter(true)
  const times = await switchTasks(p, groups, repeats)
  const b = await meter(true)
  const { suffix, frames } = await input(p, session)
  groups.chat.draft += suffix
  await wait(520)
  assert.equal(await p.locator('.compose textarea').inputValue(), groups.chat.draft)
  const c = await meter()
  const select = {}
  for (const key of keys) {
    const ms = b.select[groups[key].id]
    assert.equal(ms.length, repeats)
    select[key] = { frame: stats(times[key]), ipc: stats(ms) }
  }
  console.log(
    JSON.stringify({
      version: await app.evaluate(({ app }) => app.getVersion()),
      build: fromSource ? 'source' : 'packaged',
      active,
      sample,
      idle: {
        ...elapsed(idle, a),
        calls: a.calls,
        refresh: a.refresh,
        appMiB: a.appMiB,
        memory: a.memory,
        cliMiB: cli,
      },
      switches: { ...elapsed(a, b), calls: b.calls, refresh: b.refresh, select },
      ime: {
        ...elapsed(b, c),
        calls: c.calls,
        refresh: c.refresh,
        frames,
        appMiB: c.appMiB,
        memory: c.memory,
      },
    }),
  )
}
async function run(base, launch) {
  const dir = fs.mkdtempSync(path.join(base, 'projects-'))
  const env = desktopEnv(dir)
  delete env.ELECTRON_RENDERER_URL
  for (const k of Object.keys(env))
    if (/^(?:DESK_LIVE|OPENAI_|ANTHROPIC_|GEMINI_|GOOGLE_)/i.test(k)) delete env[k]
  if ([gitLoad, soak, historyLoad].filter(Boolean).length > 1)
    throw Error('请分别运行 Git 切换、历史预览和混合长跑测试')
  const repo = gitLoad?.prepare(dir, env)
  const source = historyLoad
    ? historyLoad.source
    : soak
      ? soak.setup(dir, env, long)
      : ';(' + fixture.toString() + ')(' + JSON.stringify(long) + ')'
  const bins = ['codex', 'agy', 'claude'].map((n) => writeCli(dir, n, source))
  const app = await _electron.launch({ ...launch, env, timeout: 25000 })
  const stop = () => fs.writeFileSync(path.join(dir, 'stop'), '')
  try {
    if (fromSource) {
      const [packaged, root, data] = await app.evaluate(({ app }) => [
        app.isPackaged,
        app.getAppPath(),
        app.getPath('userData'),
      ])
      assert(!packaged && path.resolve(root) === launch.cwd)
      assert(data.startsWith(path.join(launch.cwd, '.local-data/smoke-')))
    }
    const p = await app.firstWindow()
    p.setDefaultTimeout(12000)
    const session = await p.context().newCDPSession(p)
    const errors = []
    p.on('pageerror', (e) => errors.push(e.message))
    await p.locator('.welcome textarea').waitFor()
    const act = (action, extra = {}) =>
      p.evaluate((c) => window.desk.invoke(c), { action, ...extra })
    const { tools } = await act('get')
    assert.deepEqual([tools.codex.path, tools.google.path, tools.claude.path], bins)
    if (historyLoad) {
      await historyLoad.run({
        app,
        p,
        session,
        dir,
        act,
        ask,
        until,
        meter: await counters(app),
        stats,
        stop,
      })
      assert.deepEqual(errors, [])
      return
    }
    if (gitLoad) {
      await gitLoad.run({
        repo,
        trace: env.GIT_TRACE2_EVENT,
        app,
        p,
        act,
        meter: await counters(app),
        switchTasks,
        stats,
      })
      assert.deepEqual(errors, [])
      return
    }
    if (soak)
      await until(async () => {
        const db = await act('get')
        return (
          !db.refreshing && db.tools.google.catalog?.length && db.tools.codex.catalog?.length
        )
      })
    const { groups, file, original, docs } = await seed(app, act, dir)
    await ask(act, groups.chat.id, '生成长回复')
    const task = async (id) => (await act('get')).tasks.find((t) => t.id === id)
    await until(async () => (await task(groups.chat.id)).runs.some((r) => r.state === '已完成'))
    assert.equal((await task(groups.chat.id)).runs[0].answer, long)
    for (const { id, draft } of Object.values(groups)) await act('draft', { id, value: draft })
    const meter = await counters(app)
    const beforeInput = groups.chat.draft
    await measure(app, p, session, meter, groups, dir, false)
    // Repeat with identical starting text, even though the first IME run persisted.
    assert.equal((await task(groups.chat.id)).draft, groups.chat.draft)
    groups.chat.draft = beforeInput
    await act('draft', { id: groups.chat.id, value: beforeInput })
    if (soak) {
      await soak.run({
        dir,
        groups,
        act,
        task,
        ask,
        until,
        stop,
        meter,
        long,
        selectChat: () => p.locator('#task-' + groups.chat.id).evaluate((el) => el.click()),
        measure: (n) => measure(app, p, session, meter, groups, dir, true, n),
      })
    } else {
      for (const key of keys) await ask(act, groups[key].background, '后台处理 ' + key)
      for (const key of keys) await until(() => fs.existsSync(path.join(dir, key + '.pid')))
      await act('select', { id: groups.chat.id })
      await measure(app, p, session, meter, groups, dir, true)
      for (const key of keys) {
        const id = groups[key].background
        const db = await act('select', { id })
        const [run] = db.tasks.find((t) => t.id === id).runs
        assert.equal(run.state, '执行中')
        assert(run.preview?.includes(key + '-'), 'Missing live progress for ' + key)
        for (const other of keys) if (other !== key) assert(!run.preview.includes(other + '-'))
      }
      stop()
      for (const key of keys) {
        const { id, background, draft } = groups[key]
        await act('select', { id: background })
        await until(async () => (await task(background)).runs.some((r) => r.state === '已完成'))
        const runs = (await task(background)).runs
        assert.equal(runs.length, 1)
        assert.equal(runs[0].answer, '完成 ' + key)
        const chunks = Number(fs.readFileSync(path.join(dir, key + '.count'), 'utf8'))
        assert(chunks >= 100)
        const db = await act('select', { id })
        const current = db.tasks.find((t) => t.id === id)
        assert.equal(current.draft, draft)
        assert.equal(current.runs.length, key === 'chat' ? 1 : 0)
        if (key === 'chat') assert.equal(current.runs[0].answer, long)
        if (key === 'code') assert.equal(db.detail.changes[0].path, 'rotation.ts')
        console.log('Verified', key, chunks, 'streamed chunks')
      }
    }
    assert.equal(fs.readFileSync(file, 'utf8'), original)
    assert.equal(fs.readFileSync(path.join(docs, 'notes.md'), 'utf8'), '交付说明\n')
    assert.deepEqual(errors, [])
    console.log(
      'Thirty tasks, foreground drafts, long reply, three background replies and local files OK',
    )
  } finally {
    stop()
    await app.close()
  }
}
async function benchmark() {
  if (threads && (!fromSource || historyLoad || gitLoad || soak))
    throw Error('长对话测试单独使用 --source --thread-load')
  if (!fromSource)
    return inCopy((executablePath) =>
      run(path.resolve(path.dirname(executablePath), '../..'), { executablePath }),
    )
  if (process.argv.includes('--prior')) throw Error('源码测量不能同时指定旧版')
  const { withSuite } = require('./windows-suite.cjs')
  const { copyTree } = require('../scripts/copy-tree.cjs')
  const { name, productName, main, version } = require('../package.json')
  return withSuite(async (base) => {
    const cwd = path.join(base, '小黑板 源码测量')
    fs.mkdirSync(cwd)
    fs.writeFileSync(
      path.join(cwd, 'package.json'),
      JSON.stringify({ name, productName, main, version }),
      { flag: 'wx' },
    )
    copyTree(path.resolve(__dirname, '../out'), path.join(cwd, 'out'))
    if (threads)
      return require('./project-thread-load.cjs').run(cwd, { counters, stats, input })
    return run(base, { executablePath: require('electron'), cwd, args: [cwd] })
  })
}
benchmark().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
