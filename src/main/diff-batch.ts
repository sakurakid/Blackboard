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

// Deletions have no context or added lines. Validate each whole section against
// the requested paths. Missing files or unsupported patches fall back on their
// own. Unknown, duplicate or reordered headers invalidate the whole response.
export function splitDeletions(raw: string, files: string[]) {
  const headers = new Map(files.map((file, i) => ['diff --git a/' + file + ' b/' + file, i]))
  const result = new Map<string, string>()
  let last = -1
  // A literal CR or Unicode line separator can occur inside a removed line.
  // Only LF delimits Git records.
  for (const patch of raw.split(/(?<=\n)(?=diff --git )/)) {
    const lines = patch.split('\n')
    const index = headers.get(lines[0])
    if (index === undefined || index <= last) return
    last = index
    const file = files[index]
    if (
      lines.pop() !== '' ||
      !/^deleted file mode 100(644|755)$/.test(lines[1]) ||
      !/^index [a-f0-9]+\.\.0+$/.test(lines[2]) ||
      (lines[3] !== '--- a/' + file && lines[3] !== '--- a/' + file + '\t') ||
      lines[4] !== '+++ /dev/null'
    )
      continue
    const hunk = /^@@ -1(?:,([1-9]\d*))? \+0,0 @@$/.exec(lines[5])
    if (!hunk) continue
    if (lines.at(-1)?.startsWith('\\ ')) lines.pop()
    if (lines.length !== 6 + Number(hunk[1] ?? 1)) continue
    if (lines.every((line, i) => i < 6 || line.startsWith('-'))) result.set(file, patch)
  }
  return result
}

type Candidate = { path: string; bytes: number }
export function batchedPatches(
  items: Candidate[],
  read: (paths: string[]) => string,
  split = splitPatches,
) {
  const patches = new Map<string, string>()
  let group: string[] = [],
    size = 0,
    length = 0
  function flush() {
    if (group.length > 1) {
      try {
        const result = split(read(group), group)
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
