import type { Change } from '../shared'

// Unsubmitted comments are scoped to this window. Never attach them to an
// engine snapshot or send them to a model until the user adds one to a draft.
export type Line = { index: number; label: string; number: number }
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
export function groupNotes(notes: readonly Note[], files: readonly FileVersion[]) {
  const ready: Note[] = []
  const old = new Set(notes)
  if (notes.length) {
    for (const file of files) {
      const note = notes.find((item) => matchesNote(item, file))
      if (note && old.delete(note)) ready.push(note)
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

  find(task: string, file: string) {
    return this.list.find((item) => item.task === task && item.file === file)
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
  write(note: Note, text: string) {
    if (!text.trim()) {
      this.discard(note)
      return true
    }
    if (text.length > noteLength) return false
    const fresh = !this.text.has(note)
    if (fresh && (this.text.size >= noteLimit || this.find(note.task, note.file))) return false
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
      const deleted = note.line.label.startsWith('旧版') ? '（旧版已删除行）' : ''
      lines.push('请修改 ' + note.file + ':' + note.line.number + deleted + '，' + text)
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
