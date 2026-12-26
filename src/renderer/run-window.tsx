import { sender } from '../partner'
import React, { useState, useEffect } from 'react'
import { type RunView, names } from '../shared'
import { Logo } from './pickers'
import { PreviewImage, summary } from './turns'
import { RefreshQueue } from './refresh'
import { Rich } from './outputs'
import { Check, CircleAlert, FileDiff, Loader, Terminal } from 'lucide-react'

function diffLines(diff: string) {
  const lines = diff.split('\n')
  const start = lines.findIndex((line) => line.startsWith('@@ '))
  return start < 0 ? lines : lines.slice(start)
}

export function RunWindow() {
  const [view, set] = useState<RunView>()
  const [selected, select] = useState(location.hash.slice(5))
  const [error, fail] = useState('')
  useEffect(() => {
    let disposed = false
    const updates = new RefreshQueue(() =>
      window.desk
        .inspect()
        .then((v) => {
          if (!disposed) {
            set(v)
            fail('')
            document.title = v.title
          }
        })
        .catch(() => {
          if (!disposed) fail('本轮暂时不可用')
        }),
    )
    const off = window.desk.subscribe(updates.request)
    updates.request()
    return () => {
      disposed = true
      updates.begin()
      off()
    }
  }, [])
  if (!view || error) return <p className="pad">{error || '正在读取进展…'}</p>
  const { runs, changes } = view
  const run =
    runs.find((x) => x.id === selected || (!!selected && x.recovery?.from === selected)) ||
    runs.find((x) => x.state === '执行中') ||
    runs.at(-1)!
  const plan = run.dispatch
  const step = plan?.steps[plan.index]
  const parents = plan?.steps.filter((s) => s.id && step?.after?.includes(s.id))
  const patches = changes[run.id] ?? []
  const missing = run.native
    ? run.files?.filter((path) => !patches.some((f) => f.path === path))
    : []
  return (
    <section className="inspector">
      <nav className="row">
        {runs.map((x) => (
          <button
            key={x.id}
            onClick={() => select(x.id)}
            className={x.id === run.id ? 'active' : ''}
          >
            <Logo p={x.provider} />
            {sender(x)}
            {runs.filter((r) => r.provider === x.provider).length > 1 && x.dispatch
              ? ' · ' + (x.dispatch.index + 1)
              : null}
            {x.state === '执行中' ? (
              <Loader className="spin" />
            ) : x.state !== '已完成' ? (
              <CircleAlert className="gold" />
            ) : (
              <Check className="green" />
            )}
          </button>
        ))}
      </nav>
      <div className="inspect-body" key={run.id}>
        <div className="row">
          <b className="grow">{run.model}</b>
          {step?.readonly && <small>只读</small>}
          <small>
            {run.finishedAt && run.startedAt
              ? Math.max(1, Math.round((run.finishedAt - run.startedAt) / 1000)) + ' 秒 · '
              : ''}
            {run.state}
          </small>
        </div>
        <p>{run.prompt}</p>
        {!!run.attachments?.length && (
          <div className="sent-images">
            {run.attachments.map((img) => (
              <PreviewImage key={img.src} {...img} />
            ))}
          </div>
        )}
        {!!parents?.length && (
          <small>接续 {parents.map((s) => names[s.provider]).join('、')} 的工作</small>
        )}
        <div className="answer">
          {run.error ? (
            <p className="gold">{run.error}</p>
          ) : run.preview || run.answer ? (
            <Rich
              runId={run.id}
              text={run.preview || (run.native ? run.answer : summary(run.answer))}
            />
          ) : run.state === '执行中' ? (
            <span className="sheen">
              {run.planning
                ? '正在理解需求'
                : run.native
                  ? '正在处理项目'
                  : run.mode === '修改'
                    ? '正在准备改动'
                    : '正在回复'}
            </span>
          ) : null}
          {run.images?.map((img) => (
            <PreviewImage key={img.src} {...img} />
          ))}
        </div>
        {!!run.actions?.length && (
          <details className="tool-actions" key={run.state} open={run.state === '执行中'}>
            <summary>
              <Terminal />
              本机操作 · {run.actions.length}
              <small>最新在前</small>
            </summary>
            <ol>
              {[...run.actions].reverse().map((a, i) => (
                <li key={run.actions!.length - i}>{a}</li>
              ))}
            </ol>
          </details>
        )}
        {run.native && run.isolated && !!run.files?.length && (
          <p className="gold">独立工作树 · 未合入</p>
        )}
        {run.recovery && (
          <details>
            <summary>接力前的冲突差异</summary>
            {(changes[run.recovery.from] || []).map((f) => (
              <pre key={f.path}>{f.diff}</pre>
            ))}
          </details>
        )}
        {patches.map((f) => (
          <details className="patch" key={f.path}>
            <summary>
              <FileDiff />
              {f.path}
              <small>{run.native ? '本步改动' : '本步草案'}</small>
            </summary>
            <pre>
              {diffLines(f.diff || '没有可预览的文本差异').map((line, i) => (
                <div
                  className={
                    line.startsWith('+')
                      ? 'add-line'
                      : line.startsWith('-')
                        ? 'remove-line'
                        : ''
                  }
                  key={i}
                >
                  {line || ' '}
                </div>
              ))}
            </pre>
          </details>
        ))}
        {missing?.map((path) => (
          <p key={path}>
            <FileDiff /> {path} <small>无法预览</small>
          </p>
        ))}
        <details>
          <summary>本步上下文</summary>
          <pre>{run.context}</pre>
        </details>
      </div>
    </section>
  )
}
