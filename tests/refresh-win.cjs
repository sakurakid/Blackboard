const assert = require('node:assert/strict')

// Measure an ordinary action whose reply carries a fresh snapshot but
// doesn't touch any previous answers. The observer watches the single changed
// label; a following layout read accounts for synchronous renderer work.
async function measureRefresh(page, turns) {
  const result = await page.evaluate(async () => {
    const frame = () => new Promise((r) => requestAnimationFrame(r))
    const agency = document.querySelector('button.agency')
    const time = (values) => {
      const ordered = values.slice(2).sort((a, b) => a - b)
      const at = (p) => +ordered[Math.ceil(ordered.length * p) - 1].toFixed(2)
      return { median: at(0.5), p95: at(0.95), over16: ordered.filter((x) => x > 16).length }
    }
    const first = agency.textContent
    const read = [],
      update = [],
      cached = []
    const baseline = await window.desk.invoke({ action: 'get' })
    const revision = baseline.runRevision
    if (!revision) throw Error('The saved history has no revision')
    const size = (value) => new TextEncoder().encode(JSON.stringify(value)).length
    const fullBytes = size(baseline)
    let reuseBytes = 0
    for (let i = 0; i < 22; i++) {
      await frame()
      let start = performance.now()
      const snapshot = await window.desk.invoke({ action: 'get' })
      read.push(performance.now() - start)
      const task = snapshot.tasks.find((item) => item.id === snapshot.current)
      if (task.runs.length !== document.querySelectorAll('article.turn').length)
        throw Error('Unexpected turn count')
      await frame()
      start = performance.now()
      const packet = await window.desk.invoke({ action: 'get', knownRuns: revision })
      cached.push(performance.now() - start)
      if (
        !packet.reuseRuns ||
        packet.detail.log !== '' ||
        packet.tasks.find((t) => t.id === packet.current).runs.length
      )
        throw Error('Stable history retransmitted')
      if (!i) reuseBytes = size(packet)
      await frame()
      const old = agency.textContent
      await new Promise((resolve, reject) => {
        const observer = new MutationObserver(() => {
          if (old === agency.textContent) return
          observer.disconnect()
          clearTimeout(limit)
          agency.getBoundingClientRect()
          update.push(performance.now() - start)
          resolve()
        })
        const limit = setTimeout(() => {
          observer.disconnect()
          reject(Error('No setting acknowledgement'))
        }, 6500)
        observer.observe(agency, { childList: true, characterData: true, subtree: true })
        start = performance.now()
        agency.click()
      })
    }
    return {
      setting: time(update),
      get: time(read),
      cached: time(cached),
      fullBytes,
      reuseBytes,
      restored: first === agency.textContent,
      turns: document.querySelectorAll('article.turn').length,
    }
  })
  assert.equal(result.turns, turns)
  assert(result.restored)
  assert(result.reuseBytes < result.fullBytes)
  console.log(JSON.stringify({ label: 'refresh', ...result }))
}
module.exports = { measureRefresh }
