import { desktopSnapshot } from './history'
import { Engine } from './engine'
import { resolveOutput } from './outputs'
import { hash, proposalKey } from './workspace'
const port = process.parentPort
let closing = false
const ready = Engine.open(
  process.argv[2],
  (progress) => {
    if (!closing) port.postMessage({ refresh: true, progress })
  },
  process.env.DESK_TEST !== '1' || process.env.DESK_TEST_ACCOUNTS === '1',
)
void ready
  .then((engine) => {
    engine.onResult = (id, label) => {
      if (!closing) port.postMessage({ result: { id, label } })
    }
    return engine.accounts?.refresh()
  })
  .catch(() => {})
const poll = setInterval(
  () => void ready.then((engine) => engine.accounts?.refresh()).catch(() => {}),
  300000,
)
port.on('message', async ({ data: { key, c } }) => {
  try {
    if (c.action === 'quit') {
      // An unreadable state file must not trap a failed startup in the quit loop.
      const engine = await ready.catch(() => undefined)
      if (!engine) return process.exit(0)
      if (c.value !== 'discardDraft') engine.flushDrafts()
      closing = true
      clearInterval(poll)
      engine.accounts?.stop()
      for (const stop of engine.stops.values()) stop()
      const timer = setInterval(() => {
        if (!engine.stops.size) {
          clearInterval(timer)
          process.exit(0)
        }
      }, 60)
      return
    }
    const engine = await ready
    if (closing) throw Error('正在关闭')
    if (c.action === 'output') {
      port.postMessage({
        key,
        value: resolveOutput(engine.root, engine.panelState(c.panelRoot), c),
      })
      return
    }
    if (c.action === 'inspect') {
      port.postMessage({ key, value: engine.inspect(c.id) })
      return
    }
    const value = await engine.request(c)
    if (typeof value !== 'string' && value.detail)
      Object.assign(value.detail, {
        contextKey: hash(value.detail.context),
        proposalKey: proposalKey(value.tasks.find((t) => t.id === value.current)?.proposal),
      })
    port.postMessage({
      key,
      value: typeof value === 'string' ? value : desktopSnapshot(value, c.knownRuns),
    })
  } catch (e) {
    port.postMessage({ key, error: (e as Error).message })
  }
})
