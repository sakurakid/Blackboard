import {
  edits,
  emptyTestLabel,
  lastError,
  packageFile,
  taskFlags,
  type Detail,
  type Run,
  type Task,
} from '../shared'
import { extractLocalOutputs } from './output-links'

export type ArtifactLink = {
  kind: 'package' | 'file'
  runId: string
  target: string
  label: string
}

export type TriageAction =
  | {
      kind: 'diff' | 'apply' | 'committedDiff' | 'test' | 'refresh' | 'jump'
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
}

function latestTurnRuns(task: Task): Run[] {
  const last = task.runs.at(-1)
  if (!last) return []
  return last.dispatch ? task.runs.filter((r) => r.dispatch?.id === last.dispatch!.id) : [last]
}

function baseName(target: string) {
  return target.split(/[\\/]/).filter(Boolean).at(-1) || target
}

function oneLine(text: string, limit = 72) {
  const clean = text.replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim()
  return clean.length > limit ? clean.slice(0, limit - 1) + '…' : clean
}

// Surface at most one package (.zip/.exe/...) and one companion file from the
// latest turn's non-isolated runs, newest first. Companion .sha256 files are
// verified inside PackagePreview, so skip them when picking the file shortcut.
export function extractArtifacts(
  task: Task,
  detail: Detail | undefined,
  discussing: boolean,
): ArtifactLink[] {
  if (discussing || task.closed || !task.runs.length) return []
  const turnRuns = latestTurnRuns(task).filter((r) => !r.isolated)
  const runs = turnRuns.filter((r) => !!r.answer)
  let pack: ArtifactLink | undefined
  let file: ArtifactLink | undefined
  for (let i = runs.length - 1; i >= 0 && (!pack || !file); i--) {
    const run = runs[i]
    for (const target of extractLocalOutputs(run.answer)) {
      if (packageFile.test(target)) {
        if (!pack) pack = { kind: 'package', runId: run.id, target, label: baseName(target) }
      } else if (!/\.sha256$/i.test(target)) {
        if (!file) file = { kind: 'file', runId: run.id, target, label: baseName(target) }
      }
      if (pack && file) break
    }
  }
  // Interrupted runs clear r.answer in the worker, so recover generated
  // packages and readable deliverables from the current worktree changes.
  if ((!pack || !file) && detail?.changes?.length) {
    const anchorId = turnRuns.at(-1)?.id ?? task.id
    for (const c of detail.changes) {
      if (c.kind === 'D') continue
      if (!pack && packageFile.test(c.path)) {
        pack = { kind: 'package', runId: anchorId, target: c.path, label: baseName(c.path) }
      } else if (!file && /\.(?:md|markdown|txt|html?|pdf)$/i.test(c.path)) {
        file = { kind: 'file', runId: anchorId, target: c.path, label: baseName(c.path) }
      }
      if (pack && file) break
    }
  }
  return [pack, file].filter((x): x is ArtifactLink => !!x)
}

export function latestPackage(
  task: Task,
  detail: Detail | undefined,
  discussing: boolean,
): ArtifactLink | undefined {
  if (discussing || task.closed || task.runs.some((r) => r.state === '执行中')) return undefined
  const latest = latestTurnRuns(task).filter((r) => !r.isolated)
  if (!latest.length || latest.some((r) => r.state !== '已完成')) return undefined
  return extractArtifacts(task, detail, discussing).find((x) => x.kind === 'package')
}

export function triageState(
  task: Task,
  detail: Detail | undefined,
  opts: { discussing: boolean; running: boolean; paused: boolean; statusText: string },
): TriageInfo | undefined {
  if (opts.running || !taskFlags(opts.statusText).blocked) return undefined
  const latest = latestTurnRuns(task)
  const unmergedIso = latest.find((r) => r.isolated && r.files?.length)
  const err = lastError(task)
  const r = err || task.runs.at(-1)
  const artifacts = extractArtifacts(task, detail, opts.discussing)
  const actions: TriageAction[] = []

  let tone: 'red' | 'gold' = 'gold'
  let badge = opts.statusText
  let summary = ''

  if (detail?.warning) {
    tone = 'gold'
    badge = '待核对'
    summary = oneLine(detail.warning)
    actions.push({ kind: 'refresh', label: '重新检查', title: '重新检查工作目录状态' })
  } else if (task.proposal) {
    tone = 'gold'
    badge = '待写入'
    summary = edits(task.proposal).length + ' 个文件建议待写入工作区'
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
      summary = '命令退出码为 0，未证实测试通过'
    } else if (task.test.state === '已中断') {
      tone = 'gold'
      badge = '已中断'
      summary = '测试已中断，结果未完成'
    } else {
      const empty = emptyTestLabel(task.test)
      tone = 'red'
      badge = empty || '测试失败'
      summary = empty
        ? empty === '部分未实测'
          ? '存在未实测的测试用例'
          : '未运行到有效测试用例'
        : task.test.missingDependency
          ? '缺少测试依赖：' + oneLine(task.test.missingDependency, 32)
          : task.test.evidence?.counts
            ? oneLine('测试未通过 · ' + task.test.evidence.counts)
            : '测试未通过，请查看日志'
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
  } else if (r && r.state !== '已完成') {
    tone = r.state === '失败' ? 'red' : 'gold'
    badge = r.state
    summary =
      r.state === '已中断'
        ? r.error
          ? oneLine(r.error)
          : '执行已中断，可核对已有产物或重试'
        : r.error
          ? oneLine(r.error)
          : '执行失败，请查看步骤详情'
    actions.push({ kind: 'step', label: '步骤详情', runId: r.id, title: '查看本步骤详情' })
  } else {
    summary = badge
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
    detail?.changes.length &&
    !actions.some((a) => a.kind === 'apply' || a.kind === 'diff' || a.kind === 'committedDiff')
  ) {
    actions.push({ kind: 'diff', label: '查看差异', title: '打开右侧改动列表' })
  }
  if (opts.paused) {
    actions.push({ kind: 'jump', label: '跳到底部', title: '滚到最新消息' })
  }

  const evidence = opts.discussing
    ? '仅讨论 · 无本地改动'
    : detail?.warning
      ? '工作区待核对'
      : unmergedIso
        ? '含未合入改动'
        : detail?.changes.length
          ? detail.changes.length + ' 个本地改动'
          : task.commit
            ? '本地提交 ' + task.commit.slice(0, 8)
            : task.proposal
              ? '尚未写入工作区'
              : !detail
                ? '未核对改动'
                : '无本地改动'

  return { tone, badge, summary, evidence, actions, artifacts }
}
