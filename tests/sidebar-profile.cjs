// Start the shipping executable against an index written before launch.
// Contrast this with --tasks, which creates N tasks over IPC first.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { setTimeout: wait } = require('node:timers/promises')
const { _electron } = require('playwright-core')
const { portableEnv, writeCli } = require('./fixture-cli.cjs')
const { inCopy, switchTasks } = require('./sidebar-bench.cjs')
require('tsx/cjs')
const { Engine } = require('../src/main/engine.ts')

function seed(root, count, similar) {
  // Only our offline fixture binaries exist in this copy's tool catalog and PATH.
  const bin = path.join(root, '本地替身')
  fs.mkdirSync(bin)
  const tools = {}
  for (const name of ['codex', 'claude', 'agy']) {
    const file = writeCli(
      bin,
      name,
      "#!/usr/bin/env node\nif (!process.argv.includes('--version')) process.exit(1)\nconsole.log('local')",
    )
    tools[name === 'agy' ? 'google' : name] = {
      path: file,
      paths: [file],
      version: 'local',
      account: '默认',
      profiles: [{ name: '默认', windows: [] }],
    }
  }
  const engine = new Engine(path.join(root, '.local-data', 'desktop'), () => {}, false, tools)
  const db = engine.db
  assert.equal(db.tasks.length, 0)
  const labels = ['自由讨论', '文档', '客户端', '服务端', '产品']
  for (let index = 0; index < labels.length; index++) {
    const id = randomUUID()
    const dir = path.join(root, labels[index])
    fs.mkdirSync(dir)
    db.projects.push({
      id,
      name: labels[index],
      path: dir,
      discussion: !index,
      git: false,
      base: '',
      refs: [],
    })
    for (let n = 0; n < count / labels.length; n++) {
      const number = String(n).padStart(3, '0')
      const title = similar
        ? '回归测试与交付清单 · ' + number
        : number + ' · 回归测试与交付清单'
      engine.newTask(id, title, '', '')
    }
  }
  const ids = db.tasks
    .filter((t) => t.pid === db.projects[0].id)
    .slice(0, 2)
    .map((t) => t.id)
  db.current = ids[0]
  db.tasks.find((t) => t.id === ids[0]).draft = '保存这份草稿'
  engine.save()
  return { env: portableEnv(bin), ids }
}

async function memory(app, page, session) {
  const processes = await app.evaluate(({ app }) => {
    const totals = { app: 0 }
    for (const p of app.getAppMetrics()) {
      totals.app += p.memory.privateBytes
      totals[p.type] = (totals[p.type] || 0) + p.memory.privateBytes
    }
    return Object.fromEntries(Object.entries(totals).map(([k, v]) => [k, Math.round(v / 1024)]))
  })
  const heap = await session.send('Runtime.getHeapUsage')
  const dom = await page.locator('.tree').evaluate((tree) => ({
    nodes: tree.querySelectorAll('*').length,
    rows: tree.querySelectorAll('.task-entry').length,
  }))
  return {
    ...processes,
    js: +(heap.usedSize / 1048576).toFixed(1),
    heap: +(heap.totalSize / 1048576).toFixed(1),
    ...dom,
  }
}

async function scroll(page) {
  return page.locator('.tree').evaluate(async (tree) => {
    const next = () => new Promise(requestAnimationFrame)
    const max = tree.scrollHeight - tree.clientHeight
    const times = []
    let previous = await next()
    for (let i = 1; i <= 40; i++) {
      tree.scrollTop = max * (1 - Math.abs(i - 20) / 20)
      const now = await next()
      if (i > 2) times.push(now - previous)
      previous = now
    }
    times.sort((a, b) => a - b)
    return {
      px: max,
      p95: +times[Math.ceil(times.length * 0.95) - 1].toFixed(1),
      max: +times.at(-1).toFixed(1),
    }
  })
}

async function measure(executablePath, count, similar) {
  const root = path.resolve(path.dirname(executablePath), '../..')
  const { env, ids } = seed(root, count, similar)
  const launch = performance.now()
  const app = await _electron.launch({ executablePath, env, timeout: 25000 })
  try {
    const page = await app.firstWindow()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(12000)
    const box = page.locator('.compose textarea')
    await page.waitForFunction(
      () => document.querySelector('.compose textarea')?.value === '保存这份草稿',
    )
    const ready = Math.round(performance.now() - launch)
    const session = await page.context().newCDPSession(page)
    const snapshot = () => memory(app, page, session)
    const version = await app.evaluate(({ app }) => app.getVersion())
    const check = async () => {
      const state = await page.evaluate(() => window.desk.invoke({ action: 'get' }))
      assert.equal(state.tasks.length, count)
      assert.equal(state.current, ids[0])
      const others = state.tasks.filter((t) => t.id !== state.current)
      assert(others.every((t) => t.summary && !t.runs.length && !t.draft))
      assert.equal(await box.inputValue(), '保存这份草稿')
      for (const tool of Object.values(state.tools))
        assert.equal(path.dirname(tool.path), env.USERPROFILE)
      assert.deepEqual(errors, [])
      return Buffer.byteLength(JSON.stringify(others))
    }
    await wait(1100)
    const idle = await snapshot()
    const sidebarBytes = await check()
    const frames = await scroll(page)
    const open = await switchTasks(page, ids)
    const switched = await snapshot()
    const projects = page.locator('.tree .project button.grow[aria-expanded]')
    assert.equal(await projects.count(), 5)
    for (let i = 4; i >= 1; i--) await projects.nth(i).click()
    await page.waitForFunction(
      () =>
        document.querySelectorAll('.tree .project button.grow[aria-expanded=false]').length ===
        4,
    )
    const compact = await switchTasks(page, ids)
    await check()
    const folded = await snapshot()
    // Show live heap separately. This is test-only and never influences timings.
    await session.send('HeapProfiler.collectGarbage')
    const collected = await snapshot()
    console.log(
      JSON.stringify({
        version,
        count,
        similar,
        ready,
        idle,
        sidebarBytes,
        frames,
        open,
        switched,
        compact,
        folded,
        collected,
      }),
    )
  } finally {
    await app.close()
  }
}

module.exports = async function profile() {
  for (const [count, similar] of [
    [15, false],
    [500, false],
    [500, true],
  ]) {
    await inCopy((executable) => measure(executable, count, similar))
  }
}
