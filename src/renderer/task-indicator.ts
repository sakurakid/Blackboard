import { taskFlags } from '../shared'

// Unread is independent from the outcome. A new result must never hide an error.
export function taskIndicator(state: string, unread: boolean, draft: boolean) {
  const { failed, blocked, running } = taskFlags(state)
  const text = blocked || running || unread ? state : draft ? '草稿' : ''
  const tone = failed
    ? 'red'
    : blocked
      ? 'gold'
      : running
        ? 'working-label'
        : unread
          ? 'blue'
          : 'muted'
  return { text, tone, blocked, running }
}
