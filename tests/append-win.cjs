const assert = require('node:assert/strict')

// Capture Enter and the layout of the matching new question in the same
// renderer clock. Do not include the answer, or Playwright's polling interval.
async function observeAppend(page) {
  await page.evaluate(() => {
    const samples = []
    const stream = document.querySelector('.stream')
    let pending
    const key = (event) => {
      if (event.key !== 'Enter' || event.target !== document.querySelector('.compose textarea'))
        return
      pending = { start: performance.now(), text: event.target.value }
    }
    const observer = new MutationObserver(() => {
      if (!pending) return
      const questions = stream.querySelectorAll('article.turn .question')
      const question = questions[questions.length - 1]
      if (!question || question.textContent !== pending.text) return
      if (question.getBoundingClientRect().height <= 0) return
      samples.push({ turn: questions.length, elapsed: performance.now() - pending.start })
      pending = undefined
    })
    observer.observe(stream, { childList: true, subtree: true })
    window.addEventListener('keydown', key, true)
    window.stopAppendTest = () => {
      window.removeEventListener('keydown', key, true)
      observer.disconnect()
      delete window.stopAppendTest
      return samples
    }
  })
  return async () => {
    const samples = await page.evaluate(() => window.stopAppendTest())
    assert.equal(samples.length, 60)
    assert(samples.every(({ turn, elapsed }, i) => turn === i + 1 && elapsed > 0))
    for (const first of [1, 21, 41]) {
      const values = samples
        .slice(first - 1, first + 19)
        .map((x) => x.elapsed)
        .sort((a, b) => a - b)
      const median = (values[9] + values[10]) / 2
      console.log(
        JSON.stringify({
          label: 'append',
          first,
          count: values.length,
          median: +median.toFixed(2),
          p95: +values[18].toFixed(2),
          over16: values.filter((x) => x > 16.7).length,
        }),
      )
    }
  }
}
module.exports = { observeAppend }
