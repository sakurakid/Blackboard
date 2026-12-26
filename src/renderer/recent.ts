import type { Task } from '../shared'

export const recentLimit = 6
export function rememberTask(history: readonly string[], id: string) {
  if (!id || history[0] === id) return history
  return [id, ...history.filter((key) => key !== id)].slice(0, recentLimit)
}

// History only contains task IDs confirmed by the main process in this window.
// Fill remaining slots in creation order. Keep the current task last so both
// Ctrl+K and the first Ctrl+Tab highlight the previous task.
export function recentTasks<T extends Pick<Task, 'id' | 'pid' | 'archived'>>(
  tasks: readonly T[],
  projects: ReadonlyMap<string, unknown>,
  current: string,
  history: readonly string[],
): T[] {
  const byId = new Map<string, T>()
  for (const task of tasks) {
    if (!task.archived && projects.has(task.pid)) byId.set(task.id, task)
  }
  const active = byId.get(current)
  byId.delete(current)
  const rows: T[] = []
  const limit = recentLimit - (active ? 1 : 0)
  for (const id of history) {
    const task = byId.get(id)
    if (task && rows.length < limit) {
      rows.push(task)
      byId.delete(id)
    }
  }
  for (const task of byId.values()) {
    if (rows.length === limit) break
    rows.push(task)
  }
  if (active) rows.push(active)
  return rows
}

export function stepIndex(index: number, count: number, backwards: boolean) {
  return (index + (backwards ? -1 : 1) + count) % count
}
