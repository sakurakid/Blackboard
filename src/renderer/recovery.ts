import { sender } from '../partner'
import { turnRoot, type Task } from '../shared'

// Recover only the visible composer and last turn. Never serialize a snapshot
// here: it contains attachments, tool activity, account and hidden prompt data.
type Conversation = Pick<Task, 'id' | 'runs' | 'draft'>
export function recoveryText(
  task: Conversation | undefined,
  draft: string,
  restored?: Conversation,
) {
  if (!task) return draft.trim() && draft !== restored?.draft ? '草稿\n' + draft : ''
  const saved = restored?.id === task.id ? restored : undefined
  const lines: string[] = []
  if (draft.trim() && draft !== saved?.draft) lines.push('草稿\n' + draft)
  const last = task.runs.at(-1)
  if (last) {
    const root = turnRoot(last)
    const prompt = last.dispatch?.message || last.prompt
    const prior = saved?.runs.filter((r) => turnRoot(r) === root) ?? []
    if (prompt && !prior.some((r) => (r.dispatch?.message || r.prompt) === prompt))
      lines.push('提问\n' + prompt)
    const answers = new Map(prior.map((r) => [r.id, r.answer]))
    for (const r of task.runs) {
      if (turnRoot(r) !== root) continue
      const text = r.preview || r.answer
      if (!text || answers.get(r.id) === text) continue
      lines.push(sender(r) + (r.preview ? ' · 回复片段' : '') + '\n' + text)
    }
  }
  return lines.join('\n\n')
}
