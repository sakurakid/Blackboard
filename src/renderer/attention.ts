// A failed task can also have unread output. Count it once as an issue and
// keep the unread dot independent. The navigation pass has its own progress.
export function attentionSummary(issues: number, unread: number) {
  const total = issues + unread
  const label = (n: number, compact: boolean) => (compact && n > 99 ? '99+' : n)
  const describe = (compact: boolean) =>
    [
      issues && '待处理 ' + label(issues, compact),
      unread && (issues ? '仅未读 ' : '未读 ') + label(unread, compact),
    ]
      .filter(Boolean)
      .join(' · ') || '暂无待查看任务'
  return { total, exact: describe(false), text: describe(true) }
}

// A pass belongs to one workspace window. Keep only identifiers so it cannot
// retain old conversations or accidentally acknowledge a newer result.
export type AttentionPass = {
  pending: readonly string[]
  visited: ReadonlySet<string>
  selected?: string
}

// Freeze the order for this pass. Ignore disappearing work and put new
// arrivals after the existing entries, even if they are higher priority.
export function refreshPass(
  pass: AttentionPass | undefined,
  ids: readonly string[],
): AttentionPass {
  if (!pass) return { pending: ids, visited: new Set() }
  const added = new Set(ids)
  const pending = pass.pending.filter((id) => added.delete(id))
  for (const id of added) if (!pass.visited.has(id)) pending.push(id)
  if (
    pending.length === pass.pending.length &&
    pending.every((id, i) => id === pass.pending[i])
  )
    return pass
  return { ...pass, pending }
}

export function nextAttention(
  pass: AttentionPass | undefined,
  ids: readonly string[],
  current: string,
) {
  const round = refreshPass(pass, ids)
  const remaining = round.pending.filter((id) => id !== current)
  const restart = remaining.length === 0 && ids.some((id) => id !== current)
  const next = restart ? ids.find((id) => id !== current) : remaining[0]
  return { round, next, restart, remaining: remaining.length }
}

// Call only after the worker confirms the exact selection. Selecting an item
// directly in the filtered list also advances the same pass.
export function visit(pass: AttentionPass, id: string, previous: string): AttentionPass {
  const visited = new Set(pass.visited)
  if (pass.pending.includes(previous)) visited.add(previous)
  visited.add(id)
  return { pending: pass.pending.filter((item) => !visited.has(item)), visited, selected: id }
}
