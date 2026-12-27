export const providers = ['codex', 'google', 'claude'] as const
export type Provider = (typeof providers)[number]
export const names = { codex: 'Codex', google: 'Google', claude: 'Claude' }
export type Model = {
  id: string
  label: string
  partner?: true
  efforts?: string[]
  defaultEffort?: string
  fast?: boolean
}
export const levels: Record<string, string> = {
  none: '关闭',
  minimal: '最低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '超高',
  max: '最大',
  ultra: '极高',
  persistent: '持续',
}
export const partnerId = (id: string) => /^(?:claude|gpt)-[a-z0-9][a-z0-9_.-]{0,91}$/.test(id)
export const family = (m: Model) =>
  m.id.startsWith('gemini-') || m.partner ? m.id.replace(/-(xhigh|high|medium|low)$/, '') : m.id
export const displayModel = (m: Model) =>
  family(m) !== m.id ? m.label.replace(/ \((XHigh|High|Medium|Low)\)$/i, '') : m.label
export function tuning(t: Task, models: Model[]) {
  const m = models.find((x) => x.id === t.modelId)
  const variants =
    m && t.provider === 'google'
      ? models.filter((x) => family(x) === family(m) && family(x) !== x.id)
      : []
  const efforts = variants.length
    ? variants.map((x) => x.id.split('-').at(-1)!).reverse()
    : m?.efforts || []
  return {
    efforts,
    variants,
    effort: variants.length ? m!.id.split('-').at(-1) : t.effort || m?.defaultEffort,
    fast: !!m?.fast,
  }
}
export const defaultModel = { id: '', label: '默认模型' }
export const aliases = ['Opus', 'Sonnet', 'Haiku'].map((label) => ({
  id: label.toLowerCase(),
  label,
}))
// Only historical run records carry the original per-message label.
export type Mode = '讨论' | '修改' | '审阅'
export type ReviewFocus = { id: string; text: string }
export type ReviewDecision = { mode: 'use' | 'omit' | 'retry'; version: string }
export type Project = {
  reviewFocus?: ReviewFocus
  // Identifies this hide action so an older Undo cannot restore it again.
  hiddenFromSidebar?: string
  discussion?: boolean
  id: string
  name: string
  path: string
  empty?: boolean
  git: boolean
  base: string
  refs: string[]
}
export const projectVisibilityKey = (p: Project) =>
  JSON.stringify([p.id, p.path, p.hiddenFromSidebar])

export type PartnerPool = { models: Model[]; windows: Profile['windows'] }
export type AccountInfo = {
  partner?: PartnerPool
  cached?: boolean
  signedOut?: boolean
  identity?: string
  plan?: string
  relay?: boolean
  note: string
  updated: number
  windows: Profile['windows']
}
export function nativeAccountLabel(info?: AccountInfo) {
  return info?.identity || (info?.relay ? '中转站' : '本机 CLI')
}
export type Profile = {
  native?: boolean
  info?: AccountInfo
  name: string
  windows: { label: string; remaining: number; reset: string; belowOne?: true }[]
  updated?: number
  manual?: boolean
}
export type Tool = {
  catalog?: Model[]
  paths: string[]
  path: string
  version: string
  account: string
  profiles: Profile[]
}
export type Change = {
  omitted?: true
  path: string
  kind: 'A' | 'M' | 'D' | '?'
  diff: string
  plus: number
  minus: number
  key: string
}
export type Attachment = { src: string; name: string }
export type Step = {
  readonly?: boolean
  files?: string[]
  consult?: Provider[]
  advice?: true
  id?: string
  provider: Provider
  instruction: string
  after?: string[]
}
export type Recovery = { from: string; files: string[]; diffKey?: string }
export type AnswerSource = { id: string; provider: Provider; revision: string }
export type Direct = {
  // A staged review only remembers the revision. Capture the actual text
  // on dispatch so a retry after a settings edit cannot mix requests.
  focusId?: string
  focusText?: string
  reviewerKey?: string
  reviewTree?: string
  defaultReview?: true
  customSynthesis?: true
  held?: { message: boolean; images: string[] }
  source?: AnswerSource
  kind: 'compare' | 'review' | 'synthesis' | 'partner' | 'pair' | 'follow'
  model?: Model
  providers: Provider[]
  revision?: string
}
export function dualReview(target?: Direct) {
  return target?.kind === 'review' && target.providers.length === 2
}

export type Dispatch = {
  direct?: Direct
  relays?: [string, Recovery][]
  id: string
  index: number
  steps: Step[]
  message: string
  planner?: {
    id?: string
    provider: Provider
    model: string
    startedAt: number
    finishedAt: number
  }
}
export const quoteLimit = 4000
export type MessageQuote = {
  id: string
  label: string
  text: string
  revision: string
  stale?: true
  beforeCommit?: true
  discussion?: true
}
export type Run = {
  questionRefs?: string[]
  quote?: MessageQuote
  reviewGap?: string
  reviewedVersion?: string
  reviewChanged?: true
  conflicts?: string[]
  textConflict?: boolean
  mergedFiles?: string[]
  recovery?: Recovery
  native?: boolean
  actions?: string[]
  isolated?: boolean
  retryContext?: string
  attachmentKey?: string
  planning?: boolean
  solo?: boolean
  preview?: string
  previewSequence?: number
  attachments?: Attachment[]
  dispatch?: Dispatch
  finishedAt?: number
  files?: string[]
  diffKey?: string

  id: string
  provider: Provider
  account: string
  accountLabel?: string
  model: string
  modelId?: string
  effort?: string
  fast?: boolean
  mode: Mode
  prompt: string
  context: string
  images?: { src: string; name: string }[]
  answer: string
  time: string
  startedAt?: number
  state: '执行中' | '已完成' | '已中断' | '失败'
  error?: string
  limitReason?: 'request' | 'quota'
}
// Planner, dispatched steps and their retries share one inspector identity.
export function turnRoot(run: Run) {
  return run.dispatch?.planner?.id ?? run.dispatch?.id ?? run.id
}
// Only a subsequent, already redacted read-only answer can skip the full refresh.
export type PreviewFrame = {
  task: string
  root: string
  run: string
  sequence: number
  text: string
}
export type StepDiffPreview = { text: string; notice?: string; clipped?: boolean }
export type RunView = {
  title: string
  interrupted?: string
  runs: Run[]
  changes: Record<string, { path: string; diff: string }[]>
  diffNotices?: Record<string, string>
}
export type Edit = { create?: boolean; path: string; content: string; before: string; diff: string }
export type Proposal = Edit & { more?: Edit[] }
export const edits = (proposal?: Proposal): Edit[] =>
  proposal ? [proposal, ...(proposal.more || [])] : []
export type TestBreakdown = { skipped: number; todo: number }
export type TestResult = {
  evidence?: {
    version: 1
    counts?: string
    empty?: 'all' | 'partial'
    breakdown?: TestBreakdown
  }
  missingDependency?: string
  unavailable?: true
  localDependencies?: true
  command: string
  version: string
  planKey?: string
  state: '测试中' | '通过' | '仅命令成功' | '人工确认' | '失败' | '已停止' | '已中断' | '已过期'
  output: string
  duration?: number
  exitCode?: number | null
}
// Only repeat counters the runner reported and that agree with the saved total.
// A missing field in an older record cannot be reconstructed from the difference.
export function testBreakdown(test?: TestResult) {
  const evidence = test?.evidence
  if (
    test?.state !== '通过' ||
    test.exitCode !== 0 ||
    test.missingDependency ||
    test.unavailable ||
    evidence?.version !== 1 ||
    evidence.empty
  )
    return ''
  return formatTestBreakdown(test.command, evidence.counts, evidence.breakdown)
}
export function formatTestBreakdown(command: string, total?: string, details?: TestBreakdown) {
  if (
    !details ||
    typeof total !== 'string' ||
    !['node --test', 'npm test', 'pnpm test'].includes(command)
  )
    return ''
  const counts = /^([1-9]\d*)\/([1-9]\d*)$/.exec(total)
  const { skipped, todo } = details
  if (
    !counts ||
    ![Number(counts[2]), skipped, todo].every(Number.isSafeInteger) ||
    skipped < 0 ||
    todo < 0 ||
    Number(counts[1]) + skipped + todo !== Number(counts[2])
  )
    return ''
  return [skipped && '跳过 ' + skipped, todo && '待办 ' + todo].filter(Boolean).join(' · ')
}
export function testIssueLabel(test?: TestResult) {
  if (test?.state !== '失败') return ''
  if (test.unavailable) return '测试未运行'
  if (!test.evidence?.empty) return ''
  return test.evidence.empty === 'partial' ? '部分未实测' : '无有效用例'
}
export type Integration = {
  before?: string
  source: string
  target: string
  state: '准备中' | '处理冲突' | '测试中' | '已合并' | '失败' | '已停止' | '已中断'
  files?: string[]
  commit?: string
  message?: string
  provider?: Provider
  test?: string
  testBreakdown?: TestBreakdown
}
export function merging(t: Task) {
  return !!t.integration && ['准备中', '处理冲突', '测试中'].includes(t.integration.state)
}
export type UndoEffect = 'remove' | 'restore' | 'revert'
export type Draft = {
  ref: string
  refs?: string[]
  draft: string
  quote?: MessageQuote
  attachments?: Attachment[]
  single?: boolean
  access?: 'read' | 'write'
}
export type Task = Draft & {
  heldDraft?: Draft & { step: string }
  sample?: true
  earlierWrites?: { provider: Provider; modelId?: string; files: string[] }[]
  integration?: Integration
  summary?: {
    status: string
    provider: Provider
    runs: number
    hasDraft?: boolean
    compared?: boolean
    detail?: string
  }
  undo?: { id: string; group: string; files: string[]; effects?: UndoEffect[] }
  restored?: { group: string; files: string[]; retest?: boolean }
  unread?: string
  archived?: boolean
  untitled?: boolean
  id: string
  pid: string
  title: string
  dir: string
  base: string
  branch: string
  head: string
  direct?: Direct
  preferences?: Partial<
    Record<
      Provider,
      Pick<Task, 'modelId' | 'model' | 'effort' | 'fast'> & {
        account?: string
        identity?: string
      }
    >
  >
  provider: Provider
  model: string
  modelId?: string
  effort?: string
  fast?: boolean
  board: string
  runs: Run[]
  seen: string[]
  events: string[]
  changeCount?: number
  original: string[]
  closed: boolean
  cleaning?: true
  verified?: string
  previous?: { head: string; commit: string }
  commitRunId?: string
  commitReview?: { head: string; commit: string; version: string }
  commit?: string
  proposal?: Proposal
  test?: TestResult
  includeDiff?: boolean
  includeOutput?: boolean
}
export type TaskIdentity = Pick<Task, 'id' | 'title' | 'archived'>
export const taskListVersion = ({ id, title, archived }: TaskIdentity) =>
  JSON.stringify([id, title, !!archived])
export const closeVersion = (t: Task) =>
  JSON.stringify([t.id, t.pid, t.dir, t.branch, t.head, t.commit, t.integration?.commit])
export const references = (t: Draft) => t.refs ?? (t.ref ? [t.ref] : [])
export type State = {
  startDraft?: string
  projects: Project[]
  tasks: Task[]
  tools: Record<Provider, Tool>
  current: string
  profilesRoot: string
}
export type Detail = {
  quoteStatus?: 'current' | 'before' | 'stale' | 'unknown'
  reviewedBeforeCommit?: string
  answers?: AnswerSource[]
  selectedExcerpt?: boolean
  reviewBasis?: { count: number; clipped: boolean; partial: boolean; test?: TestResult['state'] }
  comparison?: { revision: string; providers: Provider[]; excerpt: boolean }
  canBorrow?: boolean
  borrowHint?: string
  rules?: string[]
  hasThread?: true
  contextKey?: string
  proposalKey?: string
  page?: string
  testKey?: string
  testPlan?: {
    command: string
    script?: string
    manager?: { source: string; version?: string; key: string }
    mavenKey?: string
    pytestKey?: string
    blocked?: string
  }
  diffCount?: number
  diffSummaries?: number
  diffNote?: string
  diffSummary?: string
  committed?: Change[]
  localCommit?: string
  integrated?: Change[]
  changes: Change[]
  log: string
  customLog?: true
  context: string
  version: string
  warning: string
  dirty: boolean
}
export type ReviewPreview = Pick<Detail, 'context' | 'reviewBasis' | 'diffSummary'> & { reviewFocus?: ReviewFocus }
// A background row carries only the data used by navigation. A selection
// always returns a complete task, including its own draft and run history.
export type SidebarTask = TaskIdentity &
  Pick<Task, 'pid' | 'branch' | 'provider' | 'unread'> & {
    direct?: Pick<Direct, 'kind' | 'providers'>
    summary: NonNullable<Task['summary']>
    runs: []
    draft: ''
  }
export type TaskListItem = Task | SidebarTask
export function selectedTask(db: Snapshot | undefined) {
  const row = db?.tasks.find((task) => task.id === db.current)
  return row && 'dir' in row ? row : undefined
}
export type Snapshot = Omit<State, 'tasks'> & {
  tasks: TaskListItem[]
  firstChoice?: Pick<Task, 'provider' | 'model' | 'modelId'> & { key: string }
  quoteKey?: string
  inputTurn?: number
  recallKey?: string
  reviewKey?: string
  detail?: Detail
  refreshing?: boolean
  refreshingProviders?: Provider[]
  saveIssue?: string
  confirmPartner?: true
  changedRecipients?: true
  changedReviewRetry?: true
  runRevision?: string
  reuseRuns?: true
}
export const packageFile = /\.(?:zip|7z|rar|tar\.gz|tgz|msi|msix|exe|apk|dmg)$/i
export type PackageChecksum =
  | { state: 'read'; expected: string; older?: 'run' | 'package' }
  | { state: 'missing' | 'unreadable' | 'format' | 'changed' }
export type PackageInfo = {
  kind: 'package'
  name: string
  relative: string
  size: number
  modified: number
  version: string
  predates?: boolean
  sha256?: string
  checksum?: PackageChecksum
}
export type PackageRead = { action: 'hash' | 'cancel' | 'checksum'; token: string; version: string }
export type OutputIntent = 'open' | 'reveal' | 'info' | 'preview' | PackageRead
export type OutputResult =
  | PackageInfo
  | { kind: 'cancelled' }
  | { kind: 'opened' | 'revealed' }
  | { kind: 'text' | 'image'; name: string; content: string; relative: string; version: string }
export type OfflineText = {
  reason: string
  items: { id: string; label: string }[]
  current?: string
  text: string
}
export type Command = {
  reviewDecision?: ReviewDecision
  inputTurn?: number
  discardChanges?: boolean
  source?: AnswerSource
  knownRuns?: string
  recipients?: Provider[]
  directKey?: string
  firstKey?: string
  testKey?: string
  step?: string
  intent?: OutputIntent
  action: string
  id?: string
  value?: string
  provider?: Provider
  model?: string
  modelId?: string
  base?: string
  branch?: string
  checkout?: string
  version?: string
}
declare global {
  interface Window {
    desk: {
      reloadView: () => void
      output: (id: string, value: string, intent?: OutputIntent) => Promise<OutputResult>
      openRun: (id: string) => Promise<void>
      runContext: (task: string, step: string) => Promise<string>
      stepDiff: (task: string, step: string, file: string) => Promise<StepDiffPreview>
      inspect: () => Promise<RunView>
      image: (key: string) => Promise<string>
      previewReview: (id: string, key: string) => Promise<ReviewPreview>
      savedText: (id?: string) => Promise<OfflineText | undefined>
      pendingText: () => Promise<string>
      invoke: (c: Command) => Promise<Snapshot | null>
      onResultClick: (fn: (id: string) => void) => () => void
      subscribe: (fn: (lost?: boolean, preview?: PreviewFrame) => void) => () => void
    }
  }
}
export const date = () => new Date().toLocaleString('zh-CN', { hour12: false })
export function latestTurnRuns(t: Task) {
  const end = t.runs.at(-1)
  return end?.dispatch
    ? t.runs.filter((r) => r.dispatch?.id === end.dispatch!.id)
    : end
      ? [end]
      : []
}
export function lastError(t: Task) {
  const latest = latestTurnRuns(t)
  return latest.find((r) => r.state === '失败') || latest.find((r) => r.state === '已中断')
}
export function reviewerName(run: Pick<Run, 'provider' | 'modelId'>) {
  return run.provider === 'google' && run.modelId?.startsWith('gemini-')
    ? 'Gemini'
    : names[run.provider]
}

export const partialReview = '审查 1/2'

function oneReviewDone(t: Task, r: Run) {
  const dispatch = r.dispatch
  return !!dispatch && dualReview(dispatch.direct) && !r.reviewChanged &&
    t.runs.some((run) => run.dispatch?.id === dispatch.id &&
      run.provider !== r.provider && run.state === '已完成' && !run.reviewChanged)
}

export function taskFlags(state: string) {
  const failed =
    state === '失败' || state === '测试失败' || state === '复核未完成' ||
    state === '无有效用例' || state === '部分未实测' || state === '测试未运行'
  const blocked = failed || state === partialReview || state === '待复核' || state === '待核对' || state === '待写入' || state === '已中断'
  const running = state === '执行中' || state === '测试中'
  return { failed, blocked, running }
}
export function needsAttention(
  t: Pick<Task, 'archived' | 'unread'>,
  flags: Pick<ReturnType<typeof taskFlags>, 'blocked' | 'running'>,
) {
  return !t.archived && !flags.running && (flags.blocked || !!t.unread)
}
export function status(t: TaskListItem) {
  if (!('dir' in t)) return t.summary.status
  if (t.summary) return t.summary.status
  if (merging(t)) return '执行中'
  if (t.commit && t.integration?.source === t.commit && t.integration.state === '已中断')
    return '已中断'
  if (t.commit && t.integration?.source === t.commit && t.integration.state === '失败')
    return '待核对'
  const r = lastError(t) || t.runs.at(-1)
  if (t.runs.some((r) => r.state === '执行中')) return '执行中'
  if (t.proposal) return '待写入'
  if (t.test?.state === '测试中') return '测试中'
  if (!t.commit && t.test?.state === '仅命令成功') return '待核对'
  if (!t.commit && t.test?.state === '已中断') return '已中断'
  if (!t.commit && t.test?.state === '失败') return testIssueLabel(t.test) || '测试失败'
  if (!t.commit && r?.dispatch?.direct?.kind === 'pair') {
    if (r.dispatch.index === 1 && r.state !== '已完成') return '复核未完成'
    if (r.dispatch.index === 0 && r.state === '已完成') return '待复核'
  }
  if (r && r.state !== '已完成') return oneReviewDone(t, r) ? partialReview : r.state
  if (t.commit && t.integration?.source === t.commit && t.integration.state === '已合并')
    return '已合并'
  if (t.commit) return '已提交'
  if (t.changeCount) return t.test?.state === '通过' ? '测试通过' : '有改动'
  return r ? '已回复' : '待开始'
}
function clipDetail(text: string): string {
  const line = text.replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim()
  return line.length > 40 ? line.slice(0, 39) + '…' : line
}
export function limitLabel(r: Run) {
  if (r.state !== '失败' || r.dispatch) return
  if (r.limitReason === 'quota') return names[r.provider] + ' 额度已用尽'
  if (r.limitReason === 'request') return names[r.provider] + ' 请求受限'
}
// Short, secret-free single-line blocker reason for sidebar tooltips/ARIA labels.
export function blockedDetail(t: Task): string | undefined {
  const state = status(t)
  if (!taskFlags(state).blocked) return undefined
  if (t.commit && t.integration?.source === t.commit) {
    if (t.integration.state === '已中断') return '合并已中断'
    if (t.integration.state === '失败')
      return t.integration.message?.includes('冲突') ? '合并冲突，待处理' : '合并失败'
  }
  if (t.proposal) return clipDetail(edits(t.proposal).length + ' 个文件待写入')
  if (!t.commit && t.test?.state === '仅命令成功') return '仅命令退出 0，未证实通过'
  if (!t.commit && t.test?.state === '已中断') return '测试已中断'
  if (!t.commit && t.test?.state === '失败') {
    if (t.test.unavailable && t.test.command.startsWith('go test ')) return '请检查本机 Go 环境'
    if (t.test.unavailable && t.test.command.endsWith('pytest'))
      return '请检查 Python 和 pytest 环境'
    if (t.test.unavailable)
      return t.test.command.startsWith('mvn ') ? '请查看 Maven 未运行的原因' : '请检查包管理器配置与本地版本'
    const empty = testIssueLabel(t.test)
    if (empty) return empty === '部分未实测' ? '部分用例未实测' : '无有效测试用例'
    if (t.test.missingDependency) return '测试缺少依赖'
    if (t.test.evidence?.counts) return clipDetail('测试失败 · ' + t.test.evidence.counts)
    return '测试未通过'
  }
  const r = lastError(t) || t.runs.at(-1)
  if (!t.commit && r?.dispatch?.direct?.kind === 'pair') {
    if (r.dispatch.index === 1 && r.state !== '已完成')
      return r.state === '已中断' ? '复核已中断' : '复核步骤未完成'
    if (r.dispatch.index === 0 && r.state === '已完成') return '改动待复核'
  }
  if (r && state === partialReview) return reviewerName(r) + ' 审查未完成'
  if (r && r.state !== '已完成') return r.state === '已中断' ? '执行已中断' : limitLabel(r) || '执行失败'
  return undefined
}
