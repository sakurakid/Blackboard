import React from 'react'
import { Activity, FlaskConical, PencilLine, UsersRound } from 'lucide-react'
import type { taskIndicator } from './task-indicator'

type State = ReturnType<typeof taskIndicator>

// One fixed gutter. A result may be both unread and in need of attention.
// Critical labels stay in the text flow, clear of the menu at the right.
export function TaskLine({
  title,
  split,
  info,
  compared,
  unread,
  archived,
  retained,
}: {
  title: string
  split?: number
  info: State
  compared: boolean
  unread: boolean
  archived: boolean
  retained: boolean
}) {
  const label = info.blocked ? info.text : archived ? '已归档' : retained ? '当前' : ''
  const Status = info.running
    ? info.text === '测试中'
      ? FlaskConical
      : Activity
    : info.text === '草稿'
      ? PencilLine
      : undefined
  const group = compared && <UsersRound className="compared" role="img" aria-label="分别回答" />
  return (
    <span
      className={'task-line row' + (label || split || (group && Status) ? ' keep-end' : '')}
    >
      {(Status || compared || unread) && (
        <span className="task-symbol">
          {Status ? (
            <span className={'task-indicator ' + info.tone} title={info.text}>
              <Status aria-hidden="true" />
              <span className="task-state-text">{info.text}</span>
            </span>
          ) : (
            group
          )}
          {unread && <span className="unread-dot" title="有新结果" aria-label="有新结果" />}
        </span>
      )}
      <span className="task-title grow ellipsis">
        {split ? (
          <>
            <span className="task-head ellipsis">{title.slice(0, split)}</span>
            <span className="task-tail ellipsis">{title.slice(split)}</span>
          </>
        ) : (
          title
        )}
      </span>
      {Status && group}
      {label && <span className={'task-indicator ' + info.tone}>{label}</span>}
    </span>
  )
}
