import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { executeGit, git, validatePath } from './workspace'

// Each step owns the exact before and after trees, including uncommitted dependencies.
// Never infer its base from HEAD, patch context, or another writer's view.
export type Trees = { base: string; after: string }
type Entry = { mode: string; oid: string }
type Index = (args: string[], input?: string) => string
const same = (a?: Entry, b?: Entry) => a?.oid === b?.oid && a?.mode === b?.mode
const plain = (a?: Entry): a is Entry => a?.mode === '100644' || a?.mode === '100755'
export class TextConflict extends Error {}

function entries(raw: string) {
  const result = new Map<string, Entry>()
  for (const line of raw.split('\0').filter(Boolean)) {
    const tab = line.indexOf('\t')
    const [mode, type, hash] = line.slice(0, tab).split(' ')
    // ls-tree: <mode> blob <oid> ; ls-files --stage: <mode> <oid> 0
    if (tab < 0 || (type !== 'blob' && hash !== '0')) throw Error('无法安全汇入特殊文件')
    result.set(line.slice(tab + 1), { mode, oid: type === 'blob' ? hash : type })
  }
  return result
}

function tree(dir: string, revision: string, files: string[]) {
  return entries(git(dir, 'ls-tree', '-z', revision, '--', ...files))
}

function text(dir: string, entry: Entry | undefined, file: string) {
  if (plain(entry)) {
    const data = git(dir, 'cat-file', 'blob', entry.oid)
    if (
      Buffer.byteLength(data) <= 100000 &&
      !/[\0\uFFFD]/.test(data) &&
      !/^[ \t]*(?:<{7}|>{7}|={7}|\|{7})(?:\s|$)/m.test(data)
    )
      return data
  }
  throw Error(file + ' 文件过大、不是普通文本或含冲突标记，已保留差异')
}

// merge-file is the low-level, built-in text merger. It never selects a custom
// driver from the repository. Even its conflict output stays outside the checkout.
function mergeText(root: string, contents: string[]) {
  const tmp = fs.mkdtempSync(path.join(root, 'merge-'))
  try {
    const files = contents.map((data, i) => {
      const file = path.join(tmp, String(i))
      fs.writeFileSync(file, data, { mode: 0o600 })
      return file
    })
    const args = ['merge-file', '-p', '--diff3', '-L', 'ours', '-L', 'base', '-L', 'theirs']
    const out = spawnSync('git', [...args, ...files], {
      cwd: tmp,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 20000,
      maxBuffer: 4_000_000,
    })
    if (out.status === 0) return { clean: true, data: out.stdout }
    if (out.status && out.status > 0 && out.status <= 127 && /^<<<<<<< ours$/m.test(out.stdout))
      return { clean: false, data: out.stdout }
    throw Error('Git 无法安全合并文本，已保留差异')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

// Reproduce the exact diff3 slots using the same inputs verifyRecovery checks.
// Renames, add/add, deletions, mode changes and binary conflicts fail closed.
export function conflictInputs(
  root: string,
  dir: string,
  ancestor: string,
  target: string,
  source: string,
  files: string[],
) {
  if (files.length > 80) throw Error('冲突文件过多，请在 Git 中核对')
  const trees = [target, ancestor, source].map((ref) => tree(dir, ref, files))
  const unique = new Set<string>()
  return files.map((file) => {
    validatePath(file)
    const key = file.normalize().toLowerCase()
    if (unique.has(key) || /(?:^|\/)(?:AGENTS|CLAUDE|GEMINI)\.md$/i.test(file))
      throw Error('冲突路径不适合自动处理')
    unique.add(key)
    const versions = trees.map((t) => t.get(file))
    const mode = versions[0]?.mode
    if (!mode || versions.some((v) => !plain(v) || v.mode !== mode))
      throw Error('合并涉及新增、删除、重命名或权限冲突，请在 Git 中核对')
    const contents = versions.map((v) => text(dir, v, file))
    const marked = mergeText(root, contents)
    if (marked.clean || Buffer.byteLength(marked.data) > 100000) throw Error('无法安全定位文本冲突')
    return { file, mode, text: marked.data }
  })
}

export function mergeStep(root: string, dir: string, run: Index, trees: Trees, files: string[]) {
  const before = tree(dir, trees.base, files)
  const after = tree(dir, trees.after, files)
  const current = entries(run(['ls-files', '--stage', '-z', '--', ...files]))
  const updates = []
  const conflicts = []
  for (const file of files) {
    const base = before.get(file)
    const ours = current.get(file)
    const theirs = after.get(file)
    if (same(base, theirs) || (theirs && !plain(theirs)) || (base && !plain(base)))
      throw Error('独立步骤的文件版本异常，已保留差异')
    let next = theirs
    if (!same(ours, base)) {
      if (!theirs || !ours || ours.mode !== theirs.mode || (base && base.mode !== ours.mode))
        throw Error(file + ' 同时涉及删除或权限变化，已保留差异')
      if (same(ours, theirs)) {
        text(dir, ours, file)
        continue
      }
      if (!base) throw Error(file + ' 被并行创建为不同版本，已保留差异')
      const merged = mergeText(
        root,
        [ours, base, theirs].map((e) => text(dir, e, file)),
      )
      if (!merged.clean) {
        conflicts.push(file)
        continue
      }
      const oid = executeGit(dir, {}, ['hash-object', '-w', '--stdin'], merged.data).trim()
      next = { mode: base.mode, oid }
    }
    updates.push(
      (next ? next.mode + ' ' + next.oid : '0 ' + '0'.repeat(trees.base.length)) +
        '\t' +
        file +
        '\0',
    )
  }
  if (conflicts.length) {
    // A retry may re-create all changes in this step, never grant it binary or deletion edits.
    for (const file of files) {
      const base = before.get(file)
      const result = after.get(file)
      if (base && result?.mode !== base.mode) throw Error('冲突步骤包含删除或权限变化，已保留差异')
      if (base) text(dir, base, file)
      text(dir, result, file)
    }
    throw new TextConflict(conflicts.join('、'))
  }
  if (updates.length) run(['update-index', '-z', '--index-info'], updates.join(''))
}

// Inputs containing markers are rejected by text(). The built-in diff3 output is
// prefix, then repeated groups of [ours, base, theirs, untouched text]. Only the
// conflict slots can vary. Search forward without building a regex from code.
function keepsMergedText(marked: string, actual: string) {
  const parts = marked.split(/^(?:<<<<<<< ours|\|{7} base|=======|>>>>>>> theirs)\r?\n/m)
  if (
    parts.length < 5 ||
    parts.length % 4 !== 1 ||
    !actual.startsWith(parts[0]) ||
    !actual.endsWith(parts.at(-1)!)
  )
    return false
  let start = parts[0].length
  for (let i = 1; i < parts.length; i += 4) {
    const [ours, base, theirs, fixed] = parts.slice(i, i + 4)
    const end = i + 4 === parts.length ? actual.length - fixed.length : actual.indexOf(fixed, start)
    if (end < start || (fixed && actual[end - 1] !== '\n')) return false
    const replacement = actual.slice(start, end).trim()
    if (!replacement || [ours, base, theirs].some((s) => s.trim() === replacement)) return false
    if (!base) {
      // Competing insertions have no old content to replace. Keep both additions.
      const added = new Set(replacement.split('\n').map((line) => line.trim()))
      if ((ours + theirs).split('\n').some((line) => line.trim() && !added.has(line.trim())))
        return false
    }
    start = end + fixed.length
  }
  return true
}

export function verifyRecovery(
  root: string,
  dir: string,
  original: Trees,
  retry: Trees,
  files: string[],
) {
  const before = tree(dir, original.base, files)
  const failed = tree(dir, original.after, files)
  const winner = tree(dir, retry.base, files)
  const combined = tree(dir, retry.after, files)
  for (const file of files) {
    const base = before.get(file)
    const theirs = failed.get(file)
    const current = winner.get(file)
    const next = combined.get(file)
    if (!next || !theirs || next.mode !== (current || theirs).mode)
      throw Error('接力删除了文件或改变了权限，已保留差异')
    const lost = Error('接力未保留 ' + file + ' 的原有改动，已保留差异')
    if (same(current, base) || same(current, theirs)) {
      if (!same(next, theirs)) throw lost
      continue
    }
    if (!current || !base || current.mode !== theirs.mode || current.mode !== base.mode) throw lost
    const merged = mergeText(
      root,
      [current, base, theirs].map((e) => text(dir, e, file)),
    )
    const data = text(dir, next, file)
    if (merged.clean ? data !== merged.data : !keepsMergedText(merged.data, data)) throw lost
  }
}
