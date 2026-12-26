// Measure each input through its pending React layout, without including
// round trips between the Windows test harness and the browser process.
const assert = require('node:assert/strict')

async function measureInput(app, p, field, text, composition) {
  await field.fill('')
  await field.focus()
  await field.evaluate((box) => {
    const samples = []
    let composing = 0
    const measure = (e) => {
      if (e.target !== box) return
      if (e.isComposing) composing++
      const t = e.timeStamp
      queueMicrotask(() => {
        void box.offsetHeight
        samples.push(performance.now() - t)
      })
    }
    window.addEventListener('input', measure)
    window.stopMeasuring = () => {
      window.removeEventListener('input', measure)
      delete window.stopMeasuring
      return { samples, composing }
    }
  })
  let data
  try {
    if (composition) await composition()
    else for (const ch of text) await p.keyboard.insertText(ch)
  } finally {
    // Remove the listener even when a test action fails.
    data = await p.evaluate(() => window.stopMeasuring())
  }
  const { samples, composing } = data
  assert.equal(await field.inputValue(), text)
  if (composition) assert(composing > 0, '没有收到组词事件')
  else assert.equal(samples.length, text.length)
  const v = samples.sort((a, b) => a - b)
  const ms = (n) => Math.round(n * 100) / 100
  const appMiB = await app.evaluate(({ app }) =>
    Math.round(app.getAppMetrics().reduce((n, x) => n + x.memory.privateBytes, 0) / 1024),
  )
  return {
    appMiB,
    count: v.length,
    median: ms(v[Math.floor(v.length / 2)]),
    p95: ms(v[Math.ceil(v.length * 0.95) - 1]),
    over16: v.filter((x) => x > 16.7).length,
    ...(composition ? { composing } : {}),
  }
}
module.exports = { measureInput }
