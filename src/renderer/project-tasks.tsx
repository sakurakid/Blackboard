import React, { memo, useLayoutEffect, useMemo, useRef } from 'react'
import {
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Folder,
  EyeOff,
  Loader,
  MessageCircle,
  Plus,
} from 'lucide-react'
import {
  blockedDetail,
  names,
  needsAttention,
  status,
  type Project,
  type TaskListItem,
  type TaskIdentity,
} from '../shared'
import { projectLabel, searchText } from './project-labels'
import { taskAgent, taskHints, titleOffsets, titleCut } from './sidebar-info'
import { attentionSummary } from './attention'
import { taskIndicator } from './task-indicator'
import { RowEntry, type RowTarget } from './task-actions'
import { TaskLine } from './task-line'

type Commands = {
  choose: (id: string) => void
  openRow: (anchor: HTMLElement, row: RowTarget) => void
  add: (project: Project) => void
  collapse: (ids: string[]) => void
}

// A row action must use the callbacks from the last committed editor render,
// even if only the draft changed and the list itself did not render again.
export function useTaskCommands(commands: Commands) {
  const ref = useRef(commands)
  useLayoutEffect(() => {
    ref.current = commands
  })
  return ref
}

export function useTaskList(
  tasks: TaskListItem[] | undefined,
  folders: Project[] | undefined,
  current: string | undefined,
  warning: boolean,
  hints: ReadonlyMap<string, string>,
  q: string,
  filter: string,
  searching: boolean,
  collapsed: string[],
  selected?: string,
) {
  const rowHints = useMemo(() => taskHints(tasks ?? []), [tasks])
  const terms = useMemo(() => searchText(q.trim()).split(/\s+/).filter(Boolean), [q])
  const offsets = useMemo(() => titleOffsets(tasks ?? [], terms), [tasks, terms])
  return useMemo(() => {
    const taskRows = tasks ?? []
    const t = taskRows.find((row) => row.id === current)
    const fixedGroups = !!q || filter !== '全部' || searching
    const states = new Map(
      taskRows.map((item) => [
        item.id,
        taskIndicator(
          item === t && warning ? '待核对' : status(item),
          !!item.unread,
          item !== t && !!item.summary?.hasDraft,
        ),
      ]),
    )
    const blocked = (item: TaskListItem) => states.get(item.id)!.blocked
    const inFlight = (item: TaskListItem) => states.get(item.id)!.running
    const live = (item: TaskListItem) => inFlight(item) || blocked(item)
    const attention = (item: TaskListItem) => needsAttention(item, states.get(item.id)!)
    const visibleTasks = taskRows.filter((item) => !item.archived)
    const archived = taskRows.length - visibleTasks.length
    let issues = 0
    let unread = 0
    let activeCount = 0
    for (const item of visibleTasks) {
      const flags = states.get(item.id)!
      if (flags.running) activeCount++
      else if (needsAttention(item, flags)) {
        if (flags.blocked) issues++
        else unread++
      }
    }
    const attentionCounts = attentionSummary(issues, unread)
    // Keep the selected row in place as its unread dot clears. It is no
    // longer counted, and disappears when the user moves on.
    const retained =
      filter === '待查看' && t && t.id === selected && !t.archived && !attention(t)
        ? t
        : undefined
    const shown =
      filter === '已归档'
        ? taskRows.filter((x) => x.archived)
        : filter === '进行中'
          ? visibleTasks.filter(inFlight)
          : filter === '待查看'
            ? visibleTasks.filter((item) => item === retained || attention(item))
            : t?.archived && !q
              ? taskRows.filter((item) => !item.archived || item === t)
              : visibleTasks
    const projects = new Map(
      (folders ?? []).map((project) => [
        project.id,
        {
          project,
          hidden: collapsed.includes(project.id) && !fixedGroups,
          items: [] as TaskListItem[],
          issues: 0,
          active: 0,
          unread: false,
        },
      ]),
    )
    const pathOnly = new Set<string>()
    for (const item of shown) {
      const group = projects.get(item.pid)
      if (!group) continue
      if (terms.length) {
        const { project } = group
        const text = searchText([item.title, item.branch, project.name].join(' '))
        const missing = terms.filter((word) => !text.includes(word))
        if (missing.length) {
          if (!hints.has(project.id)) continue
          const path = searchText(project.path)
          if (!missing.every((word) => path.includes(word))) continue
          pathOnly.add(item.id)
        }
      }
      group.items.push(item)
      if (group.hidden) {
        if (blocked(item)) group.issues++
        if (inFlight(item)) group.active++
        group.unread ||= !!item.unread
      }
    }
    const groups = [...projects.values()]
    // Keep all groups for search, recents and attention, even when the
    // ordinary sidebar does not show them. Include folders with no tasks.
    const hiddenProjects = groups
      .filter(({ project }) => !!project.hiddenFromSidebar && !project.discussion)
      .map(({ project }) => project)
    const restoreRows =
      filter !== '全部' || (!searching && !q)
        ? []
        : hiddenProjects.filter((project) => {
            if (!q) return true
            if (projects.get(project.id)?.items.length) return false
            const title = searchText(projectLabel(project, hints))
            return terms.every((word) => title.includes(word))
          })
    const priority: string[] = []
    const replies: string[] = []
    if (attentionCounts.total && !q && (filter === '待查看' || filter === '全部')) {
      for (const group of groups)
        for (const item of group.items) {
          if (!attention(item)) continue
          if (blocked(item)) priority.push(item.id)
          else replies.push(item.id)
        }
    }

    return {
      groups,
      hiddenProjects,
      restoreRows,
      pathOnly,
      projects,
      states,
      taskRows,
      visibleTasks,
      shown,
      activeCount,
      attentionCounts,
      pendingIds: priority.concat(replies),
      retained,
      archived,
      inFlight,
      live,
      terms,
      offsets,
      rowHints,
      fixedGroups,
      currentReason: t && 'dir' in t && !warning && blocked(t) ? blockedDetail(t) : undefined,
      t,
      filter,
      q,
      searching,
      hints,
      collapsed,
    }
  }, [
    tasks,
    folders,
    current,
    warning,
    hints,
    q,
    filter,
    searching,
    collapsed,
    selected,
    terms,
    offsets,
    rowHints,
  ])
}

export const ProjectTasks = memo(function ProjectTasks({
  list,
  opening,
  expanded,
  highlighted,
  commands,
}: {
  list: ReturnType<typeof useTaskList>
  expanded?: string
  opening?: string
  highlighted?: string
  commands: React.RefObject<Commands>
}) {
  const {
    groups,
    states,
    terms,
    offsets,
    rowHints,
    retained,
    fixedGroups,
    t,
    filter,
    q,
    searching,
    hints,
    collapsed,
  } = list
  return (
    <>
      {groups.map(({ project, hidden, items, issues, active, unread }) => {
        if (project.hiddenFromSidebar && !fixedGroups) return null
        if (!items.length && (project.discussion || q || filter !== '全部')) return null
        return (
          <section key={project.id}>
            <RowEntry
              item={project}
              label={projectLabel(project, hints)}
              expanded={expanded === project.id}
              open={(el, row) => commands.current.openRow(el, row)}
            >
              <button
                aria-expanded={!hidden}
                id={'project-' + project.id}
                aria-keyshortcuts={project.discussion ? undefined : 'Shift+F10'}
                disabled={fixedGroups}
                title={
                  project.discussion
                    ? '自由讨论'
                    : (project.hiddenFromSidebar ? '已从侧栏隐藏 · ' : '') + project.path
                }
                className="grow"
                onClick={() =>
                  commands.current.collapse(
                    hidden
                      ? collapsed.filter((x) => x !== project.id)
                      : [...collapsed, project.id],
                  )
                }
              >
                <span className="project-symbol" aria-hidden="true">
                  {project.discussion ? (
                    <MessageCircle />
                  ) : project.hiddenFromSidebar ? (
                    <EyeOff />
                  ) : (
                    <Folder />
                  )}
                  {!fixedGroups && (hidden ? <ChevronRight /> : <ChevronDown />)}
                </span>
                {hints.has(project.id) || project.hiddenFromSidebar ? (
                  <span
                    className={
                      project.hiddenFromSidebar || (hidden && (issues || active || unread))
                        ? 'project-identity stacked'
                        : 'project-identity'
                    }
                  >
                    <b className="ellipsis">{project.name}</b>
                    <span className="project-location">
                      <small className="ellipsis">
                        {[project.hiddenFromSidebar && '已隐藏', hints.get(project.id)]
                          .filter(Boolean)
                          .join(' · ')}
                      </small>
                    </span>
                  </span>
                ) : (
                  <b className="ellipsis">{project.name}</b>
                )}
                {hidden && (
                  <span className="project-counts">
                    {!!issues && (
                      <small className="gold" title={issues + ' 个任务需要处理'}>
                        <CircleAlert />
                        {issues}
                      </small>
                    )}
                    {!!active && (
                      <small className="working-label" title={active + ' 个任务进行中'}>
                        <Loader />
                        {active}
                      </small>
                    )}
                    {unread && <span className="unread-dot" aria-label="有新结果" />}
                  </span>
                )}
              </button>
              {!project.discussion && (
                <button
                  title={'在 ' + projectLabel(project, hints) + ' 中新建任务'}
                  onClick={() => commands.current.add(project)}
                >
                  <Plus />
                </button>
              )}
            </RowEntry>
            {!hidden &&
              items.map((item) => {
                const { compared, provider } = taskAgent(item)
                const who = compared ? '分别回答' : names[provider]
                const branch = item.branch || (!project.discussion ? '当前目录' : '')
                const hint =
                  rowHints.get(item.id) ||
                  (terms.some((term) => searchText(item.branch).includes(term))
                    ? item.branch
                    : '')
                const info = states.get(item.id)!
                const reason = item.summary?.detail ?? (item === t ? list.currentReason : undefined)
                const extra = !item.branch && hint?.startsWith(who + ' · ')
                  ? hint.slice(who.length + 3)
                  : hint
                const archivedHere = !!item.archived && filter !== '已归档'
                const detail = [
                  item.title,
                  item.unread && '有新结果',
                  info.text,
                  reason && reason !== info.text ? reason : undefined,
                  item === retained && '当前',
                  archivedHere && '已归档',
                  branch,
                  reason?.startsWith(who + ' ') ? undefined : who,
                  extra && extra !== branch && extra !== who ? extra : undefined,
                ]
                  .filter(Boolean)
                  .join(' · ')
                return (
                  <TaskRow
                    key={item.id}
                    id={item.id}
                    title={item.title}
                    archived={!!item.archived}
                    archivedHere={archivedHere}
                    retained={item === retained}
                    hint={hint}
                    detail={detail}
                    compared={!!compared}
                    unread={!!item.unread}
                    offset={offsets.get(item.id)}
                    active={item === t}
                    opening={opening === item.id}
                    highlighted={highlighted === item.id}
                    expanded={expanded === item.id}
                    searching={searching}
                    commands={commands}
                    {...info}
                  />
                )
              })}
          </section>
        )
      })}
    </>
  )
})

// Full snapshots cross IPC as new objects. Only the displayed values and the
// fields used to guard task actions should cause an unchanged row to render.
type RowProps = ReturnType<typeof taskIndicator> &
  TaskIdentity & {
    archivedHere: boolean
    retained: boolean
    hint: string
    detail: string
    compared: boolean
    unread: boolean
    offset?: number
    active: boolean
    opening: boolean
    highlighted: boolean
    expanded: boolean
    searching: boolean
    commands: React.RefObject<Commands>
  }
const TaskRow = memo(function TaskRow(props: RowProps) {
  const {
    id,
    title,
    offset,
    archivedHere,
    commands,
    hint,
    expanded,
    highlighted,
    active,
    detail,
    searching,
    compared,
    unread,
  } = props
  return (
    <RowEntry
      item={props}
      label={hint ? title + ' · ' + hint : title}
      expanded={expanded}
      open={(el, row) => commands.current.openRow(el, row)}
    >
      <button
        id={'task-' + id}
        aria-keyshortcuts="Shift+F10"
        aria-current={active ? 'true' : undefined}
        aria-busy={props.opening || undefined}
        title={detail}
        aria-label={detail}
        className={'task ' + (active ? 'active' : '') + (highlighted ? ' highlight' : '')}
        onMouseDown={(e) => {
          if (searching) e.preventDefault()
        }}
        onClick={() => commands.current.choose(id)}
      >
        <TaskLine
          title={title}
          split={titleCut(title, offset)}
          info={props}
          compared={compared}
          unread={unread}
          archived={archivedHere}
          retained={props.retained}
        />
        {hint && <small className="task-hint ellipsis">{hint}</small>}
      </button>
    </RowEntry>
  )
})
