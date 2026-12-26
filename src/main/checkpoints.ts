import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  assertNewPath,
  atomic,
  executeGit,
  git,
  guard,
  hash,
  isPlainPath,
  paths,
  readBytes,
  validatePath,
} from './workspace'
import type { Task, UndoEffect } from '../shared'

// Neither branch checkout nor the real staging area is used to construct snapshots.
export function atIndex(
  root: string,
  dir: string,
  base: string,
  build: (run: (args: string[], input?: string) => string) => void,
) {
  const file = path.join(root, 'index-' + randomUUID())
  const run = (args: string[], input?: string) =>
    executeGit(dir, { GIT_INDEX_FILE: file }, args, input)
  try {
    run(['read-tree', base])
    build(run)
    return run(['write-tree']).trim()
  } finally {
    fs.rmSync(file, { force: true })
    fs.rmSync(file + '.lock', { force: true })
  }
}

export function snapshot(root: string, dir: string, originals?: Map<string, string>) {
  const names = paths(dir)
  if (names.length > 80) throw Error('改动超过 80 个文件，已保留现场，请在工作目录核对')
  for (const name of names) {
    validatePath(name)
    const file = path.join(dir, name)
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    if (stat && (!stat.isFile() || stat.nlink !== 1 || !isPlainPath(file) || stat.size > 5_000_000))
      throw Error('无法安全汇总 ' + name + '，请在工作目录核对')
    if (stat && originals) originals.set(name, hash(readBytes(file, stat, 5_000_000)))
  }
  if (!names.length) return git(dir, 'rev-parse', 'HEAD^{tree}').trim()
  return atIndex(root, dir, 'HEAD', (run) => run(['add', '-A', '--', ...names]))
}

type Checkpoint = {
  group: string
  head: string
  branch: string
  before: string
  after: string
  files: string[]
  effects?: UndoEffect[]
  patch: string
  fingerprint: string
  originals: [string, string][]
}

const flags = ['diff', '--no-renames', '--no-ext-diff', '--no-textconv']
const changed = '工作目录或暂存区有其他改动，已停止撤回'
const unavailable = '撤回记录已变化，请刷新后重试'

function location(root: string, t: Task) {
  if (
    !/^[\w-]+$/.test(t.id) ||
    !/^[\w-]+$/.test(t.pid) ||
    t.dir !== path.join(root, 'worktrees', t.pid, t.id)
  )
    throw Error('只能撤回独立任务工作树的改动')
  return path.join(root, 'tasks', t.id, 'undo.json')
}

// Git status can hide ignored files and normalize line endings. Check the actual
// bytes and all parent directories, including when a deletion will be restored.
function fingerprint(dir: string, files: string[], after: string) {
  const present = new Set(
    git(dir, 'ls-tree', '-z', '--name-only', after, '--', ...files).split('\0'),
  )
  const disk = files.map((name) => {
    validatePath(name)
    let file = dir
    for (const part of name.split('/')) {
      file = path.join(file, part)
      const stat = fs.lstatSync(file, { throwIfNoEntry: false })
      if (!stat) {
        if (present.has(name)) throw Error(changed)
        return null
      }
      if (!isPlainPath(file)) throw Error(changed)
      if (file !== path.join(dir, name)) {
        if (!stat.isDirectory()) throw Error(changed)
      } else {
        if (!present.has(name) || !stat.isFile() || stat.nlink !== 1) throw Error(changed)
        return [stat.mode, hash(readBytes(file, stat, 5_000_000))]
      }
    }
    throw Error(changed)
  })
  const staged = git(dir, ...flags, '--cached', '--raw', '--no-abbrev', '-z', '--')
  return hash(JSON.stringify([disk, staged]))
}

function applyInIndex(
  root: string,
  dir: string,
  from: string,
  patch: string,
  originals?: [string, string][],
) {
  return atIndex(root, dir, from, (run) => {
    run(['apply', '--cached', '--whitespace=nowarn', '-'], patch)
    // The tree hash alone cannot prove that Git's EOL conversion round-trips
    // pre-existing uncommitted edits. Materialize just those files privately.
    if (!originals?.length) return
    const scratch = fs.mkdtempSync(path.join(root, 'verify-undo-'))
    try {
      run([
        'checkout-index',
        '--prefix=' + scratch + path.sep,
        '--',
        ...originals.map(([name]) => name),
      ])
      for (const [name, expected] of originals) {
        const file = path.join(scratch, name)
        if (hash(readBytes(file, fs.lstatSync(file), 5_000_000)) !== expected)
          throw Error(name + ' 的原始字节无法安全还原')
      }
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true })
    }
  })
}

// The reverse patch is durable even after Git collects dangling tree objects.
// Reconstruct only in an isolated index and require an exact target tree.
function load(root: string, t: Task, version: string): Checkpoint {
  if (!version || t.undo?.id !== version) throw Error(unavailable)
  const file = location(root, t)
  if (!fs.existsSync(file) || !isPlainPath(file)) throw Error(unavailable)
  const raw = fs.readFileSync(file, 'utf8')
  if (hash(raw) !== version) throw Error(unavailable)
  const c: Checkpoint = JSON.parse(raw)
  if (
    c.head !== t.head ||
    c.branch !== t.branch ||
    c.group !== t.undo.group ||
    JSON.stringify(c.files) !== JSON.stringify(t.undo.files) ||
    JSON.stringify(c.effects) !== JSON.stringify(t.undo.effects)
  )
    throw Error(unavailable)
  return c
}

function save(
  root: string,
  t: Task,
  group: string,
  before: string,
  after: string,
  raw: Map<string, string>,
) {
  if (before === after) {
    delete t.undo
    return
  }
  const dir = t.dir
  const fields = git(dir, ...flags, '--raw', '-z', before, after, '--').split('\0')
  const files: string[] = []
  const effects: UndoEffect[] = []
  const names = new Set<string>()
  for (let i = 0; i < fields.length - 1; i += 2) {
    const name = fields[i + 1]
    validatePath(name)
    const key = name.normalize().toLowerCase()
    if (
      !/^:(?:100644|100755|000000) (?:100644|100755|000000) /.test(fields[i]) ||
      /(?:^|\/)\.(?:gitignore|gitattributes)$/i.test(name) ||
      names.has(key) ||
      names.size >= 80
    )
      throw Error('不支持撤回此类文件或路径')
    names.add(key)
    files.push(name)
    // These are the two trees of this turn. The cumulative diff from HEAD can
    // have a different status for the same file, or no change at all.
    const status = fields[i].slice(-1)
    if (!['A', 'D', 'M'].includes(status)) throw Error(unavailable)
    effects.push(status === 'A' ? 'remove' : status === 'D' ? 'restore' : 'revert')
  }
  const patch = git(dir, ...flags, '--binary', '--full-index', after, before, '--')
  const originals = [...raw].filter(([name]) => files.includes(name))
  if (!files.length || applyInIndex(root, dir, after, patch, originals) !== before)
    throw Error(unavailable)
  const data: Checkpoint = {
    group,
    head: t.head,
    branch: t.branch,
    before,
    after,
    files,
    effects,
    patch,
    originals,
    fingerprint: fingerprint(dir, files, after),
  }
  const json = JSON.stringify(data)
  atomic(location(root, t), json)
  t.undo = { id: hash(json), files, group, effects }
}

export function saveCheckpoint(
  root: string,
  t: Task,
  group: string,
  before: string,
  after: string,
  raw: Map<string, string>,
) {
  guard(t)
  // A retry is part of the same user turn. Include work already applied before
  // the retry, but never absorb a user's intervening file changes.
  if (t.undo?.group === group) {
    const previous = load(root, t, t.undo.id)
    if (
      previous.after !== before ||
      applyInIndex(root, t.dir, before, previous.patch) !== previous.before
    )
      throw Error(changed)
    for (const name of previous.files) raw.delete(name)
    for (const [name, digest] of previous.originals) raw.set(name, digest)
    before = previous.before
  }
  save(root, t, group, before, after, raw)
}

export function undo(root: string, t: Task, version: string, file?: string) {
  guard(t)
  if (t.proposal) throw Error('请先处理待确认的建议')
  const c = load(root, t, version)
  if (file !== undefined && !c.files.includes(file)) throw Error('该文件不在本轮撤回范围内')
  const dir = t.dir
  const verify = () => {
    guard(t)
    if (snapshot(root, dir) !== c.after || fingerprint(dir, c.files, c.after) !== c.fingerprint)
      throw Error(changed)
  }
  verify()
  if (applyInIndex(root, dir, c.after, c.patch, c.originals) !== c.before) throw Error(unavailable)
  const selected = file ? [file] : c.files
  // A deleted untracked file may now be ignored. Refuse before writing anything.
  const added = git(
    dir,
    ...flags,
    '--diff-filter=A',
    '--name-only',
    '-z',
    c.after,
    c.before,
    '--',
    ...selected,
  )
    .split('\0')
    .filter(Boolean)
  if (added.length) {
    const tracked = new Set(
      git(dir, 'ls-tree', '--name-only', '-z', 'HEAD', '--', ...added).split('\0'),
    )
    for (const name of added) if (!tracked.has(name)) assertNewPath(dir, name)
  }
  const patch = git(dir, ...flags, '--binary', '--full-index', c.after, c.before, '--', ...selected)
  const next = applyInIndex(root, dir, c.after, patch)
  const result = git(dir, ...flags, '-z', '--name-only', c.after, next, '--')
    .split('\0')
    .filter(Boolean)
  if (JSON.stringify(result) !== JSON.stringify(selected) || (!file && next !== c.before))
    throw Error(unavailable)
  // Check the entire batch first. No --index, --reject, checkout or reset on the worktree.
  executeGit(dir, {}, ['apply', '--check', '--whitespace=nowarn', '-'], patch)
  verify()
  executeGit(dir, {}, ['apply', '--whitespace=nowarn', '-'], patch)
  delete t.undo
  if (snapshot(root, dir) !== next) throw Error('撤回后工作目录又有变化，请核对实际文件')
  save(root, t, c.group, c.before, next, new Map(c.originals))
}
