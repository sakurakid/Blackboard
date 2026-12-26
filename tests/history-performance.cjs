// Isolate synchronous revision commits from Git, model processes and rendering.
// Every measured sample changes the content and publishes an index on disk.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { History } = require('../src/main/history.ts')
const { hash } = require('../src/main/workspace.ts')

const base = path.resolve('.local-data/checks')
fs.mkdirSync(base, { recursive: true })
const root = fs.mkdtempSync(path.join(base, 'history-bench-'))
const context = '确认变更范围，保留原任务的草稿和依赖。📚\nconst safe = true\n'.repeat(400)
const round = (x) => +x.toFixed(2)

function measure(turns) {
  const id = 'turns-' + turns
  const file = path.join(root, id + '.json')
  const history = new History(file)
  const runs = Array.from({ length: turns }, (_, i) => ({
    id: 'run-' + i,
    state: '已完成',
    provider: 'codex',
    context: i + '\n' + context,
    prompt: '检查本次修改，特别注意边界。',
    answer: '简要说明'.repeat(120),
  }))
  const task = { id, runs, provider: 'codex', draft: '尚未提交的草稿' }
  const db = { tasks: [task], current: id }
  const active = new Map()
  const times = []
  let peakBuffers = 0
  for (let i = -5; i < 40; i++) {
    runs.at(-1).answer = '已完成 ' + i
    history.mark(task)
    const start = performance.now()
    history.save(db, active)
    const ms = performance.now() - start
    if (i >= 0) times.push(ms)
    peakBuffers = Math.max(peakBuffers, process.memoryUsage().arrayBuffers)
  }
  const peakRSS = process.resourceUsage().maxRSS
  const data = Buffer.from(JSON.stringify({ task: id, runs }))
  const dir = path.join(root, 'tasks', id)
  const name = 'runs-' + hash(data) + '.json'
  assert.deepEqual(fs.readdirSync(dir), [name])
  assert(fs.readFileSync(path.join(dir, name)).equals(data))
  assert.deepEqual(new History(file).load(), db)
  times.sort((a, b) => a - b)
  console.log(
    JSON.stringify({
      turns,
      bytes: data.length,
      count: times.length,
      medianMs: round((times[19] + times[20]) / 2),
      p95Ms: round(times[37]),
      sampledBuffersMiB: round(peakBuffers / 2 ** 20),
      processPeakMiB: round(peakRSS / 1024),
    }),
  )
}

try {
  for (const turns of [1, 60, 180]) measure(turns)
} finally {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 })
}
