import {
  BranchForm,
  DeliveryPreview,
  MergePrompt,
  MergeStatus,
  short,
  localName,
  mergeInfo,
} from './branches'
import { compareLabel, directKey, reviewPrompt, reviewSnapshot, reviewStatus } from '../direct'
import { nextAttention, refreshPass, visit, type AttentionPass } from './attention'
import { AttentionBar } from './attention-bar'
import { Reconnect, RecoveredText } from './reconnect'
import { recoveryText } from './recovery'
import { SaveNotice } from './save-notice'
import { UndoPrompt } from './undo'
import { ThreadFind, type FindHandle } from './thread-find'
import { projectHints, projectLabel } from './project-labels'
import { rememberTask, recentTasks } from './recent'
import { TaskActions, type RowTarget } from './task-actions'
import { FocusEditor, FocusRetry, useReviewFocus } from './review-focus'
import { HiddenNotice, HiddenProjects, ProjectActions, useProjectVisibility } from './project-actions'
import { TaskSwitcher, hasPendingNote } from './task-switcher'
import { useTaskList, useTaskCommands, ProjectTasks } from './project-tasks'
import { selectRows, type RowSelection } from './task-selection'
import { tabs, usePanels } from './panels'
import { useReadingPosition } from './reading-position'
import {
  markViewRead,
  previewView,
  workspaceView,
  type WorkspaceView,
  RefreshQueue,
  restoreRuns,
  savedRuns,
  type SavedRuns,
} from './refresh'
import { Mark, ProjectGreeting, Starters, Welcome } from './start'
import {
  Diff,
  FileLabel,
  ChangeList,
  ChangeKind,
  FileNote,
  OlderNotes,
  AddNotes,
  type Append,
} from './review'
import { ReviewNotes, groupNotes, matchesNote } from './review-notes'
import { editPermission } from '../intent'
import { OutputLink, PreviewImage } from './outputs'
import { TriageBar } from './triage-bar'
import { artifactValue, latestPackage, triageState, type TriageAction } from './triage'
import { partnerProblem } from '../partner'
import { reselectModel, turnScope } from '../turn-options'
import { needsReselection } from './provider-settings'
import { DualReviewBar, DualReviewSource, FollowBar, PairBar, PartnerBar, RecipientBar } from './recipients'
import { Board, FollowUp, Resume, Rename, shortcuts, TaskLogo } from './collaboration'
import { draftKey, lockedRead, sameQuestion, unanswered } from '../recall'
import { dualReview, testIssueLabel, quoteLimit } from '../shared'
import { Opinion, Quoting, QuoteSelection, selectedOpinion } from './review-quote'
import { Turns, commitAnchor } from './turns'
import { useImages } from './attachments'
import { Progress } from './activity'
import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Archive,
  ArchiveRestore,
  Undo2,
  UsersRound,
  Wrench,
  UserRound,
  FlaskConical,
  ArrowUp,
  ArrowDown,
  ArrowRight,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleAlert,
  CircleCheck,
  Clock3,
  Copy,
  FileCode2,
  Globe,
  Eye,
  FileDiff,
  FolderOpen,
  FolderPlus,
  GitBranch,
  GitBranchPlus,
  GitCommitHorizontal,
  GitMerge,
  Layers,
  MessagesSquare,
  Loader,
  Maximize2,
  MoreHorizontal,
  Package,
  PanelLeft,
  PanelRight,
  PanelRightClose,
  Plus,
  RefreshCw,
  ScanEye,
  Search,
  Shield,
  Settings,
  Settings2,
  Square,
  SquareCheck,
  SquarePen,
  X,
} from 'lucide-react'
import {
  closeVersion,
  taskListVersion,
  lastError,
  merging,
  displayModel,
  edits,
  references,
  names,
  status,
  taskFlags,
  type Command,
  type AnswerSource,
  type Direct,
  type Provider,
  type Snapshot,
  type Project,
  selectedTask,
  type Task,
} from '../shared'
import { ContextPreview } from './context'
import { Floating, Logo, Picker, Usage, current, type Act } from './pickers'
import { Preferences } from './preferences'
import './style.css'
import './conversation.css'
import './turns.css'
import './review.css'
import './workspace.css'
import './quota.css'
import './composer.css'
const mac = navigator.platform.includes('Mac')
function Modal({
  title,
  children,
  close,
  wide = false,
  pending = false,
}: {
  title: string
  children: React.ReactNode
  close: () => void
  wide?: boolean
  pending?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    ref.current?.showModal()
    ref.current?.querySelector<HTMLElement>('[data-initial-focus]')?.focus()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className={wide ? 'wide' : ''}
      onCancel={(event) => (pending ? event.preventDefault() : close())}
    >
      <header className="row">
        <h3 className="grow">{title}</h3>
        <button onClick={close} disabled={pending} aria-label="关闭">
          <X />
        </button>
      </header>
      <div className="dialog-body">{children}</div>
    </dialog>
  )
}
function Create({
  hints,
  initial,
  db,
  act,
  finish,
}: {
  hints: ReadonlyMap<string, string>
  initial: string
  db: Snapshot
  act: Act
  finish: () => void
}) {
  const [id, setId] = useState(initial || db.projects[0]?.id),
    p = db.projects.find((p) => p.id === id)!
  const [title, setTitle] = useState('')
  return (
    <BranchForm key={id} project={p} title={title} act={act} finish={finish}>
      <label>
        项目
        <select title={p.path} value={id} onChange={(e) => setId(e.target.value)}>
          {db.projects
            .filter((p) => !p.discussion)
            .map((p) => (
              <option key={p.id} value={p.id}>
                {projectLabel(p, hints)}
              </option>
            ))}
        </select>
      </label>
      <label>
        任务名称 <small>留空时使用第一条消息</small>
        <input
          autoFocus
          maxLength={120}
          placeholder="例如，修复并发请求重复切号"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      {p.empty && (
        <div className="row init">
          <small className="grow">空目录可初始化本地 Git 仓库并创建空提交。</small>
          <button type="button" onClick={() => act({ action: 'initialize', id })}>
            初始化并开始
          </button>
        </div>
      )}
    </BranchForm>
  )
}
function SentContext({ task, step }: { task: string; step: string }) {
  const [text, setText] = useState<string>()
  const [failed, setFailed] = useState(false)
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let current = true
    window.desk.runContext(task, step).then(
      (value) => {
        if (current) setText(value)
      },
      () => {
        if (current) setFailed(true)
      },
    )
    return () => {
      current = false
    }
  }, [task, step, attempt])
  if (failed)
    return (
      <div className="row">
        暂时无法读取发送记录
        <button
          onClick={() => {
            setFailed(false)
            retry((n) => n + 1)
          }}
        >
          重试
        </button>
      </div>
    )
  if (text === undefined) return <p role="status">正在读取发送记录…</p>
  return <pre className="document">{text || '当时没有附加资料'}</pre>
}

// Native interest keeps hover and keyboard help out of the tab order.
// Chromium closes the hint on Escape without taking focus from the action.
function ReviewButton({
  hint,
  ...button
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  hint?: string
}) {
  const id = React.useId()
  return (
    <>
      <button
        type="button"
        {...button}
        aria-describedby={hint ? id : undefined}
        {...(hint && { interestfor: id })}
      />
      {hint && (
        <span role="tooltip" className="review-help" popover="hint" id={id}>
          {hint}
        </span>
      )}
    </>
  )
}

function changesTask(action: string) {
  return ['new', 'quick', 'sample', 'talk', 'select'].includes(action)
}

function draftSwitch(action: string) {
  return action === 'recall' || action === 'returnDraft'
}
// Edits are local immediately, even before the worker says whether Send
// started. Coalesce text and let a paste encode while awaiting that answer.
function pendingSubmission(id: string) {
  let resolve!: (turn?: number) => void
  const turn = new Promise<number | undefined>((done) => {
    resolve = done
  })
  return { id, turn, resolve, text: undefined as string | undefined }
}

function App() {
  const confirmRequest = useRef<Command | null>(null)
  const focusOrigin = useRef<HTMLElement | null>(null)
  const commitVersion = useRef('')
  const closing = useRef('')
  const [noteBook] = useState(() => new ReviewNotes())
  const [view, setView] = useState<WorkspaceView>(),
    [error, setError] = useState(''),
    [modal, show] = useState(''),
    [settingsTool, setSettingsTool] = useState<Provider>(),
    [pop, setPop] = useState<{ el: HTMLElement; kind: string; row?: RowTarget }>(),
    [pid, setPid] = useState(''),
    [q, setQ] = useState(''),
    [searching, setSearching] = useState(false),
    [cursor, setCursor] = useState<string | null>(),
    [recent, setRecent] = useState<readonly string[]>([]),
    [filter, setFilter] = useState('全部'),
    [pass, setPass] = useState<AttentionPass>(),
    [undoRequest, setUndoRequest] = useState<{ task: string; id: string; file?: string }>(),
    [filePath, chooseFile] = useState<string>(),
    [sourceView, setSourceView] = useState(false),
    [editIndex, setEditIndex] = useState(0),
    [draft, setDraft] = useState(''),
    [board, setBoard] = useState(''),
    [notes, setNotes] = useState(true),
    [collapsed, collapse] = useState<string[]>([]),
    [busyAction, setBusyAction] = useState(''),
    [unsent, setUnsent] = useState('')
  const db = view?.db
  const busy = !!busyAction
  const findThread = useRef<FindHandle>(null)
  const search = useRef<HTMLInputElement>(null),
    input = useRef<HTMLTextAreaElement>(null),
    modelButton = useRef<HTMLButtonElement>(null),
    stream = useRef<HTMLDivElement>(null)
  const currentId = useRef(''),
    pending = useRef<Command | null>(null)
  const selection = useRef<RowSelection | null>(null)
  const [opening, setOpening] = useState('')
  const acceptedRuns = useRef<SavedRuns | undefined>(undefined)
  const [updates] = useState(() => new RefreshQueue(() => act({ action: 'get' })))
  const [offline, setOffline] = useState(false)
  const [copies, setCopies] = useState<string[]>([])
  const session = useRef({ generation: 0, offline: false })
  const generation = session.current.generation
  const editRevision = useRef(0)
  const incomingPaste = useRef<string | undefined>(undefined)
  const sending = useRef<ReturnType<typeof pendingSubmission> | undefined>(undefined)
  const [firstPicker, setFirstPicker] = useState('')
  const act: Act = async (c) => {
    // The refresh queue is stable for the lifetime of the window. Only its
    // reads may cross sessions. Old callbacks (e.g. image encoding) may not.
    const issued = session.current.generation
    if (session.current.offline || (issued !== generation && c.action !== 'get')) return
    const lock = !['get', 'syncAccounts', 'fetch', 'probe'].includes(c.action)
    if (lock && pending.current) return
    const sent = ['send', 'review', 'retry'].includes(c.action)
    const submit = sent && c.id ? pendingSubmission(c.id) : undefined
    let acceptedTurn: number | undefined
    if (submit) {
      c = { ...c, inputTurn: (db?.inputTurn ?? 0) + 1 }
      sending.current = submit
    }
    if (c.action === 'fetch' || c.action === 'probe') setError('')
    const current = updates.capture(currentId.current)
    const before = editRevision.current
    // A switch can finish between a paste and Enter. Freeze the outgoing DOM
    // node before IPC, including the gap before React commits its busy state.
    const outgoing =
      changesTask(c.action) || draftSwitch(c.action) || (c.action === 'send' && t?.heldDraft)
        ? input.current
        : null
    const from = currentId.current
    if (lock) {
      updates.begin()
      pending.current = c
      if (outgoing) outgoing.readOnly = true
      setBusyAction(c.action)
      if (c.action === 'model') setUnsent('')
      if (c.action === 'direct' || c.action === 'quote') {
        // Let the user type immediately. A late reply must never steal focus back.
        setUnsent('')
        input.current?.focus({ preventScroll: true })
      }
    }
    try {
      const prior = acceptedRuns.current
      const invoke = (command: Command) =>
        window.desk.invoke(prior ? { ...command, knownRuns: prior.revision } : command)
      const row = c.action === 'select' && selection.current
      const { received, issue } = row
        ? await selectRows(c, row, () => selection.current === row, invoke)
        : { received: await invoke(c), issue: undefined }
      if (!received || issued !== session.current.generation) return
      if (!lock && !current(currentId.current)) {
        updates.request()
        return
      }
      const snapshot = restoreRuns(received, prior)
      if (!snapshot) {
        acceptedRuns.current = undefined
        updates.request()
        return
      }
      if (
        (c.action === 'direct' || c.action === 'quote') &&
        (pending.current !== c || c.id !== currentId.current || snapshot.current !== c.id)
      ) {
        updates.request()
        return
      }
      const chosen = selectedTask(snapshot)
      if (submit && chosen?.id === submit.id) acceptedTurn = snapshot.inputTurn
      // Never briefly display or submit a failed turn's restored attachments
      // while an input captured in the running editor is still arriving.
      if (
        !lock &&
        chosen &&
        chosen.id === currentId.current &&
        (editRevision.current !== before || incomingPaste.current === chosen.id) &&
        lastError(chosen)
      ) {
        if (incomingPaste.current !== chosen.id) updates.request()
        return
      }
      if (draftSwitch(c.action) && chosen?.id === from) {
        setUnsent('')
        setDraft(chosen.draft)
      }
      if (
        c.action === 'direct' &&
        (c.value === 'synthesis' ||
          c.source ||
          (!c.value && (t?.direct?.kind === 'synthesis' || t?.direct?.held))) &&
        editRevision.current === before
      ) {
        // Preparation and cancellation also save the generated text. Preserve
        // any keystrokes entered while the worker was validating the source.
        setDraft(chosen?.draft || '')
      }
      // Keep the reason an attempted send was rejected while its paste finishes.
      if (lock && !(c.action === 'attach' && incomingPaste.current && !c.inputTurn))
        setError(issue || '')
      acceptedRuns.current = savedRuns(snapshot)
      setView(workspaceView(snapshot))
      if (currentId.current !== snapshot.current) {
        remember()
        dismissCompactPanel()
        setRecent((list) => rememberTask(list, snapshot.current))
      }
      if (c.action === 'get' && snapshot.firstChoice && !editRevision.current)
        setDraft(snapshot.startDraft || '')
      if (currentId.current !== snapshot.current || sent || c.action === 'sample') {
        setUnsent('')
        currentId.current = snapshot.current
        if (sent) setFilter((current) => (current === '待查看' ? current : '全部'))
        else if (['quick', 'talk', 'new', 'sample'].includes(c.action)) setFilter('全部')
        if (!sent || editRevision.current === before) setDraft(chosen?.draft || '')
        if (!sent) chooseFile(noteBook.lastFile(snapshot.current))
        setSourceView(false)

        if (changesTask(c.action)) {
          setQ('')
          if (chosen) collapse((ids) => ids.filter((id) => id !== chosen.pid))
          if (c.action === 'new') requestAnimationFrame(() => input.current?.focus())
        }
      } else if (
        c.action === 'get' &&
        editRevision.current === before &&
        chosen &&
        lastError(chosen)
      ) {
        setDraft((old) => old || chosen.draft || '')
      }
      return snapshot
    } catch (e) {
      if (issued !== session.current.generation || (!lock && !current(currentId.current)))
        return
      // A rejected edit may mean the target changed. Refresh before the next attempt.
      if (c.action === 'direct') setUnsent('')
      if (
        c.firstKey ||
        c.action === 'projectVisibility' ||
        c.action === 'projectReviewFocus' ||
        ['mark', 'archive', 'rename', 'select', 'review', 'sample', 'new', 'talk', 'close'].includes(
          c.action,
        )
      )
        updates.request()
      setError((e as Error).message.replace(/^.*?Error: /, '').slice(0, 540))
    } finally {
      if (submit) {
        if (sending.current === submit) {
          sending.current = undefined
          if (
            submit.text !== undefined &&
            issued === session.current.generation &&
            currentId.current === submit.id
          )
            persistDraft(submit.id, submit.text, acceptedTurn)
        }
        submit.resolve(acceptedTurn)
      }
      if (lock && issued === session.current.generation) {
        // A successful switch replaces the textarea (keyed by task). Only
        // unlock this one on failure or when reusing the same empty task.
        if (outgoing && currentId.current === from) outgoing.readOnly = false
        pending.current = null
        if (selection.current) {
          selection.current = null
          setOpening('')
        }
        setBusyAction('')
        updates.end()
      }
    }
  }
  const refresh = updates.request
  const resize = React.useEffectEvent(() => {
    setPop(undefined)
    resizePanels()
  })
  useEffect(() => {
    void refresh()
    const unsub = window.desk.subscribe((lost, preview) => {
      if (lost) {
        // Multiple rejected reads can report the same disconnect. They must
        // not invalidate the single recovery attempt already on screen.
        if (session.current.offline) return
        ++session.current.generation
        session.current.offline = true
        updates.begin()
        pending.current = null
        selection.current = null
        setOpening('')
        setBusyAction('')
        setOffline(true)
        setPop(undefined)
        show('')
        setUndoRequest(undefined)
        setSearching(false)
        setPass(undefined)
        return
      }
      if (session.current.offline) return
      if (preview && preview.task === currentId.current && updates.acceptPreview())
        setView((previous) => previewView(previous, preview))
      else void refresh()
    })
    const update = () => resize()
    const clock = () => setView((x) => (x ? { ...x, db: { ...x.db } } : x))
    let tick: number | undefined
    const visibility = () => {
      window.clearInterval(tick)
      if (!document.hidden) {
        clock()
        tick = window.setInterval(clock, 30000)
      }
    }
    visibility()
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('resize', update)
    return () => {
      unsub()
      document.removeEventListener('visibilitychange', visibility)
      window.clearInterval(tick)
      window.removeEventListener('resize', update)
    }
  }, [])
  const t = selectedTask(db),
    d = db?.detail,
    p = db?.projects.find((x) => x.id === t?.pid)
  const { paused, atEnd, latest, remember } = useReadingPosition(
    stream,
    offline ? undefined : t?.id,
  )
  const hints = React.useMemo(() => projectHints(db?.projects ?? []), [db?.projects])
  const projectName = p && projectLabel(p, hints)
  const projectCheck = p && hints.has(p.id) && (
    <p className="project-check" title={p.path}>
      项目 · {projectName}
    </p>
  )
  const discussing = !!p?.discussion
  useEffect(() => {
    if (offline || !t?.unread || modal || paused || db?.saveIssue) return
    const { id, unread } = t
    let reading = false
    const read = () => {
      if (
        session.current.offline ||
        reading ||
        !atEnd.current ||
        !document.hasFocus() ||
        document.hidden
      )
        return
      reading = true
      void window.desk
        .invoke({ action: 'read', id, version: unread })
        .then(() => {
          if (generation !== session.current.generation) return
          setView((old) => markViewRead(old, id, unread))
        })
        .catch(() => {
          reading = false
        })
    }
    read()
    window.addEventListener('focus', read)
    return () => window.removeEventListener('focus', read)
  }, [t?.id, t?.unread, modal, paused, atEnd, db?.saveIssue, offline, generation])
  const direct = t?.direct
  const reviewFocus = useReviewFocus(p, t, generation)
  const focusProject = modal === 'reviewFocus' ? db?.projects.find((x) => x.id === pid) : undefined
  React.useLayoutEffect(() => {
    if (modal || !focusOrigin.current) return
    const origin = focusOrigin.current
    focusOrigin.current = null
    if (document.activeElement === document.body && origin.isConnected)
      origin.focus({ preventScroll: true })
  }, [modal])
  const dual = dualReview(direct)
  const choice = t || db?.firstChoice
  const recipient = !direct && choice?.provider
  const signedOut = recipient && db && current(db, recipient).info?.signedOut
  const toolMissing = !!(recipient && db && !db.tools[recipient].version)
  const changedAccount = !!(db && t && recipient && needsReselection(db, t, recipient))
  const needsModel =
    changedAccount ||
    (recipient === 'google' &&
      (!choice?.modelId || !db?.tools.google.catalog?.some((m) => m.id === choice.modelId)))
  const access = t?.access
  const { automatic, allowed, restricted } = React.useMemo(
    () => editPermission(draft, access),
    [draft, access],
  )
  const suspendedWrite = restricted && access === 'write'
  const held = t?.heldDraft
  const quote = t?.quote
  const oneModel = !!(t?.single || quote)
  const hasMessage = quote
    ? !!draft.trim() && !!db?.quoteKey
    : !!draft.trim() || !!t?.attachments?.length || direct?.kind === 'review'
  const r = t?.runs.at(-1),
    testing = t?.test?.state === '测试中',
    executing = !!t?.runs.some((x) => x.state === '执行中'),
    integrating = !!t && merging(t),
    running = executing || testing || integrating,
    stopLabel = integrating ? '停止合并' : testing ? '停止测试' : '停止执行'
  const recoverable = t && !running && !d?.warning ? unanswered(t) : undefined
  const filesChanged = !!d?.changes.length
  const contextRun = modal ? t?.runs.find((x) => x.id === modal) : undefined
  const {
    left,
    setLeft,
    activeTab,
    sideOpen,
    panel,
    closePanel,
    resizePanels,
    dismissCompactPanel,
  } = usePanels(t, discussing, filesChanged, executing)
  const options = React.useMemo(() => (t && db ? shortcuts(db, t) : undefined), [db, t])
  const partnerInfo = direct?.kind === 'partner' && db ? current(db, 'google').info : undefined
  const partnerIssue =
    direct?.kind === 'partner'
      ? !db?.tools.google.version
        ? '未找到反重力 CLI'
        : partnerProblem(partnerInfo, direct.model?.id || '')
      : ''
  const sourceIssue = options?.lostAnswer ? '原回答已变化，请取消引用后重新选择。' : ''
  const followIssue =
    direct?.kind !== 'follow'
      ? ''
      : sourceIssue ||
        (t?.single && direct.providers[0] !== t.provider
          ? '已限制为当前模型，请手动选择 ' + names[t.provider] + ' 或取消引用。'
          : options?.recipients?.missing.length
            ? '接收者暂不可用，请换人或取消引用。'
            : db?.changedRecipients
              ? '型号或账号已变化，请重新选择接收者。'
              : '')
  const selectedPair =
    direct?.kind === 'follow' && !followIssue
      ? options?.pairs.find(([actor]) => actor === direct.providers[0])
      : undefined
  const assignment = direct?.kind === 'pair' && t ? turnScope(t, p, draft, direct) : undefined
  const pairWrite = assignment?.writing || assignment?.checkout
  let pairIssue = ''
  if (assignment) {
    if (sourceIssue) pairIssue = sourceIssue
    else if (options?.staleSource) pairIssue = '型号、账号或可用性已变化，请重新选择分工。'
    else if (draft.trim() && !pairWrite) {
      const ask = direct?.source ? '点「改为追问」' : '取消分工后提问'
      pairIssue =
        '当前要求为只读。' + ask + (restricted ? '。' : '，或写明改动，如「更新 README.md」。')
    }
  }
  const missingRecipient =
    direct?.kind === 'pair'
      ? !!pairIssue || !draft.trim()
      : direct?.kind === 'partner'
        ? !!db?.confirmPartner || !!partnerIssue
        : !!options?.recipients?.missing.length || !!options?.staleSource
  const setRecipients = async (
    kind: Direct['kind'],
    recipients?: Provider[],
    source: AnswerSource | undefined = direct?.source,
  ) => {
    if (!options || !t || !recipients) return
    await act({
      action: 'direct',
      id: t.id,
      value: kind,
      directKey: directKey(t.direct),
      recipients,
      source,
      version:
        kind === 'review'
          ? options.revision
          : kind === 'synthesis'
            ? d?.comparison?.revision
            : undefined,
    })
  }
  const compare = () => setRecipients('compare', options?.compare)
  const pictures = useImages(offline ? undefined : t?.id, act, setError, running, {
    discussion: discussing || !!db?.firstChoice,
    startPaste() {
      const inputTurn = sending.current?.turn ?? (executing ? db?.inputTurn : undefined)
      if (!inputTurn || !t) return
      incomingPaste.current = t.id
      return {
        inputTurn,
        finish() {
          incomingPaste.current = undefined
          updates.request()
        },
      }
    },
    begin: !offline && db?.firstChoice ? beginDiscussion : undefined,
    assign:
      !direct && !quote && options?.pairs.length
        ? () => setRecipients('pair', options.pairs[0])
        : undefined,
    review:
      !direct && !quote && options?.combinations.length && !db?.saveIssue && !offline
        ? () => setRecipients('review', options.combinations[0])
        : undefined,
    compare: direct || quote ? undefined : options?.compare,
    choose: compare,
  })
  const proposed = edits(t?.proposal)
  const selected = proposed[editIndex] || proposed[0]
  const unmerged = !!(
    r?.dispatch &&
    t?.runs.some(
      (item) => item.dispatch?.id === r.dispatch!.id && item.isolated && item.files?.length,
    )
  )
  const snapshot = t && reviewSnapshot(t, d)
  const hasReviews = React.useMemo(
    () => t?.runs.some((r) => r.reviewedVersion && r.state === '已完成'),
    [t?.runs],
  )
  const quoteReady = !!(
    t &&
    (discussing ? !d?.customLog && t.runs.length : hasReviews) &&
    snapshot &&
    !direct &&
    !t.proposal &&
    !busy &&
    !running &&
    !db?.saveIssue &&
    !offline
  )
  const chooseQuote = (step: string, text: string) => {
    if (!quoteReady || !t || t.id !== currentId.current || pending.current) return
    if (quote && !discussing) return setError('请先移除输入框中的引用')
    if (text.trim().length > quoteLimit)
      return setError('文字较长，请选取不超过 ' + quoteLimit + ' 字的段落')
    window.getSelection()?.removeAllRanges()
    void act({
      action: 'quote',
      id: t.id,
      step,
      value: text,
      version: snapshot,
      directKey: quote?.revision,
    })
  }
  const pairResult = r?.dispatch?.direct?.kind === 'pair' && !running && !t?.commit
  const pairReview =
    pairResult && r.dispatch?.index === 1 ? reviewStatus(r, snapshot) : undefined
  const reviewNotice = !pairResult
    ? ''
    : pairReview === 'stale'
      ? '文件已变化。上次复核对应旧版本，请重新核对当前改动。'
      : pairReview === 'unknown'
        ? '无法确认上次复核的版本，请核对当前改动。'
        : pairReview && r.state !== '已完成'
          ? '复核未完成。提交只保存本地改动，不能代替复核。'
          : r.reviewGap
            ? '本轮未复核。' + r.reviewGap + '。'
            : ''
  const passed = t?.test?.state === '通过'
  const result = mergeInfo(t)
  const canSummarize = !!(
    t?.commit && d?.committed?.length && !db?.saveIssue && !integrating && !busy
  )
  const integrated = result?.state === '已合并' ? result : undefined
  const needsDeps = t?.test?.state === '失败' && !!t.test.missingDependency
  const testCommand = d?.testPlan?.command || t?.test?.command
  const junit = testCommand?.startsWith('JUnit 4 ')
  const testIssue = testIssueLabel(t?.test)
  const blockedTest = d?.testPlan?.blocked
  const canRetest = !!d?.testPlan && !blockedTest && !t?.commit && !running &&
    !(needsDeps && d.canBorrow)
  const testStatus =
    testIssue ||
    (blockedTest && !testing ? '测试未运行' : '') ||
    (needsDeps
      ? '未运行 · 缺少依赖'
      : !t?.test
        ? t?.restored?.retest
          ? '需重测'
          : junit
            ? '运行 JVM 单测'
            : '运行测试'
        : testing
          ? '测试中'
          : t.test.state === '已过期'
            ? '需重测'
            : t.test.state === '仅命令成功' || t.test.state === '人工确认'
              ? t.test.state
              : (junit ? 'JVM 单测' : '测试') + t.test.state)
  const counts =
    !needsDeps && (passed || t?.test?.state === '失败') ? t?.test?.evidence?.counts : ''
  const testLabel = testStatus + (counts ? ' · ' + counts : '')
  const manual = t?.test?.state === '人工确认'
  const needsTest = (d?.testPlan || t?.test) && !passed && !manual
  const testColor = !t?.test
    ? 'blue'
    : t.test.state === '失败'
      ? 'red'
      : passed && !unmerged
        ? 'green'
        : ''
  const testButton = (t?.test || d?.testPlan) && !t?.proposal && !executing && (
    <button
      className={'test-link ' + testColor}
      title={unmerged ? '只验证当前工作树，未包含尚未汇入的改动' : testCommand}
      onClick={() => show('test')}
    >
      {testing ? <Loader className="spin" /> : <FlaskConical />}
      {result && '提交前 · '}
      {unmerged && passed ? '上次测试' : testStatus}
      {counts && (
        <span className="test-total ellipsis" title={counts}>
          · {counts}
        </span>
      )}
    </button>
  )
  const fixTests = !needsDeps &&
    !t?.test?.unavailable &&
    !running &&
    !t?.commit &&
    !t?.proposal &&
    t?.test?.state === '失败' &&
    d && (
      <button
        className="fix-tests"
        disabled={busy}
        title={
          testIssue
            ? '把排查要求和测试日志填入草稿，确认后自行发送'
            : '把修复要求和失败日志填入草稿，确认后自行发送'
        }
        onClick={async () => {
          const next = await action('fixTests', draft, d.version)
          if (!next) return
          const prepared = next.tasks.find((x) => x.id === t.id)?.draft
          if (prepared === undefined) return
          setDraft((value) => (value === draft ? prepared : value))
          if (modal === 'test') close()
          requestAnimationFrame(() => {
            input.current?.focus()
            input.current?.setSelectionRange(draft.length, draft.length)
            if (input.current) input.current.scrollTop = 0
          })
        }}
      >
        <Wrench />
        {testIssue ? '带日志排查' : '带日志修复'}
      </button>
    )
  const history = !!t?.commit && !filesChanged && !!d?.committed
  const comparable = !!(history && integrated?.before && integrated.commit && d?.integrated)
  const mergedView = comparable && !sourceView
  const files = (mergedView ? d?.integrated : history ? d?.committed : d?.changes) || [],
    f = files.find((x) => x.path === filePath) || files[0]
  const reviewed =
    t?.branch &&
    filesChanged &&
    files.length > 1 &&
    !running &&
    !t.proposal &&
    !t.closed &&
    !d?.warning
      ? t.seen
      : undefined
  const fileReviewed = !!f && !!reviewed?.includes(f.key)
  const allNotes = React.useSyncExternalStore(noteBook.subscribe, noteBook.snapshot)
  const taskNotes = React.useMemo(
    () => allNotes.filter((note) => note.task === t?.id),
    [allNotes, t?.id],
  )
  const { ready: readyNotes, old: olderNotes } = React.useMemo(
    () => groupNotes(taskNotes, files),
    [taskNotes, files],
  )
  const idx = files.indexOf(f)
  const stepFile = (offset: number) => {
    if (files.length) chooseFile(files[(idx + files.length + offset) % files.length].path)
  }
  const revision = mergedView ? integrated?.commit : t?.commit
  const previous = mergedView ? integrated?.before : t?.head
  useEffect(() => {
    setSourceView(false)
  }, [integrated?.commit, t?.id])
  // Keep the same path when a refresh inserts files earlier in the list.
  // If it disappears, pin the fallback instead of jumping back on a later edit.
  React.useLayoutEffect(() => {
    if (filePath !== f?.path) chooseFile(f?.path)
  }, [filePath, f?.path])

  const testChanges = files.filter((f) =>
    /(?:^|\/)(?:package\.json|go\.mod|Cargo\.toml|pyproject\.toml|pytest\.ini|(?:vitest|jest|playwright)\.config\.\w+|(?:test|tests|__tests__|spec)\/.*|test_.*|.*\.(?:spec|test)\.\w+|.*_test\.\w+|.*Test\.java)$/i.test(
      f.path,
    ),
  )
  const testNotice = testChanges.length ? (
    <p className="gold">
      请核对测试或配置变更 ·{' '}
      {testChanges
        .slice(0, 3)
        .map((f) => f.kind + ' ' + f.path)
        .join('、')}
      {testChanges.length > 3 ? ' 等 ' + testChanges.length + ' 项' : ''}
    </p>
  ) : null
  const pages = files.filter((x) => x.kind !== 'D' && /\.html?$/i.test(x.path))
  const site =
    pages.find((x) => /(^|\/)index\.html?$/i.test(x.path))?.path ||
    (pages.length === 1 ? pages[0].path : d?.page)
  // Keep a single shortcut visible even after later messages move the receipt offscreen.
  const pageInFooter = t?.commit
    ? commitAnchor(t) !== t.runs.at(-1)?.id || !t.runs.length
    : !files.length
  const openPage =
    site && t && !mergedView && !t.closed && !running ? (
      <OutputLink
        id={t.id}
        value={site}
        title={'用系统默认应用打开 ' + site}
        className="page-link"
      >
        <Globe /> 打开网页
      </OutputLink>
    ) : null
  const label = (item: Task) => (item === t && d?.warning ? '待核对' : status(item))
  const changesBelow = !!(
    t && d && !t.closed && !t.commit && !executing && !t.proposal && files.length
  )
  const switchProfile =
    recoverable?.limitReason &&
    recipient &&
    db &&
    !offline &&
    !db.saveIssue &&
    !signedOut &&
    !toolMissing &&
    !needsModel &&
    !pictures.uploading
      ? current(db, recipient)
      : undefined
  const triage = React.useMemo(
    () =>
      t && d
        ? triageState(t, d, {
            discussing,
            running,
            paused,
            statusText: label(t),
            changesBelow,
            switchProfile,
          })
        : undefined,
    [t, d, discussing, running, paused, changesBelow, switchProfile],
  )
  const bottomTest = !triage?.actions.some((a) => a.kind === 'test') && testButton
  const pack = React.useMemo(
    () => (t && d && !triage && !running ? latestPackage(t, d, discussing) : undefined),
    [t, d, triage, running, discussing],
  )
  const openPackage = pack ? (
    <OutputLink
      id={pack.runId}
      value={artifactValue(pack.target)}
      intent="info"
      title={'核对包 · ' + pack.target}
      className="page-link"
    >
      <Package /> 核对包
    </OutputLink>
  ) : null
  const handleTriage = (item: TriageAction, trigger: HTMLButtonElement) => {
    switch (item.kind) {
      case 'diff':
        reopenPanel('改动')
        break
      case 'apply':
        setEditIndex(0)
        show('apply')
        break
      case 'committedDiff':
        showRevision(true)
        break
      case 'test':
        show('test')
        break
      case 'model':
        if (switchProfile)
          setPop(pop?.el === trigger ? undefined : { el: trigger, kind: 'model' })
        break
      case 'step':
      case 'unmerged':
        void window.desk.openRun(item.runId)
        break
      case 'refresh':
        refresh()
        break
      case 'jump':
        latest()
        break
    }
  }

  const close = () => {
    confirmRequest.current = null
    show('')
    setSettingsTool(undefined)
    setError('')
  }
  // A delayed selection must not dismiss the next menu.
  const hide = () => setPop((current) => (current === pop ? undefined : current))
  const editFocus = (project: Project, origin: HTMLElement) => {
    hide()
    focusOrigin.current = origin
    setPid(project.id)
    show('reviewFocus')
  }
  const picker = (kind: string) => (e: React.MouseEvent<HTMLButtonElement>) =>
    setPop(pop?.el === e.currentTarget ? undefined : { el: e.currentTarget, kind })
  const openRow = (el: HTMLElement, row: RowTarget) => {
    setPop(pop?.el === el ? undefined : { el, kind: 'row', row })
  }
  const action = (a: string, value?: string, version?: string) =>
    act({ action: a, id: t?.id, value, version })
  const chooseRow = (id: string) => {
    if (session.current.offline || (pending.current && !selection.current)) return
    const task = db?.tasks.find((item) => item.id === id)
    if (!task) return
    setOpening(id)
    const target = { id, archived: !!task.archived }
    if (selection.current) Object.assign(selection.current, target)
    else {
      selection.current = target
      void choose(id, false, target)
    }
  }
  const choose = async (requested: string, next = false, row?: RowSelection) => {
    hide()
    const selected = await act({
      action: 'select',
      id: requested,
      value: next ? 'attention' : undefined,
    })
    const id = row?.id ?? requested
    if (selected?.current !== id) return
    if (next || filter === '待查看') {
      const round =
        next && nav.restart ? refreshPass(undefined, pendingIds) : q && pass ? pass : nav.round
      setPass(visit(round, id, t?.id || ''))
    }
    if (next) {
      setLeft(true)
      setFilter('待查看')
    }
    setQ('')
    requestAnimationFrame(() => {
      if (
        currentId.current === id &&
        document.hasFocus() &&
        !document.querySelector('dialog[open],.float')
      )
        input.current?.focus()
    })
    if (innerWidth < 1100) dismissCompactPanel()
  }
  const add = async () => {
    const result = await act({ action: 'folder' })
    if (result?.projects.length) {
      setPid(result.projects.at(-1)!.id)
      show('new')
    }
  }
  const firstProject =
    db?.projects.find((item) => !item.discussion && !item.hiddenFromSidebar) ??
    db?.projects.find((item) => !item.discussion)
  const create = (id?: string) => {
    if (!firstProject) return void add()
    setPid(id || (!discussing && p?.id) || firstProject.id)
    show('new')
  }
  async function newChat(standalone = false) {
    const result = await action(standalone || !t || discussing ? 'talk' : 'quick')
    if (!result) return
    setQ('')
    setFilter('全部')
    if (!t) setLeft(true)
    requestAnimationFrame(() => {
      if (
        currentId.current === result.current &&
        !document.querySelector('dialog[open], .float')
      )
        input.current?.focus({ preventScroll: true })
    })
    return result
  }
  async function beginDiscussion() {
    if (currentId.current || !db?.firstChoice || db.saveIssue || pending.current) return
    const result = await newChat(true)
    if (!result?.saveIssue && result?.current === currentId.current) return result.current
  }
  React.useLayoutEffect(() => {
    if (!firstPicker) return
    if (firstPicker === t?.id && modelButton.current && !modal && !offline)
      setPop({ el: modelButton.current, kind: 'model' })
    setFirstPicker('')
  }, [firstPicker, t?.id, modal, offline])
  function editingCurrentTask() {
    const active = t ? t.id === currentId.current : !!db?.firstChoice && !currentId.current
    return active && !!input.current && !input.current.readOnly
  }
  async function switchDraft(confirmed = false) {
    if (
      !t ||
      !r ||
      !editingCurrentTask() ||
      busy ||
      running ||
      pictures.uploading ||
      db?.saveIssue
    )
      return
    const request: Command = {
      action: t.heldDraft ? 'returnDraft' : 'recall',
      id: t.id,
      value: draft,
      step: r.id,
      version: draftKey(t),
    }
    if (!confirmed && t.heldDraft && !sameQuestion(t, draft, r)) {
      confirmRequest.current = { ...request, discardChanges: true }
      show('returnDraft')
      return
    }
    const command = confirmed ? confirmRequest.current : request
    if (!command || command.id !== t.id) return
    const updated = await act(command)
    if (updated?.current !== t.id || currentId.current !== t.id) return
    if (confirmed) close()
    requestAnimationFrame(() => {
      if (
        currentId.current === t.id &&
        !document.querySelector('dialog[open]') &&
        (document.activeElement === document.body || document.activeElement === input.current)
      )
        input.current?.focus({ preventScroll: true })
    })
  }
  async function sendMessage(review = false) {
    if (!editingCurrentTask() || input.current?.value !== draft.replace(/\r\n?/g, '\n')) return
    // A key press can arrive in the same event as the selection, before React
    // commits the busy state. Do not queue a send against either set of recipients.
    if (
      pending.current?.action === 'quote' ||
      busyAction === 'quote' ||
      pending.current?.action === 'direct' ||
      busyAction === 'direct' ||
      pending.current?.action === 'model' ||
      busyAction === 'model'
    ) {
      if (
        t &&
        (draft.trim() || t.attachments?.length || pending.current?.value === 'synthesis')
      )
        setUnsent(t.id)
      return
    }
    if (
      busy ||
      pending.current ||
      db?.saveIssue ||
      running ||
      pictures.uploading ||
      signedOut ||
      needsModel ||
      toolMissing ||
      missingRecipient ||
      reviewFocus.needsCheck ||
      t?.proposal ||
      (review
        ? !t ||
          !db?.reviewKey ||
          !!direct ||
          !!quote ||
          !options?.reviewers.includes(t.provider)
        : !hasMessage)
    )
      return
    let id = t?.id
    let version = d?.contextKey
    const first = db?.firstChoice
    if (!t && first) {
      const next = await act({ action: 'talk', firstKey: first.key, value: draft })
      if (!next || next.saveIssue || currentId.current !== next.current) return
      const opened = selectedTask(next)
      if (
        !opened ||
        opened.draft !== draft ||
        opened.provider !== first.provider ||
        opened.modelId !== first.modelId ||
        opened.model !== first.model
      ) {
        setError('草稿或型号已变化，请核对后重新发送')
        return
      }
      id = next.current
      version = next.detail?.contextKey
      setLeft(true)
    }
    if (!id || !version) return
    if (
      await act({
        action: review ? 'review' : 'send',
        id,
        value: draft,
        version,
        firstKey: first?.key,
        reviewDecision: review || reviewFocus.selected ? reviewFocus.decision : undefined,
        directKey: review
          ? db?.reviewKey
          : quote
            ? db?.quoteKey
            : held
              ? db?.recallKey
              : directKey(direct),
      })
    ) {
      latest()
      input.current?.focus()
    }
  }
  function persistDraft(id: string | undefined, value: string, inputTurn?: number) {
    void window.desk
      .invoke({ action: id ? 'draft' : 'startDraft', id, value, inputTurn })
      .catch((e) => {
        if (generation === session.current.generation) setError(e.message)
      })
  }
  function updateDraft(value: string) {
    if (
      session.current.offline ||
      generation !== session.current.generation ||
      !editingCurrentTask()
    )
      return false
    editRevision.current++
    if (unsent) setUnsent('')
    setDraft(value)
    const submit = sending.current
    if (submit && submit.id === t?.id) submit.text = value
    else persistDraft(t?.id, value, executing ? db?.inputTurn : undefined)
    return true
  }
  async function pin(id: string) {
    const updated = await action('pinAnswer', id)
    if (!updated || updated.current !== t?.id) return false
    setNotes(true)
    panel('黑板')
    requestAnimationFrame(() => {
      const body = document.querySelector('.board-panel')?.parentElement
      if (body) body.scrollTop = body.scrollHeight
    })
    return true
  }
  const resultClick = React.useEffectEvent((id: string) => {
    if (session.current.offline || pending.current || modal) return
    setQ('')
    setFilter('全部')
    collapse([])
    setLeft(true)
    void choose(id)
  })
  useEffect(() => window.desk.onResultClick(resultClick), [])
  const shortcut = React.useEffectEvent((e: KeyboardEvent) => {
    if (
      session.current.offline ||
      e.defaultPrevented ||
      document.querySelector('.float') ||
      e.isComposing ||
      modal ||
      pop ||
      document.querySelector('dialog[open]')
    )
      return
    const cmd = e.metaKey || e.ctrlKey
    if (
      quoteReady &&
      !cmd &&
      !e.shiftKey &&
      !e.altKey &&
      !e.repeat &&
      e.keyCode !== 229 &&
      e.key.toLowerCase() === 'r' &&
      !(e.target as HTMLElement)?.closest?.('input,textarea,select,[contenteditable]')
    ) {
      const part = selectedOpinion(discussing)
      if (part) {
        e.preventDefault()
        chooseQuote(part.id, part.text)
        return
      }
    }
    if (e.key === 'F8' && !cmd && !e.shiftKey && !e.altKey) {
      if (
        e.repeat ||
        e.keyCode === 229 ||
        !t ||
        searching ||
        q ||
        !['全部', '待查看'].includes(filter) ||
        document.querySelector('.line-editor,.thread-find') ||
        (e.target !== input.current &&
          (e.target as HTMLElement)?.closest?.('input,textarea,select,[contenteditable]'))
      )
        return
      e.preventDefault()
      advance()
      return
    }
    if (cmd && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f' && findThread.current) {
      e.preventDefault()
      findThread.current.open()
      return
    }
    if (cmd && e.key === 'Enter' && !e.shiftKey && !e.altKey && e.keyCode !== 229) {
      e.preventDefault()
      if (!e.repeat) void sendMessage()
    }
    if (
      cmd &&
      !e.altKey &&
      !e.shiftKey &&
      e.key.toLowerCase() === 'k' &&
      (t || db?.projects.length)
    ) {
      e.preventDefault()
      if (e.keyCode === 229 || pending.current || hasPendingNote()) return

      setLeft(true)
      setCursor(undefined)
      setFilter('全部')
      requestAnimationFrame(() => {
        search.current?.focus()
        search.current?.select()
      })
    }
    if (cmd && (e.key === 'n' || e.key === 'N')) {
      e.preventDefault()
      if (e.shiftKey) create()
      else void newChat()
    }
    if (cmd && e.key === 'b') {
      e.preventDefault()

      setLeft(!left)
    }
    if (cmd && e.key === ',') {
      e.preventDefault()
      show('prefs')
    }
    if (
      !['INPUT', 'TEXTAREA', 'SELECT'].includes((e.target as HTMLElement).tagName) &&
      sideOpen &&
      activeTab === '改动' &&
      !(e.target as HTMLElement).closest('.diff, .change-list') &&
      files.length &&
      ['ArrowDown', 'ArrowUp'].includes(e.key)
    ) {
      e.preventDefault()
      stepFile(e.key === 'ArrowDown' ? 1 : -1)
    }
  })
  useEffect(() => {
    const key = (e: KeyboardEvent) => shortcut(e)
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  const warning = error && (
    <div className="error row" role="alert">
      <span className="grow">{error}</span>
      <button aria-label="关闭提示" onClick={() => setError('')}>
        <X />
      </button>
    </div>
  )
  const visibility = useProjectVisibility(db, act)
  const list = useTaskList(
    view?.rows,
    db?.projects,
    db?.current,
    !!d?.warning,
    hints,
    q,
    filter,
    searching,
    collapsed,
    pass?.selected,
  )
  const commands = useTaskCommands({
    choose: chooseRow,
    openRow,
    collapse,
    add: (project) => create(project.id),
  })
  const {
    groups,
    hiddenProjects,
    restoreRows,
    pathOnly,
    projects,
    states,
    taskRows,
    visibleTasks,
    shown,
    activeCount,
    attentionCounts,
    pendingIds,
    archived,
    inFlight,
    live,
    terms,
    rowHints,
  } = list
  const nav = React.useMemo(
    () => nextAttention(pass, pendingIds, db?.current ?? ''),
    [pass, pendingIds, db?.current],
  )
  React.useLayoutEffect(() => {
    if (filter !== '待查看') {
      if (pass) setPass(undefined)
    } else if (!q && nav.round !== pass) setPass(nav.round)
  }, [filter, q, nav.round, pass])
  const steppingBlocked = busy || !!db?.saveIssue || pictures.uploading
  function advance() {
    if (
      !t ||
      t.id !== currentId.current ||
      steppingBlocked ||
      pending.current ||
      q ||
      modal ||
      pop ||
      document.hidden ||
      !document.hasFocus() ||
      document.querySelector('.float,dialog[open],.switch-backdrop')
    )
      return
    if (document.querySelector('.line-editor')) {
      setError('请先按 Esc 收起批注，再查看下一条')
      return
    }
    if (!nav.next) {
      setLeft(true)
      setFilter('待查看')
      return
    }
    void choose(nav.next, true)
  }
  const recentRows = () => {
    const tasks = recentTasks(taskRows, projects, db?.current || '', recent)
    return tasks.map((task) => {
      const { project } = projects.get(task.pid)!
      const info = states.get(task.id)!
      const hint = rowHints.get(task.id)
      const detail = projectLabel(project, hints) + (hint ? ' · ' + hint : '')
      return {
        id: task.id,
        title: task.title,
        project: detail,
        discussion: !!project.discussion,
        unread: !!task.unread,
        text: task.id === t?.id ? '当前' : info.text,
        tone: task.id === t?.id ? 'muted' : info.tone,
      }
    })
  }
  const targetRow = pop?.row && db?.tasks.find((item) => item.id === pop.row!.id)
  const targetFolder = pop?.row?.project ? projects.get(pop.row.id)?.project : undefined
  const restoreProject = async (project: Project) => {
    const original = search.current
    if (!(await visibility.change(project))) return
    if (
      original &&
      original === search.current &&
      original.value === q &&
      document.activeElement === original
    ) {
      setQ('')
      original.blur()
      requestAnimationFrame(() => {
        if (document.activeElement !== document.body) return
        const trigger = document.getElementById('project-' + project.id)
        trigger?.focus({ preventScroll: true })
        trigger?.scrollIntoView({ block: 'nearest' })
      })
    }
  }
  const lastTasks = searching && !terms.length && filter === '全部' ? recentRows() : null
  const results = [
    ...(lastTasks ?? (searching || q ? groups.flatMap(({ items }) => items) : [])),
    ...restoreRows,
  ]
  // Preserve the default Enter target when another project only matches by its path.
  const first =
    !lastTasks && pathOnly.size
      ? Math.max(
          0,
          results.findIndex((item) => !pathOnly.has(item.id)),
        )
      : 0
  // Pin even the default result once the search is displayed. A background
  // completion can remove or reorder rows before the next keystroke.
  const selectedRow =
    cursor === undefined ? first : results.findIndex((row) => row.id === cursor)
  const highlighted = searching ? results[selectedRow]?.id : undefined
  const reselect = searching && cursor !== undefined && !highlighted
  React.useLayoutEffect(() => {
    if (!searching) return
    if (cursor === undefined && highlighted) setCursor(highlighted)
    else if (cursor && !highlighted) setCursor(null)
  }, [searching, cursor, highlighted])
  // Do not jump back to the current task if the user is browsing another
  // group. After folding, reveal just the clipped edge of a visible row.
  React.useLayoutEffect(() => {
    const active = document.querySelector('.tree .task.active')
    const tree = active?.closest('.tree')
    if (!active || !tree) return
    const row = active.getBoundingClientRect()
    const area = tree.getBoundingClientRect()
    if (row.bottom > area.top && row.top < area.bottom)
      active.scrollIntoView({ block: 'nearest' })
  }, [collapsed])
  React.useLayoutEffect(() => {
    const reveal = () => {
      const node = document.querySelector(
        searching ? '.tree .task.highlight' : '.tree .task.active',
      )
      if (!node) return
      if (node.matches('.recent-tasks button:first-of-type')) {
        const tree = node.closest('.tree')
        if (tree) tree.scrollTop = 0
      }
      if (filter === '待查看' && !searching) {
        const header = node.closest('section')?.querySelector('.project')
        const tree = node.closest('.tree')
        if (
          header &&
          tree &&
          node.getBoundingClientRect().bottom - header.getBoundingClientRect().top <=
            tree.clientHeight - 12
        )
          header.scrollIntoView({ block: 'nearest' })
      }
      node.scrollIntoView({ block: 'nearest' })
    }
    reveal()
    window.addEventListener('resize', reveal)
    return () => window.removeEventListener('resize', reveal)
  }, [t?.id, left, searching, highlighted, q, filter, selectedRow])
  if (offline) {
    const reload = async () => {
      const snapshot = await window.desk.invoke({ action: 'reconnect' })
      if (!snapshot || generation !== session.current.generation) throw Error('未能载入记录')
      const chosen = selectedTask(snapshot)
      const text = !t && draft === snapshot.startDraft ? '' : recoveryText(t, draft, chosen)
      if (text) {
        const copy = (t?.title || '首页') + '\n\n' + text
        setCopies((prior) => (prior.includes(copy) ? prior : [...prior, copy]))
      }
      acceptedRuns.current = savedRuns(snapshot)
      currentId.current = snapshot.current
      setView(workspaceView(snapshot))
      setDraft(chosen?.draft || snapshot.startDraft || '')
      setError('')
      setUnsent('')
      setSourceView(false)
      chooseFile(noteBook.lastFile(snapshot.current))
      setRecent((list) => rememberTask(list, snapshot.current))
      session.current.offline = false
      setOffline(false)
      updates.end()
    }
    // This is the last accepted view. It cannot establish which operations
    // finished before the connection failed or whether changes were written.
    const activeProjects = new Set(
      db?.tasks.filter((item) => taskFlags(status(item)).running).map((item) => item.pid),
    )
    const projects = db?.projects
      .filter((item) => activeProjects.has(item.id))
      .map((item) => projectLabel(item, hints))
    return <Reconnect text={recoveryText(t, draft)} projects={projects} reload={reload} />
  }
  if (!db)
    return (
      <div className="center">
        {error ? (
          <>
            {warning}
            <button onClick={() => refresh()}>重试</button>
          </>
        ) : (
          <>
            <Loader className="spin" />
            正在检查本地工具…
          </>
        )}
      </div>
    )
  const marks = (item: Task) =>
    live(item) ? (
      ['执行中', '测试中'].includes(label(item)) ? (
        <Loader className="spin" />
      ) : (
        <CircleAlert className="gold" />
      )
    ) : null
  const imageFile =
    f && /\.(?:png|jpe?g|webp|gif)$/i.test(f.path) && f.kind !== 'D' && f.kind !== '?'
  function reopenPanel(tab?: '改动') {
    panel(tab)
    // Edits made in an external editor while the panel was hidden should be
    // visible on the first click, without polling idle projects.
    if ((tab ?? activeTab) === '改动') refresh()
  }
  function showRevision(source: boolean) {
    setSourceView(source && comparable)
    chooseFile(undefined)
    panel('改动')
  }
  const canMerge = !!(t?.commit && t.branch && !integrated)
  const mergeWarning =
    d?.warning || (t?.proposal || filesChanged ? '工作目录有新改动，请先处理后再合并。' : '')
  const canChoose = !!(t && !t.branch && p?.base && !t.closed && !t.proposal)
  const openBranch = (el: HTMLElement, kind: 'convert' | 'merge') => {
    if (!p || running || busy) return
    setPop({ el, kind })
    void act({ action: 'refresh', id: p.id })
  }
  function askClose() {
    if (!t || busy) return
    hide()
    closing.current = closeVersion(t)
    setError('')
    show('close')
  }
  const canClose = !!t && !discussing && !t.closed && !held && !running
  const canCleanMerged = !!(
    integrated && canClose && t?.branch && !mergeWarning && !busy && !db.saveIssue
  )
  const canUndo = !!t?.undo && !running && !t.commit && !t.proposal && !t.closed && !d?.warning
  function askUndo(e: React.MouseEvent<HTMLButtonElement>, file?: string) {
    if (!t?.undo) return
    setUndoRequest({ task: t.id, id: t.undo.id, file })
    setPop({ el: e.currentTarget, kind: 'undo' })
  }
  const appendNotes: Append | undefined =
    t && !mergedView && !running && !t.closed && !t.proposal && !d?.warning && !db.saveIssue
      ? async (notes, unchanged) => {
          if (pending.current) return '请稍后再试'
          const captured = noteBook.capture(t.id, notes)
          if (!captured) return '批注已变化，请核对后重试'
          const next =
            draft + (draft && !draft.endsWith('\n') ? '\n' : '') + captured.instruction
          if (next.length > 40000) return '草稿过长，请先缩短内容'
          // A file can change in another editor after the last refresh.
          // Check the whole selection in one snapshot before moving any text.
          const origin = document.activeElement
          const before = editRevision.current
          const fresh = await act({ action: 'get' })
          const target = fresh?.current === t.id ? selectedTask(fresh) : undefined
          if (
            !fresh?.detail ||
            fresh.detail.warning ||
            fresh.saveIssue ||
            !target ||
            target.closed ||
            target.proposal ||
            merging(target) ||
            target.test?.state === '测试中' ||
            target.runs.some((item) => item.state === '执行中')
          )
            return '无法核对文件，请刷新后再试'
          const changes = fresh.detail.changes.length
            ? fresh.detail.changes
            : fresh.detail.committed
          if (!notes.every((note) => changes?.some((file) => matchesNote(note, file))))
            return '文件已变化，未加入草稿。请核对旧批注'
          if (
            pending.current ||
            currentId.current !== t.id ||
            fresh.current !== t.id ||
            editRevision.current !== before ||
            draft !== target.draft ||
            input.current?.value !== draft.replace(/\r\n?/g, '\n') ||
            !captured.current() ||
            !unchanged()
          )
            return '草稿或任务已变化，请核对后重试'
          if (!updateDraft(next)) return '草稿或任务已变化，请核对后重试'
          noteBook.discard(...notes)
          if (notes.length > 1) {
            setError('')
            if (document.activeElement === origin || document.activeElement === document.body)
              input.current?.focus({ preventScroll: true })
          }
          return ''
        }
      : undefined
  const review = f && (
    <Diff
      key={t?.id + ':' + mergedView + ':' + f.key}
      diff={f.diff}
      omitted={f.omitted}
      file={f.path}
      book={noteBook}
      task={t?.id}
      version={f.key}
      multiple={readyNotes.length >= 2}
      append={f.kind !== '?' ? appendNotes : undefined}
    />
  )
  const changes = (
    <>
      <div className="row filetitle">
        <FileCode2 />
        <FileLabel path={f?.path || ''} />
        {files.length === 1 &&
          !mergedView &&
          taskNotes.some((note) => note.file === f.path) && <FileNote />}
        {t && !mergedView && !t.closed && f && f.kind !== 'D' && (
          <OutputLink
            id={t.id}
            value={f.path}
            title={'打开或预览 ' + f.path}
            className="file-open"
          >
            <Eye />
          </OutputLink>
        )}
        <button
          title="复制路径"
          onClick={() =>
            navigator.clipboard.writeText(
              history ? f.path : t!.dir + (mac ? '/' : '\\') + f.path,
            )
          }
        >
          <Copy />
        </button>
        {t && !mergedView && !t.closed && f && f.kind !== 'D' && (
          <OutputLink
            id={t.id}
            value={f.path}
            intent="reveal"
            title="在文件夹中显示此文件"
            className="file-open"
          >
            <FolderOpen />
          </OutputLink>
        )}
        {canUndo && f && t?.undo?.files.includes(f.path) && (
          <button
            className="undo-file"
            title="撤回上次写入中对此文件的改动"
            onClick={(e) => askUndo(e, f.path)}
          >
            <Undo2 />
          </button>
        )}
        <button title="宽屏查看" onClick={() => show('diff')}>
          <Maximize2 />
        </button>
      </div>
      {imageFile && t && !mergedView && !t.closed ? (
        <div className="center quiet">
          <OutputLink id={t.id} value={f.path} className="page-link">
            <Eye /> 预览图片
          </OutputLink>
          {f.diff.includes('图片 ·') && <small>{f.diff}</small>}
        </div>
      ) : (
        modal !== 'diff' && review
      )}
    </>
  )
  const stats = files.some((x) => x.omitted) ? (
    <small>含大文件</small>
  ) : (
    <span className="stats">
      <span className="green">+{files.reduce((n, x) => n + x.plus, 0)}</span>{' '}
      <span className="red">−{files.reduce((n, x) => n + x.minus, 0)}</span>
    </span>
  )
  function controls() {
    if (!t || !d || !changesBelow) return null
    const expanded = sideOpen && activeTab === '改动'
    return (
      <div className="result work-summary">
        <div className="row delivery">
          <button
            className="grow change-count"
            aria-expanded={expanded}
            onClick={expanded ? closePanel : () => reopenPanel('改动')}
            title={expanded ? '收起改动' : '查看全部改动'}
          >
            {expanded ? (
              <>
                <PanelRightClose />
                收起改动
              </>
            ) : (
              <>
                <FileDiff />
                {files.length} 个文件 {stats}
              </>
            )}
          </button>
          {openPage}
          {!triage && openPackage}
          {bottomTest}
          {fixTests}
          {t.branch && !testButton && (
            <small title="未找到支持的测试命令，提交前只做 Git 空白检查">未识别项目测试</small>
          )}
          {t.branch && !needsTest && !running && (
            <button
              className="commit-work"
              disabled={busy || files.some((x) => x.kind === '?')}
              onClick={() => {
                commitVersion.current = d.version
                show('deliver')
              }}
            >
              <GitCommitHorizontal />
              {unmerged ? '仅提交工作树改动' : '提交到分支'}
            </button>
          )}
        </div>
      </div>
    )
  }
  const home = !t && !db.projects.length && !db.tasks.length
  const showResults = filter === '进行中' && !q && !activeCount && attentionCounts.total > 0
  // A draft, a pasted image and a change of recipient keep the same editor.
  // Results, notes and warnings take priority over the starting view.
  const starting = !!(
    t &&
    d &&
    (!discussing || t.untitled) &&
    !t.runs.length &&
    !t.board &&
    !t.closed &&
    !t.proposal &&
    !t.commit &&
    !t.integration &&
    !t.test &&
    !files.length &&
    !d.warning &&
    !d.customLog
  )
  const projectStart = starting && !discussing
  const showIntro = t && !t.runs.length && !starting &&
    (t.board || t.sample || !(t.commit || t.test || t.integration || t.proposal))
  const directory = t && p && !discussing && (
    <button
      disabled={t.closed}
      onClick={() => action('reveal')}
      aria-label="打开工作目录"
      title={'打开工作目录 · ' + t.dir}
    >
      <FolderOpen />
      {!projectStart && (
        <span className="ellipsis" title={p.path}>
          {projectName}
        </span>
      )}
    </button>
  )
  const editor = (
    <textarea
      key={t?.id || 'welcome'}
      autoFocus={!modal}
      aria-label="消息草稿"
      readOnly={
        changesTask(busyAction) || draftSwitch(busyAction) || (busyAction === 'send' && !!held)
      }
      ref={input}
      value={draft}
      maxLength={40000}
      placeholder={
        !t
          ? '说说你的想法，也可以粘贴截图…'
          : running
            ? '先写下一条，完成后可发送…'
            : t.proposal
              ? '写入或放弃建议后可发送…'
              : quote
                ? discussing
                  ? '想就这段话问什么？'
                  : '想让当前模型核对或处理什么？'
                : direct?.kind === 'pair'
                  ? '写下要改什么，以及复核时要注意什么…'
                  : direct?.kind === 'review'
                    ? dual
                      ? '可填写审查重点，留空则按默认要求审查'
                      : reviewPrompt
                    : direct?.kind === 'follow'
                      ? '围绕选中的回答继续提问…'
                      : direct?.kind === 'synthesis'
                        ? '希望怎样比较上轮回答？'
                        : direct?.kind === 'partner'
                          ? '写下问题，只问本轮选中的型号…'
                          : direct
                            ? '写下问题，每家独立回答…'
                            : discussing
                              ? '说说你的想法，也可以粘贴截图…'
                              : t.runs.length
                                ? '继续提问，或说说要改什么…'
                                : '输入需求，粘贴图片，或直接点名模型…'
      }
      onChange={(e) => updateDraft(e.target.value)}
      onKeyDown={(e) => {
        if (e.currentTarget.readOnly && e.key === 'Enter') {
          e.preventDefault()
          e.stopPropagation()
          return
        }
        if (
          e.key === 'Enter' &&
          !e.shiftKey &&
          !e.altKey &&
          !e.nativeEvent.isComposing &&
          e.keyCode !== 229
        ) {
          e.stopPropagation()
          e.preventDefault()
          if (!e.repeat) void sendMessage()
        }
      }}
    />
  )
  const dropzone = pictures.dragging && <div className="dropzone">松开添加图片</div>
  const sendButton = (
    <button
      className={'send' + (running ? ' stopping' : dual ? ' dual-send' : '')}
      title={
        running
          ? stopLabel
          : reviewFocus.needsCheck
            ? '请先核对已更改的项目重点'
            : dual
              ? options?.dualIssue ||
                '两家分别收到相同材料和附图，独立只读审查，不互传意见，各自使用额度'
              : quote && !draft.trim()
                ? '请写下你的要求再发送引用'
                : '发送'
      }
      aria-label={running ? stopLabel : dual ? '发给 2 家' : '发送'}
      disabled={
        busy ||
        (!running &&
          (!!db.saveIssue ||
            pictures.uploading ||
            !!t?.proposal ||
            signedOut ||
            needsModel ||
            missingRecipient ||
            reviewFocus.needsCheck ||
            toolMissing ||
            !hasMessage))
      }
      onClick={() => (running ? action('stop') : sendMessage())}
    >
      {running ? (
        <>
          <Square fill="currentColor" />
          <span className="sr-text">{stopLabel}</span>
        </>
      ) : dual ? (
        '发给 2 家'
      ) : (
        <ArrowUp />
      )}
    </button>
  )
  const modelChoice = choice && (
    <button
      ref={modelButton}
      disabled={running || (!t && (busy || pictures.uploading || !!db.saveIssue))}
      className="model"
      title="切换模型"
      onClick={
        t
          ? picker('model')
          : async () => {
              const id = await beginDiscussion()
              if (id) setFirstPicker(id)
            }
      }
    >
      <Logo p={choice.provider} />
      <span className="ellipsis" title={names[choice.provider] + ' · ' + choice.model}>
        {choice.model === '默认模型' ? (
          <>
            {names[choice.provider]} 默认<span className="model-suffix">模型</span>
          </>
        ) : (
          displayModel({ label: choice.model, id: choice.modelId || '' })
        )}
      </span>

      <ChevronDown />
    </button>
  )
  const readOnly = (
    <span className="permission row">
      <Shield aria-hidden="true" />
      {!t || discussing || t.branch ? '只读' : '只读目录'}
    </span>
  )
  const collaboration = (
    <button
      className="agency"
      aria-pressed={!oneModel}
      aria-label={oneModel ? '仅当前模型' : '自动协作'}
      disabled={
        running || !!quote || !!held || (!t && (busy || pictures.uploading || !!db.saveIssue))
      }
      title={
        held
          ? '取回的提问只发给当前模型'
          : quote
            ? '引用仅发送给当前模型'
            : t?.single
              ? '仅使用当前模型，点击恢复自动协作'
              : !t || discussing
                ? '参与模型可收到本轮消息、图片与讨论资料。点击仅使用当前模型'
                : '参与模型可收到本轮消息、图片与任务资料。修改时还可读写项目、运行测试。点击仅使用当前模型'
      }
      onClick={async () => {
        const id = t?.id || (await beginDiscussion())
        if (id) await act({ action: 'single', id, value: t?.single ? 'no' : 'yes' })
      }}
    >
      {oneModel ? <UserRound /> : <UsersRound />}
      <span className={held ? undefined : 'agency-long'}>
        {oneModel ? '仅当前模型' : '自动协作'}
      </span>
      {!held && (
        <span className="agency-short" aria-hidden="true">
          {oneModel ? '单模型' : '协作'}
        </span>
      )}
    </button>
  )
  const clearSearch = () => {
    setQ('')
    setCursor(undefined)
    search.current?.focus()
  }
  const openProject = (
    <button className="open-project" title="打开项目" aria-label="打开项目" onClick={add}>
      <FolderPlus aria-hidden="true" />
      <span>打开项目</span>
    </button>
  )
  const brand = (
    <>
      <Mark />
      <b className="grow brand">
        小黑板 <small>Blackboard</small>
      </b>
    </>
  )
  const followUp = t &&
    d &&
    p &&
    !running &&
    !quote &&
    !direct &&
    !t.closed &&
    !t.proposal &&
    !d.warning &&
    !lastError(t) && (
      <FollowUp
        task={t}
        canDevelop={!!(p.git && p.base)}
        draft={draft}
        busy={busy || !!db.saveIssue || pictures.uploading}
        comparison={d.comparison}
        synthesizer={options?.synthesizer}
        synthesize={(p) => setRecipients('synthesis', [p])}
        fill={(text) => {
          updateDraft(text)
          input.current?.focus({ preventScroll: true })
        }}
      />
    )
  const starters = t &&
    p &&
    !draft &&
    !t.attachments?.length &&
    !references(t).length &&
    !t.closed &&
    !direct && (
      <Starters
        discussion={discussing || !p.git || !p.base}
        compare={
          options?.compare
            ? {
                label: compareLabel(options.compare.length),
                run: compare,
              }
            : undefined
        }
        fill={(text) => {
          updateDraft(text)
          input.current?.focus()
        }}
      />
    )
  return (
    <div className={'app ' + (mac ? 'mac' : '')}>
      {t && !modal && !pop && !busy && (
        <TaskSwitcher
          key={t.id}
          items={recentRows}
          choose={(id) => {
            if (
              pending.current ||
              id === t.id ||
              !visibleTasks.some((x) => x.id === id && projects.has(x.pid))
            )
              return
            setFilter('全部')
            void choose(id)
          }}
        />
      )}
      {left && !home && (
        <aside>
          <header className="row">
            {brand}
            {t && firstProject && openProject}
            <button title="收起任务栏" onClick={() => setLeft(false)}>
              <PanelLeft />
            </button>
          </header>
          <div className="sidebar-actions">
            <button className="talk" title="新建讨论" onClick={() => newChat(true)}>
              <MessagesSquare aria-hidden="true" />
              新建讨论
            </button>
            {firstProject ? (
              <button
                className="new-task"
                title="新建任务"
                aria-haspopup="dialog"
                aria-keyshortcuts={mac ? 'Meta+Shift+N' : 'Control+Shift+N'}
                onClick={() => create()}
              >
                <GitBranchPlus aria-hidden="true" />
                新建任务
              </button>
            ) : (
              openProject
            )}
          </div>
          <div className="find row">
            <label className="row grow">
              <Search />
              <input
                ref={search}
                value={q}
                placeholder="搜索项目、任务…"
                aria-label="搜索项目、任务或分支"
                aria-keyshortcuts={mac ? 'Meta+K' : 'Control+K'}
                title="搜索项目、任务或分支 · Ctrl+Tab 回到上一任务"
                aria-controls="task-list"
                aria-activedescendant={highlighted && 'task-' + highlighted}
                onFocus={() => {
                  setSearching(true)
                  setCursor(undefined)
                }}
                onBlur={() => setSearching(false)}
                onChange={(e) => {
                  setQ(e.target.value)
                  setCursor(undefined)
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return
                  if (e.ctrlKey || e.metaKey) {
                    if (e.key === 'Enter') {
                      e.stopPropagation()
                      e.preventDefault()
                    }
                    return
                  }
                  if (e.key === 'Escape') {
                    setQ('')
                    setCursor(undefined)
                    search.current?.blur()
                    input.current?.focus()
                  } else if (e.key === 'Enter') {
                    if (!e.repeat && highlighted) {
                      const project = restoreRows.find((p) => p.id === highlighted)
                      if (project) void restoreProject(project)
                      else void choose(highlighted)
                    }
                  } else if (results.length && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
                    const down = e.key === 'ArrowDown'
                    const index =
                      selectedRow < 0
                        ? down
                          ? 0
                          : results.length - 1
                        : (selectedRow + (down ? 1 : -1) + results.length) % results.length
                    setCursor(results[index].id)
                  } else return
                  e.preventDefault()
                }}
              />
              {reselect && results.length > 0 ? (
                <kbd
                  className="reselect"
                  role="status"
                  title="原任务已离开列表，请用方向键重新选择"
                >
                  ↑↓ 重选
                </kbd>
              ) : (
                !q && !searching && <kbd>{mac ? '⌘' : 'Ctrl'} K</kbd>
              )}
            </label>
            {q && (
              <button
                type="button"
                className="clear-find"
                title="清除搜索"
                aria-label="清除搜索"
                onMouseDown={(e) => e.preventDefault()}
                onClick={clearSearch}
              >
                <X />
              </button>
            )}
          </div>
          {(taskRows.length > 1 || filter !== '全部') && (
            <div className="filters">
              <div className="seg row" role="group" aria-label="筛选任务">
                {[
                  { name: '全部', count: undefined, title: '显示未归档任务' },
                  {
                    name: '待查看',
                    count: attentionCounts.total,
                    title: attentionCounts.exact + ' · F8 下一条',
                    detail: attentionCounts.exact,
                  },
                  { name: '进行中', count: activeCount, title: '正在执行、测试或合并' },
                ].map(({ name, count, title, detail }) => (
                  <button
                    key={name}
                    title={count === undefined ? title : title + ' · ' + count + ' 个任务'}
                    aria-label={
                      count === undefined
                        ? name
                        : name + ' ' + count + (detail ? '，' + detail : '')
                    }
                    aria-pressed={filter === name}
                    className={filter === name ? 'active' : ''}
                    onClick={() => setFilter(name)}
                  >
                    {name}
                    {count !== undefined && count > 0 && (
                      <span className="filter-count">{count > 99 ? '99+' : count}</span>
                    )}
                  </button>
                ))}
              </div>
            </div>
          )}
          {filter === '待查看' && !q && (
            <AttentionBar
              plan={nav}
              counts={attentionCounts}
              blocked={steppingBlocked}
              advance={advance}
              reset={() => setFilter('全部')}
            />
          )}
          <div className="tree grow" id="task-list">
            {q && !results.length && (filter === '全部' || shown.length > 0) && (
              <button className="empty-list" onClick={clearSearch}>
                无匹配任务 · 清除搜索
              </button>
            )}
            {!shown.length && filter !== '全部' && (filter !== '待查看' || q) && (
              <button
                className="empty-list"
                onClick={() => setFilter(showResults ? '待查看' : '全部')}
              >
                暂无{filter}任务 ·{' '}
                <span className="blue">
                  {showResults ? '待查看 ' + attentionCounts.total : '查看全部'}
                </span>
              </button>
            )}
            {lastTasks && lastTasks.length > 0 && (
              <section className="recent-tasks" aria-label="最近任务">
                <div className="row recent-title">
                  <small className="grow">最近任务</small>
                  <kbd>Ctrl Tab</kbd>
                </div>
                {lastTasks.map((item) => (
                  <button
                    id={'task-' + item.id}
                    key={item.id}
                    aria-current={item.id === t?.id ? 'true' : undefined}
                    aria-busy={opening === item.id || undefined}
                    title={item.title + ' · ' + item.project}
                    className={
                      'task' +
                      (item.id === t?.id ? ' active' : '') +
                      (item.id === highlighted ? ' highlight' : '')
                    }
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => chooseRow(item.id)}
                  >
                    <span className="row">
                      <span className="grow ellipsis">{item.title}</span>
                      {item.unread && <span className="unread-dot" aria-label="有新结果" />}
                    </span>
                    <small className="row">
                      <span className="grow ellipsis">{item.project}</span>
                      {item.text && <span className={item.tone}>{item.text}</span>}
                    </small>
                  </button>
                ))}
              </section>
            )}
            {!lastTasks &&
              !q &&
              filter === '全部' &&
              !!hiddenProjects.length &&
              !groups.some(
                ({ project, items }) =>
                  !project.hiddenFromSidebar && (!project.discussion || items.length),
              ) && (
                <button className="empty-list" onClick={() => search.current?.focus()}>
                  查看已隐藏项目
                </button>
              )}
            {!lastTasks && (
              <ProjectTasks
                list={list}
                opening={opening}
                highlighted={highlighted}
                expanded={pop?.row?.id}
                commands={commands}
              />
            )}
            <HiddenProjects
              projects={restoreRows}
              hints={hints}
              highlighted={highlighted}
              restore={restoreProject}
            />
          </div>
          {visibility.previous && (
            <HiddenNotice
              key={visibility.previous.hiddenFromSidebar}
              project={visibility.previous}
              parent={hints.get(visibility.previous.id)}
              busy={busy}
              change={visibility.change}
              until={visibility.until}
              dismiss={visibility.dismiss}
            />
          )}
          {!!archived && (
            <button
              aria-pressed={filter === '已归档'}
              className={'archive-toggle row ' + (filter === '已归档' ? 'active' : '')}
              onClick={() => setFilter(filter === '已归档' ? '全部' : '已归档')}
            >
              <Archive />
              已归档 <span>{archived}</span>
            </button>
          )}
        </aside>
      )}
      <main className={starting ? 'starting' : undefined}>
        {home ? (
          <header className="home-head row">
            <button
              className="start-choice"
              aria-label="展开任务栏"
              title="展开任务栏 · Ctrl+N"
              disabled={busy || pictures.uploading || !!db.saveIssue}
              onClick={() => newChat(true)}
            >
              <PanelLeft />
            </button>
            {brand}
          </header>
        ) : (
          <header className="row">
            {!left && (
              <button title="展开任务栏" onClick={() => setLeft(true)}>
                <PanelLeft />
              </button>
            )}
            <div className="tab row grow" title={t?.title}>
              {directory && !projectStart && (
                <div className="row project-path">
                  {directory}
                  <ChevronRight aria-hidden="true" />
                </div>
              )}
              <div className="row tab-title">
                {t ? <TaskLogo task={t} /> : <Layers />}
                <span className="ellipsis">{t?.title || '开始'}</span>
              </div>
              {t?.branch && !discussing && (
                <span className="row branch-name" title={t.branch}>
                  <GitBranch />
                  <span className="ellipsis">{t.branch}</span>
                </span>
              )}
            </div>
            {t && paused && (
              <button
                aria-label={t.unread ? '有新结果 · 回到底部' : '回到底部'}
                className={'jump-latest' + (t.unread ? ' new-result' : '')}
                title={t.unread ? '有新结果 · 回到底部' : '回到底部'}
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => {
                  latest()
                  if (!event.detail) input.current?.focus({ preventScroll: true })
                }}
              >
                <ArrowDown />
                <span>{t.unread ? '有新结果' : '回到底部'}</span>
              </button>
            )}
            {(!left || (t && !discussing)) && (
              <button
                className="new-chat"
                title={t && !discussing ? '在当前项目新建对话' : '新建讨论'}
                aria-label={t && !discussing ? '在当前项目新建对话' : '新建讨论'}
                aria-keyshortcuts={mac ? 'Meta+N' : 'Control+N'}
                onClick={() => newChat()}
              >
                <Plus aria-hidden="true" />
                <span>{t && !discussing ? '项目对话' : '新建讨论'}</span>
              </button>
            )}
            {discussing && !left && openProject}
            {t && (
              <>
                {t.archived && (
                  <button
                    title="归档任务仍保留工作目录，点此恢复"
                    onClick={async () => {
                      if (await action('archive', 'no', taskListVersion(t))) setFilter('全部')
                    }}
                  >
                    <ArchiveRestore />
                    恢复任务
                  </button>
                )}
                {!triage &&
                  live(t) &&
                  !running &&
                  !(testButton && (label(t) === '测试失败' || testIssue)) && (
                    <small className="row">
                      {marks(t)}
                      {label(t)}
                    </small>
                  )}
                {!discussing && canChoose && (
                  <button
                    className="branch-link"
                    title="选择工作分支"
                    disabled={running || busy}
                    onClick={(e) =>
                      pop?.kind === 'convert' ? hide() : openBranch(e.currentTarget, 'convert')
                    }
                  >
                    <GitBranch />
                    <span className="ellipsis">选择工作分支</span>
                    <ChevronDown />
                  </button>
                )}
                {projectStart && directory}
                <button title="任务详情" onClick={picker('more')}>
                  <MoreHorizontal />
                </button>
              </>
            )}
            {!sideOpen && t && (
              <button
                title={discussing ? '黑板与进展' : '改动与黑板'}
                onClick={() => reopenPanel()}
              >
                <PanelRight />
              </button>
            )}
          </header>
        )}
        {db?.saveIssue && (
          <SaveNotice
            reason={db.saveIssue}
            busy={busy}
            act={act}
            restored={() =>
              requestAnimationFrame(() => input.current?.focus({ preventScroll: true }))
            }
          />
        )}
        {copies.length > 0 && (
          <RecoveredText text={copies.join('\n\n— — —\n\n')} dismiss={() => setCopies([])} />
        )}
        {!modal && warning}
        {!t || !p || !d ? (
          <Welcome
            busy={busy || pictures.uploading || !!db.saveIssue}
            add={add}
            sample={() => action('sample')}
          >
            {db.firstChoice ? (
              <>
                <div className="box" {...pictures.handlers}>
                  {dropzone}
                  {editor}
                  <div className="row tools">
                    {pictures.button}
                    {toolMissing ? (
                      <button className="model" onClick={() => show('prefs')} disabled={busy}>
                        <Settings2 /> 设置模型
                      </button>
                    ) : (
                      modelChoice
                    )}
                    <div className="foot row">
                      {readOnly}
                      {collaboration}
                    </div>
                    <span className="grow" />
                    {sendButton}
                  </div>
                </div>
                {(toolMissing || signedOut || needsModel) && (
                  <div className="row login-note">
                    <span>
                      {toolMissing
                        ? '未检测到可用的模型工具'
                        : signedOut
                          ? names[db.firstChoice.provider] + ' 未登录'
                          : '还未选择 Gemini 型号'}
                    </span>
                    {!toolMissing && (
                      <button
                        onClick={() => {
                          setSettingsTool(db.firstChoice?.provider)
                          show('prefs')
                        }}
                      >
                        {signedOut ? '登录说明' : '查看设置'}
                      </button>
                    )}
                  </div>
                )}
              </>
            ) : (
              <button onClick={() => newChat(true)}>新建讨论</button>
            )}
          </Welcome>
        ) : (
          <>
            {triage && <TriageBar info={triage} onAction={handleTriage} />}
            <ThreadFind key={t.id} ref={findThread} stream={stream} />
            <div className="stream grow" ref={stream}>
              <div className="reading">
                {d.warning && !triage && <p className="gold">{d.warning}</p>}
                {d.customLog && !db.saveIssue && !executing && !d.warning && (
                  <p className="gold">
                    记录文件和对话内容有差异。已保留原文件，下次发送前请核对资料预览。
                  </p>
                )}
                {projectStart && (
                  <ProjectGreeting
                    name={projectName || p.name}
                    path={p.path}
                    base={short(t.base || p.base)}
                    isolated={!!t.branch}
                  />
                )}
                {starting && discussing && (
                  <div className="greeting">
                    <Mark />
                    <h1>想聊点什么？</h1>
                  </div>
                )}
                {showIntro && (
                  <div className="intro">
                    {t.sample ? (
                      <small className="row intro-heading">
                        <FileCode2 /> 本地示例 · 尚未调用模型
                      </small>
                    ) : t.board ? (
                      <small className="row intro-heading">
                        <BookOpen /> 任务说明
                      </small>
                    ) : null}
                    <p>
                      {t.board ||
                        (discussing
                          ? '粘贴截图、写下想法，或点名让几个模型一起讨论。这里不会附带项目文件。'
                          : t.branch || p.base
                            ? '提问、评审或直接说要改什么。可以粘贴截图，也可以点名让多个模型一起做。'
                            : '使用 + 引用文件，或粘贴图片提问。当前目录没有可用的 Git 分支。')}
                    </p>
                    {starters}
                  </div>
                )}
                {quoteReady && (discussing || !quote) && !pop && !modal && (
                  <QuoteSelection
                    key={t.id}
                    choose={chooseQuote}
                    discussion={discussing}
                    replace={!!quote}
                  />
                )}
                <Quoting.Provider
                  value={quoteReady ? (quote ? 'held' : chooseQuote) : undefined}
                >
                  <Turns
                    task={t}
                    compactRun={triage?.compactRun}
                    summary={d.comparison && followUp}
                    snapshot={snapshot}
                    show={show}
                    pin={running || t.closed ? undefined : pin}
                    answers={
                      !running &&
                      !t.closed &&
                      !t.proposal &&
                      !d.warning &&
                      t.access !== 'write' &&
                      !held &&
                      !quote &&
                      (!direct || direct.kind === 'follow' || direct.kind === 'compare')
                        ? d.answers
                        : undefined
                    }
                    busy={busy || !!db.saveIssue}
                    choose={(source) =>
                      direct?.source?.id === source.id
                        ? action('direct', '')
                        : setRecipients(
                            'follow',
                            [direct?.kind === 'follow' ? direct.providers[0] : source.provider],
                            source,
                          )
                    }
                    recall={
                      recoverable &&
                      !sameQuestion(t, draft, recoverable) && (
                        <button
                          className="recall-question"
                          disabled={busy || pictures.uploading || !!db.saveIssue}
                          title="把原提问、图片和引用放回输入框。保留现有文件，使用当前任务资料，不自动发送"
                          onClick={() => void switchDraft()}
                        >
                          <Undo2 />
                          取回提问
                        </button>
                      )
                    }
                    receipt={
                      t.commit ? (
                        <div className="row receipt">
                          <button
                            onClick={() => showRevision(true)}
                            title={'本地提交 · ' + t.commit}
                          >
                            <CircleCheck className="green" />
                            本地提交 · {t.commit.slice(0, 8)}
                          </button>
                          <button
                            className="summary-link"
                            disabled={!canSummarize}
                            aria-expanded={pop?.kind === 'delivery'}
                            aria-haspopup="dialog"
                            title="预览交付摘要"
                            onClick={picker('delivery')}
                          >
                            <Copy />
                            摘要
                          </button>
                          {!pageInFooter && openPage}
                          {!pageInFooter && !triage && openPackage}
                          {testButton}
                        </div>
                      ) : null
                    }
                  />
                </Quoting.Provider>
                {!running &&
                  !quote &&
                  (!pairReview || pairReview === 'current') &&
                  direct?.kind !== 'partner' &&
                  r?.dispatch?.direct?.kind !== 'partner' &&
                  (r?.dispatch?.planner || r?.dispatch?.direct) &&
                  lastError(t) && (
                    <Resume
                      key={r.dispatch.id}
                      confirm={(command) => {
                        confirmRequest.current = command
                        if (document.activeElement instanceof HTMLButtonElement)
                          focusOrigin.current = document.activeElement
                        show('retryReview')
                      }}
                      task={t}
                      db={db}
                      draft={draft}
                      act={act}
                      busy={busy || !!db.saveIssue}
                    />
                  )}
                {t.proposal && (
                  <div className="result">
                    <div className="row delivery">
                      <button
                        className="grow"
                        onClick={() => {
                          setEditIndex(0)
                          show('apply')
                        }}
                      >
                        <FileDiff />
                        {proposed.length} 个文件 · 查看差异
                        <ChevronRight />
                      </button>
                      <button onClick={() => action('discard')}>放弃</button>
                      <button
                        className="primary"
                        disabled={busy}
                        onClick={() => action('apply', '', d.proposalKey)}
                      >
                        全部写入
                      </button>
                    </div>
                  </div>
                )}
                <MergeStatus
                  task={t}
                  inspect={comparable ? () => showRevision(false) : undefined}
                  cleanup={canCleanMerged ? askClose : undefined}
                  retry={
                    canMerge && !running && !mergeWarning
                      ? (e) => openBranch(e.currentTarget, 'merge')
                      : undefined
                  }
                />
                {!d.comparison && followUp}
                {!projectStart &&
                  !executing &&
                  (!lastError(t) || !!t.test) &&
                  !t.commit &&
                  !files.length &&
                  (bottomTest || fixTests) && (
                    <div className="row actions">
                      {bottomTest}
                      {fixTests}
                    </div>
                  )}
              </div>
            </div>
            <div className="compose">
              {controls()}
              {((pageInFooter && (openPage || (!triage && openPackage))) ||
                (projectStart && bottomTest)) && (
                <div className="row project-links">
                  {pageInFooter && openPage}
                  {pageInFooter && !triage && openPackage}
                  {projectStart && bottomTest}
                </div>
              )}
              {toolMissing ? (
                <div className="row login-note">
                  <span className="grow">
                    {db.tools[t.provider].path
                      ? names[t.provider] + ' CLI 检测失败'
                      : '未找到 ' + names[t.provider] + ' CLI'}
                  </span>
                  <button onClick={picker('model')}>换模型</button>
                  <button onClick={() => show('prefs')}>配置方法</button>
                </div>
              ) : needsModel && !signedOut ? (
                <div className="row login-note">
                  <span className="grow">
                    {changedAccount
                      ? reselectModel
                      : t.modelId
                        ? '所选 Gemini 型号暂不可用'
                        : '还未选择 Gemini 型号'}
                  </span>
                  <button onClick={picker('model')}>选择型号</button>
                </div>
              ) : (
                signedOut && (
                  <div className="row login-note">
                    <span className="grow">{names[recipient!]} 未登录</span>
                    {recipient === t.provider && t.provider !== 'google' && (
                      <button onClick={picker('accounts')}>选择账号</button>
                    )}
                    <button onClick={() => show('prefs')}>登录说明</button>
                    <button
                      title="刷新登录状态"
                      disabled={db.refreshing}
                      onClick={() => act({ action: 'syncAccounts', value: 'force' })}
                    >
                      <RefreshCw className={db.refreshing ? 'spin' : ''} />
                    </button>
                  </div>
                )
              )}
              {held && (
                <div className="held-draft row">
                  <SquarePen aria-hidden="true" />
                  <b>已暂存</b>
                  <span className="ellipsis grow" title={held.draft}>
                    {held.draft || held.quote?.text}
                  </span>
                  {!!held.attachments?.length && <span>{held.attachments.length} 张图片</span>}
                  {!!references(held).length && (
                    <span title={references(held).join('\n')}>
                      {references(held).length} 个文件
                    </span>
                  )}
                  <button
                    title="发送后会自动恢复暂存的草稿，也可现在返回"
                    disabled={busy || running || !!db.saveIssue || pictures.uploading}
                    onClick={() => void switchDraft()}
                  >
                    <Undo2 />
                    返回草稿
                  </button>
                </div>
              )}
              <div className="box" {...pictures.handlers}>
                {direct?.kind === 'follow' && direct.source && options ? (
                  <FollowBar
                    target={direct}
                    choices={options.followers}
                    issue={followIssue}
                    busy={busy}
                    choose={(provider) => setRecipients('follow', [provider])}
                    assign={
                      selectedPair ? () => setRecipients('pair', selectedPair) : undefined
                    }
                    cancel={() => action('direct', '')}
                  />
                ) : direct?.kind === 'pair' && options ? (
                  <PairBar
                    ask={
                      direct.source && !sourceIssue
                        ? () => setRecipients('follow', [direct.providers[0]])
                        : undefined
                    }
                    target={direct}
                    pairs={options.pairs}
                    issue={pairIssue}
                    busy={busy}
                    choose={(providers) => setRecipients('pair', providers)}
                    cancel={() => action('direct', '')}
                  />
                ) : direct?.kind === 'partner' ? (
                  <PartnerBar
                    target={direct}
                    models={partnerInfo?.partner?.models || []}
                    issue={partnerIssue}
                    confirm={!!db.confirmPartner}
                    busy={busy}
                    choose={(model) =>
                      act({
                        action: 'direct',
                        value: 'partner',
                        id: t.id,
                        model,
                        directKey: directKey(direct),
                      })
                    }
                    refresh={() => act({ action: 'syncAccounts', value: 'force' })}
                    refreshing={!!db.refreshing}
                    cancel={() => action('direct', '')}
                  />
                ) : dual && direct && options ? (
                  <DualReviewBar
                    task={t}
                    target={direct}
                    db={db}
                    pairs={options.combinations}
                    issue={options.dualIssue}
                    busy={busy}
                    choose={(providers) => setRecipients('review', providers)}
                    cancel={() => action('direct', '')}
                  />
                ) : (
                  direct &&
                  options?.recipients && (
                    <RecipientBar
                      key={t.id + directKey(direct)}
                      target={direct}
                      alternatives={
                        direct.kind === 'synthesis' ? options.synthesizers : options.reviewers
                      }
                      comparison={d.comparison}
                      attribution={options.attribution}
                      authorSelected={options.authorSelected}
                      stale={options.staleSource}
                      state={options.recipients}
                      busy={busy}
                      choose={(providers) => setRecipients(direct.kind, providers)}
                      cancel={() => action('direct', '')}
                    />
                  )
                )}
                {quote && (
                  <Opinion
                    key={quote.revision}
                    quote={quote}
                    status={d.quoteStatus}
                    remove={() =>
                      void action('quote', '', quote.discussion ? quote.revision : quote.id)
                    }
                  />
                )}
                {dropzone}
                {(!!t.attachments?.length || pictures.uploading) && (
                  <div className="attachments">
                    {t.attachments?.map((img, i) => (
                      <div key={img.src}>
                        <PreviewImage {...img} name={'图片 ' + (i + 1)} />
                        <button title="移除图片" onClick={() => action('detach', img.src)}>
                          <X />
                        </button>
                      </div>
                    ))}
                    {pictures.uploading && <Loader className="spin" />}
                  </div>
                )}
                {!!references(t).length && (
                  <div className="references">
                    {references(t).map((file) => (
                      <button
                        key={file}
                        className="chip"
                        onClick={() => action('removeRef', file)}
                        title={'移除 ' + file}
                      >
                        <FileCode2 />
                        <span className="ellipsis">{file}</span>
                        <X />
                      </button>
                    ))}
                  </div>
                )}
                {editor}
                <div className="row tools">
                  {pictures.button}
                  {!direct && modelChoice}
                  <div className="foot row">
                    {dual && options ? (
                      <DualReviewSource
                        detail={d}
                        unknown={options.unknown}
                        attribution={options.attribution}
                      />
                    ) : direct ? (
                      <>
                        <span>{pairWrite ? '执行可写 · 复核只读' : '本轮只读'}</span>
                        {direct.source && !sourceIssue && d.selectedExcerpt && (
                          <span className="ellipsis">原问题或回答有省略</span>
                        )}
                        {direct.kind === 'review' && (
                          <span className="ellipsis" title={d.diffNote}>
                            {direct.revision !== options?.revision
                              ? '改动已变化，请重新选择审阅'
                              : d.reviewBasis?.count === 0
                                ? '未附原始要求 · ' + d.diffSummary
                                : d.reviewBasis?.clipped
                                  ? '要求有省略 · ' + d.diffSummary
                                  : d.diffSummary}
                          </span>
                        )}
                      </>
                    ) : (
                      <>
                        {p.git && p.base ? (
                          <label className="permission row">
                            <Shield aria-hidden="true" />
                            <select
                              aria-label="本轮权限"
                              className={'access-select' + (allowed ? ' allowed' : '')}
                              disabled={running || busy || lockedRead(t)}
                              title={
                                lockedRead(t)
                                  ? '取回的提问保留只读权限'
                                  : suspendedWrite
                                    ? '消息要求只读。去掉该限制后将恢复本轮可写。要保持只读，请选择锁定只读。'
                                    : restricted
                                      ? '消息明确要求只读，不能选择本轮可写。'
                                      : '自动判断，模糊请求只读。可锁定只读，或仅本轮允许在独立工作树中修改。'
                              }
                              value={access || 'auto'}
                              onChange={(e) => action('access', e.target.value)}
                            >
                              <option value="auto">
                                {automatic ? '自动·可写' : '自动·只读'}
                              </option>
                              <option value="read">锁定只读</option>
                              <option value="write" disabled={restricted}>
                                {suspendedWrite ? '按要求只读' : '本轮可写'}
                              </option>
                            </select>
                            <ChevronDown aria-hidden="true" />
                          </label>
                        ) : (
                          readOnly
                        )}
                        {collaboration}
                      </>
                    )}
                  </div>
                  <ReviewButton
                    className={'context-size' + (reviewFocus.needsCheck ? ' focus-changed' : '')}
                    hint={
                      reviewFocus.selected && !reviewFocus.needsCheck && pop?.kind !== 'context'
                        ? reviewFocus.hint
                        : undefined
                    }
                    title={reviewFocus.selected && reviewFocus.hint ? undefined : '查看下轮上下文'}
                    aria-label={reviewFocus.needsCheck ? '重点已变，核对上下文' : '上下文'}
                    aria-haspopup="dialog"
                    aria-expanded={pop?.kind === 'context'}
                    onClick={picker('context')}
                  >
                    <Layers />
                    <span>{reviewFocus.needsCheck ? '重点已变 · 核对' : '上下文'}</span>
                  </ReviewButton>
                  <span className="send-note grow" role="status">
                    {unsent === t.id &&
                      (busyAction === 'direct'
                        ? '未发送，正在确认接收者…'
                        : db.reviewKey
                          ? '未发送'
                          : '未发送，核对后再按 Enter')}
                  </span>
                  {db.reviewKey &&
                    options &&
                    !running &&
                    !direct &&
                    !quote &&
                    (options.reviewers.includes(t.provider) ? (
                      <ReviewButton
                        className="send-review"
                        aria-label="发送审查"
                        disabled={busy || !!db.saveIssue || pictures.uploading}
                        hint={[
                          `仅发给 ${names[t.provider]} · ${t.model}`,
                          `只读审查${d.changes.length ? '当前改动' : '本地提交'}（${d.diffCount} 个文件），不附历史回复。`,
                          (draft.trim() ? '草稿将作为审查重点。' : '可在输入框填写审查重点。') +
                            (t.attachments?.length ? '会附带图片。' : ''),
                          options.attribution + ' · ' + d.diffSummary,
                          reviewFocus.hint &&
                            (reviewFocus.omitted
                              ? '审查时不附项目重点'
                              : '审查时附带' + reviewFocus.hint),
                        ]
                          .filter(Boolean)
                          .join('\n')}
                        onClick={() => void sendMessage(true)}
                      >
                        <Logo p={t.provider} />
                        发送审查
                      </ReviewButton>
                    ) : options.reviewCandidates.length ? (
                      <ReviewButton
                        className="send-review pick-reviewer"
                        disabled={busy}
                        hint={options.attribution + '。选择型号后可只读审查，选中不会发送。'}
                        onClick={picker('reviewer')}
                      >
                        <ScanEye aria-hidden="true" />
                        {options.reviewCandidates.includes(t.provider)
                          ? '选择审查型号'
                          : '换人审查'}
                      </ReviewButton>
                    ) : (
                      <ReviewButton
                        className="review-wait"
                        disabled={busy}
                        aria-haspopup="dialog"
                        hint={
                          options.attribution +
                          '，暂无其他可用模型。打开设置，配置另一家模型后即可审查。'
                        }
                        onClick={() => show('prefs')}
                      >
                        <Settings2 aria-hidden="true" />
                        配置审查
                      </ReviewButton>
                    ))}
                  {sendButton}
                </div>
              </div>
              {starting && <div className="quick-prompts">{starters}</div>}
            </div>
          </>
        )}
      </main>
      {sideOpen && t && d && (
        <section className="side">
          <header className="row">
            {tabs.map((n, i) =>
              discussing && !i ? null : (
                <button
                  key={n}
                  className={n === activeTab ? 'active' : ''}
                  aria-pressed={n === activeTab}
                  onClick={() => panel(n)}
                >
                  {[<FileDiff />, <BookOpen />, <Clock3 />][i]}
                  {n} {i === 0 && files.length ? files.length : ''}
                </button>
              ),
            )}
            <span className="grow" />
            <button title="收起右栏" onClick={closePanel}>
              <PanelRight />
            </button>
          </header>
          <div className={'sidebody' + (activeTab === '改动' && f ? ' review-panel' : '')}>
            {activeTab === '改动' ? (
              <>
                <div className="row path">
                  {mergedView ? <GitMerge /> : <GitBranch />}
                  <span
                    className="grow ellipsis"
                    title={mergedView ? integrated?.target : t.dir}
                  >
                    {mergedView
                      ? integrated?.target + ' ← ' + t.branch
                      : (t.branch || '当前目录') + (t.branch ? ' ← ' + short(t.base) : '')}
                  </span>
                  {stats}
                  <button
                    onClick={() => {
                      setError('')
                      void refresh()
                    }}
                    title="刷新改动"
                  >
                    <RefreshCw />
                  </button>
                </div>
                <div className="row caption">
                  <span className="grow ellipsis" title={history ? revision : undefined}>
                    {history
                      ? (mergedView ? '已合并 · ' : integrated ? '任务提交 · ' : '已提交 · ') +
                        revision?.slice(0, 8) +
                        ' · 只读'
                      : t.commit
                        ? '提交后新增的工作树改动 · 未提交'
                        : t.branch
                          ? '工作树改动'
                          : '目录现有改动 · 只读'}
                  </span>
                  {!!reviewed?.length && (
                    <span className="review-count">已看 {reviewed.length}</span>
                  )}
                  {comparable && (
                    <button
                      className="compare-revision"
                      onClick={() => showRevision(mergedView)}
                    >
                      {mergedView ? '看提交' : '看合并'}
                    </button>
                  )}
                  {canUndo && (
                    <button
                      className="undo-turn row"
                      title="只撤回最近一次实际写入的改动"
                      onClick={(e) => askUndo(e)}
                    >
                      <Undo2 />
                      {t.undo?.group === (r?.dispatch?.id || r?.id)
                        ? '撤回本轮'
                        : '撤回上次写入'}
                    </button>
                  )}
                  {appendNotes && readyNotes.length >= 2 && (
                    <AddNotes
                      key={t.id}
                      notes={readyNotes}
                      append={appendNotes}
                      notify={(message) => {
                        if (
                          currentId.current === t.id &&
                          generation === session.current.generation
                        )
                          setError(message)
                      }}
                    />
                  )}
                </div>
                {d.warning && <p className="gold">{d.warning}</p>}
                {!mergedView && olderNotes.length > 0 && (
                  <OlderNotes key={t.id} notes={olderNotes} book={noteBook} />
                )}
                {f && files.length > 1 && (
                  <ChangeList
                    files={files}
                    active={f.path}
                    seen={reviewed}
                    notes={mergedView ? undefined : taskNotes}
                    select={chooseFile}
                  />
                )}
                {!f ? (
                  <div className="center quiet">
                    <FileDiff size={26} />
                    {mergedView
                      ? '合并前后内容一致'
                      : t.closed
                        ? '工作目录已清理'
                        : d.warning
                          ? '无法读取改动'
                          : '暂无改动'}
                  </div>
                ) : (
                  <>
                    <div className="row viewer">
                      {files.length === 1 && <ChangeKind file={f} />}
                      <span
                        className="grow ellipsis"
                        title={history ? previous + ' → ' + revision : t.head}
                      >
                        {history
                          ? previous?.slice(0, 8) + ' → ' + revision?.slice(0, 8)
                          : t.branch && !t.commit
                            ? '相对 ' + t.head.slice(0, 8)
                            : '相对 HEAD'}
                      </span>
                      {reviewed && f.kind !== '?' && !f.omitted && f.diff && (
                        <button
                          className="mark-file"
                          aria-pressed={fileReviewed}
                          aria-disabled={busy}
                          title={fileReviewed ? '取消已看' : '标为已看，内容变化后自动取消'}
                          onClick={() => {
                            if (!busy) void action('mark', f.key, d.version)
                          }}
                        >
                          {fileReviewed ? <SquareCheck /> : <Square />}
                          已看
                        </button>
                      )}
                      {files.length > 1 && (
                        <>
                          <button title="上一个文件" onClick={() => stepFile(-1)}>
                            <ChevronRight style={{ transform: 'rotate(180deg)' }} />
                          </button>
                          <span>
                            {idx + 1}/{files.length}
                          </span>
                          <button title="下一个文件" onClick={() => stepFile(1)}>
                            <ChevronRight />
                          </button>
                        </>
                      )}
                    </div>
                    {changes}
                  </>
                )}
                {!mergedView && !!t.original.length && (
                  <details className="pad">
                    <summary>原目录已有改动 {t.original.length}</summary>
                    <pre className="document">{t.original.join('\n')}</pre>
                  </details>
                )}
              </>
            ) : activeTab === '黑板' ? (
              <Board
                task={t}
                log={d.log}
                notes={notes}
                select={setNotes}
                edit={
                  !t.closed && !running
                    ? () => {
                        setBoard(t.board)
                        show('board')
                      }
                    : undefined
                }
              />
            ) : (
              <Progress
                t={t}
                jump={(id) => {
                  if (innerWidth < 1100) dismissCompactPanel()
                  const node = document.getElementById('run-' + id)
                  const details = node?.closest('details')
                  if (details) details.open = true
                  node?.scrollIntoView({ behavior: 'smooth', block: 'center' })
                  node?.animate([{ background: '#7eb5fa20' }, { background: 'transparent' }], {
                    duration: 1400,
                  })
                }}
                files={() => panel('改动')}
                test={() => show('test')}
              />
            )}
          </div>
        </section>
      )}
      <footer className="usage row">
        <button title="设置" onClick={() => show('prefs')}>
          <Settings />
          设置
        </button>
        <Usage db={db} open={pop?.kind === 'usage'} toggle={picker('usage')} />
      </footer>
      {pop?.row?.project ? (
        <ProjectActions
          key={pop.row.id}
          anchor={pop.el}
          target={pop.row}
          project={targetFolder}
          editFocus={editFocus}
          running={
            !!targetFolder && taskRows.some((item) => item.pid === targetFolder.id && inFlight(item))
          }
          busy={busy || !!db.saveIssue}
          close={hide}
          change={visibility.change}
        />
      ) : pop?.row && (
        <TaskActions
          key={pop.row.id}
          anchor={pop.el}
          target={pop.row}
          task={targetRow}
          running={!!targetRow && inFlight(targetRow)}
          saving={busy}
          act={act}
          close={hide}
          notify={setError}
          restoredLast={() => setFilter((old) => (old === '已归档' ? '全部' : old))}
        />
      )}
      {pop && !pop.row && (
        <Floating key={pop.kind} anchor={pop.el} close={hide}>
          {pop.kind === 'delivery' ? (
            <DeliveryPreview
              task={canSummarize ? t : undefined}
              files={d?.committed?.length ?? 0}
              dirty={d?.dirty}
              close={hide}
            />
          ) : pop.kind === 'convert' ? (
            canChoose &&
            t &&
            p && <BranchForm key={t.id} task={t} project={p} act={act} finish={hide} />
          ) : pop.kind === 'merge' ? (
            t &&
            p && (
              <MergePrompt
                projectCheck={projectCheck}
                task={t}
                project={p}
                act={act}
                close={hide}
                notice={testNotice}
                warning={mergeWarning}
                blocked={!canMerge || running || busy}
              />
            )
          ) : pop.kind === 'undo' && undoRequest && t && p ? (
            <UndoPrompt
              project={projectName || p.name}
              path={p.path}
              record={
                t.id === undoRequest.task && t.undo?.id === undoRequest.id ? t.undo : undefined
              }
              file={undoRequest.file}
              retest={!!(t.test && d?.testPlan)}
              busy={!canUndo || busy}
              cancel={hide}
              confirm={async () => {
                hide()
                const result = await action('undo', undoRequest.file, undoRequest.id)
                if (result) chooseFile(undefined)
              }}
            />
          ) : pop.kind === 'rename' && t ? (
            <Rename task={t} act={act} close={hide} />
          ) : pop.kind === 'more' && t ? (
            <div className="list">
              <small>
                {projectName} · {label(t)}
              </small>
              {!discussing && <p>{t.dir}</p>}
              {canMerge && (
                <button
                  className="merge-trigger"
                  title={'合并到本地分支 ' + localName(t.base)}
                  disabled={busy || running}
                  onClick={() => openBranch(pop.el, 'merge')}
                >
                  <GitMerge />
                  <span className="ellipsis">合并到 {localName(t.base)}</span>
                </button>
              )}
              {canChoose && (
                <button
                  disabled={busy || running}
                  onClick={() => openBranch(pop.el, 'convert')}
                >
                  <GitBranch /> 选择工作分支
                </button>
              )}
              <button
                onClick={() => {
                  hide()
                  requestAnimationFrame(() => findThread.current?.open())
                }}
              >
                <Search /> 查找当前对话{' '}
                <kbd>{navigator.platform.includes('Mac') ? '⌘F' : 'Ctrl F'}</kbd>
              </button>
              <button disabled={running} onClick={() => setPop({ ...pop, kind: 'rename' })}>
                <SquarePen />
                重命名任务
              </button>
              {!discussing && (
                <button
                  disabled={t.closed}
                  onClick={() => {
                    action('reveal')
                    hide()
                  }}
                >
                  <FolderOpen />
                  显示工作目录
                </button>
              )}
              <button
                onClick={() => {
                  hide()
                  show('prefs')
                }}
              >
                <Settings2 />
                设置
              </button>
              <button
                disabled={running}
                title="只从常用列表收起，保留分支、工作目录和对话"
                onClick={async () => {
                  hide()
                  if (await action('archive', t.archived ? 'no' : 'yes', taskListVersion(t)))
                    setFilter('全部')
                }}
              >
                {t.archived ? <ArchiveRestore /> : <Archive />}
                {t.archived ? '取消归档' : '归档任务'}
              </button>
              {canClose && (
                <button onClick={askClose} disabled={busy}>
                  {t.branch ? '保留分支并清理' : '结束任务'}
                </button>
              )}
            </div>
          ) : (
            <Picker
              db={db}
              act={act}
              draft={draft}
              pending={['direct', 'quote', 'model', 'single', 'access', 'account'].includes(
                busyAction,
              )}
              kind={pop.kind === 'reviewer' ? 'model' : pop.kind}
              canReview={
                !!(db.reviewKey && t && !quote && options?.reviewers.includes(t.provider))
              }
              reviewers={pop.kind === 'reviewer' ? options?.reviewCandidates : undefined}
              canChoose={!!t && !direct && !running && !busy}
              focusChoice={reviewFocus}
              editFocus={() => p && editFocus(p, pop.el)}
              close={(selected) => {
                hide()
                if (pop.kind === 'context') pop.el.focus({ preventScroll: true })
                else if (selected)
                  requestAnimationFrame(() => {
                    if (!document.querySelector('dialog[open],.float'))
                      input.current?.focus({ preventScroll: true })
                  })
              }}
              settings={(provider) => {
                hide()
                setSettingsTool(provider)
                show('prefs')
              }}
            />
          )}
        </Floating>
      )}
      {modal && (
        <Modal
          wide={modal === 'diff' || modal === 'apply'}
          pending={['close', 'projectReviewFocus', 'retry'].includes(busyAction)}
          title={
            (
              {
                new: '新建任务',
                prefs: '模型与账号',
                reviewFocus: '审查重点',
                retryReview: '按原材料重试？',
                board: '编辑任务约束',
                deliver: '提交到本地分支',
                apply: '核对文件建议',
                diff: f?.path,
                test: result ? '提交前的项目测试' : '项目测试',
                commit: '提交到本地分支',
                close: t?.branch ? '清理工作树？' : '结束任务',
                returnDraft: '返回暂存的草稿？',
              } as Record<string, string>
            )[modal] || '发送时的上下文'
          }
          close={close}
        >
          {warning}
          {modal === 'reviewFocus' && focusProject ? (
            <FocusEditor
              key={focusProject.id}
              project={focusProject}
              label={projectLabel(focusProject, hints)}
              act={act}
              busy={busy || !!db.saveIssue}
              close={close}
            />
          ) : modal === 'retryReview' && t && confirmRequest.current ? (
            <FocusRetry
              task={t}
              command={confirmRequest.current}
              act={act}
              busy={busy || !!db.saveIssue}
              close={close}
            />
          ) : modal === 'new' ? (
            <Create
              hints={hints}
              initial={pid}
              db={db}
              act={act}
              finish={() => {
                close()
                setQ('')
                collapse([])
              }}
            />
          ) : modal === 'prefs' ? (
            <Preferences initial={settingsTool ?? t?.provider} db={db} act={act} />
          ) : (
            t &&
            d && (
              <>
                {modal === 'returnDraft' ? (
                  <>
                    <p>返回后，会放弃对这次提问的修改，保留之前暂存的草稿。</p>
                    <div className="end">
                      <button data-initial-focus onClick={close}>
                        继续编辑
                      </button>
                      <button
                        className="danger"
                        disabled={busy}
                        onClick={() => void switchDraft(true)}
                      >
                        放弃修改并返回
                      </button>
                    </div>
                  </>
                ) : modal === 'board' ? (
                  <>
                    <textarea
                      value={board}
                      maxLength={40000}
                      rows={10}
                      onChange={(e) => setBoard(e.target.value)}
                    />
                    <div className="end">
                      <button
                        className="primary"
                        onClick={async () => {
                          if (await action('board', board)) close()
                        }}
                      >
                        保存
                      </button>
                    </div>
                  </>
                ) : modal === 'test' ? (
                  <div className="test-detail">
                    <div className="row">
                      <FlaskConical />
                      <code className="grow">
                        {junit ? 'JUnit 4 · 相关测试类' : testCommand}
                      </code>
                      {t.test && (
                        <small
                          className={passed ? 'green' : t.test.state === '失败' ? 'red' : ''}
                        >
                          {testLabel}
                          {t.test.duration != null &&
                            ' · ' + (t.test.duration / 1000).toFixed(1) + ' s'}
                        </small>
                      )}
                    </div>
                    {unmerged && (
                      <p className="gold">测试只覆盖当前工作树，未包含尚未汇入的改动。</p>
                    )}
                    {testNotice}
                    {t.test?.state === '仅命令成功' && (
                      <p className="gold">
                        未确认有用例通过。核对脚本与输出后，可人工确认本次本地提交。自动合并仍需可识别的测试结果。
                      </p>
                    )}
                    {blockedTest && (t.test?.state !== '失败' || t.test.output !== blockedTest) && (
                      <p className="gold">{blockedTest}</p>
                    )}
                    {d.testPlan?.manager && <p>{d.testPlan.manager.source}</p>}
                    {d.testPlan?.script && <pre>{d.testPlan.script}</pre>}
                    {junit && !d.testPlan && (
                      <pre>{testCommand?.slice(8).split(' ').join('\n')}</pre>
                    )}
                    {t.test?.localDependencies && <p>本次测试使用项目依赖的临时副本。</p>}
                    {d.canBorrow && !running && (
                      <div className="borrow-test">
                        <span>
                          包清单与锁文件一致，可临时复制原项目的依赖。测试后自动清理副本。
                        </span>
                        <button
                          className="fix-tests"
                          disabled={busy}
                          onClick={async () => {
                            if (await action('test', 'dependencies', d.version)) close()
                          }}
                        >
                          用本地依赖测试 <ArrowRight />
                        </button>
                      </div>
                    )}
                    {t.test?.state === '已过期' && (
                      <p className="gold">上次结果已过期，请重新测试。</p>
                    )}
                    {t.test && (
                      <pre className="document">
                        {t.test.output || (testing ? '测试中…' : '无输出')}
                        {t.test.exitCode != null ? '\n退出码 ' + t.test.exitCode : ''}
                      </pre>
                    )}
                    {!t.commit && !t.test && !blockedTest && (
                      <p>将执行工作树中的项目代码，请先核对命令和改动。</p>
                    )}
                    <div className="end">
                      <button onClick={close}>关闭</button>
                      {fixTests}
                      {t.test?.state === '仅命令成功' && !t.commit && !running && (
                        <button
                          disabled={busy}
                          onClick={async () => {
                            if (await action('confirmTest', '', d.version)) close()
                          }}
                        >
                          已核对，允许本地提交
                        </button>
                      )}
                      {canRetest && (
                        <button
                          className="primary"
                          disabled={busy}
                          onClick={async () => {
                            if (await action('test', '', d.version)) close()
                          }}
                        >
                          {t.test ? '重新测试' : '开始测试'}
                        </button>
                      )}
                    </div>
                  </div>
                ) : modal === 'diff' ? (
                  review
                ) : ['deliver', 'apply', 'close'].includes(modal) ? (
                  <>
                    {projectCheck}
                    {modal === 'apply' ? (
                      <>
                        <div className="edit-tabs row">
                          {proposed.map((edit, i) => (
                            <button
                              key={edit.path}
                              onClick={() => setEditIndex(i)}
                              className={edit === selected ? 'active' : ''}
                            >
                              <FileCode2 />
                              {edit.create && <small className="green">新增</small>}
                              {edit.path}
                            </button>
                          ))}
                        </div>
                        <Diff key={selected?.path} diff={selected?.diff || ''} />
                        <small>
                          确认后将 {proposed.length} 个文件一起写入 {t.branch}
                        </small>
                      </>
                    ) : modal === 'deliver' ? (
                      <>
                        <p>
                          将本次全部 {files.length} 个文件提交到 {t.branch}。提交说明为「
                          {t.title}
                          」。
                        </p>
                        {reviewNotice && <p className="gold">{reviewNotice}</p>}
                        {pairResult && !reviewNotice && r?.dispatch?.index === 1 && (
                          <p>请核对复核意见。提交会包含上方分支的全部改动。</p>
                        )}
                        {unmerged && (
                          <p className="gold">
                            仍有步骤的改动未合入，提交不包含那些文件。要继续重试，请先取消。
                          </p>
                        )}
                        {testNotice}
                        <div className="commit-files">
                          {files.map((x) => (
                            <div key={x.path} className="row">
                              <FileLabel path={x.path} />
                              {x.omitted ? (
                                <small>大文件</small>
                              ) : /\.(?:png|jpe?g|webp|gif)$/i.test(x.path) ? (
                                <small>图片</small>
                              ) : (
                                <>
                                  <small className="green">+{x.plus}</small>
                                  <small className="red">−{x.minus}</small>
                                </>
                              )}
                            </div>
                          ))}
                        </div>
                        <p className={passed ? 'green' : 'gold'}>
                          {passed
                            ? testLabel + '。提交前将自动检查空白。'
                            : manual
                              ? '命令成功，已人工确认，未核实通过的用例。'
                              : '未识别项目测试，提交前仅检查 Git 空白问题。'}
                          不会自动合入或推送。
                        </p>
                      </>
                    ) : t.branch ? (
                      <div className="cleanup-prompt">
                        <p>
                          仅移除 <code>{t.branch}</code> 的工作目录，保留本地分支、对话和草稿。
                        </p>
                        <p>有未提交或被忽略的文件时会停止。分支没变，下次继续时会恢复目录。</p>
                      </div>
                    ) : (
                      <p>结束当前只读任务，原目录和对话记录将保留。</p>
                    )}
                    <div className="end">
                      <button
                        onClick={close}
                        disabled={busyAction === 'close'}
                        data-initial-focus={modal === 'close' ? '' : undefined}
                      >
                        取消
                      </button>
                      <button
                        className="primary"
                        disabled={busy}
                        onClick={async () => {
                          if (
                            await action(
                              modal,
                              '',
                              modal === 'apply'
                                ? d.proposalKey
                                : modal === 'deliver'
                                  ? commitVersion.current
                                  : closing.current,
                            )
                          )
                            close()
                        }}
                      >
                        {modal === 'close' && t.branch
                          ? busyAction === 'close'
                            ? '正在清理…'
                            : '清理工作树'
                          : { deliver: '确认提交', apply: '确认写入', close: '确认结束' }[modal]}
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <small>{contextRun?.model}</small>
                    {contextRun?.native && (
                      <p className="muted">
                        这里只显示发送时附带的资料。可在子窗口查看本机操作和本步改动。
                      </p>
                    )}
                    {t && contextRun ? (
                      <SentContext
                        key={t.id + contextRun.id}
                        task={t.id}
                        step={contextRun.id}
                      />
                    ) : (
                      <p>任务或步骤已变化，请重新打开</p>
                    )}
                  </>
                )}
              </>
            )
          )}
        </Modal>
      )}
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
