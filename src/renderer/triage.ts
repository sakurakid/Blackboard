import {
  edits,
  testIssueLabel,
  lastError,
  partialReview,
  reviewerName,
  latestTurnRuns,
  limitLabel,
  nativeAccountLabel,
  packageFile,
  taskFlags,
  type Detail,
  type Profile,
  type Task,
} from '../shared'
import { cliIssueLabel } from '../cli-issues'

export type ArtifactLink = {
  kind: 'package' | 'file'
  runId: string
  target: string
  label: string
}

export type TriageAction =
  | {
      kind: 'diff' | 'apply' | 'committedDiff' | 'test' | 'refresh' | 'jump' | 'model'
      label: string
      title?: string
    }
  | { kind: 'step' | 'unmerged'; label: string; runId: string; title?: string }

export type TriageInfo = {
  tone: 'red' | 'gold'
  badge: string
  summary: string
  evidence: string
  actions: TriageAction[]
  artifacts: ArtifactLink[]
  pendingFiles: boolean
  compactRun?: string
}

function baseName(target: string) {
  return target.split(/[\\/]/).filter(Boolean).at(-1) || target
}

function oneLine(text: string, limit = 72) {
  const clean = text.replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim()
  return clean.length > limit ? clean.slice(0, limit - 1) + '…' : clean
}

// A model can mention an old build, an example or a file it never wrote.
// Shortcuts need both a real writer and a path still present in this checkout.
export function extractArtifacts(
  task: Task,
  detail: Detail | undefined,
  discussing: boolean,
  latest = latestTurnRuns(task),
): ArtifactLink[] {
  if (discussing || task.closed || !detail || detail.warning || !latest.length) return []
  const changes = task.commit
    ? detail.localCommit === task.commit && !detail.changes.length
      ? detail.committed
      : undefined
    : detail.changes
  if (!changes?.length) return []
  const present = new Set(changes.filter((c) => c.kind !== 'D').map((c) => c.path))
  const incomplete = latest.some((r) => r.state !== '已完成')
  let pack: ArtifactLink | undefined
  let file: ArtifactLink | undefined
  for (let i = latest.length - 1; i >= 0 && (!pack || !file); i--) {
    const run = latest[i]
    if (run.isolated || run.mode !== '修改' || !run.files?.length) continue
    for (const target of run.files) {
      if (!present.has(target)) continue
      if (!pack && packageFile.test(target)) {
        pack = { kind: 'package', runId: run.id, target, label: baseName(target) }
      } else if (
        !file &&
        (/\.(?:md|markdown|txt)$/i.test(target) ||
          (!incomplete && /\.(?:html?|pdf)$/i.test(target)))
      ) {
        file = { kind: 'file', runId: run.id, target, label: baseName(target) }
      }
      if (pack && file) break
    }
  }
  return [pack, file].filter((x): x is ArtifactLink => !!x)
}

// Git supplies literal paths. OutputLink expects a URL-like destination,
// where a literal "#" or "%20" would otherwise resolve to a different file.
export function artifactValue(path: string) {
  return path.split('/').map(encodeURIComponent).join('/')
}

export function latestPackage(
  task: Task,
  detail: Detail | undefined,
  discussing: boolean,
): ArtifactLink | undefined {
  const latest = latestTurnRuns(task)
  if (
    latest.some((r) => r.state !== '已完成' || (r.isolated && r.files?.length)) ||
    task.runs.some((r) => r.state === '执行中')
  )
    return undefined
  return extractArtifacts(task, detail, discussing, latest).find((x) => x.kind === 'package')
}

export function triageState(
  task: Task,
  detail: Detail | undefined,
  opts: {
    discussing: boolean
    running: boolean
    paused: boolean
    statusText: string
    changesBelow?: boolean
    switchProfile?: Profile
  },
): TriageInfo | undefined {
  if (opts.running || !taskFlags(opts.statusText).blocked) return undefined
  const latest = latestTurnRuns(task)
  const unmergedIso = latest.find((r) => r.isolated && r.files?.length)
  const err = lastError(task)
  const r = err || task.runs.at(-1)
  const artifacts = extractArtifacts(task, detail, opts.discussing, latest)
  const actions: TriageAction[] = []

  let tone: 'red' | 'gold' = 'gold'
  let badge = opts.statusText
  let summary = ''
  let compactRun: string | undefined

  if (detail?.warning) {
    tone = 'gold'
    badge = '待核对'
    summary = oneLine(detail.warning)
    actions.push({ kind: 'refresh', label: '重新检查', title: '重新检查工作目录状态' })
  } else if (task.proposal) {
    tone = 'gold'
    badge = '待写入'
    summary = edits(task.proposal).length + ' 个文件'
    actions.push({ kind: 'apply', label: '查看差异', title: '查看待写入的文件差异' })
  } else if (
    task.commit &&
    task.integration?.source === task.commit &&
    (task.integration.state === '失败' || task.integration.state === '已中断')
  ) {
    tone = 'gold'
    badge = task.integration.state === '失败' ? '待核对' : '已中断'
    summary =
      task.integration.state === '失败'
        ? oneLine(task.integration.message || '合并到目标分支失败')
        : '合并已中断，请核对目标分支状态'
    if (detail?.committed?.length)
      actions.push({ kind: 'committedDiff', label: '查看差异', title: '查看本地提交差异' })
    else actions.push({ kind: 'refresh', label: '重新检查' })
  } else if (
    !task.commit &&
    task.test &&
    (task.test.state === '仅命令成功' ||
      task.test.state === '已中断' ||
      task.test.state === '失败')
  ) {
    if (task.test.state === '仅命令成功') {
      tone = 'gold'
      badge = '待核对'
      summary = '退出码 0 · 未证实测试通过'
    } else if (task.test.state === '已中断') {
      tone = 'gold'
      badge = '测试已中断'
    } else {
      const { missingDependency, evidence } = task.test
      tone = 'red'
      badge = missingDependency ? '未运行 · 缺少依赖' : testIssueLabel(task.test) || '测试失败'
      summary = oneLine(
        missingDependency ||
          (detail?.borrowHint ? '缺少 ' + detail.borrowHint : evidence?.counts || ''),
      )
    }
    actions.push({ kind: 'test', label: '测试日志', title: '打开测试结果与日志' })
  } else if (
    !task.commit &&
    r?.dispatch?.direct?.kind === 'pair' &&
    ((r.dispatch.index === 1 && r.state !== '已完成') ||
      (r.dispatch.index === 0 && r.state === '已完成'))
  ) {
    if (r.dispatch.index === 1) {
      tone = 'red'
      badge = '复核未完成'
      summary = '复核步骤未完成，提交不能代替复核'
    } else {
      tone = 'gold'
      badge = '待复核'
      summary = '改动已完成，尚待另一模型复核'
    }
    actions.push({ kind: 'step', label: '步骤详情', runId: r.id, title: '查看本步骤详情' })
  } else if (r && opts.statusText === partialReview) {
    badge = partialReview
    summary = [reviewerName(r) + ' 未完成', oneLine(r.error || '')].filter(Boolean).join(' · ')
    actions.push({ kind: 'step', label: '步骤详情', runId: r.id, title: '查看未完成的审查' })
  } else if (r && r.state !== '已完成') {
    tone = r.state === '失败' ? 'red' : 'gold'
    const limit = limitLabel(r)
    badge = limit || r.state
    const stopped =
      r.state === '已中断' && (r.error === '本轮已停止' || r.error === '用户已停止')
    summary = limit || stopped ? '' : oneLine(r.error || '')
    const profile = opts.switchProfile
    if (
      limit &&
      profile &&
      !task.direct &&
      r === task.runs.at(-1) &&
      task.provider === r.provider &&
      task.modelId === r.modelId &&
      task.model === r.model &&
      profile.name === r.account &&
      r.accountLabel === (profile.native ? nativeAccountLabel(profile.info) : undefined)
    ) {
      actions.push({
        kind: 'model',
        label: '换模型',
        title: '查看型号和剩余额度，选择后由你发送。同账号的多个型号可能共用额度',
      })
    } else if (limit) badge = '上次 ' + limit
    const emptyReply =
      r === task.runs.at(-1) &&
      !r.isolated &&
      !r.reviewGap &&
      !r.answer &&
      !r.preview &&
      !r.images?.length
    const partner =
      r.dispatch?.direct?.kind === 'partner' &&
      r.dispatch.steps.length === 1 &&
      r.dispatch.steps[0].readonly &&
      r.mode !== '修改' &&
      !r.files?.length
    // The full diagnosis stays next to the reply. Never change the strip
    // on scroll or shorten another step's evidence.
    if (emptyReply && (!r.dispatch || partner) && r.state === '失败' && summary === r.error)
      summary = cliIssueLabel(summary) ?? summary
    if (
      emptyReply &&
      !r.dispatch &&
      r.state === '已中断' &&
      (stopped ||
        (summary === r.error &&
          /^(本步骤已达 |连续 [0-9]+ 分钟没有|工具运行超过 )/.test(summary)))
    )
      compactRun = r.id
    actions.push({ kind: 'step', label: '步骤详情', runId: r.id, title: '查看本步骤详情' })
  }

  if (unmergedIso) {
    actions.push({
      kind: 'unmerged',
      label: '未合入改动',
      runId: unmergedIso.id,
      title: '查看隔离步骤产生的未合入文件',
    })
  }
  if (
    !opts.changesBelow &&
    detail?.changes.length &&
    !actions.some((a) => a.kind === 'apply' || a.kind === 'diff' || a.kind === 'committedDiff')
  ) {
    actions.push({ kind: 'diff', label: '查看差异', title: '打开右侧改动列表' })
  }
  if (opts.paused) {
    actions.push({ kind: 'jump', label: '跳到底部', title: '滚到最新消息' })
  }

  let evidence = ''
  if (!opts.discussing && !detail?.warning && !task.proposal) {
    if (unmergedIso) evidence = '含未合入改动'
    else if (detail?.changes.length) {
      if (!opts.changesBelow) evidence = detail.changes.length + ' 个本地改动'
    } else if (task.commit) evidence = '本地提交 ' + task.commit.slice(0, 8)
    else evidence = detail ? '无本地改动' : '未核对改动'
  }

  const pending = artifacts.length > 0 && latest.some((r) => r.state !== '已完成')
  return {
    tone,
    badge,
    summary,
    evidence: pending ? [evidence, '文件待核对'].filter(Boolean).join(' · ') : evidence,
    pendingFiles: pending,
    compactRun,
    actions,
    artifacts,
  }
}
