import type { Change } from '../shared'

// Unsubmitted comments are scoped to this window. Never attach them to an
// engine snapshot or send them to a model until the user adds one to a draft.
// index is the position in this exact diff, number/end are inclusive source
// coordinates. Ranges cannot cross gaps, so only the last source line is needed.
export type Line = { index: number; number: number; deleted: boolean; end?: number }
export const lastIndex = (line: Line) => line.index + (line.end ?? line.number) - line.number

export function lineLabel({ deleted, number, end }: Line) {
  const range = end === undefined ? number : number + '–' + end
  return (deleted ? '旧版第 ' : '第 ') + range + ' 行' + (deleted ? '（已删除）' : '')
}

// Check the intervening rows as well as the two ends. Two new lines may
// enclose a deleted line, even when their source line numbers are consecutive.
export function span(diff: string, anchor: Line, target: Line): Line | string {
  const rows = diff.split('\n')
  const [first, last] = anchor.index <= target.index ? [anchor, target] : [target, anchor]
  for (let i = first.index; i <= last.index; i++) {
    const kind = rows[i]?.[0]
    if (kind !== '-' && kind !== '+' && kind !== ' ') return '请在同一段差异里选行'
    if ((kind === '-') !== first.deleted) return '删除行和新版内容请分开批注'
  }
  if (last.number - first.number !== last.index - first.index) return '行号已变化，请重新选择'
  return {
    index: first.index,
    number: first.number,
    deleted: first.deleted,
    end: first.index === last.index ? undefined : last.number,
  }
}
export type Note = {
  task: string
  file: string
  version: string
  line: Line
}

export const noteLimit = 64
export const noteLength = 3000

// File order comes from the current diff. A path alone cannot recover a line
// after the underlying file was edited, deleted or renamed.
type FileVersion = Pick<Change, 'path' | 'key' | 'kind' | 'omitted'>
export function matchesNote(note: Note, file: FileVersion) {
  return (
    file.path === note.file && file.key === note.version && !file.omitted && file.kind !== '?'
  )
}
export const diffOrder = (a: Note, b: Note) => a.line.index - b.line.index

export function groupNotes(notes: readonly Note[], files: readonly FileVersion[]) {
  const ready: Note[] = []
  const old = new Set(notes)
  if (notes.length) {
    for (const file of files) {
      for (const note of notes.filter((item) => matchesNote(item, file)).sort(diffOrder))
        if (old.delete(note)) ready.push(note)
    }
  }
  return { ready, old: [...old] }
}

export class ReviewNotes {
  private revision = 0
  private text = new Map<Note, string>()
  private list: readonly Note[] = []
  private listeners = new Set<() => void>()

  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }
  snapshot = () => this.list

  latest(task: string, file: string, version: string) {
    let latest: Note | undefined
    for (const item of this.text.keys())
      if (item.task === task && item.file === file && item.version === version) latest = item
    return latest
  }
  lastFile(task: string) {
    let file: string | undefined
    for (const note of this.text.keys()) if (note.task === task) file = note.file
    return file
  }
  read(note: Note) {
    return this.text.get(note) ?? ''
  }
  // Only membership changes invalidate the file list. Typing stays local to
  // the line editor, including when the diff contains thousands of rows.
  private publish() {
    this.list = [...this.text.keys()]
    for (const listener of this.listeners) listener()
  }
  private overlaps(note: Note, line: Line) {
    return this.list.some(
      (item) =>
        item !== note &&
        item.task === note.task &&
        item.file === note.file &&
        item.version === note.version &&
        item.line.index <= lastIndex(line) &&
        line.index <= lastIndex(item.line),
    )
  }
  resize(note: Note, line: Line) {
    if (this.overlaps(note, line)) return
    const next = { ...note, line }
    const value = this.text.get(note)
    if (value !== undefined) {
      this.text.delete(note)
      this.text.set(next, value)
      this.revision++
      this.publish()
    }
    return next
  }
  write(note: Note, text: string) {
    if (!text.trim()) {
      this.discard(note)
      return true
    }
    if (text.length > noteLength) return false
    const fresh = !this.text.has(note)
    if (fresh && (this.text.size >= noteLimit || this.overlaps(note, note.line))) return false
    // Use insertion order for returning to the last edited file, without
    // rebuilding the visible list or retaining a separate navigation cache.
    if (!fresh) this.text.delete(note)
    this.revision++
    this.text.set(note, text)
    if (fresh) this.publish()
    return true
  }
  capture(task: string, notes: readonly Note[]) {
    if (!notes.length) return
    const revision = this.revision
    const lines: string[] = []
    for (const note of notes) {
      const text = this.read(note).trim()
      if (note.task !== task || !text) return
      const deleted = note.line.deleted ? '（旧版已删除行）' : ''
      const end = note.line.end === undefined ? '' : '-' + note.line.end
      lines.push('请修改 ' + note.file + ':' + note.line.number + end + deleted + '，' + text)
    }
    return { instruction: lines.join('\n'), current: () => this.revision === revision }
  }
  discard(...notes: Note[]) {
    const count = this.text.size
    for (const note of notes) this.text.delete(note)
    if (this.text.size !== count) {
      this.revision++
      this.publish()
    }
  }
}
