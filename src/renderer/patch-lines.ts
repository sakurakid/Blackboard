// Keep the source index in the original Git patch. Drafts refer to that
// position, including any file headers and gaps between hunks.
export type PatchRow = {
  index: number
  text: string
  hunk?: string
  before?: number
  after?: number
  highlight?: [number, number]
}

let segmenter: Intl.Segmenter | undefined
function glyphs(text: string) {
  if (/^[\x20-\x7e]*$/.test(text)) return text
  segmenter ??= new Intl.Segmenter()
  return Array.from(segmenter.segment(text), (part) => part.segment)
}

// Small, equally sized replacements only. No guess at alignment for moved
// lines, and no substring search inside long runs or generated files.
function highlight(a: PatchRow, b: PatchRow) {
  if (a.text.length > 513 || b.text.length > 513) return
  const left = glyphs(a.text.slice(1)),
    right = glyphs(b.text.slice(1))
  let first = 0,
    last = 0,
    start = 0,
    end = 0
  const limit = Math.min(left.length, right.length)
  while (first < limit && left[first] === right[first]) {
    start += left[first].length
    first++
  }
  while (
    first + last < limit &&
    left[left.length - 1 - last] === right[right.length - 1 - last]
  ) {
    last++
    end += left[left.length - last].length
  }
  if ((first + last) * 10 < Math.max(left.length, right.length) * 3) return
  for (const row of [a, b]) {
    const stop = row.text.length - 1 - end
    if (start < stop) row.highlight = [start, stop]
  }
}

function range(label: string, position: number, count = '1') {
  const size = Number(count)
  if (!size) return ''
  return label + ' ' + position + (size > 1 ? '–' + (position + size - 1) : '')
}

export function patchLayout(diff: string) {
  const rows: PatchRow[] = []
  let before = 0,
    after = 0,
    digits = 2,
    budget = 256
  let removed = 0,
    added = 0
  function finish() {
    if (removed && removed === added && removed <= Math.min(32, budget)) {
      const mid = rows.length - added
      for (let i = 0; i < added; i++) highlight(rows[mid - removed + i], rows[mid + i])
      budget -= added
    }
    removed = added = 0
  }

  const lines = diff.split('\n')
  for (let index = 0; index < lines.length; index++) {
    const text = lines[index]
    const sign = text[0]
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(text)
    if (before || after) {
      if (sign !== '+' && (sign !== '-' || added)) finish()
      if (sign === '+' || sign === '-' || sign === ' ') {
        if (sign === '-') removed++
        if (sign === '+') added++
        digits = Math.max(digits, String(Math.max(before, after)).length)
        rows.push({
          index,
          text,
          before: sign === '+' ? undefined : before++,
          after: sign === '-' ? undefined : after++,
        })
        continue
      }
    }
    if (hunk) {
      before = Number(hunk[1])
      after = Number(hunk[3])
      const context = [
        range('旧', before, hunk[2]),
        range('新', after, hunk[4]),
        hunk[5].trim(),
      ]
      rows.push({ index, text, hunk: context.filter(Boolean).join('    ') })
    } else if (
      text &&
      (before ||
        after ||
        !/^(new file mode |deleted file mode |diff --git|index |--- |\+\+\+ |Index:|===)/.test(
          text,
        ))
    ) {
      rows.push({ index, text })
    }
  }
  finish()
  return { rows, digits }
}
