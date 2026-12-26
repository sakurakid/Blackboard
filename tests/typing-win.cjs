// Real Electron renderer under a long thread. Model calls are offline fixtures.
require('./test-setup.cjs')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const { _electron } = require('playwright-core')
const { desktopEnv, writeCli } = require('./fixture-cli.cjs')
const { setTimeout: wait } = require('node:timers/promises')

const software = process.argv.includes('--software')
const rendering = process.argv.includes('--scroll') ? require('./render-win.cjs') : undefined
if (software && !rendering) throw Error('软件渲染对照需同时指定 --scroll')
const base = path.resolve('.local-data/checks')
const draft =
  '请保留已有接口，逐项检查改动有没有影响其他项目，补充异常路径并核对测试结果。'.repeat(2)
const paragraphs = Array.from(
  { length: 9 },
  (_, i) =>
    i +
    1 +
    '. **校验边界**　缓存失效后重新加载项目配置。记录实际使用的配置版本，避免重试覆盖原先保存的内容。检查取消、超时和重复提交。',
).join('\n')
const response =
  '### 审阅意见\n\n' +
  paragraphs +
  '\n\n参考 `src/config.ts`，先测试兼容性。' +
  (rendering?.mixed ?? '')
const source = `#!/usr/bin/env node
if(process.argv.includes('--version')){console.log('fixture');process.exit()}
require('node:fs').readFileSync(0,'utf8')
if(!process.argv.includes('read-only')) process.exit(1)
console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:${JSON.stringify(response)}}}))
console.log(JSON.stringify({type:'turn.completed'}))
`
function metrics(data) {
  const v = [...data].sort((a, b) => a - b)
  const ms = (n) => Math.round(n * 100) / 100
  return {
    count: v.length,
    median: ms(v[Math.floor(v.length / 2)]),
    p95: ms(v[Math.ceil(v.length * 0.95) - 1]),
    over16: v.filter((x) => x > 16.7).length,
  }
}

async function run() {
  if (process.platform !== 'win32') throw Error('需要 Windows 打包版')
  fs.mkdirSync(base, { recursive: true })
  const dir = fs.mkdtempSync(path.join(base, 'typing-'))
  const bins = ['codex', 'claude', 'agy'].map((name) => writeCli(dir, name, source))
  const startedAt = performance.now()
  const app = await _electron.launch({
    executablePath: path.resolve('dist/windows/Blackboard.exe'),
    args: software ? ['--disable-gpu'] : [],
    env: desktopEnv(dir),
    timeout: 25000,
  })
  try {
    const p = await app.firstWindow()
    const session = await p.context().newCDPSession(p)
    async function profile(label) {
      const processes = await app.evaluate(({ app }) =>
        app
          .getAppMetrics()
          .map((x) => [x.name || x.type, Math.round(x.memory.privateBytes / 1024)]),
      )
      const { usedSize, totalSize } = await session.send('Runtime.getHeapUsage')
      const { nodes, jsEventListeners } = await session.send('Memory.getDOMCounters')
      console.log(
        JSON.stringify({
          label,
          processes,
          jsMiB: Math.round(usedSize / 1048576),
          capacityMiB: Math.round(totalSize / 1048576),
          nodes,
          jsEventListeners,
        }),
      )
    }
    p.setDefaultTimeout(15000)
    const start = p.locator('.start-choice').first()
    await start.waitFor()
    if (rendering) {
      console.log(
        JSON.stringify({ label: 'startup', ms: Math.round(performance.now() - startedAt) }),
      )
      await rendering.rendererInfo(app, software)
    }
    await start.click()
    const box = p.locator('.compose textarea')
    await box.waitFor()
    const state = () => p.evaluate(() => window.desk.invoke({ action: 'get' }))
    assert.equal((await state()).tools.codex.path, bins[0])
    for (let turn = 1; turn <= 60; turn++) {
      await box.fill('检查项目配置的边界条件，第 ' + turn + ' 轮。')
      await box.press('Enter')
      await p.waitForFunction(
        (n) =>
          document.querySelectorAll('article.turn .prose h3').length === n &&
          document.querySelector('.send:not(.stopping)') !== null,
        turn,
      )
      if (turn % 20 === 0) await profile('turn ' + turn)
      if (turn !== 1 && turn !== 60) continue
      await wait(600)
      await box.focus()
      for (let round = 1; round <= 3; round++) {
        await box.fill('')
        await p.evaluate(() => {
          const box = document.querySelector('.compose textarea')
          const samples = []
          window.typingSamples = samples
          // The window listener runs after React's delegated input handler.
          // Read the layout in a microtask to include pending DOM updates.
          const measure = (e) => {
            if (e.target !== box) return
            const t = e.timeStamp
            queueMicrotask(() => {
              void box.offsetHeight
              samples.push(performance.now() - t)
            })
          }
          window.addEventListener('input', measure)
          window.stopMeasuring = () => window.removeEventListener('input', measure)
        })
        for (const ch of draft) await p.keyboard.insertText(ch)
        const data = await p.evaluate(() => {
          window.stopMeasuring()
          return window.typingSamples
        })
        assert.equal(await box.inputValue(), draft)
        assert.equal(data.length, draft.length)
        const appMiB = await app.evaluate(({ app }) =>
          Math.round(app.getAppMetrics().reduce((n, x) => n + x.memory.privateBytes, 0) / 1024),
        )
        console.log(JSON.stringify({ turn, round, appMiB, ...metrics(data) }))
      }
      const started = performance.now()
      const current = await state()
      const fetchMs = Math.round(performance.now() - started)
      assert.equal(current.tasks[0].draft, draft)
      console.log(
        JSON.stringify({
          turn,
          fetchMs,
          snapshotBytes: Buffer.byteLength(JSON.stringify(current)),
          historyBytes: current.tasks[0].runs.reduce(
            (n, r) => n + Buffer.byteLength(r.context || ''),
            0,
          ),
        }),
      )
      await profile('draft ' + turn)
    }
    await wait(3000)
    await profile('after idle')
    if (rendering) {
      await rendering.scrollProfile(app, p)
      await wait(1000)
      await profile('after scroll')
    }
    if (process.argv.includes('--diagnose')) {
      await session.send('HeapProfiler.collectGarbage')
      await wait(500)
      await profile('diagnostic GC')
    }
    await box.press('Control+f')
    const query = p.getByLabel('查找当前对话', { exact: true })
    await query.fill('审阅意见')
    await p.locator('.thread-find').getByText('1 / 60', { exact: true }).waitFor()
    await query.press('Escape')
    assert.equal(await box.inputValue(), draft)
    await p.getByTitle('新建讨论', { exact: true }).click()
    await p.locator('.tab').getByText('新对话', { exact: true }).waitFor()
    assert.equal(await box.inputValue(), '')
    await wait(1000)
    await profile('blank chat')
    await p.locator('.tree .task').filter({ hasText: '检查项目配置' }).click()
    await p.waitForFunction(
      (d) => document.querySelector('.compose textarea')?.value === d,
      draft,
    )
    const last = p.locator('article.turn .message').last()
    await last.hover()
    await last.getByTitle('记到黑板').click()
    await p
      .locator('.board-panel')
      .getByText(/审阅意见/)
      .first()
      .waitFor()
    const db = await state()
    assert(db.tasks.find((t) => t.id === db.current).board.includes('审阅意见'))
    assert.equal(await box.inputValue(), draft)
    console.log('Search, task switch, pin latest and preserve draft OK')
  } finally {
    await app.close()
    if (path.dirname(dir) === base && path.basename(dir).startsWith('typing-'))
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
