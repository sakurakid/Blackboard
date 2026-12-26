// The tested binaries are copied first. The only diagnostic in the disposable
// worker counts get requests in memory and writes timestamps once, on shutdown.
const fs = require('node:fs')
const assert = require('node:assert/strict')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { copyTree } = require('../scripts/copy-tree.cjs')

const frames = 20
const fixture = [
  'const fs = require("node:fs")',
  'if (fs.existsSync(__dirname + "/measure")) {',
  'const emit = x => console.log(JSON.stringify(x))',
  'const delta = delta => emit({type:"response.output_text.delta", delta})',
  'delta("等待测量。")',
  'let n=0',
  'function next(){',
  ' if (!fs.existsSync(__dirname+"/go")) return setTimeout(next,20)',
  ' if (++n <= ' + frames + ') {',
  '   delta("进度"+n+"T"+Date.now()+"。只读核对方案和实现之间的差异，保留测试结论。\\n")',
  '   return setTimeout(next,250)',
  ' }',
  ' if (!fs.existsSync(__dirname+"/finish")) return setTimeout(next,25)',
  ' emit({type:"item.completed",item:{type:"agent_message",text:"核对已完成。"}})',
  ' emit({type:"turn.completed"})',
  '}',
  'next()',
  '} else ',
].join('\n')

function instrument(dir) {
  const build = path.join(dir, 'dist', 'windows')
  const src = path.resolve(
    process.argv.includes('--prior') ? '.local-data/win-prior' : 'dist/windows',
  )
  assert(require('../scripts/cleanup.cjs').managed(src, false))
  copyTree(src, build)
  const worker = path.join(build, 'resources/app/out/main/worker.js')
  const timings = path.join(dir, 'requests.json')
  fs.appendFileSync(
    worker,
    [
      '',
      ';{',
      ' const reads = []',
      ' process.parentPort.on("message", ({data:{c}}) => {',
      '  if (c.action === "get") reads.push(Date.now())',
      '  if (c.action === "quit") require("node:fs").writeFileSync(' +
        JSON.stringify(timings) +
        ',JSON.stringify(reads))',
      ' })',
      '}',
      '',
    ].join('\n'),
  )
  const results = []
  const version = require(path.join(build, 'resources/app/package.json')).version
  return {
    executablePath: path.join(build, 'Blackboard.exe'),
    sample: async (...args) => results.push(await sample(dir, ...args)),
    report() {
      if (!results.length) return
      const reads = JSON.parse(fs.readFileSync(timings, 'utf8'))
      assert(reads.length > 0, '没有检测到工作进程的初始读取')
      for (const { start, end, ...metrics } of results) {
        const gets = reads.filter((t) => t >= start && t <= end).length
        console.log(JSON.stringify({ version, ...metrics, gets }))
      }
    },
  }
}

async function sample(dir, app, p, session, box, turn) {
  const flag = (name) => fs.writeFileSync(path.join(dir, name), '1')
  const appMetrics = () =>
    app.evaluate(({ app }) => {
      const stats = app.getAppMetrics()
      return {
        cpu: stats.reduce((n, x) => n + x.cpu.cumulativeCPUUsage, 0),
        mib: Math.round(stats.reduce((n, x) => n + x.memory.privateBytes, 0) / 1024),
        pids: stats
          .map((x) => x.pid)
          .sort()
          .join(','),
      }
    })
  const duration = async () =>
    (await session.send('Performance.getMetrics')).metrics.find(
      (x) => x.name === 'TaskDuration',
    ).value
  flag('measure')
  await box.fill('请只读核对当前方案。')
  await box.press('Enter')
  await p
    .locator('.answer.streaming')
    .getByText(/等待测量/)
    .waitFor()
  await box.fill('这条草稿要保留')
  await wait(600)
  await session.send('Performance.enable')
  await p.evaluate(() => {
    const pane = document.querySelector('.stream')
    const data = { latency: [], scroll: null, regressed: false }
    window.progressSample = data
    const watch = new MutationObserver(() => {
      const text = pane.querySelector('.answer.streaming')?.textContent
      const matches = Array.from((text || '').matchAll(/进度(\d+)T(\d+)。/g))
      if (matches.length < data.latency.length) data.regressed = true
      for (const [, i, t] of matches.slice(data.latency.length)) {
        if (+i !== data.latency.length + 1) data.regressed = true
        data.latency.push(Date.now() - Number(t))
      }
    })
    watch.observe(pane, { characterData: true, subtree: true, childList: true })
    window.stopSample = () => watch.disconnect()
  })
  const before = await appMetrics()
  const t0 = await duration()
  const start = Date.now()
  flag('go')
  if (turn === 60) {
    await p.waitForFunction(() => window.progressSample.latency.length >= 10)
    await p.evaluate(() => {
      const pane = document.querySelector('.stream')
      pane.scrollTop = 360
      window.progressSample.scroll = pane.scrollTop
    })
  }
  await p.waitForFunction((n) => window.progressSample.latency.length === n, frames)
  await wait(100)
  const end = Date.now()
  const t1 = await duration()
  const after = await appMetrics()
  assert.equal(before.pids, after.pids)
  const data = await p.evaluate(() => {
    window.stopSample()
    return window.progressSample
  })
  assert.equal(data.regressed, false, '预览文本倒退')
  flag('finish')
  await p.locator('.send:not(.stopping)').waitFor()
  await p.locator('article.turn').last().getByText('核对已完成。', { exact: true }).waitFor()
  assert.equal(await box.inputValue(), '这条草稿要保留')
  assert.equal(await p.locator('.answer.streaming').count(), 0)
  await wait(150)
  const pos = await p.locator('.stream').evaluate((el) => ({
    top: el.scrollTop,
    left: el.scrollHeight - el.clientHeight - el.scrollTop,
  }))
  if (turn === 60)
    assert(Math.abs(pos.top - data.scroll) < 3 && data.scroll > 0, '上滑回看被打断')
  else assert(pos.left < 3, '没有跟随最后一段')
  await session.send('Performance.disable')
  for (const f of ['measure', 'go', 'finish']) fs.unlinkSync(path.join(dir, f))
  const ms = data.latency.sort((a, b) => a - b)
  return {
    turn,
    frames,
    start,
    end,
    appMiB: after.mib,
    cpuMs: Math.round(1000 * (after.cpu - before.cpu)),
    tasksMs: Math.round(1000 * (t1 - t0)),
    p50: ms[Math.floor(frames / 2)],
    p95: ms[Math.ceil(frames * 0.95) - 1],
    max: ms.at(-1),
  }
}
async function worktree(dir, p) {
  const snapshot = await p.evaluate(() => window.desk.invoke({ action: 'sample' }))
  const root = snapshot.tasks.find((t) => t.id === snapshot.current).dir
  const rel = path.relative(path.join(dir, '.local-data'), root)
  assert(!path.isAbsolute(rel) && !rel.startsWith('..') && rel.includes('worktrees'))
  require('./review-files.cjs').fillChanges(root)
  fs.writeFileSync(path.join(root, '测试.ts'), 'export const ready = true\n')
  await p.reload()
  await p.waitForFunction(() => document.querySelectorAll('.change-list .file').length === 80)
}
module.exports = { fixture, instrument, worktree }
