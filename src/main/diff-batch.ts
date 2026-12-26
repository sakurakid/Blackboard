// Recognize only ordinary, complete text patches. Any unrecognized header,
// truncated hunk or extra byte makes the entire batch ineligible for reuse.
export function splitPatches(raw: string, files: string[]) {
  const result = new Map<string, string>()
  let offset = 0
  const take = () => {
    const end = raw.indexOf('\n', offset)
    if (end < 0) return ''
    const line = raw.slice(offset, end)
    offset = end + 1
    return line
  }
  for (const file of files) {
    const start = offset
    if (take() !== 'diff --git a/' + file + ' b/' + file) return
    if (!/^index [a-f0-9]+\.\.[a-f0-9]+ 100(?:644|755)$/.test(take())) return
    const before = take(),
      after = take()
    if (before !== '--- a/' + file && before !== '--- a/' + file + '\t') return
    if (after !== '+++ b/' + file && after !== '+++ b/' + file + '\t') return
    do {
      const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@(?: |$)/.exec(take())
      if (!hunk) return
      let old = Number(hunk[1] ?? 1),
        next = Number(hunk[2] ?? 1)
      if (!old && !next) return
      while (old || next) {
        const kind = take()[0]
        if (kind !== ' ' && kind !== '+' && kind !== '-') return
        if (kind !== '+') old--
        if (kind !== '-') next--
        if (old < 0 || next < 0) return
        // The localized "No newline at end of file" marker consumes neither side.
        if (raw.startsWith('\\ ', offset) && !take()) return
      }
    } while (raw.startsWith('@@ ', offset))
    result.set(file, raw.slice(start, offset))
  }
  if (offset === raw.length && result.size === files.length) return result
}

type Candidate = { path: string; bytes: number }
export function batchedPatches(items: Candidate[], read: (paths: string[]) => string) {
  const patches = new Map<string, string>()
  let group: string[] = [],
    size = 0,
    length = 0
  function flush() {
    if (group.length > 1) {
      try {
        const result = splitPatches(read(group), group)
        if (result) for (const [file, diff] of result) patches.set(file, diff)
      } catch {
        // Fall back to individual queries, which report file-specific errors.
      }
    }
    group = []
    size = length = 0
  }
  for (const item of items) {
    if (
      group.length >= 40 ||
      size + item.bytes > 800_000 ||
      length + item.path.length + 3 > 6000
    )
      flush()
    group.push(item.path)
    size += item.bytes
    length += item.path.length + 3
  }
  flush()
  return patches
}
