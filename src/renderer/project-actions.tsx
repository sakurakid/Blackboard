import React, { useLayoutEffect, useState } from 'react'
import { Eye, EyeOff, ListChecks, X } from 'lucide-react'
import { projectVisibilityKey, type Project, type Snapshot } from '../shared'
import { Floating, type Act } from './pickers'
import { projectLabel } from './project-labels'
import type { RowTarget } from './task-actions'
import './project-actions.css'

type ChangeVisibility = (project: Project, keyboard?: boolean) => Promise<boolean>

export function useProjectVisibility(db: Snapshot | undefined, act: Act) {
  const [undo, offer] = useState<{ id: string; until: number }>()
  const dismiss = React.useCallback(() => offer(undefined), [])
  // React may not have removed the menu or mounted Undo on the next frame.
  // Restore keyboard focus after the new tree commits, never over another edit.
  const focus = React.useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    const id = focus.current
    if (!id) return
    focus.current = undefined
    if (
      document.activeElement !== document.body ||
      document.querySelector('.float,dialog[open]')
    )
      return
    const head = document.getElementById('project-' + id) as HTMLButtonElement | null
    const next = head?.disabled
      ? head.parentElement?.querySelector<HTMLElement>('.project-more')
      : (head ?? document.querySelector<HTMLElement>('.hidden-notice button'))
    next?.focus({ preventScroll: true })
  })
  const change: ChangeVisibility = async (project, keyboard) => {
    const result = await act({
      action: 'projectVisibility',
      id: project.id,
      version: projectVisibilityKey(project),
      value: project.hiddenFromSidebar ? 'show' : 'hide',
    })
    const updated = result?.projects.find((p) => p.id === project.id)
    if (!updated || !!updated.hiddenFromSidebar === !!project.hiddenFromSidebar) return false
    if (keyboard) focus.current = project.id
    if (updated.hiddenFromSidebar)
      offer({ id: updated.hiddenFromSidebar, until: Date.now() + 10000 })
    else offer((pending) => (pending?.id === project.hiddenFromSidebar ? undefined : pending))
    return true
  }
  const previous = undo ? db?.projects.find((p) => p.hiddenFromSidebar === undo.id) : undefined
  return { change, previous, until: undo?.until, dismiss }
}

export function ProjectActions({
  anchor,
  target,
  project,
  running,
  editFocus,
  busy,
  close,
  change,
}: {
  anchor: HTMLElement
  target: RowTarget
  project?: Project
  running: boolean
  editFocus: (project: Project, origin: HTMLElement) => void
  busy: boolean
  close: () => void
  change: ChangeVisibility
}) {
  const valid =
    !!project && !project.discussion && projectVisibilityKey(project) === target.version
  useLayoutEffect(() => {
    if (!valid || !anchor.isConnected) close()
  })
  if (!valid) return null
  const restore = !!project.hiddenFromSidebar
  const blocked = running && !restore
  return (
    <Floating
      anchor={anchor}
      returnFocus={target.origin}
      close={close}
      menuLabel={target.label + ' · 项目操作'}
    >
      <div className="task-commands project-commands" role="none">
        <button
          autoFocus
          role="menuitem"
          tabIndex={-1}
          aria-disabled={busy}
          onClick={() => {
            if (!busy) editFocus(project, target.origin ?? anchor)
          }}
        >
          <ListChecks />
          审查重点…
        </button>
        <button
          role="menuitem"
          tabIndex={-1}
          aria-disabled={busy || blocked}
          aria-describedby="project-visibility-hint"
          onClick={async (e) => {
            if (busy || blocked) return
            await change(project, e.detail === 0)
            close()
          }}
        >
          {restore ? <Eye /> : <EyeOff />}
          {restore ? '重新显示项目' : '从「全部」隐藏'}
        </button>
        <small id="project-visibility-hint">
          {blocked ? (
            '工作结束后可隐藏'
          ) : restore ? (
            '在「全部」中显示'
          ) : (
            <>
              文件和任务保留，待查看仍可见
              <br />
              点搜索框可重新显示
            </>
          )}
        </small>
      </div>
    </Floating>
  )
}

export function HiddenNotice({
  project,
  parent,
  busy,
  change,
  until,
  dismiss,
}: {
  until?: number
  project: Project
  parent?: string
  busy: boolean
  change: ChangeVisibility
  dismiss: () => void
}) {
  const [pause, setPause] = useState(false)
  const expiry = React.useRef(until)
  React.useEffect(() => {
    if (pause) {
      expiry.current = undefined
      return
    }
    const timer = setTimeout(
      dismiss,
      expiry.current ? Math.max(0, expiry.current - Date.now()) : 10000,
    )
    return () => clearTimeout(timer)
  }, [pause, dismiss])
  return (
    <div
      className="row hidden-notice"
      role="status"
      onMouseEnter={() => setPause(true)}
      onMouseLeave={(e) => setPause(e.currentTarget.matches(':focus-within'))}
      onFocus={() => setPause(true)}
      onBlur={(e) => setPause(e.currentTarget.matches(':hover'))}
    >
      <span className="project-identity grow" title={'已隐藏 · ' + project.path}>
        <span className="ellipsis">已隐藏 {project.name}</span>
        {parent && <small className="ellipsis">{parent}</small>}
      </span>
      <button disabled={busy} onClick={(e) => void change(project, e.detail === 0)}>
        撤销
      </button>
      <button aria-label="关闭隐藏提示" onClick={dismiss}>
        <X />
      </button>
    </div>
  )
}

export function HiddenProjects({
  projects,
  hints,
  highlighted,
  restore,
}: {
  projects: Project[]
  hints: ReadonlyMap<string, string>
  highlighted?: string
  restore: (p: Project) => void
}) {
  if (!projects.length) return null
  return (
    <section className="hidden-projects" aria-label="已隐藏项目">
      <small>已隐藏项目</small>
      {projects.map((p) => {
        const label = projectLabel(p, hints)
        return (
          <button
            id={'task-' + p.id}
            key={p.id}
            className={'task row' + (p.id === highlighted ? ' highlight' : '')}
            title={'重新显示 · ' + p.path}
            aria-label={'重新显示项目 · ' + label}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => restore(p)}
          >
            <EyeOff />
            <span className="project-identity grow">
              <span className="ellipsis">{p.name}</span>
              {hints.has(p.id) && <small className="ellipsis">{hints.get(p.id)}</small>}
            </span>
            <small>重新显示</small>
          </button>
        )
      })}
    </section>
  )
}
