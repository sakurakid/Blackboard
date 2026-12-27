import { sender } from '../partner'
import React, { useState, useEffect } from 'react'
import { type RunView, names } from '../shared'
import { createRoot } from 'react-dom/client'
import { Logo } from './provider-logo'
import { summary } from './formatting'
import { RefreshQueue } from './refresh'
import { PreviewImage, Rich } from './outputs'
import { Check, CircleAlert, FileDiff, Loader, Terminal } from 'lucide-react'
import './reconnect.css'
import './style.css'
import './conversation.css'
import './turns.css'

function diffLines(diff: string) {
  const lines = diff.split('\n')
  const start = lines.findIndex((line) => line.startsWith('@@ '))
  return start < 0 ? lines : lines.slice(start)
}

function RunWindow() {
  const [view, set] = useState<RunView>()
  const [selected, select] = useState(location.hash.slice(5))
  const [error, fail] = useState('')
  const [offline, setOffline] = useState(false)
  useEffect(() => {
    let generation = 0
    const updates = new RefreshQueue(async () => {
      const issued = generation
      try {
        const v = await window.desk.inspect()
        if (generation !== issued) return
        set(v)
        setOffline(false)
        fail('')
        document.title = v.title
      } catch {
        if (generation !== issued) return
        setOffline(false)
        fail('本轮暂时不可用')
      }
    })
    const off = window.desk.subscribe((lost) => {
      if (!lost) return updates.request()
      ++generation
      set((v) => (v?.interrupted ? { ...v, interrupted: undefined } : v))
      setOffline(true)
    })
    updates.request()
    return () => {
      ++generation
      updates.begin()
      off()
    }
  }, [])
  if (offline)
    return (
      <section className="offline">
        <section>
          <h1>
            <CircleAlert className="gold" />
            工作进程已断开
          </h1>
          <p>本轮结果未确认。请回到主窗口重新载入记录。</p>
          {view?.runs.map((run) =>
            run.preview || run.answer ? (
              <div key={run.id} className="offline-copy">
                {sender(run)} · 断开前的文字
                <pre tabIndex={0}>{run.preview || run.answer}</pre>
              </div>
            ) : null,
          )}
        </section>
      </section>
    )
  if (!view || error) return <p className="pad">{error || '正在读取进展…'}</p>
  const { runs, changes, diffNotices } = view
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
            <span className="work-status">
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
        {run.state === '已中断' && view.interrupted && (
          <details className="interrupted-reply">
            <summary>
              未完成的回复 <small>未加入上下文</small>
            </summary>
            <small>临时保留，重新发送、归档或退出后清除。</small>
            <pre tabIndex={0}>{view.interrupted}</pre>
          </details>
        )}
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
            {diffNotices?.[run.recovery.from] && (
              <p className="gold">{diffNotices[run.recovery.from]}</p>
            )}
            {!changes[run.recovery.from]?.length && <p>{run.recovery.files.join('、')}</p>}
            {(changes[run.recovery.from] || []).map((f) => (
              <pre key={f.path}>{f.diff}</pre>
            ))}
          </details>
        )}
        {diffNotices?.[run.id] && <p className="gold">{diffNotices[run.id]}</p>}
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

createRoot(document.getElementById('root')!).render(<RunWindow />)
