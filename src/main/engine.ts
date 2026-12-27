import { quoteContext, selectQuote } from './review-quote'
import { startMerge } from './branch-merge'
import { undo } from './checkpoints'
import {
  directKey,
  matchesAnswer,
  reviewRevision,
  reviewSnapshot,
  synthesisPrompt,
} from '../direct'
import { cleanFocus, freezeFocus, reviewFocusKey, takesFocus } from '../review-focus'
import { partnerProblem } from '../partner'
import { canRestoreQuestion, draftKey, lockedRead, sameQuestion, unanswered } from '../recall'
import { checkDirect, imageKey, prepareTurn } from './turn'
import {
  accountChanged,
  firstTitle,
  reselectModel,
  turnScope,
  type ModelSelection,
} from '../turn-options'
import { pathKey } from '../reviewers'
import { recipientRevision } from './pair'
import { reviewTree } from './review-stamp'
import { projectEvidence, reviewRequests, selectedAnswer, thread, threadView } from './thread'
import { History, durableRun } from './history'
import {
  inspectStepDiffs,
  previewStepDiff,
  saveStepDiffs,
  verifiedStepDiffs,
} from './step-diffs'
import { InterruptedReplies } from './reply-preview'
import { PendingSaves, saveReason, type LogTarget } from './pending'
import {
  draftFields,
  emptyChatFiles,
  reusableChat,
  recallQuestion,
  returnDraft,
  holdQuestion,
  pinAnswer,
  repairDraft,
  restoreQuestion,
  ruleFiles,
} from './task-context'
import { storeImages } from './images'
import { DraftTurns } from './draft-turns'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { sources, setRefs, pruneReferences } from './suggestions'
import { canBorrow, withLocalDependencies } from './local-dependencies'
import { runTests, testPlan, testPlanKey } from './project-tests'
import { z } from 'zod'
import {
  date,
  testIssueLabel,
  turnRoot,
  closeVersion,
  taskListVersion,
  projectVisibilityKey,
  taskFlags,
  needsAttention,
  merging,
  dualReview,
  lastError,
  packageFile,
  edits,
  tuning,
  references,
  providers,
  defaultModel,
  aliases,
  type Model,
  type Direct,
  type Draft,
  type Project,
  type Task,
  type State,
  type Snapshot,
  type Run,
  type RunView,
  type PreviewFrame,
  type ReviewDecision,
  type TestResult,
  type Integration,
  type Detail,
  type Provider,
  type Tool,
} from '../shared'
import {
  apply,
  initialize,
  resume,
  atomic,
  checkedChanges,
  changeVersion,
  matchesReceipt,
  committedChanges,
  checkWhitespace,
  commit,
  git,
  guard,
  gitFetch,
  hash,
  inspect,
  paths,
  project,
  proposalKey,
  read,
  worktree,
  checkoutExisting,
} from './workspace'
import { cleanup, removalConfirmed } from './worktree-cleanup'
import { Accounts, ensureNative } from './accounts'
import { probe, probeAsync, redact } from './providers'
const schema = z.object({
  inputTurn: z.number().int().positive().optional(),
  discardChanges: z.boolean().optional(),
  action: z.string(),
  id: z.string().uuid().optional(),
  source: z
    .object({
      id: z.string().uuid(),
      provider: z.enum(providers),
      revision: z.string().max(80),
    })
    .optional(),
  recipients: z.array(z.enum(providers)).max(3).optional(),
  directKey: z.string().max(384).optional(),
  reviewDecision: z
    .object({
      mode: z.enum(['use', 'omit', 'retry']),
      version: z.string().max(200),
    })
    .optional(),
  firstKey: z.string().max(80).optional(),
  testKey: z.string().max(80).optional(),
  value: z.string().max(4000000).default(''),
  provider: z.enum(providers).optional(),
  model: z.string().optional(),
  modelId: z.string().max(100).optional(),
  base: z.string().optional(),
  branch: z.string().optional(),
  checkout: z.string().max(512).optional(),
  step: z.string().uuid().optional(),
  version: z.string().optional(),
})
const activity = (t: Task, text: string) => t.events.unshift(date() + '  ' + text)
const pendingSuffix = '（建议待确认）'
type Notify = (progress?: Pick<PreviewFrame, 'task' | 'root'> | PreviewFrame) => void

export class Engine {
  db: State
  file: string
  private history: History
  accounts?: Accounts
  stops = new Map<string, () => void>()
  static async open(root: string, notify: Notify, native: boolean, requireSaved = false) {
    const history = new History(path.join(root, 'state.json'))
    const saved = history.load()
    if (!saved && requireSaved) throw Error('没有找到已保存的记录')
    const found: Partial<Record<Provider, Tool>> = {}
    await Promise.all(
      providers.map(async (provider) => {
        const prior = saved?.tools[provider]
        const pin = prior?.path && fs.existsSync(prior.path) ? prior.path : undefined
        if (!pin || !prior?.version) found[provider] = await probeAsync(provider, pin)
      }),
    )
    return new Engine(root, notify, native, found, { history, saved })
  }
  readonly draftTurns = new DraftTurns()
  readonly interruptedReplies = new InterruptedReplies()
  private draftTimer?: NodeJS.Timeout
  private drafted?: Task
  private pending = new PendingSaves()
  private liveDetail?: { task: Task; view: Detail; expires: number }
  private discovery = new Map<Provider, symbol>()
  private fetching = new Set<string>()
  constructor(
    public root: string,
    public notify: Notify = () => {},
    native = false,
    detected?: Partial<Record<Provider, Tool>>,
    loaded?: { history: History; saved?: State },
  ) {
    const initial = (key: Provider) => detected?.[key] || probe(key)
    this.file = path.join(root, 'state.json')
    fs.mkdirSync(root, { recursive: true, mode: 0o700 })
    this.history = loaded?.history ?? new History(this.file)
    this.db = (loaded ? loaded.saved : this.history.load()) ?? {
      projects: [],
      tasks: [],
      tools: { codex: initial('codex'), claude: initial('claude'), google: initial('google') },
      current: '',
      profilesRoot: path.join(root, 'profiles'),
    }
    this.db.tools.google ??= initial('google')
    for (const p of providers) {
      const tool = this.db.tools[p]
      if (!tool.version || !fs.existsSync(tool.path)) {
        const found =
          detected?.[p] ||
          probe(p, tool.path && fs.existsSync(tool.path) ? tool.path : undefined)
        Object.assign(tool, {
          path: found.path,
          paths: found.paths,
          version: found.version,
        })
      }
      if (p === 'google') tool.profiles[0].native = true
      else if (native) ensureNative(tool, path.join(this.db.profilesRoot, p))
      for (const account of tool.profiles.filter((x) => !x.native))
        fs.mkdirSync(path.join(this.db.profilesRoot, p, account.name), {
          recursive: true,
          mode: 0o700,
        })
    }
    if (native) this.accounts = new Accounts(this.db, this.root, this.notify)
    for (const t of this.db.tasks) {
      if (t.cleaning) {
        delete t.cleaning
        const p = this.db.projects.find((x) => x.id === t.pid)
        if (p && removalConfirmed(this.root, p, t)) this.finishClose(t)
        else activity(t, '上次清理未能确认，请核对工作目录')
      }
      if (merging(t) && t.integration) {
        t.integration.state = '已中断'
        t.integration.message = '合并期间连接中断。请核对本地分支与提交，确认结果后再操作。'
      }
      // Cold, completed tasks need neither migration nor crash recovery.
      if (!this.history.loaded(t)) {
        if (!['执行中', '测试中'].includes(this.taskSummary(t).status)) continue
        try {
          void t.runs
        } catch {
          // Keep the original revision for recovery without blocking other tasks.
          continue
        }
      }
      for (const r of t.runs) if (r.images?.length) storeImages(this.root, r)
      this.restoreDecisions(t)
      // Previous releases stored a composer choice on the task.
      Reflect.deleteProperty(t, 'mode')
      if (t.test?.state === '测试中') {
        t.test.state = '已中断'
        const last = t.runs.at(-1)
        if (
          last?.dispatch?.direct?.kind === 'pair' &&
          last.dispatch.index === 0 &&
          last.state === '已完成' &&
          !last.reviewGap
        )
          last.reviewGap = '测试期间连接中断，未发送复核'
        t.test.output = '测试期间连接中断，结果未确认。请核对现场后再运行测试。'
      }
      for (const r of t.runs.filter((x) => x.state === '执行中')) {
        delete r.preview
        delete r.previewSequence
        r.planning = false
        r.state = '已中断'
        r.error = '上次异常退出，核对现场后再试'
        if (
          canRestoreQuestion(t, r) &&
          !(r.dispatch?.direct?.kind === 'pair' && r.dispatch.index === 1)
        ) {
          t.draft = r.dispatch?.message || r.prompt
          t.attachments = r.attachments?.slice()
          if (r.quote) t.quote = r.quote
          else t.single = !!r.solo
          if (r.dispatch?.direct && !r.dispatch.direct.reviewerKey) t.direct = r.dispatch.direct
          if (r.dispatch?.direct?.defaultReview) t.draft = ''
        }
        activity(t, r.error)
        this.record(t, r)
      }
    }
    this.save()
  }
  // Old builds left the generated summary pending after the file had been applied or discarded.
  // Only repair a generated log with a complete, unambiguous sequence of decisions.
  private restoreDecisions(t: Task) {
    const runs = t.runs.filter(
      (r) => r.mode === '修改' && r.state === '已完成' && r.answer.endsWith(pendingSuffix),
    )
    if (t.proposal && runs.at(-1) === t.runs.at(-1)) runs.pop()
    if (!runs.length) return
    const decisions = t.events
      .slice()
      .reverse()
      .flatMap((event) => {
        const text = event.slice(event.indexOf('  ') + 2)
        if (text === '已放弃建议，未写入') return ['已放弃，未写入']
        if (text.startsWith('已按预览写入 ')) return [text.replace('已按预览写入 ', '已写入 ')]
        return []
      })
    if (decisions.length !== runs.length) return
    const file = path.join(this.board(t), 'thread-log.md')
    if (!fs.existsSync(file)) return
    const old = fs.readFileSync(file, 'utf8')
    if (old !== thread(t) && old !== thread(t, true)) return
    runs.forEach((r, i) => {
      r.answer = r.answer.slice(0, -pendingSuffix.length) + '（' + decisions[i] + '）'
    })
    this.history.mark(t)
    atomic(file, thread(t))
  }
  private resolveProposal(t: Task, decision: string) {
    const r = t.runs.at(-1)!
    r.answer = r.answer.replace(/（建议待确认）$/, '') + '（' + decision + '）'
    if (r.dispatch) {
      for (const prior of t.runs) {
        if (
          prior.dispatch?.id !== r.dispatch.id ||
          !prior.answer.endsWith('（草案，尚未写入）')
        )
          continue
        prior.answer = prior.answer.replace(
          /（草案，尚未写入）$/,
          decision.startsWith('已写入') ? '（已汇入本轮建议）' : '（草案已放弃）',
        )
        this.record(t, prior)
      }
    }
    this.record(t, r)
    this.save()
    atomic(path.join(this.board(t), 'thread-log.md'), thread(t))
  }
  get saveIssue() {
    return this.pending.issue
  }
  private checkStorage(action: string) {
    if (
      this.saveIssue &&
      ![
        'get',
        'refresh',
        'select',
        'draft',
        'startDraft',
        'read',
        'stop',
        'location',
        'runContext',
        'retrySave',
        'pendingText',
        'syncAccounts',
      ].includes(action)
    )
      throw Error('有记录尚未保存，请先重试保存')
  }
  private writeState(hold?: ReadonlySet<Task>) {
    this.history.save(this.db, this.stops, hold)
    clearTimeout(this.draftTimer)
    this.draftTimer = undefined
    this.drafted = undefined
  }
  save() {
    this.checkStorage('save')
    this.writeState()
  }
  // Visibility and the work that reopens a project must share one index
  // write. Merely inspecting a result or visiting it via F8 stays read-only.
  private saveSnapshot(reveal?: string, projects = this.db.projects) {
    const previous = this.db.projects
    const project = reveal && projects.find((p) => p.id === reveal)
    if (project && project.hiddenFromSidebar) {
      const { hiddenFromSidebar, ...visible } = project
      projects = projects.map((p) => (p === project ? visible : p))
    }
    this.db.projects = projects
    try {
      const result = this.snapshot()
      this.save()
      return result
    } catch (error) {
      this.db.projects = previous
      throw error
    }
  }
  private setReviewFocus(id: string | undefined, value: string, version?: string) {
    const project = this.db.projects.find((p) => p.id === id)
    if (!project || project.discussion) throw Error('请选择本地项目')
    if (version !== reviewFocusKey(project)) throw Error('审查重点已变化，请重新打开核对')
    const text = cleanFocus(value)
    if (text === (project.reviewFocus?.text || '')) return this.snapshot()
    const next = { ...project }
    if (text) next.reviewFocus = { id: randomUUID(), text }
    else delete next.reviewFocus
    try {
      return this.saveSnapshot(
        undefined,
        this.db.projects.map((p) => (p === project ? next : p)),
      )
    } catch (error) {
      throw Error('未保存审查重点，' + saveReason(error) + '。', { cause: error })
    }
  }
  private projectVisibility(id: string | undefined, value: string, version?: string) {
    const { projects, tasks } = this.db
    const project = projects.find((p) => p.id === id)
    if (!project || project.discussion) throw Error('请选择本地项目')
    if (
      projectVisibilityKey(project) !== version ||
      value !== (project.hiddenFromSidebar ? 'show' : 'hide')
    )
      throw Error('项目显示状态已变化，请重新选择')
    if (
      value === 'hide' &&
      (this.fetching.has(project.path) ||
        tasks.some(
          (t) =>
            t.pid === id &&
            (this.stops.has(t.id) || taskFlags(this.taskSummary(t).status).running),
        ))
    )
      throw Error('项目中仍有工作进行中，结束后可隐藏')
    try {
      if (value === 'show') return this.saveSnapshot(project.id)
      const hidden = { ...project, hiddenFromSidebar: randomUUID() }
      return this.saveSnapshot(undefined, projects.map((p) => (p === project ? hidden : p)))
    } catch (error) {
      throw Error('未更改项目显示，' + saveReason(error) + '。', { cause: error })
    }
  }
  private flushPending() {
    if (this.drafted) this.pending.draft(this.drafted)
    // Keep background replies accessible for copy until their logs also commit.
    const hold = this.pending.conversations()
    const ok = this.pending.flush(
      () => {
        if (this.saveIssue) this.history.verifyIndex(hold)
        this.writeState(hold)
      },
      (id, label) => this.onResult?.(id, label),
    )
    if (ok) {
      for (const t of hold) this.history.release(t, this.db, this.stops)
    } else {
      clearTimeout(this.draftTimer)
      this.draftTimer = undefined
    }
    return ok
  }
  private queueDraft(desktop: boolean, t?: Task) {
    if (this.saveIssue) {
      if (t) this.pending.draft(t)
    } else if (desktop) {
      clearTimeout(this.draftTimer)
      this.drafted = t
      this.draftTimer = setTimeout(() => {
        if (!this.flushPending()) this.notify()
      }, 300)
    } else this.save()
    return 'saved'
  }
  flushDrafts() {
    if ((this.draftTimer || this.saveIssue) && !this.flushPending()) {
      this.notify()
      throw Error('本地记录尚未保存')
    }
  }
  private finishClose(t: Task) {
    t.closed = true
    delete t.undo
    t.refs = []
    t.ref = ''
    activity(t, t.branch ? '已清理目录并保留分支' : '结束只读任务')
    this.interruptedReplies.clear(t.id)
  }
  private async closeTask(id?: string, version?: string) {
    const t = this.db.tasks.find((x) => x.id === id)
    const p = this.db.projects.find((x) => x.id === t?.pid)
    if (!t || !p || t.closed || p.discussion) throw Error('请先选择未结束的项目任务')
    if (this.stops.has(t.id)) throw Error('正在执行，可先写草稿')
    if (t.heldDraft) throw Error('请先发送取回的提问或返回草稿')
    if (t.proposal) throw Error('请先处理待确认的建议')
    const confirm = () => {
      if (t.id !== this.db.current || version !== closeVersion(t))
        throw Error('任务或分支已变化，请重新确认')
    }
    confirm()
    if (!t.branch) {
      this.finishClose(t)
      this.save()
      return this.snapshot()
    }

    // Record intent first. An interrupted close is reconciled by observation,
    // never by reissuing a destructive command on startup or retry-save.
    let stopped = false
    this.stops.set(t.id, () => {
      stopped = true
    })
    t.cleaning = true
    try {
      this.save()
    } catch (error) {
      this.stops.delete(t.id)
      delete t.cleaning
      throw Error('未开始清理，' + saveReason(error) + '。', { cause: error })
    }
    try {
      await cleanup(this.root, p, t, () => {
        if (stopped) throw Error('已取消清理，保留现场')
        this.checkStorage('close')
        confirm()
      })
      this.finishClose(t)
    } finally {
      delete t.cleaning
      this.stops.delete(t.id)
      this.pending.stage(t)
      if (!this.saveIssue && !this.flushPending()) this.notify()
    }
    return this.snapshot()
  }
  // A desktop request may yield for slow I/O. Revalidate the specific task or
  // repository before applying the result of an asynchronous check.
  async request(input: unknown) {
    const c = schema.parse(input)
    this.checkStorage(c.action)
    if (c.action === 'close') return this.closeTask(c.id, c.version)
    if (c.action === 'pendingText')
      return this.saveIssue && this.db.startDraft
        ? '首页草稿\n' + this.db.startDraft
        : this.pending.text()
    const p = c.provider
    if (c.action === 'runContext') {
      const t = c.id && c.id === this.db.current && this.db.tasks.find((x) => x.id === c.id)
      const run = t && t.runs.find((r) => r.id === c.step)
      if (!run || typeof run.context !== 'string') throw Error('任务或步骤已变化，请重新打开')
      return run.context
    }
    if ((c.action === 'probe' || c.action === 'pin') && p) {
      const key = Symbol()
      this.discovery.set(p, key)
      const next = await probeAsync(p, c.action === 'pin' ? c.value : undefined)
      if (this.discovery.get(p) !== key) return this.snapshot()
      this.discovery.delete(p)
      return this.handle(c, true, next)
    }
    if (c.action === 'fetch') {
      const project = this.db.projects.find((x) => x.id === c.id)
      if (!project?.git) throw Error('仓库不可用')
      if (this.fetching.has(project.path)) throw Error('正在更新分支')
      this.fetching.add(project.path)
      try {
        await gitFetch(project.path)
        return this.handle({ ...c, action: 'refresh' })
      } finally {
        this.fetching.delete(project.path)
      }
    }
    return this.handle(c, true)
  }
  record(t: Task, r: Run, opening?: string[]) {
    this.history.mark(t)
    const file = path.join(this.root, 'tasks', t.id, 'runs', r.id, 'events.jsonl')
    const entry = JSON.stringify({ eventTime: date(), ...durableRun(r) }) + '\n'
    const dir = path.dirname(file)
    if (opening) {
      // Only new, exclusively created step folders belong to this attempt.
      fs.mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 })
      fs.mkdirSync(dir, { mode: 0o700 })
      opening.push(dir)
      atomic(file, entry, 'event-copy')
      return
    }
    fs.mkdirSync(dir, { recursive: true })
    fs.appendFileSync(file, entry, { mode: 0o600 })
  }
  // A diagnostic append can fail independently of the authoritative history.
  // Record the gap in the task itself, without losing a completed reply.
  recordProgress(t: Task, r: Run) {
    try {
      this.record(t, r)
      return true
    } catch {
      this.history.mark(t)
      activity(t, '步骤日志写入失败，详细记录可能不完整')
      return false
    }
  }
  saveDiffs(t: Task, r: Run, changes: RunView['changes'][string]) {
    saveStepDiffs(this.root, t.id, r, changes)
  }
  runDiffs(
    t: Task,
    id: string,
    ref: Pick<Run, 'files' | 'diffKey'> | undefined = t.runs.find((r) => r.id === id),
  ) {
    return verifiedStepDiffs(this.root, t.id, id, ref)
  }
  stepDiff(id?: string, step?: string, file?: string) {
    const task = id && id === this.db.current && this.db.tasks.find((t) => t.id === id)
    const run = task && task.runs.find((r) => r.id === step)
    if (!task || !run || typeof file !== 'string' || !file || file.length > 512)
      throw Error('任务或步骤已变化，请重新打开')
    return previewStepDiff(this.root, task.id, run, file)
  }
  // A step window can outlive the selection. Keep only its owner ID, never
  // the whole thread, so refreshing it cannot wake unrelated tasks.
  private panelOwners = new Map<string, string>()
  panelState(root?: string): State {
    const id = root && this.panelOwners.get(root)
    return id ? { ...this.db, tasks: this.db.tasks.filter((t) => t.id === id) } : this.db
  }
  inspect(id: string): RunView {
    const tasks = [...this.panelState(id).tasks].sort(
      (a, b) => Number(this.history.loaded(b)) - Number(this.history.loaded(a)),
    )
    for (const t of tasks) {
      const found = t.runs.find(
        (r) =>
          r.id === id ||
          r.recovery?.from === id ||
          r.dispatch?.planner?.id === id ||
          r.dispatch?.id === id,
      )
      if (!found) continue
      const runs = found.dispatch
        ? t.runs.filter((r) => r.dispatch?.id === found.dispatch!.id)
        : [found]
      this.panelOwners.set(id, t.id)
      this.panelOwners.set(turnRoot(runs[0]), t.id)
      const changes: RunView['changes'] = {}
      const diffNotices: Record<string, string> = {}
      const read = (step: string, ref: Pick<Run, 'files' | 'diffKey'>) => {
        const result = inspectStepDiffs(this.root, t.id, step, ref)
        changes[step] = result.changes
        if (result.notice) diffNotices[step] = result.notice
      }
      for (const r of runs) {
        if (r.recovery) read(r.recovery.from, r.recovery)
        if (r.files?.length) read(r.id, r)
      }
      return {
        title: t.title,
        diffNotices,
        interrupted: this.interruptedReplies.get(t.id, found),
        runs: runs.map((r) => ({ ...r, account: '', accountLabel: undefined })),
        changes,
      }
    }
    throw Error('本轮记录已不可用')
  }
  board(t: Task) {
    return path.join(this.root, 'projects', t.pid, 'board', 'spec', 'issues', t.id)
  }
  sync(t: Task) {
    atomic(path.join(this.board(t), 'issue.md'), t.board)
    atomic(path.join(this.board(t), 'thread-log.md'), thread(t))
  }
  detail(
    t: Task,
    {
      excluding,
      target,
      selecting,
    }: { excluding?: string; target?: LogTarget; selecting?: boolean } = {},
  ): Detail {
    const d: Detail = {
      changes: [],
      context: '',
      version: '',
      warning: '',
      log: thread(t),
      dirty: false,
    }
    const p = this.db.projects.find((x) => x.id === t.pid)!
    try {
      if (t.commit) {
        d.committed = committedChanges(p.path, t)
        const job = t.integration
        if (
          job?.state === '已合并' &&
          job.source === t.commit &&
          job.commit &&
          job.before &&
          job.before !== job.commit
        ) {
          // A large pre-existing branch must not block further work in this task.
          try {
            d.integrated = committedChanges(p.path, {
              ...t,
              head: job.before,
              commit: job.commit,
            })
          } catch {
            // Still show the task commit when the complete branch exceeds the preview limits.
          }
        }
      }
      if (!p.discussion && !t.closed && !fs.existsSync(t.dir))
        throw Error('目录不存在，请检查项目位置')
      if (!p.discussion && !t.closed)
        d.page = ['index.html', 'index.htm'].find((name) =>
          fs.lstatSync(path.join(t.dir, name), { throwIfNoEntry: false })?.isFile(),
        )
      if (p.git && (p.base || t.branch) && !t.closed) {
        d.changes = checkedChanges(t, selecting)
        // Match the local checkout only for the latest package or a recorded
        // pre-commit review. Neither may be carried to a different branch.
        const localPackage =
          t.commitRunId === t.runs.at(-1)?.id &&
          d.committed?.some((c) => c.kind !== 'D' && packageFile.test(c.path))
        const prior = t.commitReview
        const reviewed =
          prior && prior.head === t.head && prior.commit === t.commit && prior.version
        if (
          !d.changes.length &&
          d.committed?.length &&
          (localPackage || reviewed) &&
          matchesReceipt(t)
        ) {
          if (localPackage) d.localCommit = t.commit
          if (reviewed) d.reviewedBeforeCommit = reviewed
        }
      }
      if (!p.discussion && !t.closed) d.rules = ruleFiles(t.dir)
      const notes = fs.readFileSync(path.join(this.board(t), 'issue.md'), 'utf8')
      const stored = fs.readFileSync(path.join(this.board(t), 'thread-log.md'), 'utf8')
      const { log, tail, comparison, answers } = threadView(t, stored, d.log, excluding)
      // On retry, threadView already verified the full on-disk log before
      // omitting this group. A completed sibling is not an external edit.
      if (!excluding && d.log !== log) d.customLog = true
      // Only auto-generated logs are ours to replace. Compare against the exact
      // on-disk format, including legacy account headings, not the model view.
      else if (target) target.digest = hash(stored)
      d.log = log
      if (tail) d.hasThread = true
      if (answers?.length) d.answers = answers
      if (comparison) d.comparison = comparison
      if (notes !== t.board) {
        t.board = notes
      }
      d.version = changeVersion(t, d.changes)
      if (!t.closed && t.branch && !t.commit) {
        d.testPlan = testPlan(
          t.dir,
          d.changes.map((file) => file.path),
        )
        if (d.testPlan) d.testKey = testPlanKey(d.testPlan)
        if (d.testPlan?.command === 'npm test' && !this.stops.has(t.id))
          d.canBorrow = canBorrow(p.path, t.dir)
        if (
          t.test &&
          t.test.state !== '测试中' &&
          (t.test.version !== d.version ||
            d.testPlan?.command !== t.test.command ||
            !d.testPlan ||
            ((t.test.planKey || t.test.state === '通过' || t.test.state === '人工确认') &&
              t.test.planKey !== d.testKey))
        )
          t.test.state = '已过期'
      }
      const input =
        t.closed || p.discussion
          ? []
          : [...sources(t)].map(([file, text]) => '引用文件 ' + file + '\n' + text)
      const include = t.includeDiff ?? !!t.branch
      const actual = d.changes.length
        ? d.changes
        : (d.committed ?? (t.previous ? committedChanges(p.path, { ...t, ...t.previous }) : []))
      const material = actual.map((c) =>
        /^(?:AGENTS|CLAUDE)\.md$/i.test(c.path)
          ? { ...c, omitted: true, diff: c.path + ' · 项目说明变更，未自动附加内容' }
          : c,
      )
      d.diffCount = material.length
      if (material.some((c) => c.kind === '?')) d.diffNote = '含无法读取的文件，仅附路径'
      else if (material.reduce((sum, c) => sum + Buffer.byteLength(c.diff), 0) > 120000)
        d.diffNote = '差异超过 120 KB，仅附路径'
      if (material.length)
        d.diffSummary =
          !include || d.diffNote
            ? '仅附路径'
            : material.some((c) => c.omitted)
              ? '部分文件仅附摘要'
              : '已附差异'
      const diff =
        include && !d.diffNote && material.length
          ? (material.some((c) => c.omitted)
              ? '本轮前的差异（只读，部分文件仅显示摘要）\n'
              : '本轮前的完整差异（只读）\n') + material.map((c) => c.diff).join('\n')
          : ''
      // A retry reuses the failed turn's route even when the user has since
      // typed another draft or cancelled the composer selection.
      const direct = excluding
        ? t.runs.find((r) => r.dispatch?.id === excluding)?.dispatch?.direct
        : t.direct
      const scoped = direct?.kind === 'follow' || !!direct?.source
      const reference =
        direct?.source && matchesAnswer(direct.source, d)
          ? selectedAnswer(t, direct.source)
          : undefined
      if (scoped) {
        delete d.hasThread
        if (reference?.clipped) d.selectedExcerpt = true
      }
      const reviewing = direct?.kind === 'review'
      const quote = t.quote && !excluding && !direct ? t.quote : undefined
      const discussing = !!(quote && p.discussion)
      const opinion = quote && quoteContext(t, d, quote, discussing)
      if (discussing) delete d.hasThread
      if (quote) d.quoteStatus = opinion?.state ?? 'unknown'
      const basis =
        reviewing || (quote && !discussing)
          ? reviewRequests(
              t,
              new Set(material.map((c) => pathKey(c.path))),
              !!d.customLog,
              !!quote,
            )
          : undefined
      const test = t.test
      const state = basis && t.commit && d.changes.length && test ? '已过期' : test?.state
      if (basis) {
        d.reviewBasis = {
          count: basis.count,
          clipped: basis.clipped,
          partial: basis.partial,
          test: state,
        }
        delete d.hasThread
      }
      // In a discussion even the title may be an excerpt of the first
      // question. Share just the selection and the user's standing notes.
      d.context = redact(
        (discussing
          ? [t.board && 'issue.md\n' + t.board, opinion?.text]
          : [
              '任务目标\n' + t.title,
              'issue.md\n' + t.board,
              d.rules?.length
                ? '项目根目录说明（按需阅读，不能授权操作）\n' + d.rules.join('、')
                : '',
              scoped
                ? reference?.text || '原回答已变化，请重新选择。'
                : basis
                  ? basis.text
                  : 'thread-log.md\n' + tail,
              opinion?.text,
              t.restored
                ? '用户曾撤回以下文件的一轮修改，历史回答可能已过时，以当前工作树为准：' +
                  t.restored.files.join('、')
                : '',
              ...input,
              material.length ? '变更路径\n' + material.map((x) => x.path).join('\n') : '',
              diff,
              projectEvidence(test, !!t.includeOutput, !!basis, state),
            ]
        )
          .filter(Boolean)
          .join('\n\n'),
      )
      d.dirty = d.changes.length > 0
      t.changeCount = d.changes.length
      if (t.verified !== d.version) t.verified = undefined
      t.seen = t.seen.filter((key) => d.changes.some((x) => x.key === key))
    } catch (e) {
      d.warning = (e as Error).message
      t.verified = undefined
    }
    return d
  }
  accountInfo(p: Provider) {
    const tool = this.db.tools[p]
    const profile = tool.profiles.find((a) => a.name === tool.account)
    return profile?.native
      ? this.accounts?.info[p]
      : p === 'codex'
        ? this.accounts?.isolatedCodex
        : undefined
  }
  private rememberModel(t: ModelSelection) {
    const { provider, model, modelId, effort, fast } = t
    const account = this.db.tools[provider].account
    const prefs = (t.preferences ??= {})
    const previous = prefs[provider]
    const identity =
      this.accountInfo(provider)?.identity ??
      (previous?.account === account ? previous.identity : undefined)
    prefs[provider] = {
      model,
      modelId,
      effort,
      fast,
      account,
      ...(identity ? { identity } : {}),
    }
  }
  private changedAccount(t: Task, p: Provider) {
    return accountChanged(t, p, this.db.tools[p].account, this.accountInfo(p)?.identity)
  }
  catalog(p: Provider): Model[] {
    const items = this.accounts?.catalog[p] ?? this.db.tools[p].catalog
    if (p === 'google') return items || []
    return [...(items || (p === 'claude' ? aliases : [])), defaultModel]
  }
  // Consent belongs to this in-memory selection only, never to a saved
  // draft, a recovered turn, another account or a retry.
  private partnerApprovals = new WeakMap<Direct, string>()
  private partnerScope(target: Direct) {
    const { path, account } = this.db.tools.google
    const info = this.accounts?.info.google
    const label = info?.partner?.models.find((m) => m.id === target.model?.id)?.label
    return JSON.stringify([path, account, info?.identity, directKey(target), label])
  }
  private partnerModel(id: string) {
    const tool = this.db.tools.google
    if (
      !tool.version ||
      !tool.path ||
      !fs.existsSync(tool.path) ||
      !tool.profiles.some((p) => p.name === tool.account && p.native)
    )
      throw Error('未找到反重力 CLI，请重新检测')
    const info = this.accounts?.info.google
    const error = partnerProblem(info, id)
    if (error) throw Error(error)
    return info!.partner!.models.find((m) => m.id === id)!
  }
  confirmedPartner(t: Task, target: Direct) {
    const current = this.partnerModel(target.model?.id || '')
    if (
      t.direct !== target ||
      t.closed ||
      t.access === 'write' ||
      target.providers.length !== 1 ||
      target.providers[0] !== 'google' ||
      this.partnerApprovals.get(target) !== this.partnerScope(target)
    )
      throw Error('请重新确认反重力型号')
    if (current.label !== target.model?.label) throw Error('反重力型号已变更，请重新选择')
    return current
  }
  taskSummary(t: Task) {
    return this.history.summary(t)
  }
  snapshot(mode?: 'stream' | 'select'): Snapshot {
    const t = this.db.tasks.find((t) => t.id === this.db.current)
    // Only reuse the displayed diff during rapid stream refreshes. Never use it
    // for send, retry, testing, or delivery checks.
    const live = !!t && this.stops.has(t.id)
    const cached =
      mode === 'stream' &&
      live &&
      this.liveDetail?.task === t &&
      this.liveDetail.expires > Date.now()
        ? this.liveDetail.view
        : undefined
    // A damaged last-opened history must not block access to every other
    // project. The lazy getter keeps the original reference for recovery.
    let unavailable: Detail | undefined
    if (t && !this.history.loaded(t)) {
      try {
        void t.runs
      } catch (e) {
        unavailable = {
          changes: [],
          version: '',
          log: '',
          context: '',
          dirty: false,
          warning: (e as Error).message,
        }
      }
    }
    const detail =
      unavailable ||
      cached ||
      (t ? this.detail(t, { selecting: mode === 'select' }) : undefined)
    if (!cached)
      this.liveDetail =
        t && detail && live ? { task: t, view: detail, expires: Date.now() + 350 } : undefined
    const snapshot: Snapshot = {
      ...this.db,
      tasks: this.db.tasks.map((item) =>
        item !== t ? this.history.sidebar(item) : unavailable ? this.history.summaryView(t) : t,
      ),
      detail,
    }
    if (t) snapshot.inputTurn = this.draftTurns.current(t)
    if (t && !live && detail && !detail.warning && !detail.customLog)
      snapshot.runRevision = this.history.savedRuns(t)
    if (t && !live && detail && !unavailable) {
      snapshot.reviewKey = this.quickReview(t, detail)?.key
      const last = t.runs.at(-1)?.dispatch
      if (
        !t.direct &&
        last?.direct &&
        dualReview(last.direct) &&
        t.runs.some(
          (r) => r.dispatch?.id === last.id && (r.state === '失败' || r.state === '已中断'),
        ) &&
        last.direct.reviewerKey !== recipientRevision(this, t, last.direct.providers)
      )
        snapshot.changedReviewRetry = true
      if (t.quote) snapshot.quoteKey = this.quoteKey(t, detail)
      else if (t.heldDraft) snapshot.recallKey = this.recallKey(t)
    }
    if (!this.db.current && !this.db.tasks.length) snapshot.firstChoice = this.firstChoice()
    if (this.saveIssue) snapshot.saveIssue = this.saveIssue
    if (
      !unavailable &&
      t?.direct?.kind === 'partner' &&
      this.partnerApprovals.get(t.direct) !== this.partnerScope(t.direct)
    )
      snapshot.confirmPartner = true
    if (
      !unavailable &&
      t?.direct &&
      (t.direct.kind === 'pair' || t.direct.kind === 'follow' || dualReview(t.direct)) &&
      (dualReview(t.direct) ? t.direct.reviewerKey : t.direct.revision) !==
        recipientRevision(this, t, t.direct.providers)
    )
      snapshot.changedRecipients = true
    snapshot.refreshingProviders = this.accounts?.refreshingProviders
    snapshot.refreshing = !!snapshot.refreshingProviders?.length
    snapshot.tools = { ...this.db.tools }
    for (const key of providers) {
      const tool = this.db.tools[key]
      const info = this.accounts?.info[key]
      snapshot.tools[key] = {
        ...tool,
        catalog: this.catalog(key),
        profiles: tool.profiles.map((profile) =>
          profile.native
            ? { ...profile, info, windows: info?.windows || [], updated: info?.updated }
            : key === 'codex' && tool.account === profile.name
              ? {
                  ...profile,
                  info: this.accounts?.isolatedCodex,
                  ...(this.accounts?.isolatedCodex?.windows.length
                    ? {
                        windows: this.accounts.isolatedCodex.windows,
                        updated: this.accounts.isolatedCodex.updated,
                      }
                    : {}),
                }
              : profile,
        ),
      }
    }
    return snapshot
  }
  private initialModel() {
    const provider =
      providers.find((p) => this.db.tools[p].version && this.catalog(p).length) ||
      providers.find((p) => this.db.tools[p].version) ||
      'codex'
    const initial = this.catalog(provider)[0] || { label: '选择 Gemini 型号', id: '' }
    return { provider, model: initial.label, modelId: initial.id }
  }
  private firstChoice() {
    const choice = this.initialModel()
    return { ...choice, key: recipientRevision(this, choice, [choice.provider]) }
  }
  private conversation(t?: Task, quick = false) {
    const db = this.db
    const start = !db.tasks.length && !quick && db.startDraft
    let group = !quick
      ? db.projects.find((x) => x.discussion)
      : db.projects.find((x) => x.id === t?.pid)
    if (!group && !quick) {
      group = {
        id: randomUUID(),
        name: '自由讨论',
        path: path.join(this.root, 'discussions'),
        discussion: true,
        git: false,
        base: '',
        refs: [],
      }
      db.projects.unshift(group)
    }
    if (!group) throw Error('找不到项目')
    const pid = group.id
    const source = t ?? this.initialModel()
    if (!t) this.rememberModel(source)
    const reusable = (x: Task) =>
      x.pid === pid && reusableChat(x, source) && !this.taskSummary(x).runs
    const candidate = t && reusable(t) ? t : db.tasks.find(reusable)
    const empty = candidate && emptyChatFiles(this.board(candidate)) ? candidate : undefined
    const next = empty || this.newTask(pid, '新对话', '', '')
    next.untitled = true
    if (!empty && t)
      Object.assign(next, {
        provider: t.provider,
        model: t.model,
        modelId: t.modelId,
        effort: t.effort,
        fast: t.fast,
        preferences: { ...t.preferences },
      })
    db.current = next.id
    if (start) {
      // Publish the move in one index write. On failure, keep a recoverable
      // copy on the new discussion and block sending until the retry succeeds.
      next.draft = start
      delete db.startDraft
      this.drafted = next
      if (!this.flushPending()) this.notify()
      return true
    }
    return false
  }
  newTask(pid: string, title: string, base: string, branch: string, checkout?: string) {
    const p = this.db.projects.find((x) => x.id === pid)
    if (!p || !title.trim() || title.length > 120)
      throw Error('请选择项目并填写 1–120 字的任务名')
    const t: Task = {
      pid,
      id: randomUUID(),
      title: title.trim(),
      dir: p.path,
      head: '',
      branch: branch.trim(),
      base,
      draft: '',
      ...this.initialModel(),
      board: '',
      runs: [],
      events: [],
      original: p.git ? paths(p.path) : [],
      seen: [],
      closed: false,
      ref: '',
    }
    this.rememberModel(t)
    if (p.discussion) {
      t.dir = path.join(p.path, t.id)
      fs.mkdirSync(t.dir, { recursive: true, mode: 0o700 })
    }
    if (checkout) {
      if (!p.git || t.branch) throw Error('请选择已有分支')
      checkoutExisting(this.root, p, t, checkout)
    } else if (t.branch && p.git) worktree(this.root, p, t)
    else if (t.branch) throw Error('请选择有提交记录的 Git 项目')
    activity(
      t,
      t.branch ? (checkout ? '检出已有分支 · ' : '创建独立工作树 · ') + t.branch : '创建对话',
    )
    this.sync(t)
    this.db.tasks.unshift(t)
    this.db.current = t.id
    return t
  }
  sample() {
    const dir = path.join(this.root, 'example')
    let p = this.db.projects.find((p) => p.path === dir)
    if (!p) {
      fs.mkdirSync(dir, { recursive: true })
      git(dir, 'init', '-b', 'main')
      atomic(
        path.join(dir, 'rotation.ts'),
        'export function rotate(pool: Pool) {\n  return pool.next()\n}\n',
      )
      git(dir, 'add', 'rotation.ts')
      git(
        dir,
        '-c',
        'user.name=Blackboard',
        '-c',
        'user.email=example@localhost',
        'commit',
        '--no-gpg-sign',
        '-m',
        '初始示例',
      )
      p = project(dir)
      p.name = 'ai-work · 示例'
      this.db.projects.push(p)
    }
    const t = this.newTask(
      p.id,
      '修复 429 重复切号',
      p.base,
      'fix/429-' + randomUUID().slice(0, 6),
    )
    atomic(
      path.join(t.dir, 'rotation.ts'),
      'export function rotate(pool: Pool) {\n  const now = Date.now()\n  const ready = pool.available(now)\n  return ready.at(0) ?? null\n}\n',
    )
    t.board = '并发请求遇到 429 时，跳过还在冷却的账号。所有账号都在冷却时返回空值。'
    t.sample = true
    t.ref = 'rotation.ts'
    t.draft = '请检查这次改动还有哪些边界情况。'
    activity(t, '本地示例写入 rotation.ts，未调用模型')
    this.sync(t)
  }
  private attachBranch(p: Project, t: Task, base: string, branch: string, checkout?: string) {
    if (!p.git || !!branch.trim() === !!checkout || !base || t.branch || t.proposal)
      throw Error('请选择 Git 基准和新分支')
    const next = { ...t, closed: false, branch: branch.trim(), base, original: paths(p.path) }
    if (checkout) checkoutExisting(this.root, p, next, checkout)
    else worktree(this.root, p, next)
    Object.assign(t, {
      dir: next.dir,
      branch: next.branch,
      base: next.base,
      head: next.head,
      original: next.original,
      closed: false,
      seen: [],
      verified: undefined,
    })
    pruneReferences(t)
    activity(t, (checkout ? '检出已有分支 · ' : '创建独立工作树 · ') + t.branch)
    this.save()
  }
  // Publish the new draft before releasing its old, unreferenced paste files.
  // On a failed save both the text and the referenced bytes must survive.
  private saveDraftChange(
    t: Task,
    prior: Draft & Pick<Task, 'heldDraft'>,
    onFailure = '未切换草稿',
  ) {
    let next: Snapshot
    try {
      next = this.snapshot()
      this.save()
    } catch (error) {
      Object.assign(t, prior)
      throw Error(onFailure + '，' + saveReason(error), { cause: error })
    }
    for (const { src } of prior.attachments ?? []) {
      if (
        !/^[0-9a-f-]{36}$/.test(src) ||
        t.attachments?.some((a) => a.src === src) ||
        t.heldDraft?.attachments?.some((a) => a.src === src) ||
        t.runs.some((r) => r.attachments?.some((a) => a.src === src))
      )
        continue
      try {
        fs.unlinkSync(path.join(this.root, 'images', src))
      } catch {
        // An unavailable cache file doesn't undo a successful save.
      }
    }
    return next
  }
  private recallKey(t: Task) {
    return hash(JSON.stringify([t.id, draftKey(t), recipientRevision(this, t, [t.provider])]))
  }
  private quoteKey(t: Task, d: Detail) {
    if (
      !t.quote ||
      t.closed ||
      d.warning ||
      !d.quoteStatus ||
      d.quoteStatus === 'unknown' ||
      t.direct ||
      t.proposal
    )
      return
    return hash(
      JSON.stringify([
        t.id,
        t.quote,
        t.heldDraft?.step,
        t.access,
        reviewSnapshot(t, d),
        recipientRevision(this, t, [t.provider]),
        t.attachments?.map((x) => x.src),
      ]),
    )
  }

  // One click names exactly the current model. A different account, changed
  // files, replaced attachments or another task require a fresh click.
  private quickReview(t: Task, d?: Detail) {
    const revision = reviewRevision(t, d)
    if (!revision || t.direct || t.heldDraft || t.proposal || t.access === 'write') return
    const providers = [t.provider]
    const target: Direct = {
      kind: 'review',
      providers,
      revision,
      reviewerKey: recipientRevision(this, t, providers),
    }
    const focus = this.db.projects.find((item) => item.id === t.pid)?.reviewFocus
    if (focus) target.focusId = focus.id
    const key = hash(
      JSON.stringify([t.id, directKey(target), t.single, t.attachments?.map((x) => x.src)]),
    )
    return { target, key, focus }
  }

  // Requested only when expanding the optional review material in Context.
  // No composer mutation, file writes, planner, or alternate recipient.
  previewReview(id?: string, key?: string) {
    const task = this.db.tasks.find((t) => t.id === id && id === this.db.current)
    if (!task || this.stops.has(task.id)) throw Error('请回到当前任务后再查看')
    if (task.quote) throw Error('请先移除引用再查看独立审查资料')
    const direct: Direct = { kind: 'review', providers: [task.provider] }
    const detail = this.detail({ ...task, direct })
    const choice = this.quickReview(task, detail)
    if (!choice || choice.key !== key) throw Error('改动、模型或审查重点已变化，请刷新后重试')
    checkDirect(this, task, choice.target, detail)
    return {
      context: detail.context,
      reviewBasis: detail.reviewBasis,
      ...(choice.focus && { reviewFocus: choice.focus }),
    }
  }

  private send(
    t: Task,
    expected?: string,
    {
      inputTurn,
      retry,
      route,
      reviewKey,
      reviewDecision,
      quoteKey,
    }: {
      inputTurn?: number
      retry?: string
      route?: { provider: Provider; step: string }
      reviewKey?: string
      reviewDecision?: ReviewDecision
      quoteKey?: string
    } = {},
  ) {
    const turn = this.draftTurns.next(t, inputTurn)
    const target: LogTarget = { file: path.join(this.board(t), 'thread-log.md') }
    const d = this.detail(t, { target })
    if (d.warning) throw Error(d.warning)
    if (!expected || expected !== hash(d.context)) throw Error('上下文已变化，请刷新后重新发送')
    if (t.quote) {
      if (retry || reviewKey !== undefined) throw Error('请先移除引用再发起独立审查或重试')
      if (!t.draft.trim()) throw Error('请写下你的要求再发送引用')
      if (!quoteKey || quoteKey !== this.quoteKey(t, d))
        throw Error('引用、版本或接收者已变化，请核对后重新发送')
    }
    const quick = reviewKey !== undefined ? this.quickReview(t, d) : undefined
    if (reviewKey !== undefined && (!quick || reviewKey !== quick.key))
      throw Error('改动、审查重点、型号或账号已变化，请核对后重新发送审查')
    const selected = retry ? t.runs.at(-1)?.dispatch?.direct : (quick?.target ?? t.direct)
    const p = this.db.projects.find((item) => item.id === t.pid)!
    if (reviewDecision && !takesFocus(selected)) throw Error('请先选择独立审查或指定复核')
    const direct =
      selected && takesFocus(selected)
        ? freezeFocus(p, t.id, selected, reviewDecision, retry)
        : selected
    if (
      retry &&
      t.direct &&
      (t.direct.source || dualReview(t.direct) || dualReview(direct)) &&
      directKey(t.direct) !== directKey(direct)
    )
      throw Error('已选中另一条回答或接收者。请先取消本轮选择。')
    if (dualReview(direct) && t.id !== this.db.current)
      throw Error('任务已切换，请回到原任务再审查')
    if (retry && (direct?.kind === 'partner' || t.direct?.kind === 'partner'))
      throw Error('请重新确认反重力型号后发送')
    if (direct && t.closed) throw Error('请先恢复任务工作目录')
    // A rejected send must not create or reopen a worktree.
    if (!direct && !retry && this.changedAccount(t, t.provider)) throw Error(reselectModel)
    if (direct?.kind === 'pair' && !retry) checkDirect(this, t, direct, d)
    if (
      direct?.kind === 'review' &&
      (!direct.revision || direct.revision !== reviewRevision(t, d))
    )
      throw Error('待审阅的改动已变化，请核对后重新选择审阅')
    if (
      (!retry && direct?.kind !== 'review' && !t.draft.trim() && !t.attachments?.length) ||
      t.proposal
    )
      throw Error('请输入消息，或先处理文件建议')
    const before = t.closed || p.discussion ? new Map<string, string>() : sources(t)
    if (t.branch || (p.git && p.base)) {
      for (const text of before.values())
        if (text !== redact(text)) throw Error('请先移除可能包含凭据的文件引用')
      for (const [key, text] of before)
        if (!d.context.includes('引用文件 ' + key + '\n' + text))
          throw Error('引用文件有变化，请刷新后重新发送')
    }
    const scope = !retry && turnScope(t, p, t.draft, direct)
    if (scope && direct?.kind === 'pair' && !(scope.writing || scope.checkout))
      throw Error('当前要求为只读，请取消分工或核对写入权限')
    if (scope && scope.checkout) {
      // Never grant write access to the original project, even for an ambiguous request.
      this.attachBranch(p, t, t.base || p.base, 'task/' + t.id.slice(0, 12))
      const after = sources(t)
      for (const [key, text] of before)
        if (after.get(key) !== text)
          throw Error('独立分支中的引用文件与原目录不同，请核对后再发送')
    } else if ((!direct || direct.kind === 'pair') && t.branch && (t.closed || t.commit)) {
      resume(p, t)
    }
    // Keep the already prepared checkout. Only the arrays and dispatch records
    // touched by this submission need a new identity, never the response text.
    const previous = { ...t }
    let wave: ReturnType<typeof prepareTurn> | undefined
    let result: Snapshot
    const created: string[] = []
    try {
      t.events = t.events.slice()
      t.runs = retry
        ? t.runs.map((r) =>
            r.dispatch?.id === retry ? { ...r, dispatch: { ...r.dispatch } } : r,
          )
        : t.runs.slice()
      if (!retry && direct && takesFocus(direct)) {
        t.direct =
          (quick || dualReview(direct)) && !t.draft.trim()
            ? { ...direct, defaultReview: true }
            : direct
      }
      if (t.untitled && !retry) {
        if (direct) checkDirect(this, t, direct, d)
        t.title = firstTitle(t.draft, direct)
        t.untitled = false
      }
      const original = this.detail(t, { excluding: retry })
      if (original.warning) throw Error(original.warning)
      if (
        t.quote &&
        (expected !== hash(original.context) || quoteKey !== this.quoteKey(t, original))
      )
        throw Error('引用、版本或接收者已变化，请核对后重新发送')

      wave = prepareTurn(
        this,
        t,
        original,
        (notice) => this.publishTurn(t, target, notice),
        retry,
        route,
      )
      for (const { run } of wave) this.record(t, run, created)
      result = this.saveSnapshot(t.pid)
    } catch (error) {
      this.stops.delete(t.id)
      this.liveDetail = undefined
      for (const key of Object.keys(t))
        if (!Object.hasOwn(previous, key)) Reflect.deleteProperty(t, key)
      Object.assign(t, previous)
      for (const dir of created) {
        try {
          fs.unlinkSync(path.join(dir, 'events.jsonl'))
        } catch {
          /* Not published or still locked. */
        }
        try {
          fs.rmdirSync(dir)
        } catch {
          /* Leave nonempty directories alone. */
        }
      }
      if (!wave) throw error
      const code = (error as NodeJS.ErrnoException)?.code
      const message =
        code === 'ENOSPC'
          ? '磁盘空间不足，请腾出空间后重试。'
          : code === 'EBUSY'
            ? '本地记录正被占用，请稍后重试。'
            : error instanceof Error && error.message.startsWith('任务历史')
              ? error.message
              : '本地记录保存失败。请检查磁盘空间和目录权限后重试。'
      throw Error('未发送，' + message, { cause: error })
    }
    // Execute outside the rollback block. Sending must never be reported as
    // unattempted once even one CLI might have observed the request.
    this.interruptedReplies.clear(t.id)
    this.draftTurns.begin(t, turn)
    if (result.current === t.id) result.inputTurn = turn
    if (direct?.kind === 'partner') this.partnerApprovals.delete(direct)
    for (const { launch } of wave) launch()
    return result
  }
  private publishTurn(t: Task, log: LogTarget, notice = '本轮完成') {
    const error = lastError(t)
    const label =
      this.stops.has(t.id) || error?.state === '已中断'
        ? undefined
        : error?.conflicts?.length || error?.recovery
          ? '冲突待处理'
          : error
            ? '执行失败'
            : notice
    return this.publishResult(t, label, log)
  }
  onResult?: (id: string, label: string) => void
  publishResult(t: Task, label?: string, log?: LogTarget) {
    this.pending.stage(t, label, log)
    const ok = !this.saveIssue && this.flushPending()
    this.notify()
    return ok
  }
  // Keep this boundary synchronous. No process, dependency copy or Git work
  // may be queued until the running state has been accepted by storage.
  beginJob(
    t: Task,
    job: { test: TestResult } | { integration: Integration },
    stop: () => void,
    publishTurn?: () => boolean,
  ) {
    this.checkStorage('save')
    if (this.stops.has(t.id)) throw Error('正在执行，可先写草稿')
    const previous = {
      test: t.test,
      integration: t.integration,
      events: t.events,
      unread: t.unread,
    }
    this.stops.set(t.id, stop)
    try {
      delete t.unread
      if ('test' in job) {
        t.test = job.test
        t.events = t.events.slice()
        activity(t, '开始测试 · ' + job.test.command)
      } else t.integration = job.integration
      if (publishTurn) {
        // The completed reply and its auto-test share one publication.
        if (!publishTurn()) throw Error('本轮尚未保存')
        return 'saved'
      }
      return this.saveSnapshot(t.pid)
    } catch (error) {
      this.stops.delete(t.id)
      this.liveDetail = undefined
      Object.assign(t, previous)
      for (const key of ['test', 'integration', 'unread'] as const)
        if (previous[key] === undefined) delete t[key]
      const reason = this.saveIssue || saveReason(error)
      if (publishTurn) throw Error(reason + '。保存后请手动运行测试。', { cause: error })
      const label = 'test' in job ? '测试' : '合并'
      throw Error('未开始' + label + '，' + reason + '。请稍后重试。', { cause: error })
    }
  }
  startTests(
    t: Task,
    version?: string,
    borrow = false,
    expectedKey?: string,
    publishTurn?: () => boolean,
    followUp?: (test: TestResult, detail: Detail) => boolean,
  ) {
    this.checkStorage('test')
    guard(t)
    const d = this.detail(t)
    if (
      t.proposal ||
      (borrow && !d.canBorrow) ||
      d.warning ||
      !d.testPlan ||
      d.version !== version ||
      (expectedKey !== undefined && d.testKey !== expectedKey) ||
      d.changes.some((x) => x.kind === '?')
    )
      throw Error('测试配置或文件已变化，未启动测试。请核对后再试。')
    const plan = d.testPlan
    const pending: TestResult = {
      command: plan.command,
      planKey: testPlanKey(plan),
      version: d.version,
      state: '测试中',
      output: '',
    }
    if (borrow) pending.localDependencies = true
    // The runner can exit while its temporary dependency copy is still being
    // removed. A snapshot or draft save must see only the running state.
    const result = { ...pending }
    const finish = () => {
      if (this.stops.get(t.id) !== stop) return
      if (signal.aborted && result.state !== '已停止') {
        result.state = '已停止'
        delete result.evidence
        result.output = (result.output + '\n已手动停止').slice(-16000)
      }
      this.stops.delete(t.id)
      t.test = result
      const after = this.detail(t)
      if (after.warning || after.version !== version) result.state = '已过期'
      activity(
        t,
        '项目测试 · ' + result.command + ' · ' + (testIssueLabel(result) || result.state),
      )
      if (followUp?.(result, after)) return
      this.publishResult(
        t,
        result.state === '已停止'
          ? undefined
          : result.state === '仅命令成功'
            ? result.state
            : testIssueLabel(result) || '测试' + result.state,
      )
    }
    const controller = new AbortController()
    const { signal } = controller
    let cancel: (() => void) | undefined
    const stop = () => {
      controller.abort()
      cancel?.()
    }
    const source = borrow ? this.db.projects.find((p) => p.id === t.pid)!.path : undefined
    const initial = this.beginJob(t, { test: pending }, stop, publishTurn)
    // A synchronous launch failure (e.g. missing executable) is now a test
    // result. Use the same completion and retry-save path as a child exit.
    let preparing = borrow
    const launch = () =>
      new Promise<void>((resolve) => {
        signal.throwIfAborted()
        preparing = false
        cancel = runTests(
          t.dir,
          plan,
          result,
          () => {
            cancel = undefined
            resolve()
          },
          path.join(path.dirname(this.root), 'toolchains'),
        )
      })
    const running =
      source !== undefined
        ? withLocalDependencies(
            this.root,
            source,
            t.dir,
            signal,
            () => {
              guard(t)
              const current = this.detail(t)
              if (
                current.warning ||
                current.version !== version ||
                !current.testPlan ||
                testPlanKey(current.testPlan) !== result.planKey
              )
                throw Error('改动或测试配置已变化')
            },
            launch,
          )
        : launch()
    void running
      .catch((e) => {
        if (borrow && result.state !== '测试中') {
          const prefix = result.state === '通过' ? '用例通过，但依赖清理失败' : '依赖清理失败'
          const issue = redact(
            prefix + ' · ' + (e instanceof Error ? e.message : '请检查临时副本'),
          )
          if (result.state !== '已停止') result.state = '失败'
          delete result.evidence
          result.output = (result.output + '\n' + issue.slice(0, 500)).slice(-16000)
          return
        }
        result.state = signal.aborted ? '已停止' : '失败'
        const prefix = preparing ? '无法复用依赖' : '无法启动测试'
        result.output = signal.aborted
          ? preparing
            ? '已取消依赖准备'
            : '已手动停止'
          : redact(prefix + ' · ' + (e instanceof Error ? e.message : '请检查本机环境')).slice(
              0,
              500,
            )
      })
      .finally(finish)
    return initial
  }
  handle(input: unknown, desktop = false, discovered?: Tool): Snapshot | string {
    const {
      action: a,
      inputTurn,
      discardChanges,
      recipients,
      directKey: expectedDirect,
      reviewDecision,
      firstKey,
      testKey,
      source: selection,
      id,
      value: v,
      provider,
      base,
      branch,
      checkout,
      version,
      model,
      modelId,
      step,
    } = schema.parse(input)
    this.checkStorage(a)
    if (a === 'retrySave') {
      if (this.saveIssue) this.flushPending()
      return this.snapshot()
    }
    if (a !== 'attach' && v.length > 40000) throw Error('内容过长')
    const db = this.db
    const t = db.tasks.find((x) => x.id === id)
    if (a === 'syncAccounts') {
      void this.accounts?.refresh(v === 'force')
      return this.snapshot()
    }
    if (a === 'get') return this.snapshot(desktop ? 'stream' : undefined)
    const atStart = !db.current && !db.tasks.length
    if (a === 'startDraft') {
      if (!atStart) throw Error('已离开首页，请在当前任务中编辑')
      if (v.trim()) db.startDraft = v
      else delete db.startDraft
      return this.queueDraft(desktop)
    }
    if (atStart && db.startDraft && (a === 'sample' || a === 'new')) {
      this.conversation()
      this.checkStorage(a)
    }
    if (a === 'projectReviewFocus') return this.setReviewFocus(id, v, version)
    if (a === 'projectVisibility') return this.projectVisibility(id, v, version)
    if (a === 'sample') this.sample()
    else if (a === 'add') {
      const p = project(v)
      const existing = db.projects.find((x) => x.path === p.path)
      if (existing?.discussion) throw Error('讨论目录不能作为项目打开')
      const opened = existing ? { ...existing, ...p, id: existing.id } : p
      return this.saveSnapshot(opened.id, [...db.projects.filter((x) => x !== existing), opened])
    } else if (a === 'initialize') {
      const p = db.projects.find((p) => p.id === id)
      if (!p?.empty) throw Error('需要空目录')
      initialize(p)
    } else if (a === 'refresh') {
      const p = db.projects.find((p) => p.id === id)
      if (!p?.git) throw Error('仓库不可用')
      inspect(p)
    } else if (a === 'new') {
      const next = this.newTask(
        id || '',
        v.trim() || '新对话',
        base || '',
        branch || '',
        checkout,
      )
      next.untitled = !v.trim()
    } else if (a === 'talk' || (a === 'quick' && t)) {
      if (
        firstKey !== undefined &&
        (a !== 'talk' ||
          !atStart ||
          !v.trim() ||
          v !== db.startDraft ||
          firstKey !== this.firstChoice().key)
      )
        throw Error('草稿、型号或账号已变化，请核对后重新发送')
      if (this.conversation(t, a === 'quick')) return this.snapshot()
    } else if (provider && ['pin', 'probe', 'account', 'profile', 'limit'].includes(a)) {
      if (provider === 'google' && a !== 'pin' && a !== 'probe')
        throw Error('Google 使用本机 agy 登录')
      const tool = db.tools[provider]
      if (a === 'limit') {
        const account = tool.profiles.find((x) => x.name === tool.account)!
        if (account.native) throw Error('本机账号自动读取额度')
        const next = z
          .array(
            z.object({
              label: z.string().min(1).max(10),
              remaining: z.number().min(0).max(100),
              reset: z.string().datetime(),
            }),
          )
          .max(3)
          .parse(JSON.parse(v))
        if (next.some((x) => Date.parse(x.reset) <= Date.now()))
          throw Error('重置时间应晚于当前时间')
        account.windows = next
        account.manual = true
        account.updated = Date.now()
      } else if (a === 'pin' || a === 'probe') {
        const next = discovered || probe(provider, a === 'pin' ? v : undefined)
        Object.assign(tool, { paths: next.paths, path: next.path, version: next.version })
        this.accounts?.invalidate(provider)
      } else {
        if (a === 'profile') {
          if (
            !/^[\p{L}0-9_-]{1,20}$/u.test(v) ||
            tool.profiles.some((x) => x.name.toLowerCase() === v.toLowerCase())
          )
            throw Error('请使用不重复的账号别名，只支持文字、数字、短横线或下划线')
          fs.mkdirSync(path.join(db.profilesRoot, provider, v), {
            recursive: true,
            mode: 0o700,
          })
          tool.profiles.push({ name: v, windows: [] })
        }
        if (!tool.profiles.some((x) => x.name === v)) throw Error('找不到账号')
        // Legacy choices may predate account tracking. Preserve the departing
        // profile without opening history or rewriting already recorded choices.
        if (tool.account !== v) {
          for (const task of db.tasks) {
            const saved = task.preferences?.[provider]
            if (saved?.account !== undefined) continue
            if (task.provider === provider) this.rememberModel(task)
            else if (saved) task.preferences![provider] = { ...saved, account: tool.account }
          }
        }
        tool.account = v
        this.accounts?.invalidate(provider)
      }
    } else {
      if (!t) throw Error('请先选择任务')
      const p = db.projects.find((p) => p.id === t.pid)!
      if (
        p.discussion &&
        [
          'location',
          'ref',
          'addRefs',
          'includeDiff',
          'includeOutput',
          'convert',
          'access',
          'test',
          'apply',
          'merge',
          'commit',
        ].includes(a)
      )
        throw Error('自由讨论不关联项目，请先打开项目')
      if (a === 'location') return t.dir
      if (a === 'read') {
        if (this.saveIssue) throw Error('有记录尚未保存，已保留未读状态')
        if (db.current === id && t.unread && t.unread === version) {
          delete t.unread
          try {
            this.save()
          } catch (error) {
            t.unread = version
            throw error
          }
        }
        return 'saved'
      }
      if (a === 'select') {
        if (v === 'attention') {
          this.checkStorage('next')
          if (this.stops.has(t.id) || !needsAttention(t, taskFlags(this.taskSummary(t).status)))
            throw Error('待查看任务已变化，请再试一次')
        }
        void t.runs
        const previous = db.current
        db.current = t.id
        try {
          const result = this.snapshot('select')
          if (!this.saveIssue) this.save()
          return result
        } catch (error) {
          db.current = previous
          this.liveDetail = undefined
          throw Error('未切换任务，' + saveReason(error) + '。请稍后重试。', { cause: error })
        }
      } else if (a === 'stop') this.stops.get(t.id)?.()
      else {
        if (!['draft', 'attach', 'detach', 'single'].includes(a) && this.stops.has(t.id))
          throw Error('正在执行，可先写草稿')
        if (
          (a === 'rename' || a === 'archive') &&
          version !== undefined &&
          version !== taskListVersion(t)
        )
          throw Error('任务名称或归档状态已变化，请重新打开菜单')
        if (t.heldDraft && ['retry', 'review', 'direct', 'single'].includes(a))
          throw Error('请先发送取回的提问或返回草稿')
        switch (a) {
          case 'archive':
            if (v === 'yes') t.archived = true
            else delete t.archived
            break
          case 'undo': {
            const before = t.undo
            if (
              !before ||
              !version ||
              before.id !== version ||
              t.proposal ||
              t.closed ||
              t.commit
            )
              throw Error('撤回记录已变化，请刷新后重试')
            const files = v ? [v] : before.files.slice()
            undo(this.root, t, version, v || undefined)
            t.seen = []
            t.verified = undefined
            const retest = !!(t.test || t.restored?.retest)
            t.test = undefined
            const earlier = t.restored?.group === before.group ? t.restored.files : []
            t.restored = {
              group: before.group,
              retest,
              files: [...new Set([...earlier, ...files])],
            }
            if (t.previous && !paths(t.dir).length && t.head === t.previous.commit) {
              Object.assign(t, t.previous)
              delete t.previous
            }
            pruneReferences(t)
            activity(t, '已撤回 · ' + files.join('、'))
            break
          }
          case 'attach':
            this.draftTurns.edit(t, inputTurn, { root: this.root, value: v })
            break
          case 'detach': {
            const prior = { ...draftFields(t), heldDraft: t.heldDraft }
            t.attachments = t.attachments?.filter((x) => x.src !== v)
            return this.saveDraftChange(t, prior)
          }
          case 'confirmTest': {
            const detail = this.detail(t)
            if (
              t.commit ||
              t.closed ||
              detail.warning ||
              !detail.testPlan ||
              t.test?.state !== '仅命令成功' ||
              version !== detail.version ||
              t.test.version !== version ||
              t.test.planKey !== testPlanKey(detail.testPlan)
            )
              throw Error('命令或改动已变化，请重新测试')
            t.test.state = '人工确认'
            activity(t, '人工确认命令结果，仅允许当前版本的本地提交')
            break
          }
          case 'quote': {
            if (t.id !== db.current) throw Error('任务已切换，请重新选择引用')
            const prior = { ...draftFields(t), heldDraft: t.heldDraft }
            if (!step) {
              if (!t.quote || version !== t.quote.revision || v)
                throw Error('引用已变化，请重新核对')
              delete t.quote
            } else {
              const d = this.detail(t)
              if (!version || version !== reviewSnapshot(t, d))
                throw Error('资料已变化，请刷新后重新选择引用')
              t.quote = selectQuote(t, d, step, v, !!p.discussion, expectedDirect)
            }
            return this.saveDraftChange(t, prior, prior.quote ? '原引用已保留' : '未添加引用')
          }
          case 'direct': {
            if (t.quote) throw Error('请先移除引用再指定分工')
            if (!v) {
              if (t.direct?.held) restoreQuestion(t, this.detail(t))
              if (
                t.direct?.kind === 'synthesis' &&
                !t.direct.customSynthesis &&
                (t.draft === synthesisPrompt(false) || t.draft === synthesisPrompt(true))
              )
                t.draft = ''
              delete t.direct
              break
            }
            if (v === 'partner') {
              if (
                t.closed ||
                t.proposal ||
                t.access === 'write' ||
                (t.direct && t.direct.kind !== 'partner') ||
                expectedDirect !== directKey(t.direct) ||
                (recipients && (recipients.length !== 1 || recipients[0] !== 'google'))
              )
                throw Error('请核对任务和接收者，只能通过反重力只读提问')
              const option = this.partnerModel(model || '')
              t.direct = {
                kind: 'partner',
                providers: ['google'],
                model: { ...option },
                revision: randomUUID(),
              }
              this.partnerApprovals.set(t.direct, this.partnerScope(t.direct))
              break
            }
            if (t.direct?.kind === 'partner') throw Error('请先取消反重力本轮提问')
            if (
              !recipients ||
              (v !== 'compare' &&
                v !== 'review' &&
                v !== 'synthesis' &&
                v !== 'pair' &&
                v !== 'follow') ||
              t.closed
            )
              throw Error('请重新选择协作方式')
            if (selection || v === 'follow' || (t.direct?.source && v === 'pair')) {
              if (t.access === 'write') throw Error('请先取消本轮可写')
              const detail = this.detail(t)
              if (
                (v !== 'follow' && v !== 'pair') ||
                t.proposal ||
                !selection ||
                expectedDirect !== directKey(t.direct) ||
                (t.direct && !t.direct.source && t.direct.kind !== 'compare') ||
                !matchesAnswer(selection, detail)
              )
                throw Error('回答或接收者已变化，请重新选择')
              if (v === 'follow' && recipients.length !== 1) throw Error('请指定一位接收者')
              const target: Direct = {
                kind: v,
                providers: recipients,
                source: selection,
                revision: recipientRevision(this, t, recipients),
              }
              // Let a user choose a different recipient when the original
              // tool is offline. Actual dispatch validates every recipient.
              if (v === 'pair' && p.reviewFocus) target.focusId = p.reviewFocus.id
              if (v === 'pair') checkDirect(this, t, target, detail)
              holdQuestion(t, target, detail)
              t.direct = target
              break
            }
            if (v === 'pair') {
              if (
                (t.direct && t.direct.kind !== 'pair') ||
                expectedDirect !== directKey(t.direct)
              )
                throw Error('分工已变化，请重新选择')
              const target: Direct = {
                kind: 'pair',
                providers: recipients,
                revision: recipientRevision(this, t, recipients),
              }
              if (p.reviewFocus) target.focusId = p.reviewFocus.id
              checkDirect(this, t, target, undefined)
              t.direct = target
              break
            }
            if (t.direct?.source) throw Error('请先取消选定的回答')
            if (t.direct?.kind === 'pair') throw Error('请先取消指定分工')
            if (t.access === 'write') throw Error('请先取消本轮可写')
            const dual = v === 'review' && recipients.length === 2
            if (
              (dual || dualReview(t.direct)) &&
              (!dual ||
                (t.direct && !dualReview(t.direct)) ||
                t.id !== db.current ||
                expectedDirect !== directKey(t.direct) ||
                t.proposal)
            )
              throw Error('任务或审查人已变化，请重新选择')
            const detail = v === 'compare' ? undefined : this.detail(t)
            if (v === 'review' && (!version || version !== reviewRevision(t, detail)))
              throw Error('待审阅的改动已变化，请刷新后重新选择')
            const source = detail?.comparison
            if (v === 'synthesis') {
              if (
                !source ||
                detail?.warning ||
                (t.direct && (t.direct.kind !== 'synthesis' || t.direct.revision !== version))
              )
                throw Error('综合来源已变化，请重新选择')
              if (!t.direct && (t.attachments?.length || t.proposal))
                throw Error('请先处理图片或待应用的改动，再综合意见')
            }
            const target: Direct = {
              kind: v,
              providers: recipients,
              revision: v === 'compare' ? undefined : version,
            }
            if (v === 'review' && p.reviewFocus) target.focusId = p.reviewFocus.id
            if (dual) target.reviewerKey = recipientRevision(this, t, recipients)
            checkDirect(this, t, target, detail)
            if (dual) target.reviewTree = reviewTree(t, detail!.changes)
            if (v === 'synthesis' && source) {
              // A pasted prompt can be identical to the suggestion. Cancellation must
              // only discard text we supplied, even across a recipient switch.
              if (t.direct?.customSynthesis || (!t.direct && t.draft.trim()))
                target.customSynthesis = true
              else if (!t.direct) t.draft = synthesisPrompt(source.excerpt)
            }
            t.direct = target
            break
          }
          case 'access':
            if (lockedRead(t)) throw Error('取回的提问为只读')
            if (t.direct) throw Error('请先取消指定接收者')
            if (!['read', 'write', 'auto'].includes(v)) throw Error('权限选项无效')
            t.access = v === 'read' || v === 'write' ? v : undefined
            break
          case 'single':
            if (t.quote) throw Error('引用仅发送给当前模型')
            if (t.direct) throw Error('请先取消指定接收者')
            t.single = v === 'yes'
            break
          case 'recall':
          case 'returnDraft': {
            const run = t.runs.at(-1)
            if (
              t.id !== db.current ||
              !run ||
              run.id !== step ||
              v !== t.draft ||
              version !== draftKey(t)
            )
              throw Error('提问或草稿已变化，请刷新后重试')
            const heldDraft = t.heldDraft
            const prior = { ...draftFields(t), heldDraft }
            if (a === 'recall') {
              if (!unanswered(t) || sameQuestion(t, v, run)) throw Error('这条提问无法取回')
              if (run.attachmentKey !== imageKey(this.root, run.attachments))
                throw Error('原图已变化，请核对后重新添加')
              recallQuestion(t, run)
            } else {
              if (heldDraft?.step !== run.id) throw Error('暂存的草稿已变化')
              if (!discardChanges && !sameQuestion(t, v, run))
                throw Error('提问有修改，请确认后返回草稿')
              returnDraft(t)
            }
            return this.saveDraftChange(t, prior)
          }
          case 'draft': {
            const replaced = this.draftTurns.edit(t, inputTurn)
            if (t.direct?.kind === 'synthesis' && !t.direct.customSynthesis && v !== t.draft)
              t.direct = { ...t.direct, customSynthesis: true }
            t.draft = v
            if (replaced) this.notify()
            return this.queueDraft(desktop, t)
          }
          case 'ref':
            setRefs(t, v ? [v] : [])
            break
          case 'addRefs':
            setRefs(t, [...references(t), ...z.array(z.string()).max(8).parse(JSON.parse(v))])
            break
          case 'removeRef': {
            const rest = references(t).filter((file) => file !== v)
            t.refs = rest
            t.ref = rest[0] || ''
            break
          }
          case 'includeDiff':
            t.includeDiff = v === 'yes'
            break
          case 'includeOutput':
            t.includeOutput = v === 'yes'
            break
          case 'test':
            if (desktop && (!testKey || t.id !== db.current))
              throw Error('任务或测试计划已变化，请重新核对')
            return this.startTests(t, version, v === 'dependencies', testKey)
          case 'rename':
            if (!v.trim() || v.trim().length > 120) throw Error('任务名称应为 1–120 字')
            t.title = v.trim()
            t.untitled = false
            break
          case 'fixTests': {
            const d = this.detail(t)
            if (d.warning || version !== d.version) throw Error('改动已变化，请重新测试')
            t.draft = repairDraft(t, v, version)
            break
          }
          case 'pinAnswer':
          case 'board': {
            const file = path.join(this.board(t), 'issue.md')
            if (fs.readFileSync(file, 'utf8') !== t.board) throw Error('黑板有外部改动，请刷新')
            const next = a === 'pinAnswer' ? pinAnswer(t, v) : v
            atomic(file, next)
            t.board = next
            activity(t, a === 'pinAnswer' ? '已将回复加入黑板' : '更新任务约束')
            break
          }
          case 'convert':
            this.attachBranch(p, t, base || '', branch || '', checkout)
            break
          case 'model': {
            if (t.direct) throw Error('请先取消指定接收者')
            if (!provider || !model) throw Error('请选择型号')
            const option = this.catalog(provider).find((m) =>
              modelId !== undefined ? m.id === modelId && m.label === model : m.label === model,
            )
            if (!option) throw Error('型号不可用，请刷新后重试')
            if (!t.preferences?.[t.provider]) this.rememberModel(t)
            const changed = this.changedAccount(t, provider)
            if (changed || t.provider !== provider || t.modelId !== option.id) {
              const saved = changed ? undefined : t.preferences?.[provider]
              const choice = saved?.modelId === option.id ? saved : undefined
              t.effort = choice?.effort
              t.fast = !!choice?.fast
            }
            t.provider = provider
            t.model = option.label
            t.modelId = option.id
            this.rememberModel(t)
            break
          }
          case 'effort':
          case 'speed': {
            if (model !== t.modelId || provider !== t.provider)
              throw Error('型号已改变，请重新选择')
            if (this.changedAccount(t, t.provider)) throw Error(reselectModel)
            const { efforts, variants, fast } = tuning(t, this.catalog(t.provider))
            if (a === 'speed') {
              if (!fast || !['standard', 'fast'].includes(v)) throw Error('不支持此速度')
              t.fast = v === 'fast'
            } else {
              if (!efforts.includes(v)) throw Error('不支持此强度')
              if (variants.length) {
                const m = variants.find((x) => x.id.endsWith('-' + v))!
                t.model = m.label
                t.modelId = m.id
              } else t.effort = v
            }
            this.rememberModel(t)
            break
          }
          case 'retry':
            if (!v || t.runs.at(-1)?.dispatch?.id !== v) throw Error('记录已变化，无法继续')
            if (!!provider !== !!step) throw Error('请选择要改派的步骤和模型')
            return this.send(t, version, {
              inputTurn,
              retry: v,
              reviewDecision,
              route: provider && step ? { provider, step } : undefined,
            })
          case 'review':
            if (t.id !== db.current || !expectedDirect || t.direct || v !== t.draft)
              throw Error('任务、草稿或接收者已变化，请核对后重新发送审查')
            return this.send(t, version, {
              inputTurn,
              reviewKey: expectedDirect,
              reviewDecision,
            })
          case 'send':
            if (
              firstKey !== undefined &&
              (t.id !== db.current ||
                !p.discussion ||
                !t.untitled ||
                t.runs.length ||
                t.attachments?.length ||
                t.direct ||
                t.single ||
                !v.trim() ||
                firstKey !== recipientRevision(this, t, [t.provider]))
            )
              throw Error('讨论、型号或账号已变化，请核对后重新发送')
            if (desktop && t.id !== db.current) throw Error('任务已切换，请核对后重新发送')
            if (
              t.heldDraft &&
              (!t.single || t.direct || (lockedRead(t) && t.access !== 'read'))
            )
              throw Error('请先返回草稿并重新核对本轮权限')
            if (
              !t.quote &&
              expectedDirect !== (t.heldDraft ? this.recallKey(t) : directKey(t.direct))
            )
              throw Error('接收模型已变化，请核对后重新发送')
            if ((desktop || v) && v !== t.draft) throw Error('草稿有变化，请重新发送')
            return this.send(t, version, {
              inputTurn,
              quoteKey: expectedDirect,
              reviewDecision,
            })
          case 'discard':
            if (!t.proposal) throw Error('没有待处理建议')
            t.proposal = undefined
            activity(t, '已放弃建议，未写入')
            this.resolveProposal(t, '已放弃，未写入')
            break
          case 'apply':
            if (!t.proposal || proposalKey(t.proposal) !== version) throw Error('建议已变化')
            const target = edits(t.proposal)
              .map((item) => item.path)
              .join('、')
            apply(t)
            delete t.undo
            activity(t, '已按预览写入 ' + target)
            this.resolveProposal(t, '已写入 ' + target)
            break
          case 'merge':
            return startMerge(this, p, t, version, base)
          case 'deliver':
          case 'mark':
          case 'check':
          case 'commit': {
            const d = this.detail(t)
            if (d.warning || !version || version !== d.version || !d.changes.length)
              throw Error(d.warning || '改动已变化，请刷新后再试')
            if (a === 'mark') {
              if (!d.changes.some((f) => f.key === v && f.kind !== '?'))
                throw Error('无法确认当前文件')
              t.seen = t.seen.includes(v) ? t.seen.filter((x) => x !== v) : [...t.seen, v]
            } else {
              guard(t)
              if (t.proposal || d.changes.some((f) => f.kind === '?'))
                throw Error('存在未处理建议或无法审阅的文件')
              if (a === 'check') {
                checkWhitespace(t, d.changes, this.root)
                t.verified = d.version
                activity(t, 'Git 空白检查通过')
              } else {
                if (a === 'deliver') checkWhitespace(t, d.changes, this.root)
                else if (t.verified !== version) throw Error('请重新检查')
                if (
                  (d.testPlan || t.test) &&
                  (!t.test ||
                    !['通过', '人工确认'].includes(t.test.state) ||
                    t.test.version !== d.version)
                )
                  throw Error('请先通过当前版本的项目测试')
                commit(t, d.changes, a === 'deliver')
                t.refs = []
                t.ref = ''
                delete t.undo
                delete t.restored
                delete t.integration
                t.previous = undefined
                activity(t, '已提交本地分支 ' + t.branch + ' · ' + t.commit?.slice(0, 8))
              }
            }
            break
          }
          default:
            throw Error('不支持的操作')
        }
      }
    }
    if (a === 'new' || a === 'quick' || a === 'sample')
      return this.saveSnapshot(db.tasks.find((item) => item.id === db.current)?.pid)
    const result = this.snapshot()
    if (!this.saveIssue) this.save()
    if (t && a === 'archive' && t.archived) this.interruptedReplies.clear(t.id)
    return result
  }
}
