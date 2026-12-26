import React, { useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, Check, RefreshCw, X } from 'lucide-react'
import { names, providers, type Provider, type Run, type Snapshot, type Task } from '../shared'
import { current, Floating, Logo, type Act } from './pickers'
import { Rich } from './outputs'
import './collaboration.css'

function available(db: Snapshot, p: Provider) {
  const tool = db.tools[p]
  return (
    !!tool.version && !current(db, p)?.info?.signedOut && (p !== 'google' || !!tool.catalog?.length)
  )
}

export function shortcuts(db: Snapshot, task: Task) {
  const choices = providers.filter((p) => available(db, p))
  const author =
    task.runs.filter((r) => r.files?.length && !r.isolated).at(-1)?.provider ?? task.provider
  const reviewer =
    choices.includes(task.provider) && task.provider !== author
      ? task.provider
      : choices.find((p) => p !== author)
  const changed =
    task.branch && !task.closed && (db.detail?.changes.length || db.detail?.committed?.length)
  return {
    review: changed && reviewer ? reviewer : undefined,
    compare: choices.length === providers.length,
    single: !!task.single,
  }
}

export function Resume({
  task,
  db,
  draft,
  act,
  busy,
}: {
  task: Task
  db: Snapshot
  draft: string
  act: Act
  busy: boolean
}) {
  const [anchor, open] = useState<HTMLElement | null>(null)
  const dispatch = task.runs.at(-1)?.dispatch
  if (!dispatch?.planner || task.single || (draft.trim() || '请描述所附图片') !== dispatch.message)
    return null
  const failed = task.runs.filter(
    (r) => r.dispatch?.id === dispatch.id && (r.state === '失败' || r.state === '已中断'),
  )
  if (!failed.length) return null
  const conflict = failed.some((r) => r.conflicts?.length)
  const options = failed
    .map((r) => ({
      run: r,
      replacements: providers.filter((p) => {
        const step = dispatch.steps[r.dispatch!.index]
        return p !== r.provider && !step.advice && !step.consult?.includes(p) && available(db, p)
      }),
    }))
    .filter((o) => o.replacements.length)
  const retry = async (run?: Run, provider?: Provider) => {
    open(null)
    await act({
      action: 'retry',
      id: task.id,
      value: dispatch.id,
      version: db.detail?.contextKey,
      provider,
      step: run?.id,
    })
  }
  return (
    <div className="retry-actions row">
      <button
        className="retry-step"
        disabled={busy}
        onClick={() => retry()}
        title={
          conflict
            ? '保留已完成的改动，按顺序继续处理冲突文件'
            : '沿用已完成的结果，使用各模型当前账号重试'
        }
      >
        <RefreshCw />
        {conflict ? '按顺序重试' : '重试未完成的步骤'}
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

export function Rename({ task, act, close }: { task: Task; act: Act; close: () => void }) {
  const [name, setName] = useState(task.title)
  return (
    <form
      className="row rename-task"
      onSubmit={async (e) => {
        e.preventDefault()
        if (name.trim() && (await act({ id: task.id, action: 'rename', value: name.trim() })))
          close()
      }}
    >
      <input
        autoFocus
        aria-label="任务名称"
        maxLength={120}
        value={name}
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
