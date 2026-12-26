import { names, type TaskListItem } from '../shared'
import { searchText } from './project-labels'

// The next explicit recipient takes precedence over the previous reply.
export function taskAgent(task: TaskListItem) {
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
export function taskHints(tasks: readonly TaskListItem[]) {
  const groups = new Map<string, TaskListItem[]>()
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

// A single ellipsis can make two long titles look identical. Reserve room for
// their first differing word, or a late search hit. Do not measure the DOM.
export function titleOffsets(tasks: readonly TaskListItem[], terms: readonly string[]) {
  const groups = new Map<string, TaskListItem[]>()
  const offsets = new Map<string, number>()
  for (const t of tasks) {
    if (t.title.length <= 7) continue
    const key = [t.pid, !!t.archived, t.title.slice(0, 7)].join('\0')
    const group = groups.get(key)
    if (group) group.push(t)
    else groups.set(key, [t])
  }
  for (const group of groups.values()) {
    if (group.length < 2 && !terms.length) continue
    const shared = new Map<string, number>()
    // Each title's closest prefix match is adjacent in lexical order.
    const titles = [...new Set(group.map((t) => t.title))].sort()
    for (let i = 1; i < titles.length; i++) {
      const a = titles[i - 1],
        b = titles[i]
      let n = 7
      while (n < a.length && a[n] === b[n]) n++
      shared.set(a, Math.max(n, shared.get(a) || 0))
      shared.set(b, n)
    }
    for (const { id, title } of group) {
      const key = terms.length ? searchText(title) : ''
      let match = -1
      for (const term of terms) match = Math.max(match, key.indexOf(term))
      if (match >= 6 && key.length !== title.length) {
        // A search hit may be in a lowercase string that expanded in length.
        let original = 0,
          normalized = 0
        for (const ch of title) {
          if (normalized >= match) break
          normalized += searchText(ch).length
          original += ch.length
        }
        offsets.set(id, original)
      } else {
        const offset = match >= 6 ? match : shared.get(title)
        if (offset) offsets.set(id, offset)
      }
    }
  }
  return offsets
}

// Segment only when this row renders. A switch between two tasks shouldn't
// allocate grapheme arrays for the other titles on the list.
let graphemes: Intl.Segmenter | undefined
export function titleCut(title: string, offset?: number) {
  if (!offset) return
  graphemes ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  const parts = graphemes.segment(title)
  const at = parts.containing(Math.min(offset, title.length - 1))?.index || 0
  let end = title.length
  for (let n = 0; n < 3 && end; n++) end = parts.containing(end - 1)?.index || 0
  return Math.min(at, end) || undefined
}
