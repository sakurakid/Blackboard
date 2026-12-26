// Main window and inspectors each own one queue. A burst of worker events
// schedules at most one read after the current one. Actions invalidate any
// previous read, even if the user immediately returns to the same task.
export class RefreshQueue {
  private loading = false
  private dirty = false
  private busy = false
  private epoch = 0
  private issued = 0
  private applied = 0

  constructor(private readonly read: () => Promise<unknown>) {}

  begin() {
    this.busy = true
    ++this.epoch
  }

  end() {
    this.busy = false
    ++this.epoch
    if (this.dirty) this.request()
  }

  capture(task: string) {
    const epoch = this.epoch
    const ticket = ++this.issued
    return (current: string) => {
      if (this.busy || epoch !== this.epoch || task !== current || ticket < this.applied)
        return false
      this.applied = ticket
      return true
    }
  }

  request = () => {
    if (this.busy || this.loading) {
      this.dirty = true
      return
    }
    this.loading = true
    this.dirty = false
    // Each reader reports its own errors, and may be retried by a later event.
    void this.read().finally(() => {
      this.loading = false
      if (this.dirty && !this.busy) this.request()
    })
  }
}
