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

// A single ellipsis can make two long titles look identical. Reserve room for
// their first differing word, or a late search hit. Do not measure the DOM.
let graphemes: Intl.Segmenter | undefined
export function titleSplits(tasks: readonly Task[], terms: readonly string[]) {
  const groups = new Map<string, Task[]>()
  const splits = new Map<string, number>()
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
      const pivot = match >= 6 ? match : shared.get(title)
      if (!pivot) continue
      graphemes ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' })
      const segments = [...graphemes.segment(title)]
      let index = 0,
        normalized = 0
      // Lowercasing may change the number of code units in a search term.
      for (const part of segments) {
        if ((match >= 6 ? normalized : part.index) > pivot) break
        index = part.index
        if (match >= 6) normalized += searchText(part.segment).length
      }
      const cut = Math.min(index, segments.at(-3)?.index ?? 0)
      if (cut > 0) splits.set(id, cut)
    }
  }
  return splits
}
