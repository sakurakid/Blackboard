import { providers, type Provider } from '../shared'

// One entry represents a single selection of a CLI and account. Replacing an
// entry invalidates both late completions and in-flight reads for that account.
type Entry = {
  last?: number
  pending?: number
  controller?: AbortController
}

const period = 300_000
// Several concurrent turns can finish a few hundred milliseconds apart.
// Start one window at the first completion, never push it back on a busy day.
const batch = 1_500

function due(entry: Entry, now: number) {
  if (entry.controller) return Infinity
  const periodic = entry.last === undefined || entry.last > now ? now : entry.last + period
  return Math.min(periodic, entry.pending ?? Infinity)
}

export class AccountRefresh {
  private entries: Record<Provider, Entry> = { codex: {}, google: {}, claude: {} }
  private visible = false
  private stopped = false
  private timer?: NodeJS.Timeout

  constructor(
    private read: (p: Provider, signal: AbortSignal) => Promise<void>,
    private update: () => void,
  ) {}

  get active() {
    return providers.filter((p) => this.entries[p].controller)
  }

  // Capture before launching a turn. A retry or direct request may skip the
  // task's usual provider entirely. Only invoked providers use this callback.
  onUsage(p: Provider) {
    const entry = this.entries[p]
    return () => {
      if (this.stopped || this.entries[p] !== entry || entry.pending !== undefined) return
      entry.pending = Date.now() + batch
      this.schedule()
    }
  }

  invalidate(p: Provider) {
    if (this.stopped) return
    const old = this.entries[p]
    this.entries[p] = {}
    old.controller?.abort()
    void this.start([p])
  }

  // Picker openings are rate-limited independently, so a recent Codex read
  // does not suppress a needed Antigravity update or vice versa.
  refresh(force = false) {
    const now = Date.now()
    return this.start(
      providers.filter((p) => {
        const last = this.entries[p].last
        return force || last === undefined || last > now || now - last >= 60_000
      }),
    )
  }

  setVisible(visible: boolean) {
    if (this.stopped || this.visible === visible) return
    this.visible = visible
    if (visible) this.poll()
    else clearTimeout(this.timer)
  }

  stop() {
    this.stopped = true
    clearTimeout(this.timer)
    for (const entry of Object.values(this.entries)) {
      entry.controller?.abort()
      delete entry.controller
      delete entry.pending
    }
  }

  private poll() {
    if (this.stopped || !this.visible) return
    const now = Date.now()
    void this.start(providers.filter((p) => due(this.entries[p], now) <= now))
  }

  // A single timer handles periodic reads and coalesced turn completions.
  // When hidden, retain pending entries but leave the worker asleep.
  private schedule() {
    clearTimeout(this.timer)
    if (this.stopped || !this.visible) return
    const now = Date.now()
    const next = Math.min(...providers.map((p) => due(this.entries[p], now)))
    if (Number.isFinite(next)) {
      this.timer = setTimeout(() => this.poll(), Math.max(0, next - now))
      this.timer.unref?.()
    }
  }

  private async start(keys: Provider[]) {
    if (this.stopped) return
    const jobs = keys.flatMap((p) => {
      const entry = this.entries[p]
      if (entry.controller) return []
      const controller = new AbortController()
      entry.controller = controller
      entry.last = Date.now()
      delete entry.pending
      return [{ p, entry, controller }]
    })
    this.schedule()
    if (!jobs.length) return
    this.update()
    await Promise.all(
      jobs.map(async ({ p, entry, controller }) => {
        try {
          await this.read(p, controller.signal)
        } finally {
          if (!controller.signal.aborted) {
            delete entry.controller
            this.schedule()
            this.update()
          }
        }
      }),
    )
  }
}
