import type { Run } from '../shared'

// IPC clones unchanged entries on every append. For a completed, standalone
// answer compare every own field. Never walk a dispatch graph or image list.
export function sameAnswer(prev: Run, next: Run) {
  if (prev === next) return true
  if (
    prev.id !== next.id ||
    prev.state !== '已完成' ||
    next.state !== '已完成' ||
    prev.dispatch ||
    next.dispatch ||
    prev.preview ||
    next.preview
  )
    return false

  const keys = Object.keys(prev) as (keyof Run)[]
  if (keys.length !== Object.keys(next).length) return false
  for (const key of keys) {
    if (!Object.hasOwn(next, key)) return false
    const a = prev[key]
    const b = next[key]
    if (Object.is(a, b)) continue
    if (
      key === 'quote' &&
      prev.quote &&
      next.quote &&
      prev.quote.id === next.quote.id &&
      prev.quote.revision === next.quote.revision &&
      prev.quote.label === next.quote.label &&
      prev.quote.stale === next.quote.stale &&
      prev.quote.beforeCommit === next.quote.beforeCommit &&
      prev.quote.text === next.quote.text
    )
      continue
    if (key === 'attachments' && Array.isArray(a) && !a.length && Array.isArray(b) && !b.length)
      continue
    return false
  }
  return true
}
