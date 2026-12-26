import type { Project } from '../shared'

type Folder = Pick<Project, 'id' | 'path' | 'name' | 'discussion'>

export const searchText = (text: string) => text.toLowerCase().replaceAll('\\', '/')

// Group by display name before looking at any paths. Keep only the shortest
// distinguishing suffix, including a drive letter or UNC host when necessary.
export function projectHints(projects: readonly Folder[]) {
  const groups = new Map<string, Folder[]>()
  const hints = new Map<string, string>()
  for (const p of projects) {
    if (p.discussion) continue
    const key = p.name.toLowerCase()
    const group = groups.get(key)
    if (group) group.push(p)
    else groups.set(key, [p])
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const counts = new Map<string, number>()
    const rows = group.map((p) => {
      const parts = p.path.split(/[\\/]+/).filter(Boolean)
      parts.pop()
      if (p.path.startsWith('/')) parts.unshift('/')
      let suffix = ''
      const options = parts.reverse().map((dir) => {
        suffix = dir === '/' ? '/' + suffix : dir + (suffix ? '/' + suffix : '')
        const key = suffix.toLowerCase()
        counts.set(key, (counts.get(key) ?? 0) + 1)
        return suffix
      })
      return { p, options }
    })
    const labels = rows.map(({ p, options }) => ({
      p,
      parent: options.find((dir) => counts.get(dir.toLowerCase()) === 1) ?? p.path,
    }))
    // Only abbreviate a prefix shared by the whole group. Removing different
    // prefixes per pair could turn distinct paths into identical labels.
    const first = Array.from(labels[0].parent)
    const others = labels.slice(1).map(({ parent }) => Array.from(parent))
    let shared = 0
    while (shared < first.length && others.every((x) => x[shared] === first[shared])) shared++
    const shorten = shared >= 8 && labels.every(({ p, parent }) => parent !== p.path)
    for (const { p, parent } of labels) {
      hints.set(
        p.id,
        shorten
          ? '…' +
              Array.from(parent)
                .slice(shared - 2)
                .join('')
          : parent,
      )
    }
  }
  return hints
}

export function projectLabel(project: Folder, hints: ReadonlyMap<string, string>) {
  const parent = hints.get(project.id)
  if (!parent) return project.name
  if (parent === project.path) return parent
  return parent.replace(/\/$/, '') + '/' + project.name
}
