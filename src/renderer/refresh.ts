import {
  turnRoot,
  selectedTask,
  type PreviewFrame,
  type Snapshot,
  type TaskListItem,
} from '../shared'

export type SavedRuns = {
  task: string
  revision: string
  log: string
  runs: Snapshot['tasks'][number]['runs']
}

export function savedRuns(db: Snapshot): SavedRuns | undefined {
  const revision = db.runRevision
  if (!revision || !db.detail || db.detail.customLog) return
  const task = selectedTask(db)
  if (task?.runs.length) return { task: task.id, revision, log: db.detail.log, runs: task.runs }
}

// Restore only from the exact array this request offered. Other responses
// may have arrived in between. A mismatch requires a full read, never a
// replay of the action nor an empty conversation.
export function restoreRuns(db: Snapshot, prior?: SavedRuns): Snapshot | undefined {
  if (!db.reuseRuns) return db
  if (!prior || prior.task !== db.current || prior.revision !== db.runRevision) return
  const t = selectedTask(db)
  if (!t || t.runs.length || !db.detail || db.detail.customLog || db.detail.log) return
  const { reuseRuns, ...snapshot } = db
  return {
    ...snapshot,
    detail: { ...db.detail, log: prior.log },
    tasks: snapshot.tasks.map((row) => (row === t ? { ...t, runs: prior.runs } : row)),
  }
}

// A full snapshot must already have supplied the first preview. A late packet
// cannot recreate a finished step, replace a tool action or cross a retry.
export function applyPreview(db: Snapshot | undefined, frame: PreviewFrame) {
  if (!db || db.current !== frame.task) return db
  const i = db.tasks.findIndex((t) => t.id === frame.task)
  if (i < 0) return db
  const task = db.tasks[i]
  if (!('dir' in task)) return db
  const j = task.runs.findIndex((r) => r.id === frame.run)
  const run = task.runs[j]
  if (
    !run?.preview ||
    run.state !== '执行中' ||
    run.mode === '修改' ||
    run.native ||
    run.actions?.length ||
    turnRoot(run) !== frame.root ||
    frame.sequence <= (run.previewSequence ?? 0)
  )
    return db
  const runs = task.runs.slice()
  runs[j] = { ...run, preview: frame.text, previewSequence: frame.sequence }
  const tasks = db.tasks.slice()
  tasks[i] = { ...task, runs }
  return { ...db, tasks }
}

// Stream frames can change reply text but never menu targets, unread flags,
// titles or status. Share the accepted task array until any such data changes.
export type WorkspaceView = { db: Snapshot; rows: TaskListItem[] }
export function workspaceView(db: Snapshot): WorkspaceView {
  return { db, rows: db.tasks }
}
export function previewView(view: WorkspaceView | undefined, frame: PreviewFrame) {
  const db = applyPreview(view?.db, frame)
  return !view || !db || db === view.db ? view : { db, rows: view.rows }
}
export function markViewRead(
  view: WorkspaceView | undefined,
  id: string,
  version: TaskListItem['unread'],
) {
  const db = view?.db
  if (!db || !version || !db.tasks.some((t) => t.id === id && t.unread === version)) return view
  return workspaceView({
    ...db,
    tasks: db.tasks.map((row) => (row.id === id ? { ...row, unread: undefined } : row)),
  })
}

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

  // While switching or reading, request a trailing snapshot instead. A late
  // account/probe response cannot overwrite a newer preview.
  acceptPreview() {
    if (this.busy || this.loading) return false
    ++this.epoch
    return true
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
