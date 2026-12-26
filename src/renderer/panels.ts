import { useState } from 'react'
import type { Task } from '../shared'

export const tabs = ['改动', '黑板', '进展'] as const
type Tab = (typeof tabs)[number]
type Choice = { open: boolean; tab?: Tab }

function suggestion(
  task: Task | undefined,
  discussion: boolean,
  changes: boolean,
  executing: boolean,
): Tab | undefined {
  if (!task || discussion) return
  const run = task.runs.at(-1)
  const delegated = run?.dispatch && !run.dispatch.direct
  if ((delegated || run?.native) && executing) return '进展'
  if (changes || task.commit || task.proposal) return '改动'
  // A short handoff can finish before we receive its first live frame.
  if (delegated || (run?.native && run.state !== '已完成')) return '进展'
}

// Use the same accepted snapshot as the thread. Remember only explicit choices,
// never the whole task or its replies. A hint can pick a tab for the first
// click, but a model starting work must never resize the conversation.
export function usePanels(
  task: Task | undefined,
  discussion: boolean,
  changes: boolean,
  executing: boolean,
) {
  const id = task?.id
  const [choices, setChoices] = useState(() => new Map<string, Choice>())
  const [showTasks, setShowTasks] = useState(true)
  const [compact, setCompact] = useState(innerWidth < 1100)
  const [front, setFront] = useState<string>()
  const choice = id ? choices.get(id) : undefined
  const suggested = suggestion(task, discussion, changes, executing)
  const activeTab = choice?.tab ?? suggested ?? (discussion ? '黑板' : '改动')
  const sideOpen = !!id && !!choice?.open && (!compact || front === id)
  const left = showTasks && !(compact && sideOpen)

  function remember(open: boolean, tab?: Tab) {
    if (!id) return
    setChoices((previous) => {
      const prior = previous.get(id)
      const next = tab ?? prior?.tab
      if (prior?.open === open && next === prior.tab) return previous
      return new Map(previous).set(id, { open, tab: next })
    })
  }

  function panel(tab?: Tab) {
    remember(true, tab ?? activeTab)
    if (compact) setFront(id)
  }
  function closePanel() {
    remember(false)
    setFront(undefined)
    if (compact) setShowTasks(true)
  }
  function setLeft(value: boolean) {
    setShowTasks(value)
    setFront(undefined)
  }
  function resizePanels() {
    const narrow = innerWidth < 1100
    if (narrow === compact) return
    setFront(narrow && !left && sideOpen ? id : undefined)
    setCompact(narrow)
  }
  function dismissCompactPanel() {
    setFront(undefined)
  }
  return {
    left,
    setLeft,
    activeTab,
    sideOpen,
    panel,
    closePanel,
    resizePanels,
    dismissCompactPanel,
  }
}
