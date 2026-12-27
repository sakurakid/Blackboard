import React, { useLayoutEffect, useState } from 'react'
import { directKey } from '../direct'
import {
  cleanFocus,
  focusDecision,
  focusLimit,
  reviewFocusKey,
  takesFocus,
} from '../review-focus'
import {
  names,
  reviewerName,
  type Command,
  type Project,
  type ReviewDecision,
  type Task,
} from '../shared'
import type { Act } from './pickers'
import './review-focus.css'

// This choice is local to one prepared review. Changing task, clearing the
// selection or starting a new turn never changes another task's defaults.
export function useReviewFocus(project?: Project, task?: Task, generation?: number) {
  const [saved, choose] = useState<ReviewDecision>()
  const target = task?.direct
  const selected = takesFocus(target)
  const note = project?.reviewFocus
  const changed = selected && target?.focusId !== note?.id
  const key = directKey(target)
  const latest = task?.runs.at(-1)?.id
  useLayoutEffect(() => {
    choose(undefined)
  }, [task?.id, key, latest, note?.id, task?.quote?.id, generation])
  const needsCheck = changed && !saved
  const omitted = saved?.mode === 'omit'
  const snippet = React.useMemo(
    () => Array.from(note?.text.replace(/\s+/g, ' ') || ''),
    [note?.text],
  )
  const hint = !note
    ? ''
    : omitted
      ? '项目重点 · 本轮已排除'
      : '项目重点 · ' + snippet.slice(0, 26).join('') + (snippet.length > 26 ? '…' : '')
  return {
    note,
    needsCheck,
    omitted,
    selected,
    hint,
    decision: saved,
    select: (use: boolean) => {
      if (task && project) choose(focusDecision(project, task.id, target, use ? 'use' : 'omit'))
    },
  }
}
export type FocusChoice = ReturnType<typeof useReviewFocus>

export function FocusEditor({
  project,
  label,
  busy,
  act,
  close,
}: {
  project: Project
  label: string
  busy: boolean
  act: Act
  close: () => void
}) {
  const [initial] = useState(project)
  const [value, set] = useState(initial.reviewFocus?.text ?? '')
  const editor = React.useRef<HTMLTextAreaElement>(null)
  const count = Array.from(value.trim()).length
  const stale = reviewFocusKey(initial) !== reviewFocusKey(project)
  let issue = ''
  try {
    cleanFocus(value)
  } catch (error) {
    issue = (error as Error).message
  }
  const unchanged = (initial.reviewFocus?.text || '') === value.trim()
  const disabled = unchanged || busy || !!issue || stale
  const save = async () => {
    if (disabled) return
    if (
      await act({
        action: 'projectReviewFocus',
        id: initial.id,
        value,
        version: reviewFocusKey(initial),
      })
    )
      close()
  }
  return (
    <form
      className="focus-editor"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <div className="row">
        <b className="grow ellipsis" title={initial.path}>
          {label}
        </b>
        <button
          type="button"
          disabled={!value || busy}
          onClick={() => {
            set('')
            editor.current?.focus()
          }}
        >
          清空
        </button>
      </div>
      <p id="review-focus-scope">保存在本机。仅在独立审查或指定复核时发给审查人。</p>
      <textarea
        ref={editor}
        data-initial-focus
        aria-label="项目审查重点"
        spellCheck={false}
        aria-describedby="review-focus-scope review-focus-info"
        aria-invalid={!!issue}
        rows={4}
        value={value}
        readOnly={busy}
        placeholder="例如，检查升级会不会覆盖用户配置，发布说明里的版本号是否一致。"
        onChange={(e) => set(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return
          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault()
            if (!e.repeat) void save()
          }
        }}
      />
      <div id="review-focus-info" className="row">
        <small className={'grow' + (issue || stale ? ' gold' : '')} role="status">
          {stale
            ? '设置已变化，请重新打开核对'
            : issue || '请勿填写凭据。清空后仍保留已发送的记录。'}
        </small>
        <small className={count > focusLimit ? 'gold' : ''}>
          {count} / {focusLimit}
        </small>
      </div>
      <div className="end">
        <button type="button" disabled={busy} onClick={close}>
          取消
        </button>
        <button
          type="submit"
          disabled={disabled}
          className="primary"
          aria-keyshortcuts="Control+Enter Meta+Enter"
        >
          保存
        </button>
      </div>
    </form>
  )
}

export function FocusMaterial({
  focus,
  edit,
  close,
  pair,
}: {
  focus: FocusChoice
  edit: () => void
  close: () => void
  pair: boolean
}) {
  const { note, needsCheck, omitted, select } = focus
  if (!note && !needsCheck) return null
  const confirm = (use: boolean) => {
    select(use)
    close()
  }
  return (
    <div className="focus-material">
      <div className="row">
        {needsCheck ? (
          <span className="grow">项目审查重点已变</span>
        ) : (
          <label className="grow">
            <input
              type="checkbox"
              aria-label="本轮附带项目重点"
              checked={!omitted}
              onChange={(e) => select(e.target.checked)}
            />
            {omitted
              ? '项目重点 · 本轮已排除'
              : pair
                ? '附带项目重点 · 仅发给复核人'
                : '本轮附带项目重点'}
          </label>
        )}
        <button onClick={edit}>编辑</button>
      </div>
      {!omitted && note && (
        <div className="focus-text" tabIndex={0}>
          {note.text}
        </div>
      )}
      {needsCheck && (
        <div className="row focus-confirm">
          {!note && <small className="grow">项目已清空重点</small>}
          {note && <button onClick={() => confirm(false)}>本轮不带</button>}
          <button className="primary" onClick={() => confirm(true)}>
            {note ? '本轮使用' : '确认不带'}
          </button>
        </div>
      )}
    </div>
  )
}

export function FocusRetry({
  task,
  command,
  act,
  busy,
  close,
}: {
  task: Task
  command: Command
  act: Act
  busy: boolean
  close: () => void
}) {
  const last = task.runs.at(-1)?.dispatch
  if (task.id !== command.id || !last || command.value !== last.id || !last.direct)
    return <p role="alert">任务已变化，请返回重新选择。</p>
  const { focusText, focusId, providers, kind } = last.direct
  const failed = task.runs.filter(
    (r) => r.dispatch?.id === last.id && (r.state === '失败' || r.state === '已中断'),
  )
  const writing = kind === 'pair' && failed.some((r) => r.dispatch?.index === 0)
  const recipients = failed.map(reviewerName).join('、')
  const message = writing
    ? names[providers[0]] +
      ' 会重新执行并可能改动文件，再交给 ' +
      names[providers[1]] +
      ' 复核。'
    : '只重试 ' + recipients + (kind === 'pair' ? ' 的复核，保留执行结果。' : '。')
  return (
    <div className="focus-retry">
      <p>项目的审查重点已更改。{message}</p>
      <small>原审查重点</small>
      <div className="focus-text" tabIndex={0}>
        {focusText || (focusId ? '当时已排除项目重点' : '当时未设置项目重点')}
      </div>
      <p>要使用现在的重点，请取消并重新发起审查。</p>
      <div className="end">
        <button data-initial-focus onClick={close} disabled={busy}>
          取消
        </button>
        <button
          className="primary"
          disabled={busy}
          onClick={async () => {
            if (await act(command)) close()
          }}
        >
          {writing ? '按原分工重新执行' : '按原材料重试'}
        </button>
      </div>
    </div>
  )
}
