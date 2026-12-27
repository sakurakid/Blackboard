import { focusDecision, takesFocus } from '../review-focus'
import { pairOptions, reviewOptions, reviewPairs } from '../reviewers'
import {
  directKey,
  matchesAnswer,
  matchesComparison,
  recipientState,
  reviewRevision,
} from '../direct'
import React, { useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowDown,
  ArrowRight,
  ChevronDown,
  Check,
  RefreshCw,
  UsersRound,
  X,
} from 'lucide-react'
import {
  names,
  taskListVersion,
  dualReview,
  reviewerName,
  type Command,
  type TaskIdentity,
  providers,
  type Detail,
  type Provider,
  type Run,
  type Snapshot,
  type Task,
} from '../shared'
import { available, needsReselection } from './provider-settings'
import { Floating, Logo, type Act } from './pickers'
import { taskAgent } from './sidebar-info'
import { Rich } from './outputs'
import './collaboration.css'

export function shortcuts(db: Snapshot, task: Task) {
  const candidates = providers.filter(
    (p) =>
      available(db, p) &&
      (p !== 'google' ||
        task.provider !== p ||
        db.tools[p].catalog?.some((model) => model.id === task.modelId)),
  )
  const choices = candidates.filter((p) => !needsReselection(db, task, p))
  const followers = task.single ? choices.filter((p) => p === task.provider) : choices
  const lostAnswer = !!(task.direct?.source && !matchesAnswer(task.direct.source, db.detail))
  const source = db.detail?.comparison
  const synthesizers = source?.providers.filter((p) => choices.includes(p)) || []
  const revision = reviewRevision(task, db.detail)
  const reviewing = task.direct?.kind === 'review'
  const review = revision
    ? reviewOptions(task, db.detail, candidates, (p) => db.tools[p].catalog || [])
    : undefined
  const reviewCandidates = review?.choices || []
  const others = reviewCandidates.filter((p) => choices.includes(p))
  const writing = review?.authors.map((p) => names[p]).join('、')
  const attribution = writing
    ? writing + ' 参与写入' + (review?.unknown ? ' · 部分来源未知' : '')
    : '改动来源未记录'
  const project = db.projects.find((project) => project.id === task.pid)
  const pairs =
    project?.git && project.base && !task.closed && !task.single && task.access !== 'read'
      ? pairOptions(task, choices, (p) => db.tools[p].catalog || [])
      : []
  const allowed = !task.closed && !task.single && task.access !== 'write'
  const combinations =
    allowed &&
    !task.quote &&
    !task.heldDraft &&
    !task.proposal &&
    !db.detail?.changes.some((c) => c.kind === '?') &&
    others.length >= 2
      ? reviewPairs(task, others, (p) => db.tools[p].catalog || [])
      : []
  const dualIssue = !dualReview(task.direct)
    ? ''
    : !revision || task.direct?.revision !== revision
      ? '改动已变化，请取消后重新选择'
      : db.changedRecipients
        ? '型号或账号已变化，请取消后重新选择'
        : !combinations.some((row) => row.every((p) => task.direct!.providers.includes(p)))
          ? '两位审查人已不可用，请取消后重新选择'
          : ''
  return {
    combinations,
    dualIssue,
    unknown: !!review?.unknown,
    pairs,
    followers,
    lostAnswer,
    reviewCandidates,
    reviewers: others,
    attribution,
    authorSelected: !!(
      reviewing &&
      task.direct?.providers.some((p) => choices.includes(p) && !others.includes(p))
    ),
    synthesizers,
    synthesizer: synthesizers.includes(task.provider) ? task.provider : synthesizers[0],
    staleSource:
      lostAnswer ||
      !!dualIssue ||
      (task.direct?.kind === 'follow'
        ? !!db.changedRecipients
        : task.direct?.kind === 'pair'
          ? !!db.changedRecipients ||
            !pairs.some((row) => row.every((p, i) => p === task.direct!.providers[i]))
          : reviewing
            ? !revision || task.direct?.revision !== revision
            : task.direct?.kind === 'synthesis' &&
              (!matchesComparison(task.direct, source) || !!db.detail?.warning)),
    recipients:
      task.direct &&
      recipientState(
        task.direct,
        reviewing ? others : task.direct.kind === 'follow' ? followers : choices,
      ),
    compare: allowed && choices.length >= 2 ? choices : undefined,
    revision,
  }
}

export function TaskLogo({ task }: { task: Task }) {
  return taskAgent(task).compared ? (
    <UsersRound className="compared" role="img" aria-label="分别回答" />
  ) : null
}

export function FollowUp({
  task,
  comparison,
  synthesizer,
  synthesize,
  canDevelop,
  draft,
  busy,
  fill,
}: {
  task: Task
  comparison: Detail['comparison']
  synthesizer?: Provider
  synthesize: (provider: Provider) => void
  canDevelop: boolean
  draft: string
  busy: boolean
  fill: (text: string) => void
}) {
  const last = task.runs.at(-1)
  const occupied = !!draft || !!task.attachments?.length
  if (!comparison) {
    // A Git question is classed as a review even when it asks for no plan.
    if (
      !canDevelop ||
      occupied ||
      task.access === 'read' ||
      last?.mode !== '审阅' ||
      last.state !== '已完成' ||
      last.dispatch?.direct ||
      !/方案|计划|设计|实现思路|改造步骤|\b(plan|design)\b/i.test(
        last.dispatch?.message || last.prompt,
      )
    )
      return null
    return (
      <button
        className="apply-plan"
        disabled={busy}
        onClick={() => fill('请实现上面的方案，并验证改动。')}
      >
        按方案开发 <ArrowRight />
      </button>
    )
  }
  if (task.single || task.access === 'write') return null
  const blocked = task.attachments?.length
    ? '请先移除草稿中的图片'
    : !synthesizer
      ? '原参与者暂不可用'
      : ''
  const label =
    synthesizer && !blocked
      ? '交给 ' + names[synthesizer] + (draft.trim() ? ' · 带上草稿' : '')
      : blocked
  return (
    <div className="compare-follow row">
      <button
        type="button"
        aria-describedby="synthesis-recipient"
        disabled={busy || !!blocked}
        title={blocked || label + '，准备只读追问，确认后再发送'}
        onClick={() => synthesizer && synthesize(synthesizer)}
      >
        综合意见 <ArrowDown />
      </button>
      <small id="synthesis-recipient" className="ellipsis" title={label}>
        {label}
      </small>
      {comparison.excerpt && <small>长内容已摘录</small>}
    </div>
  )
}

export function Resume({
  confirm,
  task,
  db,
  draft,
  act,
  busy,
}: {
  confirm: (c: Command) => void
  task: Task
  db: Snapshot
  draft: string
  act: Act
  busy: boolean
}) {
  const [anchor, open] = useState<HTMLElement | null>(null)
  const dispatch = task.runs.at(-1)?.dispatch
  if (!dispatch?.planner && !dispatch?.direct) return null
  const follow = dispatch.direct?.kind === 'follow'
  const dual = dualReview(dispatch.direct)
  if (dual && (task.direct || task.heldDraft || task.single || task.proposal)) return null
  if (
    (task.single && !follow && !dispatch.direct?.reviewerKey) ||
    (task.direct?.source && directKey(task.direct) !== directKey(dispatch.direct))
  )
    return null
  const failed = task.runs.filter(
    (r) => r.dispatch?.id === dispatch.id && (r.state === '失败' || r.state === '已中断'),
  )
  if (!failed.length) return null
  if (dual && dispatch.direct) {
    const changed =
      failed.some((r) => r.reviewChanged) ||
      !dispatch.direct.revision ||
      reviewRevision(task, db.detail) !== dispatch.direct.revision
    const unavailable = db.changedReviewRetry || failed.some((r) => !available(db, r.provider))
    if (changed || unavailable)
      return (
        <div className="retry-actions row">
          <small className="gold" role="status">
            {changed ? '改动已变化，请重新审查' : '审查人已变化或不可用，请重新选择'}
          </small>
        </div>
      )
  }
  const onlyReview =
    !!dispatch.direct?.reviewerKey ||
    (dispatch.direct?.kind === 'pair' && failed.every((r) => r.dispatch?.index === 1))
  const conflict = failed.some((r) => r.conflicts?.length)
  const options = dispatch.direct
    ? []
    : failed
        .map((r) => ({
          run: r,
          replacements: providers.filter((p) => {
            const step = dispatch.steps[r.dispatch!.index]
            return (
              p !== r.provider &&
              !step.advice &&
              !step.consult?.includes(p) &&
              available(db, p) &&
              !needsReselection(db, task, p)
            )
          }),
        }))
        .filter((o) => o.replacements.length)
  const retry = async (run?: Run, provider?: Provider) => {
    open(null)
    const command: Command = {
      action: 'retry',
      id: task.id,
      value: dispatch.id,
      version: db.detail?.contextKey,
      provider,
      step: run?.id,
    }
    if (takesFocus(dispatch.direct)) {
      const project = db.projects.find((p) => p.id === task.pid)
      if (project && project.reviewFocus?.id !== dispatch.direct?.focusId) {
        command.reviewDecision = focusDecision(
          project,
          task.id,
          dispatch.direct,
          'retry',
          dispatch.id,
        )
        confirm(command)
        return
      }
    }
    await act(command)
  }
  return (
    <div className="retry-actions row">
      <button
        className={
          dual ? 'retry-step retry-dual' : onlyReview ? 'retry-step retry-review' : 'retry-step'
        }
        disabled={busy}
        onClick={() => retry()}
        title={
          dual
            ? '仅向未完成的审查人重发原始材料，不附其他意见和当前草稿'
            : onlyReview
              ? '保留执行结果，只请指定复核人重新核对同一版本'
              : follow
                ? '只用原来的回答和提问重试，不附本次草稿'
                : conflict
                  ? '保留已完成的改动，按顺序继续处理冲突文件'
                  : '沿用已完成的结果，使用各模型当前账号重试'
        }
      >
        <RefreshCw />
        {dual
          ? failed.length === 1
            ? '只重试 ' + reviewerName(failed[0])
            : '重试两位审查人'
          : onlyReview
            ? '只重试复核'
            : follow
              ? '重试追问 · ' + names[failed[0].provider]
              : conflict
                ? '按顺序重试'
                : '重试未完成的步骤'}
      </button>
      {!!options.length && (
        <button
          className="change-agent"
          disabled={busy}
          aria-haspopup="dialog"
          aria-expanded={!!anchor}
          onClick={(e) => open(anchor ? null : e.currentTarget)}
        >
          换模型重试 <ChevronDown />
        </button>
      )}
      {anchor &&
        createPortal(
          <Floating anchor={anchor} close={() => open(null)}>
            <div className="retry-menu">
              {options.map(({ run, replacements }, i) => (
                <section key={run.id}>
                  <div className="row">
                    <Logo p={run.provider} />
                    <b>{names[run.provider]}</b>
                    <span className="ellipsis" title={run.prompt}>
                      {run.prompt}
                    </span>
                  </div>
                  {replacements.map((p, j) => (
                    <button key={p} autoFocus={!i && !j} onClick={() => retry(run, p)}>
                      <Logo p={p} />
                      改派给 {names[p]}
                    </button>
                  ))}
                </section>
              ))}
              <small>
                {conflict ? '按顺序重试，保留已完成的改动' : '仅替换所选步骤，继续未完成的工作'}
              </small>
            </div>
          </Floating>,
          document.body,
        )}
    </div>
  )
}

export function Board({
  task,
  log,
  notes,
  select,
  edit,
}: {
  task: Task
  log: string
  notes: boolean
  select: (notes: boolean) => void
  edit?: () => void
}) {
  return (
    <div className="board-panel">
      <div className="board-bar row">
        <button className={notes ? 'active' : ''} onClick={() => select(true)} title="issue.md">
          任务约束
        </button>
        <button
          className={!notes ? 'active' : ''}
          onClick={() => select(false)}
          title="thread-log.md"
        >
          对话记录
        </button>
        <span className="grow" />
        {notes && edit && <button onClick={edit}>编辑</button>}
      </div>
      {notes ? (
        <>
          <small>这里的内容会随每轮消息发送。</small>
          {task.board ? (
            <Rich text={task.board} runId={task.id} />
          ) : (
            <p className="muted">在回复上点「记到黑板」，或直接编辑任务约束。</p>
          )}
        </>
      ) : (
        <pre>{log || '执行完成后会在这里记录对话。'}</pre>
      )}
    </div>
  )
}

export function Rename({
  task,
  act,
  close,
}: {
  task: TaskIdentity
  act: Act
  close: () => void
}) {
  const [name, setName] = useState(task.title)
  const [version] = useState(() => taskListVersion(task))
  const composing = React.useRef(false)
  return (
    <form
      className="row rename-task"
      onSubmit={async (e) => {
        e.preventDefault()
        if (composing.current) return
        if (
          name.trim() &&
          (await act({ id: task.id, action: 'rename', value: name.trim(), version }))
        )
          close()
      }}
    >
      <input
        autoFocus
        aria-label="任务名称"
        maxLength={120}
        value={name}
        onCompositionStart={() => {
          composing.current = true
        }}
        onCompositionEnd={() => {
          composing.current = false
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.repeat || e.ctrlKey || e.metaKey)) e.preventDefault()
        }}
        onFocus={(e) => e.target.select()}
        onChange={(e) => setName(e.target.value)}
      />
      <button disabled={!name.trim()} type="submit" title="保存名称">
        <Check />
      </button>
      <button type="button" title="取消" onClick={close}>
        <X />
      </button>
    </form>
  )
}
