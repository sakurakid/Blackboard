// Measure real packaged builds with offline fixtures on one Windows desktop.
// Use a private app copy so the hundreds of disposable tasks are reclaimed.
const assert = require('node:assert/strict')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { withSuite } = require('./windows-suite.cjs')
const { copyTree } = require('../scripts/copy-tree.cjs')
const { inventory } = require('../scripts/portable.cjs')
const { measureInput } = require('./input-samples.cjs')

async function inCopy(run) {
  if (process.platform !== 'win32') throw Error('需要 Windows 打包版')
  const src = path.resolve(
    process.argv.includes('--prior') ? '.local-data/win-prior' : 'dist/windows',
  )
  inventory(src)
  return withSuite(async (dir) => {
    const target = path.join(dir, 'dist', 'windows')
    copyTree(src, target)
    inventory(target)
    await run(path.join(target, 'Blackboard.exe'))
    inventory(target)
  })
}

async function composition(session, box, interval = 0) {
  const word = '检查'
  const repeats = 10
  const pieces = ['j', 'jian', 'jianch', 'jiancha', word]
  const events = await box.evaluateHandle((el) => {
    const counts = { start: 0, update: 0, end: 0 }
    const ctrl = new AbortController()
    for (const kind of Object.keys(counts))
      el.addEventListener('composition' + kind, () => counts[kind]++, { signal: ctrl.signal })
    return { ctrl, counts }
  })
  const enter = async () => {
    for (let i = 0; i < repeats; i++) {
      for (const text of pieces) {
        await session.send('Input.imeSetComposition', {
          text,
          selectionStart: text.length,
          selectionEnd: text.length,
        })
        if (interval) await wait(interval)
      }
      await session.send('Input.insertText', { text: word })
    }
  }
  return {
    enter,
    expected: word.repeat(repeats),
    verify: async () => {
      const counts = await events.evaluate(({ ctrl, counts }) => {
        ctrl.abort()
        return counts
      })
      await events.dispose()
      assert.equal(counts.start, repeats)
      assert(counts.update >= pieces.length * repeats)
      assert.equal(counts.end, repeats)
      return counts
    },
  }
}

async function switchTasks(p, ids) {
  // Measure the renderer action through the accepted snapshot, including IPC,
  // changing rows, restoring the draft and a forced layout. No host round trip.
  return p.evaluate(async ([a, b]) => {
    const values = []
    for (let i = 0; i < 14; i++) {
      const id = i % 2 ? a : b
      const target = document.getElementById('task-' + id)
      const start = performance.now()
      const ms = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          observer.disconnect()
          reject(Error('task switch timeout'))
        }, 6000)
        const observer = new MutationObserver(() => {
          if (!document.getElementById('task-' + id)?.classList.contains('active')) return
          void document.querySelector('.compose textarea').offsetHeight
          const duration = performance.now() - start
          observer.disconnect()
          clearTimeout(timer)
          resolve(duration)
        })
        observer.observe(document.querySelector('.tree'), {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ['class'],
        })
        target.click()
      })
      if (i >= 2) values.push(ms)
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      )
    }
    values.sort((a, b) => a - b)
    return {
      count: values.length,
      median: +values[Math.floor(values.length / 2)].toFixed(2),
      max: +values.at(-1).toFixed(2),
    }
  }, ids)
}

async function sample(app, p, session, box, state) {
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  const version = await app.evaluate(({ app }) => app.getVersion())
  const words = 'Compare the three task notes and keep the newest draft for review. '
  for (const tasks of [15, 200, 500]) {
    await p.evaluate(async (total) => {
      const db = await window.desk.invoke({ action: 'get' })
      const id = db.projects.find((project) => project.discussion).id
      for (let n = db.tasks.length; n < total; n++) {
        const value = '回归测试与交付清单 · ' + String(n).padStart(3, '0')
        await window.desk.invoke({ action: 'new', id, value })
      }
    }, tasks)
    await p.reload()
    await p.waitForFunction((n) => document.querySelectorAll('.task-entry').length === n, tasks)
    await box.fill('输入预热')
    await wait(650)
    const plain = await measureInput(app, p, box, words)
    const ime = await composition(session, box)
    const composed = await measureInput(app, p, box, ime.expected, ime.enter)
    const events = await ime.verify()
    const db = await state()
    assert.equal(db.tasks.length, tasks)
    const other = db.tasks.find((t) => t.id !== db.current && !t.draft)
    assert.equal(db.tasks.find((t) => t.id === db.current).draft, ime.expected)
    const switches = await switchTasks(p, [db.current, other.id])
    assert.equal(await box.inputValue(), ime.expected)
    assert.equal((await state()).current, db.current)
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ version, tasks, plain, composed, events, switches }))
  }
}

module.exports = { inCopy, sample, composition, switchTasks }
