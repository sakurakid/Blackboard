// Seed two synthetic conversations through the real task store in a new,
// isolated source checkout. No model is invoked to create these histories.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { setTimeout: wait } = require('node:timers/promises')
const { _electron } = require('playwright-core')
const { portableEnv, writeCli } = require('./fixture-cli.cjs')
const { measureInput } = require('./input-samples.cjs')
require('tsx/cjs')
const { Engine } = require('../src/main/engine.ts')

function seed(root) {
  const bin = path.join(root, '本地替身')
  fs.mkdirSync(bin)
  const tools = {}
  const source = String.raw`#!/usr/bin/env node
if(process.argv.includes('--version')) { console.log('fixture'); process.exit() }
if (process.argv.includes('exec') || process.argv.includes('--print') || process.argv.includes('--no-server'))
  require('node:fs').appendFileSync(__dirname+'/model-called','1')
process.exit(2)
`
  for (const name of ['codex', 'claude', 'agy']) {
    const file = writeCli(bin, name, source)
    tools[name === 'agy' ? 'google' : name] = {
      path: file,
      paths: [file],
      version: 'local',
      account: '默认',
      profiles: [{ name: '默认', windows: [] }],
    }
  }
  const data = path.join(root, '.local-data', 'desktop')
  assert(!fs.existsSync(data))
  const e = new Engine(data, () => {}, false, tools)
  const pid = randomUUID()
  e.db.projects.push({
    id: pid,
    name: '自由讨论',
    path: path.join(root, '讨论'),
    discussion: true,
    git: false,
    base: '',
    refs: [],
  })
  const groups = {}
  for (const n of [60, 600]) {
    const t = e.newTask(pid, n + ' 轮讨论', '', '')
    t.draft = '第 ' + n + ' 轮接着写'
    for (let i = 1; i <= n; i++) {
      t.runs.push({
        id: randomUUID(),
        state: '已完成',
        mode: '讨论',
        provider: 'codex',
        model: '本地模型',
        account: '默认',
        context: '请核对项目交付材料。'.repeat(18),
        native: true,
        prompt: '第 ' + i + ' 次核对，怎样保留以前的设置？',
        answer:
          '第 ' +
          i +
          ' 轮的**核对意见**：先导出设置，升级后对照版本和路径，再确认新旧文件均可读取。',
        time: '2026-12-27 10:00',
      })
    }
    e.sync(t)
    groups[n] = { id: t.id, draft: t.draft }
  }
  e.db.current = groups[60].id
  e.save()
  return { groups, env: portableEnv(bin), bin, data }
}

// Measure one extra keystroke after the timed samples. Detect invalidating
// hundreds of unrelated elements without imposing a machine-specific time limit.
async function styleCost(session, box, p) {
  const counts = []
  const collect = ({ value }) => {
    for (const event of value)
      if (event.name === 'UpdateLayoutTree' && Number.isFinite(event.args?.elementCount))
        counts.push(event.args.elementCount)
  }
  await box.press('Control+End')
  await session.send('Tracing.start', {
    categories: 'devtools.timeline',
    transferMode: 'ReportEvents',
  })
  session.on('Tracing.dataCollected', collect)
  try {
    await p.keyboard.insertText('。')
    await box.evaluate((field) => field.offsetHeight)
  } finally {
    const done = new Promise((resolve) => session.once('Tracing.tracingComplete', resolve))
    await session.send('Tracing.end')
    await done
    session.off('Tracing.dataCollected', collect)
  }
  assert(counts.length > 0, 'Missing renderer style metrics')
  console.log('Elements restyled per edit', counts)
  return Math.max(...counts)
}

async function run(root, { counters, stats, input }) {
  const { groups, env, bin, data } = seed(root)
  const app = await _electron.launch({
    executablePath: require('electron'),
    cwd: root,
    args: [root],
    env,
    timeout: 25000,
  })
  try {
    const workspace = await app.evaluate(({ app }) => [
      app.isPackaged,
      app.getAppPath(),
      app.getPath('userData'),
    ])
    assert.deepEqual(workspace, [false, root, path.join(data, 'userData')])
    const p = await app.firstWindow()
    const errors = []
    p.on('pageerror', (e) => errors.push(e.message))
    p.setDefaultTimeout(20000)
    const session = await p.context().newCDPSession(p)
    const box = p.locator('.compose textarea')
    const meter = await counters(app)
    const state = () => p.evaluate(() => window.desk.invoke({ action: 'get' }))
    await p.locator('#task-' + groups[60].id + '.active').waitFor()
    const initial = await state()
    assert(Object.values(initial.tools).every((t) => path.dirname(t.path) === bin))
    const press = async (n) =>
      p.evaluate(
        async ({ id, n, draft }) => {
          const start = performance.now()
          const row = document.getElementById('task-' + id)
          if (!row.classList.contains('active')) row.click()
          do {
            await new Promise((resolve) => requestAnimationFrame(resolve))
            const field = document.querySelector('.compose textarea')
            if (
              field &&
              document.activeElement === field &&
              !field.readOnly &&
              field.value === draft &&
              document.querySelectorAll('article.turn').length === n &&
              document.querySelector('article.turn:last-of-type').getBoundingClientRect()
                .height > 0
            )
              return +(performance.now() - start).toFixed(2)
          } while (performance.now() - start < 12000)
          throw Error('Did not restore task ' + n)
        },
        { n, ...groups[n] },
      )
    await box.focus()
    const samples = { 60: [], 600: [] }
    const jumps = { 60: [], 600: [] }
    const commit = { 60: [], 600: [] }
    const phrase = '请核对安装包和版本说明，检查异常时能不能保留已有配置。'
    for (let pass = 0; pass < 4; pass++)
      for (const n of [60, 600]) {
        const group = groups[n]
        await meter(true)
        const frame = await press(n)
        const selected = await meter()
        if (pass) {
          assert.equal(selected.calls.select, 1)
          jumps[n].push(frame)
          commit[n].push(selected.select[group.id][0])
        }
        await wait(380)
        await meter(true)
        const prefix = n + ' 轮 · ' + phrase.repeat(2)
        const direct = await measureInput(app, p, box, prefix)
        const { suffix, frames } = await input(p, session)
        await wait(550)
        const after = await meter()
        assert.equal(after.calls.select, undefined)
        assert.equal(after.calls.send, undefined)
        group.draft = prefix + suffix
        const current = await state()
        const t = current.tasks.find((t) => t.id === group.id)
        assert.equal(current.current, group.id)
        assert.equal(t.runs.length, n)
        assert.equal(t.draft, group.draft)
        assert.equal(t.runs.at(-1).context, '')
        if (pass) samples[n].push({ direct: direct.p95, composition: frames.p95 })
        console.log(
          JSON.stringify({
            label: 'typing',
            n,
            pass,
            frame,
            direct: direct.p95,
            composition: frames.p95,
            draftIPC: after.draftMs?.length ? stats(after.draftMs) : undefined,
            calls: after.calls,
            memory: after.memory,
          }),
        )
        if (pass === 1) {
          await box.press('Control+f')
          const q = p.getByLabel('查找当前对话', { exact: true })
          await q.fill('核对意见')
          await p
            .locator('.thread-find')
            .getByText('1 / ' + n, { exact: true })
            .waitFor()
          await q.press('Escape')
          assert.equal(await box.inputValue(), group.draft)
        }
      }
    for (const n of [60, 600])
      console.log(
        JSON.stringify({
          label: 'summary',
          n,
          directP95: stats(samples[n].map((x) => x.direct)).median,
          compositionP95: stats(samples[n].map((x) => x.composition)).median,
          selectFrame: stats(jumps[n]),
          selectIPC: stats(commit[n]),
        }),
      )
    const restyled = await styleCost(session, box, p)
    assert(restyled < 600, 'A single edit invalidated styles across a long conversation')
    groups[600].draft += '。'
    assert.equal(await box.inputValue(), groups[600].draft)
    const last = p.locator('article.turn .message').last()
    await last.hover()
    await last.getByTitle('记到黑板').click()
    await p
      .locator('.board-panel')
      .getByText(/第 600 轮/)
      .first()
      .waitFor()
    const final = await state()
    assert.match(final.tasks.find((t) => t.id === groups[600].id).board, /第 600 轮/)
    assert.equal(await box.inputValue(), groups[600].draft)
    assert.equal(final.tasks.find((t) => t.id === groups[600].id).draft, groups[600].draft)
    assert.equal(fs.existsSync(path.join(bin, 'model-called')), false)
    assert.deepEqual(errors, [])
    console.log('60/600 turn draft, search, IME, switch, pin and call counts OK')
  } finally {
    await app.close()
  }
}
module.exports = { run }
