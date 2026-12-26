import { references, type Task } from '../shared'
import { read } from './workspace'

export function sources(t: Task, refs = references(t)) {
  if (refs.length > 8) throw Error('每轮最多引用 8 个文件')
  const files = new Map(refs.map((file) => [file, read(t.dir, file)]))
  if ([...files.values()].reduce((n, v) => n + Buffer.byteLength(v), 0) > 120000)
    throw Error('引用文件合计超过 120 KB，请分轮处理')
  return files
}
export function setRefs(t: Task, refs: string[]) {
  const unique = [...new Set(refs)]
  sources(t, unique)
  t.refs = unique
  t.ref = unique[0] || ''
}

// A native edit can rename or delete an attachment between two messages.
export function pruneReferences(t: Task) {
  const keep: string[] = []
  const removed: string[] = []
  for (const file of references(t)) {
    try {
      sources(t, [...keep, file])
      keep.push(file)
    } catch {
      removed.push(file)
    }
  }
  if (removed.length) setRefs(t, keep)
  return removed
}
