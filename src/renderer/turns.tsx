import { reviewRole, reviewStatus } from '../direct'
import { displaySender, sender } from '../partner'
import React, { useEffect, useRef, useState } from 'react'
import {
  ArrowUp,
  CornerDownRight,
  ChevronDown,
  Check,
  Layers,
  Files,
  ExternalLink,
  CircleAlert,
  ScanEye,
  Pin,
} from 'lucide-react'
import {
  names,
  dualReview,
  reviewerName,
  type AnswerSource,
  type Task,
  type Run,
} from '../shared'
import { StepChanges, useStepHistory, type StepHistory } from './step-history'
import { sameAnswer } from './same-answer'
import { Opinion, QuoteButton } from './review-quote'
import { CopyText, PreviewImage, Rich } from './outputs'
import { longWorkReply, summary } from './formatting'
import { Logo } from './provider-logo'

function Question({ run }: { run: Run }) {
  const [expanded, expand] = useState(false)
  const source = run.dispatch?.direct?.source
  const automatic = run.dispatch?.direct?.defaultReview
  if (automatic && !run.attachments?.length) return null
  const text = automatic ? '' : run.dispatch?.message || run.prompt
  const long = text.length > 270 || text.split('\n').length > 6
  return (
    <div className="question">
      {run.quote && <Opinion quote={run.quote} />}
      {source && (
        <div className="source-heading">
          <CornerDownRight /> 沿 {names[source.provider]} 的回答继续
        </div>
      )}
      {run.attachments?.length ? (
        <div className="sent-images">
          {run.attachments.map((i) => (
            <PreviewImage key={i.src} {...i} />
          ))}
        </div>
      ) : null}
      {text && <div className={long && !expanded ? 'excerpt' : ''}>{text}</div>}
      {long && (
        <button className="unfold" onClick={() => expand(!expanded)}>
          {expanded ? '收起' : '展开全文'}
          <ChevronDown />
        </button>
      )}
    </div>
  )
}
function Time({ since }: { since: number }) {
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.floor((now - since) / 1000)
  return seconds >= 2 ? (
    <small>
      {seconds < 60 ? seconds + ' 秒' : Math.floor(seconds / 60) + ' 分 ' + (seconds % 60) + ' 秒'}
    </small>
  ) : null
}
function Working({ runs }: { runs: Run[] }) {
  const active = runs.filter((x) => x.state === '执行中' && !x.preview)
  if (active.some((r) => r.native))
    return (
      <div className="live-steps">
        {active.map((r) => {
          const action = r.recovery
            ? '正在接力处理冲突'
            : r.actions?.at(-1) || (r.planning ? '正在理解需求' : '正在处理项目')
          return (
            <button
              key={r.id}
              className="working row"
              id={'run-' + r.id}
              onClick={() => window.desk.openRun(r.id)}
              title={action + '\n在子窗口查看操作记录'}
            >
              <Logo p={r.provider} />
              {displaySender(r)}
              <span className="work-status ellipsis">{action}</span>
              <Time since={r.startedAt || Date.now()} />
              <ExternalLink />
            </button>
          )
        })}
      </div>
    )
  if (!active.length || active.every((r) => r.preview)) return null
  const first = active.find((r) => !r.preview)!
  const plan = first.dispatch
  const done = runs.filter((r) => r.state === '已完成').length
  const title = first.planning
    ? '正在理解需求'
    : plan?.direct?.kind === 'review'
      ? '正在只读审查'
      : active.length > 1
        ? '并行处理'
        : plan?.steps[plan.index].after?.length
          ? '接力处理'
          : first.mode === '修改'
            ? '正在准备改动'
            : '正在回复'
  return (
    <button
      className="working row"
      id={first.preview ? undefined : 'run-' + first.id}
      onClick={() => window.desk.openRun(first.id)}
      title="在子窗口查看执行详情"
    >
      <span className="row actors">
        {[...new Set(active.map((r) => r.provider))].map((p) => (
          <Logo key={p} p={p} />
        ))}
      </span>
      <span className="work-status">
        {[...new Set(active.map(displaySender))].join('、')} {title}
      </span>
      {plan && (
        <small>
          {done} / {plan.steps.length}
        </small>
      )}
      <Time since={plan?.planner?.startedAt || first.startedAt || Date.now()} />
      <ExternalLink />
    </button>
  )
}
type Pin = (id: string) => Promise<boolean>
// Only this button subscribes to busy / idle changes. A new request does
// not need to redraw every older turn to temporarily hide one action.
const PinAction = React.createContext<Pin | undefined>(undefined)

function PinAnswer({ id }: { id: string }) {
  const pin = React.useContext(PinAction)
  const [pinned, setPinned] = useState(false)
  if (!pin) return null
  return (
    <button
      title={pinned ? '已记到黑板' : '记到黑板'}
      onClick={async () => {
        if (pinned || !(await pin(id))) return
        setPinned(true)
        setTimeout(() => setPinned(false), 1600)
      }}
    >
      {pinned ? <Check className="green" /> : <Pin />}
    </button>
  )
}

type ChooseAnswer = (source: AnswerSource) => void
const AnswerChoices = React.createContext<
  | {
      answers?: AnswerSource[]
      selected?: string
      busy?: boolean
      choose: ChooseAnswer
    }
  | undefined
>(undefined)
function FollowAnswer({ run }: { run: Run }) {
  const actions = React.useContext(AnswerChoices)
  const source = actions?.answers?.find((x) => x.id === run.id)
  if (!source || !actions) return null
  const selected = actions.selected === source.id
  return (
    <button
      type="button"
      className="follow-answer"
      aria-label={'沿 ' + sender(run) + ' 的回答继续'}
      aria-pressed={selected}
      disabled={actions.busy}
      title={
        selected
          ? '取消选择，保留草稿'
          : '只引用原问题和这条回答，不重发上轮图片。选好接收者后再发送'
      }
      onClick={() => actions.choose(source)}
    >
      {selected ? <Check /> : <CornerDownRight />}
      {selected ? '已选这条' : '沿这条继续'}
    </button>
  )
}

const needsNavigation = (r: Run) =>
  r.answer.length >= 720 || r.answer.split('\n', 13).length === 13

const ReviewSnapshot = React.createContext<{ snapshot?: string; beforeCommit?: string }>({})
function ReviewBadge({ run, show }: { run: Run; show: (id: string) => void }) {
  const { snapshot, beforeCommit } = React.useContext(ReviewSnapshot)
  const role = reviewRole(run)
  if (!role) return <span className="role pair-role">执行</span>
  const state = reviewStatus(run, snapshot, beforeCommit)
  const label =
    state === 'before'
      ? '提交前' + role
      : state === 'stale'
        ? role + '针对旧版'
        : state === 'unknown'
          ? role + ' · 版本未确认'
          : '只读' + role
  const color =
    state === 'current' ? 'pair-role' : state === 'before' ? 'review-before' : 'review-wait'
  return (
    <button
      className={'review-badge role ' + color}
      title={
        (state === 'before' ? '这条意见针对本次提交前的改动。\n' : '') +
        '查看' +
        role +
        '要求和资料 · ' +
        run.model
      }
      onClick={() => show(run.id)}
    >
      <ScanEye aria-hidden="true" />
      {label}
    </button>
  )
}

function Answer({
  taskId,
  run,
  show,
  grouped,
  compact,
  records,
}: {
  taskId: string
  run: Run
  records?: React.ReactNode
  show: (id: string) => void
  grouped?: boolean
  compact?: boolean
}) {
  const [expanded, expand] = useState(false)
  const answer = run.native ? run.answer : summary(run.answer)
  const prefix = '**' + sender(run) + '：**'
  const text =
    run.preview ||
    (answer.startsWith(prefix) && !/\n\s*\*\*[^*]+[：:]/.test(answer)
      ? answer.slice(prefix.length).trim()
      : answer)
  const complete = run.state === '已完成' && !run.preview && !run.isolated && !!text
  const quotable = complete && !!run.reviewedVersion && !!reviewRole(run)
  const error = !compact && run.error
  const continuation = run.dispatch?.direct?.kind === 'compare' && run.state === '已完成' && (
    <FollowAnswer run={run} />
  )
  const applied = !run.native && /（已写入 ([^\n]+)）$/.exec(run.answer)
  const long =
    !run.preview &&
    run.native &&
    (grouped || !!run.files?.length) &&
    longWorkReply(text)
  return (
    <section
      className={compact ? 'message compact-stop' : 'message'}
      id={'run-' + run.id}
      data-review={quotable ? run.id : undefined}
      data-discussion={complete && run.mode === '讨论' ? run.id : undefined}
    >
      <div className="by row">
        <Logo p={run.provider} />
        <b
          className="ellipsis"
          title={
            dualReview(run.dispatch?.direct)
              ? [run.model, run.accountLabel || run.account].filter(Boolean).join(' · ')
              : run.model
          }
        >
          {displaySender(run)}
        </b>
        {(run.dispatch?.direct?.kind === 'review' || run.dispatch?.direct?.kind === 'pair') && (
          <ReviewBadge run={run} show={show} />
        )}
        {run.files?.length && !run.native ? (
          <span title={run.files.join('、')} className="role ellipsis">
            {run.files.join('、')}
          </span>
        ) : null}
        {run.preview && <small title="仍在执行，结束前内容可能改变">预览</small>}
        <small title={run.time}>{run.time.split(' ').at(-1)?.slice(0, 5)}</small>
      </div>
      <div className={'answer' + (run.preview ? ' streaming' : '')}>
        {text && (
          <div className={long && !expanded ? 'excerpt' : ''}>
            <Rich text={text} runId={run.id} task={complete ? taskId : undefined} />
          </div>
        )}
        {long && (
          <button className="unfold" aria-expanded={expanded} onClick={() => expand(!expanded)}>
            {expanded ? '收起' : '展开回复'}
            <ChevronDown />
          </button>
        )}
        {run.images?.map((img, i) => (
          <PreviewImage key={i} {...img} />
        ))}
        {error && (
          <div className={run.state === '失败' ? 'issue failed' : 'issue'}>
            <CircleAlert />
            {error}
          </div>
        )}
        {!grouped && applied && (
          <small className="applied-files">
            <Check />
            已写入 {applied[1]}
          </small>
        )}
        {!run.native && !grouped && run.answer.endsWith('（已放弃，未写入）') && (
          <small>已放弃，未写入</small>
        )}
      </div>
      {records}
      <div className="row msg-tools">
        {!run.dispatch && (run.state === '失败' || run.state === '已中断') && <RecallSlot />}
        {text && <CopyText title="复制回复" text={text} />}
        {quotable && <QuoteButton id={run.id} />}
        {continuation}
        <div className={compact ? 'row' : 'row reply-extra'}>
          {text && !run.isolated && run.state === '已完成' && <PinAnswer id={run.id} />}
          {!compact && (
            <button title="在子窗口查看" onClick={() => window.desk.openRun(run.id)}>
              <ExternalLink />
            </button>
          )}
          <button title="发送时的上下文" onClick={() => show(run.id)}>
            {compact ? (
              <>
                <Files />
                提问资料
              </>
            ) : (
              <Layers />
            )}
          </button>
        </div>
      </div>
    </section>
  )
}
// Composer edits can change the next action without re-rendering long answers.
const RecallAction = React.createContext<React.ReactNode>(null)
function RecallSlot() {
  return React.useContext(RecallAction)
}
const SummaryAction = React.createContext<React.ReactNode>(null)
function SummarySlot() {
  return React.useContext(SummaryAction)
}

function ComparisonLinks({ finished, summary }: { finished: Run[]; summary: boolean }) {
  const first = finished[0]
  const hasQuestion = !first.dispatch?.direct?.defaultReview || !!first.attachments?.length
  const title = summary ? sender : reviewerName
  function jump(button: HTMLButtonElement, id?: string) {
    const turn = button.closest('article')
    const target = id
      ? document.getElementById('run-' + id)
      : turn?.querySelector<HTMLElement>('.question')
    if (!target || !turn?.contains(target)) return
    target.tabIndex = -1
    target.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'start', inline: 'nearest' })
  }

  return (
    <nav className="compare-links row" aria-label="本轮回答导航">
      {hasQuestion && (
        <>
          <button onClick={(e) => jump(e.currentTarget)} title="回到本轮问题">
            <ArrowUp />
            原问题
          </button>
          <span className="divider" />
        </>
      )}
      {finished.map((r) => (
        <button
          key={r.id}
          title={'跳到 ' + title(r) + ' 的回答'}
          aria-controls={'run-' + r.id}
          onClick={(e) => jump(e.currentTarget, r.id)}
        >
          <Logo p={r.provider} />
          {title(r)}
        </button>
      ))}
      {summary && <SummarySlot />}
    </nav>
  )
}

function Turn({
  runs,
  show,
  compact,
  history,
}: {
  runs: Run[]
  history: StepHistory
  show: (id: string) => void
  compact: boolean
}) {
  const first = runs[0]
  const dispatch = first.dispatch
  const active = runs.some((r) => r.state === '执行中')
  const failure = runs.find((r) => r.state === '失败') || runs.find((r) => r.state === '已中断')
  const finished = runs.filter((r) => r.state === '已完成')
  const comparison = !active && dispatch?.direct?.kind === 'compare'
  const dual = dualReview(dispatch?.direct)
  const links =
    !active && (comparison || dual) && finished.length >= 2 && finished.some(needsNavigation)
  const native = runs.some((r) => r.native)
  const writers = native && !active ? runs.filter((r) => r.native && r.files?.length) : []
  const grouped =
    !dual &&
    dispatch &&
    dispatch.steps.length > 1 &&
    (native ? active || !!failure || runs.some((r) => r.files?.length) : first.mode === '修改')
  const records = writers.length ? (
    <StepChanges
      key={history.task}
      runs={writers}
      history={history}
      grouped={runs.length > 1}
    />
  ) : null
  const outcome = runs.at(-1)!.answer
  const applied = !native && /（已写入 ([^\n]+)）$/.exec(outcome)
  const exchanges = dispatch?.steps.filter((s) => s.advice) ?? []
  const consultation = finished.filter((r) => {
    const step = dispatch?.steps[r.dispatch!.index]
    return step?.advice || exchanges.some((s) => s.after?.includes(step?.id || ''))
  })
  const collapsed = grouped
    ? active || failure
      ? finished
      : finished.filter((r) => {
          if (!native) return !r.files?.length && r !== runs.at(-1)
          const step = dispatch.steps[r.dispatch!.index]
          return (
            !r.images?.length &&
            (dispatch.planner
              ? dispatch.steps.some((next) => next.after?.includes(step.id || ''))
              : r !== runs.at(-1))
          )
        })
    : consultation
  const answers = runs.filter((r) => !collapsed.includes(r) && (r.preview || r.state !== '执行中'))
  return (
    <article
      className={
        grouped
          ? 'turn batch'
          : dispatch?.direct?.kind === 'compare' || dual
            ? 'turn separate'
            : 'turn'
      }
    >
      <Question run={first} />
      {links && <ComparisonLinks finished={finished} summary={comparison} />}
      {collapsed.length > 0 && (
        <details className="work-summary">
          <summary className="row">
            <span className="row actors">
              {[...new Set(collapsed.map((r) => r.provider))].map((p) => (
                <Logo key={p} p={p} />
              ))}
            </span>
            {dispatch?.direct?.kind === 'pair'
              ? '查看 ' + sender(first) + ' 的执行记录'
              : consultation.length && !grouped
                ? '查看模型间的问答'
                : active || failure
                  ? collapsed.length + ' 项已完成'
                  : finished.some((r) => r.recovery && !r.isolated)
                    ? '已接力解决冲突'
                    : finished.some((r) => r.mergedFiles?.length && !r.isolated)
                      ? '已自动合并'
                      : '查看中间步骤'}
            <ChevronDown />
          </summary>
          {collapsed.map((r) => (
            <Answer
              key={r.id}
              taskId={history.task}
              run={r}
              show={show}
              grouped={!!grouped}
            />
          ))}
        </details>
      )}
      {answers.map((r) => (
        <Answer
          key={r.id}
          taskId={history.task}
          run={r}
          show={show}
          grouped={!!grouped}
          compact={compact}
          records={compact ? records : undefined}
        />
      ))}
      {grouped && applied && (
        <small className="applied-files">
          <Check />
          已写入 {applied[1]}
        </small>
      )}
      {!native && grouped && outcome.endsWith('（已放弃，未写入）') && (
        <small>已放弃，未写入</small>
      )}
      {active && <Working runs={runs} />}
      {first.reviewGap && (
        <small className="turn-note review-wait">待复核 · {first.reviewGap}</small>
      )}
      {!compact && records}
      {failure && !active && !compact && (dispatch || native) && (
        <small className="turn-note">
          {native
            ? runs.some((r) => !r.isolated && r.files?.length)
              ? '任务分支上的改动已保留。'
              : ''
            : first.mode === '修改'
              ? '本轮未写入文件。'
              : ''}
          {dispatch && runs.length < dispatch.steps.length ? '剩余步骤未执行。' : ''}
        </small>
      )}
      {comparison && !links && <SummarySlot />}
    </article>
  )
}
export function commitAnchor(task: Task) {
  return (
    task.commitRunId ||
    task.runs
      .filter(
        (r) =>
          r.mode === '修改' &&
          (r.native ? r.files?.length && !r.isolated : /（已写入 /.test(r.answer)),
      )
      .at(-1)?.id
  )
}
// Live previews preserve references. A new turn can clone all older replies.
const MemoTurn = React.memo(
  Turn,
  (a, b) =>
    a.history === b.history &&
    a.show === b.show &&
    a.compact === b.compact &&
    a.runs.length === b.runs.length &&
    a.runs.every((r, i) => sameAnswer(r, b.runs[i])),
)

export function Turns({
  task,
  retain,
  compactRun,
  snapshot,
  beforeCommit,
  show,
  receipt,
  recall,
  summary,
  pin,
  answers,
  choose,
  busy,
}: {
  task: Task
  retain: StepHistory['retain']
  compactRun?: string
  snapshot?: string
  beforeCommit?: string
  show: (id: string) => void
  receipt: React.ReactNode
  recall?: React.ReactNode
  summary?: React.ReactNode
  pin?: Pin
  answers?: AnswerSource[]
  choose?: ChooseAnswer
  busy?: boolean
}) {
  // Input edits do not replace the snapshot. Reuse groups until the worker
  // sends a new runs array. Pin must always use the current task and draft.
  const history = useStepHistory(task.id, retain)
  const chooser = useRef(choose)
  const pinRef = useRef(pin)
  React.useLayoutEffect(() => {
    chooser.current = choose
    pinRef.current = pin
  }, [pin, choose])
  const selected = task.direct?.source?.id
  const choices = React.useMemo(
    () =>
      answers?.length
        ? { answers, selected, busy, choose: (s: AnswerSource) => chooser.current?.(s) }
        : undefined,
    [answers, selected, busy],
  )
  const pinCurrent = React.useCallback<Pin>(
    (id) => pinRef.current?.(id) ?? Promise.resolve(false),
    [],
  )
  const groups = React.useMemo(() => {
    const list: Run[][] = []
    for (const r of task.runs) {
      const prior = list.at(-1)
      if (prior && r.dispatch && prior[0].dispatch?.id === r.dispatch.id) prior.push(r)
      else list.push([r])
    }
    return list
  }, [task.runs])
  const review = React.useMemo(() => ({ snapshot, beforeCommit }), [snapshot, beforeCommit])
  const anchor = receipt && commitAnchor(task)
  return (
    <ReviewSnapshot.Provider value={review}>
      <PinAction.Provider value={pin ? pinCurrent : undefined}>
        <AnswerChoices.Provider value={choices}>
          {(!anchor || anchor === 'initial') && receipt}
          {groups.map((g) => (
            <React.Fragment key={g[0].dispatch?.planner?.id || g[0].dispatch?.id || g[0].id}>
              <SummaryAction.Provider value={g === groups.at(-1) ? summary : null}>
                <RecallAction.Provider value={g === groups.at(-1) ? recall : null}>
                  <MemoTurn
                    history={history}
                    runs={g}
                    show={show}
                    compact={g.length === 1 && g[0].id === compactRun}
                  />
                </RecallAction.Provider>
              </SummaryAction.Provider>
              {task.restored && (g[0].dispatch?.id || g[0].id) === task.restored.group && (
                <small className="restored" title={task.restored.files.join('\n')}>
                  已撤回本轮 {task.restored.files.length} 个文件的改动
                </small>
              )}
              {g.some((r) => r.id === anchor) && receipt}
            </React.Fragment>
          ))}
        </AnswerChoices.Provider>
      </PinAction.Provider>
    </ReviewSnapshot.Provider>
  )
}
