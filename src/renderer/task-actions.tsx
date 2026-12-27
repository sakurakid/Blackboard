import React, { useLayoutEffect, useState } from 'react'
import { Archive, ArchiveRestore, MoreHorizontal, SquarePen } from 'lucide-react'
import {
  projectVisibilityKey,
  taskListVersion,
  type Project,
  type TaskIdentity,
} from '../shared'
import { Rename } from './collaboration'
import { Floating, type Act } from './pickers'

export type RowTarget = {
  id: string
  version: string
  label: string
  origin?: HTMLElement
  project?: true
}

// Keep the navigation and menu buttons as siblings. A secondary click or
// Shift+F10 must never select a conversation or acknowledge its unread result.
export function RowEntry({
  item,
  label,
  expanded,
  open,
  children,
}: {
  item: TaskIdentity | Project
  label: string
  expanded: boolean
  open: (anchor: HTMLElement, target: RowTarget) => void
  children: React.ReactNode
}) {
  const trigger = React.useRef<HTMLButtonElement>(null)
  const project = 'path' in item
  if (project && item.discussion) return <div className="row project">{children}</div>
  const show = (origin?: HTMLElement) => {
    if (!trigger.current) return
    open(trigger.current, {
      id: item.id,
      label,
      version: project ? projectVisibilityKey(item) : taskListVersion(item),
      ...(project ? { project: true } : {}),
      origin,
    })
  }
  return (
    <div
      className={project ? 'row project' : 'task-entry'}
      onContextMenu={(e) => {
        e.preventDefault()
        if (!expanded) show()
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return
        if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
          e.preventDefault()
          if (!e.repeat && !expanded) show(e.target as HTMLElement)
        }
      }}
    >
      {children}
      <button
        ref={trigger}
        className={project ? 'project-more' : 'task-more'}
        aria-label={(project ? '项目操作 · ' : '更多操作 · ') + label}
        title={(project ? '项目操作' : '更多操作') + ' · Shift+F10'}
        aria-haspopup="menu"
        aria-expanded={expanded}
        onClick={() => show()}
      >
        <MoreHorizontal />
      </button>
    </div>
  )
}

export function TaskActions({
  anchor,
  target,
  task,
  running,
  saving,
  act,
  close,
  notify,
  restoredLast,
}: {
  anchor: HTMLElement
  target: RowTarget
  task?: TaskIdentity
  running: boolean
  saving: boolean
  act: Act
  close: () => void
  notify: (message: string) => void
  restoredLast: () => void
}) {
  const [rename, setRename] = useState(false)
  const locked = running || saving
  const valid = task && taskListVersion(task) === target.version
  const [neighbor] = useState(() => {
    const rows = [...document.querySelectorAll<HTMLButtonElement>('.task-entry > .task')]
    const i = rows.findIndex((row) => row.id === 'task-' + target.id)
    return (rows[i + 1] ?? rows[i - 1])?.id
  })
  const restoreFocus = React.useRef(false)
  React.useEffect(() => {
    // A frame can run before React removes the menu and archived row.
    // Resolve the neighboring row only after this menu has left the DOM.
    return () => {
      if (!restoreFocus.current || document.querySelector('.float, dialog[open]')) return
      if (document.activeElement !== document.body && document.activeElement !== anchor) return
      const next =
        document.getElementById('task-' + target.id) ??
        (neighbor ? document.getElementById(neighbor) : null) ??
        document.querySelector<HTMLElement>('.find input')
      next?.focus({ preventScroll: true })
      next?.scrollIntoView({ block: 'nearest' })
    }
  }, [anchor, neighbor, target.id])
  function finish() {
    const active = document.activeElement
    restoreFocus.current =
      active === document.body ||
      active === anchor ||
      !!active?.closest('.task-commands, .rename-task')
    close()
  }
  useLayoutEffect(() => {
    if (valid && anchor.isConnected) return
    finish()
    if (!valid) notify('任务已变化，请重新打开菜单')
  })
  if (!valid || !task) return null
  if (rename)
    return (
      <Floating key="edit" anchor={anchor} returnFocus={target.origin} close={close}>
        <Rename task={task} act={act} close={finish} />
      </Floating>
    )
  return (
    <Floating
      key="menu"
      anchor={anchor}
      returnFocus={target.origin}
      close={close}
      menuLabel={target.label + ' · 任务操作'}
    >
      <div className="task-commands" role="none">
        {locked && (
          <small id="task-blocked">{running ? '任务进行中，结束后可整理' : '正在保存…'}</small>
        )}
        <button
          autoFocus
          role="menuitem"
          tabIndex={-1}
          aria-disabled={locked}
          aria-describedby={locked ? 'task-blocked' : undefined}
          onClick={() => {
            if (!locked) setRename(true)
          }}
        >
          <SquarePen />
          重命名任务
        </button>
        <button
          role="menuitem"
          tabIndex={-1}
          aria-disabled={locked}
          aria-describedby={locked ? 'task-blocked' : undefined}
          onClick={async () => {
            if (locked) return
            const result = await act({
              id: target.id,
              version: target.version,
              action: 'archive',
              value: task.archived ? 'no' : 'yes',
            })
            if (result && !result.tasks.some((item) => item.archived)) restoredLast()
            finish()
          }}
        >
          {task.archived ? <ArchiveRestore /> : <Archive />}
          {task.archived ? '取消归档' : '归档任务'}
        </button>
      </div>
    </Floating>
  )
}
