import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Project, Task } from '../shared'
import { assertIdleGit, executeGit, git, gitAsync, guard, isPlainPath } from './workspace'

const branch = (t: Task) => 'refs/heads/' + t.branch
const tip = (t: Task) => t.commit || t.head
const same = (a: string, b: string) => path.isAbsolute(b) && !path.relative(a, b)
const changed = '工作树有未保存的改动、未跟踪或忽略文件，已保留现场'

function managed(root: string, p: Project, t: Task) {
  return (
    p?.git &&
    p.id === t.pid &&
    !t.closed &&
    t.branch &&
    /^[\w-]+$/.test(p.id) &&
    /^[\w-]+$/.test(t.id) &&
    same(path.join(root, 'worktrees', p.id, t.id), t.dir) &&
    !same(p.path, t.dir) &&
    isPlainPath(p.path) &&
    isPlainPath(path.dirname(t.dir))
  )
}

function slots(p: Project) {
  return git(p.path, 'worktree', 'list', '--porcelain', '-z')
    .split('\0\0')
    .filter(Boolean)
    .map((item) => item.split('\0'))
}

function registered(row: string[], t: Task) {
  return row[0].startsWith('worktree ') && same(t.dir, row[0].slice(9))
}

// Replay only the state change. A restart never removes a checkout.
export function removalConfirmed(root: string, p: Project, t: Task) {
  try {
    return !!(
      managed(root, p, t) &&
      !fs.lstatSync(t.dir, { throwIfNoEntry: false }) &&
      !slots(p).some((row) => registered(row, t) || row.includes('branch ' + branch(t))) &&
      git(p.path, 'show-ref', '--verify', '--hash', branch(t)).trim() === tip(t)
    )
  } catch {
    return false
  }
}

function checkOwner(root: string, p: Project, t: Task) {
  if (!managed(root, p, t)) throw Error('无法确认工作树属于当前任务，已保留现场')
  const list = slots(p)
  const matches = list.filter((row) => registered(row, t))
  const row = matches[0]
  if (
    matches.length !== 1 ||
    row === list[0] ||
    !row.includes('branch ' + branch(t)) ||
    !row.includes('HEAD ' + tip(t))
  )
    throw Error('工作树登记、分支或提交已变化，已保留现场')
  if (row.some((x) => /^locked(?: |$)/.test(x))) throw Error('工作树已锁定，已保留现场')
  guard({ ...t, commit: undefined, head: tip(t) })
  const common = git(p.path, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim()
  const metadata = git(t.dir, 'rev-parse', '--absolute-git-dir').trim()
  if (!same(path.join(common, 'worktrees'), path.dirname(metadata)) || !isPlainPath(metadata))
    throw Error('工作树不属于原仓库，已保留现场')
  const link = path.join(metadata, 'gitdir')
  const stat = fs.lstatSync(link)
  if (
    !stat.isFile() ||
    stat.size > 4096 ||
    !same(
      path.join(t.dir, '.git'),
      path.resolve(metadata, fs.readFileSync(link, 'utf8').trim()),
    )
  )
    throw Error('工作树反向登记已变化，已保留现场')
  assertIdleGit(metadata)
}

// Check active filters before asking Git to compare file content. An external
// clean filter could execute user code or normalize away a local edit.
function checkTrackedFiles(dir: string) {
  const files = git(dir, 'ls-files', '-v', '--stage', '-z')
    .split('\0')
    .filter(Boolean)
    .map((row) => {
      const entry = /^H (?:100644|100755|120000) [0-9a-f]+ 0\t([\s\S]+)$/.exec(row)
      if (!entry || entry[1].includes('\ufffd'))
        throw Error('索引有隐藏项、冲突或子模块，已保留现场')
      return entry[1]
    })
  if (!files.length) return
  const attrs = executeGit(
    dir,
    {},
    ['check-attr', '-z', '--stdin', 'filter'],
    files.join('\0') + '\0',
  ).split('\0')
  if (
    attrs.length !== files.length * 3 + 1 ||
    files.some(
      (f, i) => attrs[i * 3] !== f || !['unspecified', 'unset'].includes(attrs[i * 3 + 2]),
    )
  )
    throw Error('文件使用 Git 内容过滤器，无法安全核对，已保留现场')
}

const status = [
  'status',
  '--porcelain',
  '-z',
  '--ignored',
  '-unormal',
  '--ignore-submodules=none',
]

// Only a confirmed cleanup reads all tracked content. An editor can restore
// an old mtime on a same-size edit and fool both status and worktree remove.
export async function cleanup(root: string, p: Project, t: Task, beforeRemove?: () => void) {
  checkOwner(root, p, t)
  checkTrackedFiles(t.dir)
  if (await gitAsync(t.dir, status)) throw Error(changed)
  const index = path.join(root, 'index-' + randomUUID())
  const env = { GIT_INDEX_FILE: index, GIT_NO_REPLACE_OBJECTS: '1' }
  const head = tip(t)
  try {
    await gitAsync(t.dir, ['read-tree', head], env)
    if (
      await gitAsync(
        t.dir,
        [
          'diff',
          '--no-ext-diff',
          '--no-textconv',
          '--no-renames',
          '--ignore-submodules=none',
          '--name-only',
          '-z',
          head,
          '--',
        ],
        env,
      )
    )
      throw Error(changed)
  } finally {
    fs.rmSync(index, { force: true })
    fs.rmSync(index + '.lock', { force: true })
  }
  // A slow read may overlap a branch change, a new ignored file or a stop.
  checkOwner(root, p, t)
  checkTrackedFiles(t.dir)
  if (tip(t) !== head || git(t.dir, ...status)) throw Error(changed)
  beforeRemove?.()
  await gitAsync(p.path, ['worktree', 'remove', '--', t.dir])
  t.closed = true
}
