// Real Electron renderer under a long thread. Model calls are offline fixtures.
require('./test-setup.cjs')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const { _electron } = require('playwright-core')
const { desktopEnv, writeCli } = require('./fixture-cli.cjs')
const { setTimeout: wait } = require('node:timers/promises')

const streaming = process.argv.includes('--stream') ? require('./stream-win.cjs') : undefined
const tasks = process.argv.includes('--tasks') ? require('./sidebar-bench.cjs') : undefined
const software = process.argv.includes('--software')
const rendering = process.argv.includes('--scroll') ? require('./render-win.cjs') : undefined
if (software && !rendering) throw Error('软件渲染对照需同时指定 --scroll')
const { measureInput } = require('./input-samples.cjs')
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
${streaming ? streaming.fixture : ''}{
console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:${JSON.stringify(response)}}}))
console.log(JSON.stringify({type:'turn.completed'}))
}
`

async function run(copy) {
  if (process.platform !== 'win32') throw Error('需要 Windows 打包版')
  fs.mkdirSync(base, { recursive: true })
  const dir = fs.mkdtempSync(path.join(base, 'typing-'))
  const bins = ['codex', 'claude', 'agy'].map((name) => writeCli(dir, name, source))
  const probe = streaming?.instrument(dir)
  const startedAt = performance.now()
  const app = await _electron.launch({
    executablePath:
      copy || probe?.executablePath || path.resolve('dist/windows/Blackboard.exe'),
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
    const project = probe && process.argv.includes('--worktree')
    if (project) await streaming.worktree(dir, p)
    else await start.click()
    const box = p.locator('.compose textarea')
    await box.waitFor()
    const state = () => p.evaluate(() => window.desk.invoke({ action: 'get' }))
    assert.equal((await state()).tools.codex.path, bins[0])
    if (tasks) return await tasks.sample(app, p, session, box, state)
    if (project) return await probe.sample(app, p, session, box, '80 files')
    const reportAppend =
      !probe && process.argv.includes('--append')
        ? await require('./append-win.cjs').observeAppend(p)
        : undefined
    for (let turn = 1; turn <= 60; turn++) {
      await box.fill('检查项目配置的边界条件，第 ' + turn + ' 轮。')
      await box.press('Enter')
      await p.waitForFunction(
        (n) =>
          document.querySelectorAll('article.turn .prose h3').length === n &&
          document.querySelector('.send:not(.stopping)') !== null,
        turn,
      )
      if (probe) {
        if (turn === 1 || turn === 60) await probe.sample(app, p, session, box, turn)
        continue
      }
      if (turn % 20 === 0) await profile('turn ' + turn)
      if (turn !== 1 && turn !== 60) continue
      await wait(600)
      await box.focus()
      for (let round = 1; round <= 3; round++) {
        console.log(
          JSON.stringify({ turn, round, ...(await measureInput(app, p, box, draft)) }),
        )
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
    if (probe) return
    if (reportAppend) await reportAppend()
    if (process.argv.includes('--refresh')) {
      await wait(250)
      await require('./refresh-win.cjs').measureRefresh(p, 60)
    }
    await wait(3000)
    await profile('after idle')
    if (rendering) {
      if (reportAppend) await rendering.rendererInfo(app, software)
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
    probe?.report()
    if (path.dirname(dir) === base && path.basename(dir).startsWith('typing-'))
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
  }
}
const bench =
  tasks && process.argv.includes('--profile')
    ? require('./sidebar-profile.cjs')()
    : tasks
      ? tasks.inCopy(run)
      : run()
bench.catch((e) => {
  console.error(e)
  process.exitCode = 1
})
