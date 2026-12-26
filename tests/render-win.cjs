// Optional rendering stress case for the Windows typing benchmark. Runs
// entirely in the test harness. No metrics are collected by the shipped app.
const assert = require('node:assert/strict')
const { setTimeout: wait } = require('node:timers/promises')

const mixed =
  '\n\n| 检查项 | 结果 |\n| --- | --- |\n| 参数 | 通过 |\n| 失败处理 | 需补测试 |\n\n' +
  '\x60\x60\x60ts\n' +
  Array.from({ length: 36 }, (_, i) => 'assert.equal(readValue(' + i + '), ' + i + ')').join(
    '\n',
  ) +
  '\n\x60\x60\x60'

async function rendererInfo(app, software) {
  const status = await app.evaluate(({ app }) => {
    const features = app.getGPUFeatureStatus()
    return {
      compositing: features.gpu_compositing,
      raster: features.rasterization,
      canvas: features['2d_canvas'],
    }
  })
  console.log(JSON.stringify({ mode: software ? 'software' : 'default', ...status }))
  assert(status.compositing && status.raster, 'GPU 状态未就绪')
  if (software) {
    for (const state of [status.compositing, status.raster])
      assert(/software|disabled|unavailable/.test(state), '当前启动参数未切换到软件渲染')
  }
}

async function scrollProfile(app, page) {
  // Cumulative CPU time is independent of Electron's previous sampling interval.
  // Only measure the same set of app processes throughout the scroll.
  const sample = () =>
    app.evaluate(({ app }) => {
      const all = app.getAppMetrics()
      return {
        ms: performance.now(),
        pids: all
          .map((x) => x.pid)
          .sort()
          .join(','),
        cpu: all.reduce((n, x) => n + x.cpu.cumulativeCPUUsage, 0),
        mib: all.reduce((n, x) => n + x.memory.privateBytes, 0) / 1024,
      }
    })
  assert.equal(await page.locator('article.turn .prose table').count(), 60)
  assert.equal(await page.locator('article.turn .prose pre').count(), 60)
  const samples = [await sample()]
  // Screen refresh rates vary. Measure the actual idle cadence before moving.
  const scroll = page.evaluate(async () => {
    const pane = document.querySelector('.stream')
    const frame = () => new Promise(requestAnimationFrame)
    const base = []
    let last = await frame()
    for (let i = 0; i < 16; ++i) {
      const now = await frame()
      base.push(now - last)
      last = now
    }
    const interval = base.sort((a, b) => a - b)[8]
    const distance = pane.scrollHeight - pane.clientHeight
    const deltas = []
    const start = last
    let top = false
    for (const direction of [-1, 1]) {
      const begin = last
      let fraction = 0
      while (fraction < 1) {
        const now = await frame()
        deltas.push(now - last)
        fraction = Math.min(1, (now - begin) / 1800)
        pane.scrollTop = distance * (direction < 0 ? 1 - fraction : fraction)
        last = now
      }
      if (direction < 0) top = pane.scrollTop < 2
    }
    return {
      interval,
      deltas,
      distance,
      ms: last - start,
      top,
      end: Math.abs(pane.scrollTop - distance) < 2,
    }
  })
  const done = scroll.then(() => true)
  const deadline = performance.now() + 30000
  while (!(await Promise.race([done, wait(250, false)]))) {
    if (performance.now() > deadline) throw Error('滚动采样超时，请保持测试窗口可见')
    samples.push(await sample())
  }
  const result = await scroll
  samples.push(await sample())
  assert(result.distance > 10000 && result.top && result.end, '未滚动到对话首尾')
  const first = samples[0]
  const last = samples.at(-1)
  assert(
    samples.every((x) => x.pids === first.pids && Number.isFinite(x.cpu)),
    'CPU 采样无效',
  )
  const use = (a, b) => (100000 * (b.cpu - a.cpu)) / (b.ms - a.ms)
  const peaks = samples
    .slice(1)
    .flatMap((s, i) => (s.ms - samples[i].ms > 200 ? [use(samples[i], s)] : []))
  assert(peaks.length > 5)
  const gaps = result.deltas.sort((a, b) => a - b)
  const round = (n) => Math.round(n * 10) / 10
  console.log(
    JSON.stringify({
      label: 'scroll',
      distance: result.distance,
      ms: round(result.ms),
      frames: gaps.length,
      baselineMs: round(result.interval),
      p95Ms: round(gaps[Math.ceil(0.95 * gaps.length) - 1]),
      slow: gaps.filter((x) => x > result.interval * 1.5).length,
      peakMiB: round(Math.max(...samples.map((x) => x.mib))),
      cpuPct: round(use(first, last)),
      peakCpuPct: round(Math.max(...peaks)),
    }),
  )
}
module.exports = { mixed, rendererInfo, scrollProfile }
