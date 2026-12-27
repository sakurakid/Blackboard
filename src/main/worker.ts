import { setTimeout as delay } from 'node:timers/promises'
import { selectedTask } from '../shared'
import { desktopSnapshot } from './history'
import { Engine } from './engine'
import { protectWorker } from './worker-job'
import { drainStops } from './commands'
import { PackageReader } from './package-reader'
import { resolveOutput } from './outputs'
import { hash, proposalKey } from './workspace'
const port = process.parentPort
const packages = new PackageReader()
let closing = false
let visible = process.argv[3] !== 'hidden'
async function openWorker() {
  try {
    await protectWorker()
  } catch (e) {
    port.postMessage({ blocked: e instanceof Error ? e.message : 'Windows 进程保护未启动。' })
    throw e
  }
  return Engine.open(
    process.argv[2],
    (progress) => {
      if (!closing) port.postMessage({ refresh: true, progress })
    },
    process.env.DESK_TEST !== '1' || process.env.DESK_TEST_ACCOUNTS === '1',
    process.argv[4] === 'recover',
  )
}
const ready = openWorker()
void ready
  .then((engine) => {
    engine.onResult = (id, label) => {
      if (!closing) port.postMessage({ result: { id, label } })
    }
    engine.accounts?.setVisible(visible)
  })
  .catch(() => {})
port.on('message', async ({ data: { key, c, visibility } }) => {
  try {
    if (typeof visibility === 'boolean') {
      visible = visibility
      const engine = await ready
      if (!closing) engine.accounts?.setVisible(visible)
      return
    }
    if (c.action === 'quit') {
      // An unreadable state file must not trap a failed startup in the quit loop.
      const engine = await ready.catch(() => undefined)
      if (!engine) return process.exit(0)
      const discard = c.value === 'discardDraft'
      if (!discard) engine.flushDrafts()
      closing = true
      packages.cancelAll()
      engine.accounts?.setVisible(false)
      try {
        for (const stop of engine.stops.values()) stop()
        while (engine.stops.size) await delay(60)
        // Stopping a CLI can itself produce a final draft or a failed write.
        if (!discard) engine.flushDrafts()
      } catch (error) {
        closing = false
        engine.accounts?.setVisible(visible)
        engine.notify()
        throw error
      }
      engine.accounts?.stop()
      await drainStops()
      return process.exit(0)
    }
    const engine = await ready
    if (closing) throw Error('正在关闭')
    if (c.action === 'output') {
      const locate = (intent: 'info' | 'open' | 'reveal' | 'preview' = 'open') =>
        resolveOutput(engine.root, engine.panelState(c.panelRoot), { ...c, intent })
      const value =
        typeof c.intent === 'object'
          ? await packages.run(c.scope, c.intent, () => {
              const result = locate('info')
              if (result.kind !== 'package') throw Error('请选择安装包或压缩包')
              return result
            })
          : locate(c.intent)
      port.postMessage({ key, value })
      return
    }
    if (c.action === 'stepDiff') {
      port.postMessage({ key, value: engine.stepDiff(c.id, c.step, c.value) })
      return
    }
    if (c.action === 'previewReview') {
      port.postMessage({ key, value: engine.previewReview(c.id, c.directKey) })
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
        proposalKey: proposalKey(selectedTask(value)?.proposal),
      })
    port.postMessage({
      key,
      value: typeof value === 'string' ? value : desktopSnapshot(value, c.knownRuns),
    })
  } catch (e) {
    port.postMessage({ key, error: (e as Error).message })
  }
})
