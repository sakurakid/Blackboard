import { isUtf8 } from 'node:buffer'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Run, RunView, StepDiffPreview } from '../shared'
import { redact } from '../redact'
import { atomic, isPlainPath, readBytes, validatePath } from './workspace'

type Changes = RunView['changes'][string]
type RecordRef = Pick<Run, 'files' | 'diffKey'>
const limit = 16 * 1024 * 1024
const damaged = '本步差异已变化或损坏，请核对文件'
const oversized = '本步差异过大，无法预览'
const legacy = '旧记录 · 差异未核验'

function location(root: string, task: string, step: string) {
  if (!/^[\w-]+$/.test(task) || !/^[\w-]+$/.test(step)) throw Error('无效的步骤编号')
  return path.join(root, 'tasks', task, 'runs', step, 'diffs.json')
}

// Bind the exact redacted JSON to the step that produced it. The digest lives
// in task history, outside the preview file. It is not a merge patch.
function key(task: string, step: string, bytes: Buffer) {
  return createHash('sha256')
    .update(JSON.stringify([task, step, bytes.length]))
    .update(bytes)
    .digest('hex')
}

export function saveStepDiffs(root: string, task: string, run: Run, changes: Changes) {
  const file = location(root, task, run.id)
  const bytes = Buffer.from(JSON.stringify(changes))
  if (bytes.length > limit) throw Error(oversized)
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (!isPlainPath(dir)) throw Error('步骤目录不可用')
  atomic(file, bytes)
  run.diffKey = key(task, run.id, bytes)
}

export function inspectStepDiffs(
  root: string,
  task: string,
  step: string,
  ref: RecordRef,
): { changes: Changes; notice?: string } {
  const unavailable = (notice: string) => ({ changes: [], notice })
  try {
    const file = location(root, task, step)
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    if (!stat) return unavailable('本步差异记录缺失')
    if (!stat.isFile() || stat.nlink !== 1 || !isPlainPath(file))
      return unavailable('本步差异记录不可用')
    if (stat.size > limit) return unavailable(oversized)
    const bytes = readBytes(file, stat, limit)
    const old = ref.diffKey === undefined
    if ((!old && ref.diffKey !== key(task, step, bytes)) || !isUtf8(bytes))
      return unavailable(damaged)
    const list = JSON.parse(bytes.toString('utf8'))
    const files = ref.files
    if (
      !Array.isArray(list) ||
      !files?.length ||
      list.length !== files.length ||
      new Set(files).size !== files.length
    )
      return unavailable(damaged)
    const changes: Changes = []
    for (const [i, item] of list.entries()) {
      if (item?.path !== files[i] || typeof item.diff !== 'string') return unavailable(damaged)
      validatePath(item.path)
      changes.push({ path: item.path, diff: old ? redact(item.diff) : item.diff })
    }
    return old ? { changes, notice: legacy } : { changes }
  } catch {
    return unavailable(damaged)
  }
}

// A readable pre-upgrade preview is for people only. Never silently turn a
// failed read into an empty handoff or use an unbound preview as evidence.
export function verifiedStepDiffs(root: string, task: string, step: string, ref?: RecordRef) {
  if (!ref) throw Error('找不到本步差异记录')
  const result = inspectStepDiffs(root, task, step, ref)
  if (result.notice) throw Error(result.notice)
  return result.changes
}

// The renderer gets one bounded text preview, never a path it can open or a
// second copy of the whole step. Re-read on every selection to detect changes.
export function previewStepDiff(
  root: string,
  task: string,
  run: Run,
  file: string,
): StepDiffPreview {
  if (!run.native || run.state === '执行中' || !run.files?.includes(file))
    throw Error('这份文件不在本步记录中')
  const { changes, notice } = inspectStepDiffs(root, task, run.id, run)
  const entry = changes.find((item) => item.path === file)
  if (!entry) return { text: '', notice: notice || damaged }
  const start = entry.diff.indexOf('\n@@ ')
  const content = start < 0 ? entry.diff : entry.diff.slice(start + 1)
  const lines = content.slice(0, 32_000).split('\n', 241)
  const clipped = lines.length > 240 || content.length > 32_000
  const text = lines
    .slice(0, 240)
    .join('\n')
    .replace(/[\uD800-\uDBFF]$/, '')
  return { text, notice, clipped }
}
