import { names, type Task } from '../shared'
import { searchText } from './project-labels'

// The next explicit recipient takes precedence over the previous reply.
export function taskAgent(task: Task) {
  const last = task.runs.at(-1)
  const compared = task.direct
    ? task.direct.kind === 'compare'
    : task.summary?.compared || last?.dispatch?.direct?.kind === 'compare'
  const provider =
    task.direct?.providers[0] ||
    task.summary?.provider ||
    last?.dispatch?.planner?.provider ||
    last?.provider ||
    task.provider
  return { provider, compared }
}

// Keep equal names distinct even when live filtering removes one of them.
// Normal rows need neither a second line nor a provider badge.
export function taskHints(tasks: readonly Task[]) {
  const groups = new Map<string, Task[]>()
  const hints = new Map<string, string>()
  for (const task of tasks) {
    const key = [task.pid, !!task.archived, searchText(task.title)].join('\0')
    const group = groups.get(key)
    if (group) group.push(task)
    else groups.set(key, [task])
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const counts = new Map<string, number>()
    for (const task of group) {
      const { compared, provider } = taskAgent(task)
      const hint = task.branch || (compared ? '分别回答' : names[provider])
      hints.set(task.id, hint)
      counts.set(hint, (counts.get(hint) ?? 0) + 1)
    }
    for (const task of group) {
      const hint = hints.get(task.id)!
      if (counts.get(hint)! > 1) hints.set(task.id, hint + ' · ' + task.id.slice(0, 4))
    }
  }
  return hints
}
