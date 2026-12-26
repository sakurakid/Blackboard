import { sender } from '../partner'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { turnRoot, type Task } from '../shared'
import { thread } from './thread'
import { atomic, hash } from './workspace'

export type LogTarget = { file: string; digest?: string }
type Entry = {
  log?: LogTarget
  notice?: { token: string; label: string }
  draft?: boolean
}

export function saveReason(error: unknown) {
  if (error instanceof Error && error.message.startsWith('任务历史')) return error.message
  switch ((error as NodeJS.ErrnoException)?.code) {
    case 'ENOSPC':
      return '磁盘空间不足'
    case 'EBUSY':
      return '文件正被占用'
    case 'EPERM':
    case 'EACCES':
      return '文件被占用或没有写入权限'
    default:
      return '请检查磁盘空间和目录权限'
  }
}

// A failed write retains task identities only. The replies stay in the same
// worker state that powers the open conversation. No CLI or Git operation is
// held here, so retrying these writes cannot replay an external action.
export class PendingSaves {
  private items = new Map<Task, Entry>()
  issue?: string

  stage(t: Task, label?: string, log?: LogTarget) {
    const item = this.items.get(t) ?? {}
    if (log) item.log = log
    if (label) {
      t.unread = randomUUID()
      item.notice = { token: t.unread, label }
    }
    this.items.set(t, item)
  }

  draft(t: Task) {
    this.stage(t)
    this.items.get(t)!.draft = true
  }

  conversations() {
    const tasks = new Set<Task>()
    for (const [t, item] of this.items) if (item.log) tasks.add(t)
    return tasks
  }

  // Called only by an explicit copy action. Exclude prior conversations,
  // hidden context, CLI diagnostics, file attachments and account details.
  text() {
    if (!this.issue) return ''
    const parts: string[] = []
    for (const [t, item] of this.items) {
      const lines: string[] = []
      if (item.log) {
        const last = t.runs.at(-1)
        if (last) {
          const root = turnRoot(last)
          const runs = t.runs.filter((r) => turnRoot(r) === root)
          lines.push(last.dispatch?.message || last.prompt)
          for (const r of runs) {
            if (r.answer) lines.push(sender(r) + '\n' + r.answer)
          }
        }
      }
      if (item.notice && !item.log) lines.push(item.notice.label)
      if (t.draft && (item.draft || item.log) && !lines.includes(t.draft))
        lines.push('草稿\n' + t.draft)
      if (lines.length) parts.push(lines.join('\n\n'))
    }
    return parts.join('\n\n---\n\n')
  }

  flush(save: () => void, signal: (id: string, label: string) => void) {
    try {
      save()
      for (const [t, { log: target }] of this.items) {
        if (!target) continue
        const text = thread(t)
        const stat = fs.lstatSync(target.file)
        if (!stat.isFile() || stat.nlink !== 1) throw Error('无法更新对话记录')
        const current = hash(fs.readFileSync(target.file))
        const next = hash(text)
        if (current !== target.digest && current !== next) {
          // The complete reply is already in the authoritative revision.
          // Keep a concurrently edited, user-visible log intact.
          continue
        }
        if (current !== next) atomic(target.file, text)
        target.digest = next
      }
    } catch (error) {
      this.issue = saveReason(error)
      return false
    }
    this.issue = undefined
    const done = this.items
    this.items = new Map()
    for (const [t, { notice }] of done) {
      if (notice && t.unread === notice.token) signal(t.id, notice.label)
    }
    return true
  }
}
