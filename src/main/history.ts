import { isUtf8 } from 'node:buffer'
import fs from 'node:fs'
import path from 'node:path'
import {
  blockedDetail,
  providers,
  status,
  type Task,
  type SidebarTask,
  type Run,
  type State,
  type Snapshot,
  type OfflineText,
} from '../shared'
import { atomic, hash } from './workspace'
import { sender } from '../partner'
import { recheckTest } from './test-evidence'

// A sibling can finish while another step still has a transient preview.
export function durableRun(run: Run): Run {
  if (run.preview === undefined && run.previewSequence === undefined) return run
  const { preview, previewSequence, ...record } = run
  return record
}

// Only an unfinished review can need a confirmation of its old checklist.
// Other copies stay in the local log with the rest of the sent material.
function desktopRuns(runs: Run[]) {
  const last = runs.at(-1)?.dispatch
  const retry =
    last?.direct?.focusText &&
    runs.some(
      (r) => r.dispatch?.id === last.id && (r.state === '失败' || r.state === '已中断'),
    )
  return runs.map((run) => {
    const { dispatch } = run
    const copy = { ...run, context: '' }
    if (copy.diffKey !== undefined) delete copy.diffKey
    if (dispatch?.direct?.focusText && !(retry && dispatch.id === last?.id)) {
      const { focusText, ...direct } = dispatch.direct
      copy.dispatch = { ...dispatch, direct }
    }
    return copy
  })
}

// Historical contexts include repeated thread logs, references and diffs.
// Keep those exact bytes on the worker until the user inspects one step.
export function desktopSnapshot(value: Snapshot, knownRuns?: string): Snapshot {
  const reuse =
    !!value.runRevision &&
    value.runRevision === knownRuns &&
    !!value.detail &&
    !value.detail.customLog
  return {
    ...value,
    ...(reuse ? { reuseRuns: true as const, detail: { ...value.detail!, log: '' } } : {}),
    tasks: value.tasks.map((t) =>
      t.id === value.current && 'dir' in t && t.runs.length
        ? { ...t, runs: reuse ? [] : desktopRuns(t.runs) }
        : t,
    ),
  }
}

type Summary = NonNullable<Task['summary']>
type Index = Summary & { digest?: string }

function metadata(t: Task) {
  // Object spread would invoke the lazy runs getter even when it is overwritten.
  const fields: Record<string, unknown> = Object.create(null)
  for (const key of Object.keys(t)) {
    if (key !== 'runs') fields[key] = Reflect.get(t, key)
  }
  return fields as Omit<Task, 'runs'>
}

function checkRuns(runs: unknown): asserts runs is Run[] {
  if (
    !Array.isArray(runs) ||
    runs.some((r) => !r || typeof r.id !== 'string' || typeof r.state !== 'string')
  )
    throw Error('任务历史格式错误，已停止保存')
}

function read(file: string) {
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || stat.nlink !== 1) throw Error('任务历史文件异常')
  return fs.readFileSync(file)
}

function parse(raw: Buffer) {
  if (!isUtf8(raw)) throw Error('任务历史编码异常，已停止保存，请检查文件或恢复备份')
  return JSON.parse(raw.toString('utf8'))
}

// A task revision is immutable. Publish all new files before replacing the
// index. After interruption, the old index still points to complete revisions.
function create(file: string, contents: Buffer) {
  if (fs.lstatSync(file, { throwIfNoEntry: false })) {
    if (!read(file).equals(contents)) throw Error('任务历史同名文件内容不同，已停止保存')
    return
  }
  atomic(file, contents)
}

export class History {
  private index = new WeakMap<Task, Index>()
  private published?: string
  private attempted?: string
  private dirty = new WeakSet<Task>()
  private unreadable = new WeakSet<Task>()
  constructor(private file: string) {}

  private revision(t: Task, digest: string) {
    const base = path.join(path.dirname(this.file), 'tasks')
    const dir = path.join(base, t.id)
    if (!/^[\w-]+$/.test(t.id) || !/^[a-f0-9]{64}$/.test(digest)) throw Error('任务历史标识无效')
    for (const location of [base, dir]) {
      const stat = fs.lstatSync(location, { throwIfNoEntry: false })
      if (stat && !stat.isDirectory()) throw Error('任务历史目录异常')
    }
    return path.join(dir, 'runs-' + digest + '.json')
  }

  load(readOnly = false): State | undefined {
    if (!fs.lstatSync(this.file, { throwIfNoEntry: false })) return undefined
    const raw = read(this.file)
    const state = parse(raw)
    this.published = hash(raw)
    const { historyVersion, tasks } = state
    if (!Array.isArray(tasks) || (historyVersion !== undefined && historyVersion !== 1))
      throw Error('不支持的任务索引版本')
    if (
      state.startDraft !== undefined &&
      (typeof state.startDraft !== 'string' || state.startDraft.length > 40000)
    )
      throw Error('首页草稿格式异常，已停止保存')
    const ids = new Set<string>()
    for (const t of tasks) {
      if (typeof t.id !== 'string' || !/^[\w-]+$/.test(t.id) || ids.has(t.id))
        throw Error('任务编号无效或重复')
      ids.add(t.id)
      if (!readOnly) recheckTest(t.test)
      if (!historyVersion) {
        checkRuns(t.runs)
        continue
      }
      const ref = t.history
      if (
        'runs' in t ||
        !ref ||
        !Number.isSafeInteger(ref.runs) ||
        ref.runs < 0 ||
        typeof ref.status !== 'string' ||
        !providers.includes(ref.provider) ||
        (ref.runs
          ? typeof ref.digest !== 'string' || !/^[a-f0-9]{64}$/.test(ref.digest)
          : ref.digest !== undefined)
      )
        throw Error('任务历史索引异常，已停止保存')
      if (
        ref.detail !== undefined &&
        (typeof ref.detail !== 'string' ||
          ref.detail.length > 80 ||
          /[\r\n\x00-\x1f]/.test(ref.detail))
      )
        delete ref.detail
      if (t.test?.state === '已过期' && ref.status === '测试通过') {
        ref.status = '有改动'
        delete ref.detail
      }
      delete t.history
      this.index.set(t, ref)
      if (!ref.runs) t.runs = []
      else this.defer(t, ref)
    }
    if (!readOnly && !historyVersion && tasks.length)
      create(
        path.join(path.dirname(this.file), 'state-before-history-' + hash(raw) + '.json'),
        raw,
      )
    delete state.historyVersion
    return state
  }

  private defer(t: Task, ref: Index) {
    Object.defineProperty(t, 'runs', {
      configurable: true,
      enumerable: true,
      get: () => {
        try {
          const raw = read(this.revision(t, ref.digest!))
          if (hash(raw) !== ref.digest) throw Error()
          const value = parse(raw)
          checkRuns(value.runs)
          if (value.task !== t.id || value.runs.length !== ref.runs) throw Error()
          this.unreadable.delete(t)
          Object.defineProperty(t, 'runs', { value: value.runs, writable: true })
          return value.runs
        } catch {
          this.unreadable.add(t)
          throw Error('无法读取「' + t.title + '」的任务历史，请检查文件或恢复备份')
        }
      },
    })
  }

  loaded(t: Task) {
    return !Object.getOwnPropertyDescriptor(t, 'runs')?.get
  }

  // Reuse only an immutable, successfully saved revision. Never wake a lazy
  // task or reuse the last saved answer while a newer one is being written.
  savedRuns(t: Task) {
    const ref = this.index.get(t)
    if (!ref?.digest || this.dirty.has(t) || !this.loaded(t) || ref.runs !== t.runs.length)
      return
    if (t.runs.some((r) => r.state === '执行中' || r.preview)) return
    return ref.digest
  }

  mark(t: Task) {
    this.dirty.add(t)
  }

  summary(t: Task): Summary {
    if (!this.loaded(t)) {
      const { status, provider, runs, compared, detail } = this.index.get(t)!
      return { status, provider, runs, compared, ...(detail ? { detail } : {}) }
    }
    const last = t.runs.at(-1)
    const detail = blockedDetail(t)
    return {
      status: status(t),
      provider: last?.dispatch?.planner?.provider || last?.provider || t.provider,
      compared: last?.dispatch?.direct?.kind === 'compare' || undefined,
      runs: t.runs.length,
      ...(detail ? { detail } : {}),
    }
  }

  private visibleSummary(t: Task) {
    const summary = this.summary(t)
    if (t.draft.trim() || t.quote || t.heldDraft || t.attachments?.length)
      summary.hasDraft = true
    // Keep the on-disk status for crash recovery if the file is restored.
    if (this.unreadable.has(t)) {
      summary.status = '待核对'
      summary.detail = '无法读取任务历史'
    }
    return summary
  }

  summaryView(t: Task): Task {
    return { ...metadata(t), runs: [], summary: this.visibleSummary(t) }
  }

  sidebar(t: Task): SidebarTask {
    // Only the selected task can expose its references, attachments, test
    // output or pending instructions. Keep cold histories asleep.
    const row: SidebarTask = {
      id: t.id,
      pid: t.pid,
      title: t.title,
      branch: t.branch,
      provider: t.provider,
      summary: this.visibleSummary(t),
      draft: '',
      runs: [],
    }
    if (t.archived) row.archived = true
    if (t.unread) row.unread = t.unread
    if (t.direct) row.direct = { kind: t.direct.kind, providers: t.direct.providers }
    return row
  }

  // A retry may follow a long pause while the user frees space. Never
  // replace a different index. A rename can also succeed before an error
  // reaches us, so accept the exact bytes of the attempted publication.
  verifyIndex(tasks: ReadonlySet<Task>) {
    const digest = hash(read(this.file))
    if (digest !== this.published && digest !== this.attempted)
      throw Error('任务历史索引已被外部修改，已保留原文件')
    for (const t of tasks) {
      const prior = this.index.get(t)?.digest
      if (prior && hash(read(this.revision(t, prior))) !== prior)
        throw Error('任务历史已被外部修改，已保留原文件')
    }
  }

  release(t: Task, db: State, active: ReadonlyMap<string, unknown>) {
    const ref = this.index.get(t)
    if (
      t.id !== db.current &&
      !active.has(t.id) &&
      ref?.runs &&
      this.loaded(t) &&
      !this.dirty.has(t)
    )
      this.defer(t, ref)
  }

  save(db: State, active: ReadonlyMap<string, unknown>, hold?: ReadonlySet<Task>) {
    const old: string[] = []
    const next = new WeakMap<Task, Index>()
    const tasks = db.tasks.map((t) => {
      const prior = this.index.get(t)
      let digest = prior?.digest
      if (!prior || this.dirty.has(t) || (this.loaded(t) && prior.runs !== t.runs.length)) {
        // Reuse exactly the bytes hashed for the immutable revision.
        const data = t.runs.length
          ? Buffer.from(JSON.stringify({ task: t.id, runs: t.runs.map(durableRun) }))
          : undefined
        digest = data ? hash(data) : undefined
        if (digest !== prior?.digest) {
          if (prior?.digest) {
            const file = this.revision(t, prior.digest)
            const previous = read(file)
            if (!isUtf8(previous) || hash(previous) !== prior.digest)
              throw Error('任务历史已变化，已停止保存')
            old.push(file)
          }
          if (digest && data) create(this.revision(t, digest), data)
        }
      }
      const history = { ...this.summary(t), digest }
      next.set(t, history)
      return Object.assign(metadata(t), { history })
    })
    const contents = Buffer.from(JSON.stringify({ ...db, historyVersion: 1, tasks }))
    this.attempted = hash(contents)
    atomic(this.file, contents)
    this.published = this.attempted
    this.attempted = undefined
    this.index = next
    this.dirty = new WeakSet()
    // Do not keep every previously opened task alive. Active turns still own
    // references to their runs, including through a change of selection.
    for (const t of db.tasks) if (!hold?.has(t)) this.release(t, db, active)
    // A cleanup failure after publication must not invalidate the new index.
    for (const file of old) {
      try {
        fs.unlinkSync(file)
      } catch {
        // An open file on Windows may remain as an unreferenced revision.
      }
    }
  }
}

// With command execution blocked, read only the selected task. Do not run
// migration, probe tools, read project files or expose the private CLI context.
export function savedText(file: string, reason: string, id?: string): OfflineText {
  const result: OfflineText = { reason, items: [], text: '' }
  try {
    const state = new History(file).load(true)
    if (!state) return result
    const projects = new Map(state.projects.map((p) => [p.id, p.name]))
    result.items = state.tasks.map((t) => ({
      id: t.id,
      label: [projects.get(t.pid), t.title || '未命名任务'].filter(Boolean).join(' · '),
    }))
    const task = state.tasks.find((t) => t.id === (id ?? state.current)) ?? state.tasks[0]
    if (!task) {
      if (state.startDraft) result.text = '已保存的草稿\n' + state.startDraft
      return result
    }
    result.current = task.id
    const lines: string[] = []
    if (task.draft) lines.push('已保存的草稿\n' + task.draft)
    if (task.heldDraft?.draft) lines.push('暂存的草稿\n' + task.heldDraft.draft)
    if (task.board) lines.push('小黑板\n' + task.board)
    try {
      const prompts = new Set<string>()
      for (const run of task.runs) {
        if (!run.dispatch || !prompts.has(run.dispatch.id)) {
          if (run.dispatch) prompts.add(run.dispatch.id)
          lines.push('提问\n' + (run.dispatch?.message ?? run.prompt))
        }
        if (run.answer)
          lines.push(
            sender(run) + (run.state === '已完成' ? '' : ' · 未完成') + '\n' + run.answer,
          )
      }
    } catch {
      lines.push('无法读取这份对话，请检查任务历史或恢复备份。')
    }
    result.text = lines.join('\n\n')
  } catch {
    result.text = '无法读取任务列表，请检查记录文件或恢复备份。'
  }
  return result
}
