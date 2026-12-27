import type { Command, Snapshot } from '../shared'

// Only sidebar clicks may replace this intent. The worker changes its current
// task before it replies, so always compare with its last acknowledgement.
export type RowSelection = { id: string; archived: boolean }

export async function selectRows(
  first: Command,
  target: RowSelection,
  current: () => boolean,
  invoke: Window['desk']['invoke'],
): Promise<{ received: Snapshot | null; issue?: string }> {
  let requested = first.id
  let received = await invoke(first)
  while (received && current()) {
    if (received.current !== requested) return { received, issue: '任务已变化，请核对当前任务' }
    if (received.current === target.id || received.saveIssue) break
    requested = target.id
    const row = received.tasks.find((t) => t.id === requested)
    if (!row || !!row.archived !== target.archived)
      return { received, issue: '所选任务已变化，请重新选择' }
    try {
      const next = await invoke({ action: 'select', id: requested })
      if (!next) throw Error('未能打开所选任务')
      received = next
    } catch (error) {
      // A failed select rolls back to the last *confirmed* row, which may
      // differ from the still-visible editor. Never unlock the old editor.
      if (!current()) return { received: null }
      const refreshed = await invoke({ action: 'get' }).catch(() => null)
      const issue = (error as Error).message.replace(/^.*?Error: /, '').slice(0, 540)
      return { received: refreshed ?? received, issue }
    }
  }
  return { received }
}
