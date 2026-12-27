// Match only single paragraphs where Markdown and the file-link plug-in
// would render the original text. Keep list markers and bare paths out.
export function plainReply(text: string) {
  return (
    /^[\p{L}\p{N} ，。！？、：；,.!?-]+$/u.test(text) &&
    !/^ {4}|^ {0,3}(?:-|\d{1,9}\.(?: |$))/.test(text) &&
    !/\.[a-z]|www\.|README|LICENSE|Makefile|Dockerfile/i.test(text)
  )
}

// Markdown paragraph spacing can double the line count of a short reply.
// Keep a physical bound too, since blank lines in a code fence are visible.
export function longWorkReply(text: string) {
  if (text.length > 360) return true
  const lines = text.split('\n')
  return lines.length > 16 || (lines.length > 8 && lines.filter((line) => line.trim()).length > 8)
}

// Cheap eligibility checks only. Markdown + KaTeX still parse the source.
// Fenced examples, inline code and prices should not pull in the math renderer.
export function mayHaveMath(text: string) {
  if (!text.includes('$') && !text.includes('math')) return false
  let fence = ''
  for (const line of text.split('\n')) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)/.exec(line)
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = ''
      continue
    }
    if (marker) {
      if (/^\s*math(?:\s|$)/.test(marker[2])) return true
      fence = marker[1]
      continue
    }
    const words = line.replace(/`+[^`\n]*`+|\\\$/g, '')
    if (words.includes('$$') || /\$(?!\s)[^$\n]+(?<!\s)\$(?!\d)/.test(words)) return true
  }
  return false
}

// Coalesce first loads across answers. A missing chunk must leave the original
// text readable and let a later request try again.
export function optionalModule<T>(load: () => Promise<T>) {
  let pending: Promise<T> | undefined
  let value: T | undefined
  return {
    current: () => value,
    get() {
      return (pending ??= load().then(
        (loaded) => (value = loaded),
        (error) => {
          pending = undefined
          throw error
        },
      ))
    },
  }
}

export const summary = (s: string) =>
  s
    .replace(
      /（(?:建议待确认|草案，尚未写入|已汇入本轮建议|草案已放弃|已放弃，未写入|已写入 [^\n]+)）$/,
      '',
    )
    .trim()
