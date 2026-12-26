import React from 'react'
import {
  Check,
  ChevronRight,
  CircleAlert,
  ExternalLink,
  GitFork,
  GitMerge,
  Circle,
  FileDiff,
  FlaskConical,
  GitCommitHorizontal,
  Loader,
  Terminal,
} from 'lucide-react'
import { sender } from '../partner'
import { names, type Task, type Run } from '../shared'
import { Logo } from './pickers'
import './progress.css'

const stepHint =
  '在子窗口查看 · 按住 ' +
  (navigator.platform.includes('Mac') ? 'Option' : 'Alt') +
  ' 点击定位回复'

const snippet = (text: string) =>
  text
    .replace(/[*#\x60]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
const time = (date: string) => date.split(' ').at(-1)?.slice(0, 5)
function turnDate(first: Run) {
  const started = first.dispatch?.planner?.startedAt
  return started ? new Date(started).toLocaleString('zh-CN', { hour12: false }) : first.time
}
function duration(from?: number, to?: number) {
  if (!from || !to) return ''
  const seconds = Math.max(0, Math.round((to - from) / 1000))
  if (seconds < 60) return seconds + ' 秒'
  return Math.floor(seconds / 60) + ' 分 ' + (seconds % 60) + ' 秒'
}
function workLabel(r: Run) {
  if (r.recovery && r.state === '执行中') return '正在接力处理冲突'
  if (!r.isolated && r.state === '已完成' && r.files?.length) {
    if (r.recovery) return '已接力解决冲突'
    if (r.mergedFiles?.length) return '已自动合并 · ' + r.mergedFiles.length + ' 个文件'
  }
  if (r.state === '执行中') return r.actions?.at(-1) || (r.planning ? '理解需求' : '处理中')
  if (r.files?.length) return (r.isolated ? '未合入 · ' : '') + r.files.length + ' 个文件'
  if (r.mode === '修改' && r.files && r.state === '已完成') return '无文件改动'
  return r.state === '已完成' ? '已回复' : r.state
}
function useClock(active: boolean) {
  const [, tick] = React.useReducer((n: number) => n + 1, 0)
  React.useEffect(() => {
    if (!active) return
    const timer = window.setInterval(tick, 1000)
    return () => window.clearInterval(timer)
  }, [active])
  return Date.now()
}

type Plan = NonNullable<Run['dispatch']>
// Display the actual prerequisites, even when the model listed a dependent step first.
// Joining steps by array position would mix up concurrently finishing runs.
function branches(plan: Plan) {
  if (!plan.planner) return [{ parents: [], children: plan.steps.map((_, index) => index) }]
  const remaining = plan.steps.map((step, index) => ({
    index,
    parents: (step.after ?? [])
      .map((id) => plan.steps.findIndex((s) => s.id === id))
      .filter((n) => n >= 0)
      .sort((a, b) => a - b),
  }))
  const result: { parents: number[]; children: number[] }[] = []
  const rendered = new Set<number>()
  while (remaining.length) {
    const next = remaining.find((s) => s.parents.every((i) => rendered.has(i))) ?? remaining[0]
    const children = remaining
      .filter((s) => s.parents.join(',') === next.parents.join(','))
      .map((s) => s.index)
    result.push({ parents: next.parents, children })
    for (const index of children) {
      rendered.add(index)
      remaining.splice(
        remaining.findIndex((s) => s.index === index),
        1,
      )
    }
  }
  return result
}

function Turn({
  runs,
  recent,
  jump,
}: {
  runs: Run[]
  recent: boolean
  jump: (id: string) => void
}) {
  const [open, toggle] = React.useState<boolean>()
  const first = runs[0],
    plan = first.dispatch
  const team = plan && (plan.planner || plan.steps.length > 1) ? plan : undefined
  const active = runs.some((r) => r.state === '执行中')
  const failed = runs.find((r) => r.state === '失败') || runs.find((r) => r.state === '已中断')
  const now = useClock(active)
  const start = plan?.planner?.startedAt ?? first.startedAt
  const end = active ? now : Math.max(...runs.map((r) => r.finishedAt || 0))
  const elapsed = duration(start, end)
  const leader = plan?.planner?.provider || first.provider
  const prompt = snippet(plan?.message || first.prompt)
  const expanded = open ?? (recent || active)
  const byIndex = new Map(runs.map((r) => [r.dispatch?.index, r]))
  const done = runs.filter((r) => r.state === '已完成').length
  const phase =
    failed && !active
      ? failed.state
      : team
        ? done + ' / ' + team.steps.length
        : first.native
          ? workLabel(first)
          : !active
            ? '已回复'
            : first.preview
              ? '正在输出'
              : first.planning
                ? '理解需求'
                : '回复中'
  const labels =
    plan?.steps.map(({ provider }, i, all) => {
      const repeated = all.some((s, j) => j !== i && s.provider === provider)
      return names[provider] + (repeated ? ' · ' + (i + 1) : '')
    }) ?? []
  return (
    <div className={'moment turn' + (active ? ' in-flight' : '')}>
      <span className="point">
        <Logo p={leader} />
      </span>
      <button
        className="moment-title"
        title={!team && first.native ? [prompt, phase, stepHint].join('\n') : prompt}
        aria-expanded={team ? expanded : undefined}
        onClick={(event) =>
          team
            ? toggle(!expanded)
            : first.native && !event.altKey
              ? window.desk.openRun(first.id)
              : jump(first.id)
        }
      >
        <b className="ellipsis">
          {plan?.direct
            ? plan.direct.kind === 'partner'
              ? sender(first)
              : plan.direct.kind === 'review'
                ? names[leader] + ' 审阅'
                : plan.direct.kind === 'synthesis'
                  ? names[leader] + ' 综合'
                  : '分别回答'
            : team
              ? plan?.planner
                ? names[leader] + ' 分工'
                : '顺序接力'
              : names[leader]}
        </b>
        {active ? (
          <Loader className="spin blue" />
        ) : failed ? (
          <CircleAlert className="gold" />
        ) : null}
        <span className={'grow ellipsis phase ' + (failed ? 'gold' : active ? 'blue' : '')}>
          {phase}
        </span>
        {elapsed && <small>{elapsed}</small>}
        <small>{time(turnDate(first))}</small>
        {!team && first.native ? (
          <ExternalLink />
        ) : (
          <ChevronRight className={team && expanded ? 'unfold' : ''} />
        )}
      </button>
      <div className="brief" title={prompt}>
        {prompt}
      </div>
      {plan && team && expanded && (
        <div className="work">
          {branches(plan).map(({ parents, children }) => {
            const upstream = parents.map((i) => labels[i]).join('、')
            const pending = parents.some((i) => byIndex.get(i)?.state !== '已完成')
            return (
              <React.Fragment key={children[0]}>
                {plan.planner && (parents.length > 0 || children.length > 1) && (
                  <div className="relation">
                    {parents.length ? <GitMerge /> : <GitFork />}
                    <span className="ellipsis" title={upstream}>
                      {parents.length ? (pending && !failed ? '等待 ' : '接续 ') + upstream : ''}
                    </span>
                    {children.length > 1 && (parents.length ? ' · 并行' : '并行')}
                  </div>
                )}
                {children.map((index) => {
                  const { provider, instruction } = plan.steps[index],
                    r = byIndex.get(index)
                  const busy = r?.state === '执行中',
                    ok = r?.state === '已完成'
                  const step = plan.steps[index]
                  const consult = plan.steps.find(
                    (s) => s.advice && s.after?.includes(step.id || ''),
                  )
                  const resumed = plan.steps.find(
                    (s) => s.advice && step.after?.includes(s.id || ''),
                  )
                  const label =
                    r?.native && (busy || r.files)
                      ? workLabel(r)
                      : consult
                        ? '向 ' + names[consult.provider] + ' 提问'
                        : step.advice
                          ? '回答 ' + upstream + ' 的问题'
                          : resumed
                            ? '根据 ' + names[resumed.provider] + ' 的回答继续'
                            : r?.files?.length
                              ? r.files.join('、')
                              : instruction.trim() !== plan.message.trim()
                                ? snippet(instruction)
                                : busy
                                  ? '回复中'
                                  : ok
                                    ? '已回复'
                                    : ''
                  return (
                    <button
                      className="substep"
                      key={index}
                      disabled={!r}
                      onClick={(event) =>
                        r && (event.altKey ? jump(r.id) : window.desk.openRun(r.id))
                      }
                      title={[
                        r ? stepHint : '',
                        instruction,
                        step.files?.length ? '计划修改 ' + step.files.join('、') : '',
                        r?.native ? label : '',
                        r?.native ? r.files?.join('、') : '',
                        r?.error,
                      ]
                        .filter(Boolean)
                        .join('\n')}
                    >
                      <Logo p={provider} />
                      {r && <ExternalLink className="popout-sign" />}
                      <b>{labels[index]}</b>
                      <span className="grow ellipsis">
                        {step.readonly && !label.startsWith('只读') && '只读 · '}
                        {label}
                      </span>
                      {!r ? (
                        <small>{failed && !active ? '未执行' : '等待'}</small>
                      ) : !busy && !ok ? (
                        <small className="gold">{r.state}</small>
                      ) : (
                        <small>{duration(r.startedAt, busy ? now : r.finishedAt)}</small>
                      )}
                      {!r ? (
                        <Circle />
                      ) : busy ? (
                        <Loader className="spin blue" />
                      ) : ok ? (
                        <Check className="green" />
                      ) : (
                        <CircleAlert className="gold" />
                      )}
                    </button>
                  )
                })}
              </React.Fragment>
            )
          })}
        </div>
      )}
    </div>
  )
}

export function Progress({
  t,
  jump,
  files,
  test,
}: {
  t: Task
  jump: (id: string) => void
  files: () => void
  test: () => void
}) {
  const groups = new Map<string, Run[]>()
  for (const r of t.runs) {
    const key = r.dispatch?.id ?? r.id
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(r)
  }
  const recent = t.runs.at(-1)
  const members = new Set(
    t.runs.flatMap((r) =>
      r.dispatch?.planner ? [r.dispatch.planner.provider, r.provider] : [r.provider],
    ),
  )
  const results = t.events.filter((x) =>
    /  (已合并到 |合并失败|合并已停止|已撤回 ·|已提交本地分支|项目测试 ·|已按预览写入 |继续未完成的工作 · )/.test(
      x,
    ),
  )
  const latestTest = results.findIndex((x) => x.includes('  项目测试 ·'))
  const items = [
    ...results.map((entry, i) => {
      const [date, ...rest] = entry.split('  ')
      const event = rest.join('  ')
      const resumed = event.startsWith('继续未完成的工作 · ')
      const merged = event.startsWith('已合并到 ')
      const merge = merged || event.startsWith('合并失败') || event.startsWith('合并已停止')
      const isTest = event.startsWith('项目测试'),
        commit = event.startsWith('已提交')
      const label = merge
        ? event
        : event.startsWith('已撤回 · ')
          ? '撤回 ' + event.slice(6).split('、').length + ' 个文件'
          : resumed
            ? event.slice('继续未完成的工作 · '.length).replace(/^沿用 /, '重试 · 沿用 ')
            : isTest
              ? event.replace('项目测试 · ', '').replace(/^JUnit 4 .* · /, 'JVM 单测 · ')
              : commit
                ? '本地提交 ' + event.split(' · ').at(-1)
                : '写入 ' + event.slice('已按预览写入 '.length).split('、').length + ' 个文件'
      const action =
        resumed || merge
          ? undefined
          : isTest
            ? i === latestTest && t.test
              ? test
              : undefined
            : files
      return {
        date,
        key: entry + i,
        body: (
          <div className="moment minor">
            <span
              className={
                'point ' +
                (resumed
                  ? 'blue'
                  : (merge && !merged) || (isTest && !event.endsWith('通过'))
                    ? 'gold'
                    : 'green')
              }
            >
              {resumed || merge ? (
                <GitMerge />
              ) : commit ? (
                <GitCommitHorizontal />
              ) : isTest ? (
                <FlaskConical />
              ) : (
                <FileDiff />
              )}
            </span>
            <button className="moment-title" onClick={action} disabled={!action} title={event}>
              <span className="grow ellipsis">{label}</span>
              <small>{time(date)}</small>
            </button>
          </div>
        ),
      }
    }),
    ...Array.from(groups, ([key, runs]) => ({
      key,
      date: turnDate(runs[0]),
      body: <Turn runs={runs} recent={runs.at(-1) === recent} jump={jump} />,
    })).reverse(),
  ].sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
  return (
    <section className="progress">
      <div className="row recap">
        <span className="grow">
          <b>协作记录</b>
          <small>
            {groups.size} 条消息 · {t.runs.filter((x) => x.state === '已完成').length} 次回复
          </small>
        </span>
        {Array.from(members, (p) => (
          <span className="avatar" key={p} title={names[p]}>
            <Logo p={p} />
          </span>
        ))}
      </div>
      {!items.length && <p className="quiet">发送消息后，在这里查看各模型的工作和结果。</p>}
      {items.map(({ date, key, body }, i) => {
        const day = date.split(' ')[0]
        return (
          <React.Fragment key={key}>
            {items[i - 1]?.date.split(' ')[0] !== day && (
              <div className="day">
                {day === new Date().toLocaleDateString('zh-CN') ? '今天' : day}
              </div>
            )}
            {body}
          </React.Fragment>
        )
      })}
      <details className="raw">
        <summary>
          <Terminal />
          原始日志
          <ChevronRight />
        </summary>
        {t.events.map((x, i) => (
          <p key={i}>{x}</p>
        ))}
      </details>
    </section>
  )
}
