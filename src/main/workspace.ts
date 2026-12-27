import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createPatch } from 'diff'
import { reviewStatus } from '../direct'
import { batchedPatches, splitDeletions } from './diff-batch'
import { rasterType } from './images'
import { edits, type Change, type Project, type Task, type Proposal } from '../shared'
export const hash = (s: string | Buffer) => createHash('sha256').update(s).digest('hex')
export function atomic(
  file: string,
  content: string | Buffer,
  mode: 'flush' | 'event-copy' = 'flush',
) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = file + '.' + randomUUID() + '.tmp'
  // Only clean up after a successful exclusive open. Never delete a file
  // belonging to another writer in the event of a name collision.
  const fd = fs.openSync(tmp, 'wx', 0o600)
  let open = true
  try {
    fs.writeFileSync(fd, content)
    // The event log mirrors the same entry persisted in the flushed revision
    // and index. Neither recovery nor the UI replays this diagnostic copy.
    if (mode === 'flush') fs.fsyncSync(fd)
    open = false
    fs.closeSync(fd)
    fs.renameSync(tmp, file)
  } catch (error) {
    if (open) {
      try {
        fs.closeSync(fd)
      } catch {
        // Preserve the original write error.
      }
    }
    try {
      fs.unlinkSync(tmp)
    } catch {
      // A locked temporary file must not hide the publication failure.
    }
    throw error
  }
}
export function git(dir: string, ...args: string[]) {
  return executeGit(dir, {}, args)
}
// Git explicitly supports /dev/null as the switch for disabling hooks. A worktree's
// .git is a file, and in a normal repo .git/disabled-hooks could actually contain hooks.
const gitArgs = (dir: string, args: string[]) => [
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.quotePath=false',
  '-c',
  'color.ui=false',
  '-C',
  dir,
  ...args,
]
// Starting Electron from a Git hook or IDE must not redirect repository
// operations or private snapshots to the launcher's index and object store.
function gitEnvironment() {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (
      /^GIT_(?:DIR|COMMON_DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|SHALLOW_FILE|NAMESPACE|QUARANTINE_PATH|GRAFT_FILE|REPLACE_REF_BASE|CONFIG|CONFIG_COUNT|CONFIG_PARAMETERS|CONFIG_(?:KEY|VALUE)_\d+)$/i.test(
        key,
      )
    )
      delete env[key]
  }
  return env
}
const gitOptions = (extra: NodeJS.ProcessEnv) => ({
  encoding: 'utf8' as const,
  windowsHide: true,
  timeout: 20000,
  maxBuffer: 5 * 1024 * 1024,
  env: {
    ...gitEnvironment(),
    ...extra,
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_LITERAL_PATHSPECS: '1',
  },
})
function gitError(e: unknown, check = false) {
  const { stderr, stdout } = e as { stderr?: string; stdout?: string }
  return Error(
    'Git · ' +
      String(stderr || (check && stdout?.split('\n')[0]) || '命令失败或超时')
        .replace(/https?:\/\/[^@\s]+@/g, 'https://…@')
        .slice(-450),
  )
}
export async function gitAsync(dir: string, args: string[], extra: NodeJS.ProcessEnv = {}) {
  try {
    const { stdout } = await promisify(execFile)('git', gitArgs(dir, args), gitOptions(extra))
    return stdout
  } catch (e) {
    throw gitError(e)
  }
}
export async function gitFetch(dir: string) {
  await gitAsync(dir, ['fetch', '--no-recurse-submodules'])
}
export function executeGit(dir: string, extra: NodeJS.ProcessEnv, args: string[], input?: string) {
  try {
    return execFileSync('git', gitArgs(dir, args), {
      ...gitOptions(extra),
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      input,
    })
  } catch (e) {
    throw gitError(e, args.includes('--check'))
  }
}
const ref = (dir: string) => git(dir, 'rev-parse', '--verify', 'HEAD').trim()
export function inspect(p: Project) {
  // Neither HEAD aliases nor other symbolic refs are independent branches.
  p.refs = git(
    p.path,
    'for-each-ref',
    '--format=%(refname)%09%(symref)%09%(objecttype)',
    'refs/heads',
    'refs/remotes',
  )
    .split('\n')
    .map((row) => row.split('\t'))
    .filter(([name, symref, type]) => type === 'commit' && !symref && !name.endsWith('/HEAD'))
    .map(([name]) => name)
  const branch = git(p.path, 'branch', '--show-current').trim()
  p.base = p.refs.find((x) => x === 'refs/heads/' + branch) || p.refs[0] || ''
}
export function project(dir: string): Project {
  const real = fs.realpathSync(dir)
  const p: Project = {
    id: randomUUID(),
    path: real,
    name: path.basename(real),
    git: false,
    refs: [],
    base: '',
  }
  try {
    p.git =
      path.relative(real, fs.realpathSync(git(real, 'rev-parse', '--show-toplevel').trim())) === ''
  } catch {}
  if (p.git) inspect(p)
  p.empty = !p.base && fs.readdirSync(real).every((x) => x === '.git' && p.git)
  return p
}
export function initialize(p: Project) {
  const state = project(p.path)
  if (!state.empty) throw Error('请选择空目录')
  if (!state.git) git(p.path, 'init', '-b', 'main')
  if (git(p.path, 'ls-files').trim() || git(p.path, 'status', '--porcelain', '--ignored').trim())
    throw Error('目录不为空，已停止')
  git(
    p.path,
    '-c',
    'user.name=Blackboard',
    '-c',
    'user.email=desk@localhost',
    'commit',
    '--allow-empty',
    '-m',
    'Initialize empty project',
  )
  p.git = true
  p.empty = false
  inspect(p)
}
const branchTip = (dir: string, name: string) =>
  git(dir, 'show-ref', '--verify', '--hash', name).trim()
const branchKey = (name: string) => name.normalize().toLowerCase()
function safeToRemove(dir: string) {
  // Porcelain omits assume-unchanged and skip-worktree entries, even if a
  // local editor modified those files. Never discard such a checkout.
  return (
    !git(dir, 'status', '--porcelain', '--ignored', '-uall').trim() &&
    git(dir, 'ls-files', '-v', '-z')
      .split('\0')
      .every((row) => !row || row.startsWith('H '))
  )
}

// Never switch the original checkout. Git also checks occupancy during add;
// do not use --force or -B, even when two tasks race for the same branch.
function openBranch(p: Project, t: Task, source: string, track = false) {
  const local = 'refs/heads/' + t.branch
  const remote = source.startsWith('refs/remotes/')
  if (
    !t.branch ||
    t.branch.startsWith('-') ||
    git(p.path, 'check-ref-format', '--branch', t.branch).trim() !== t.branch
  )
    throw Error('分支名不可用')
  if (remote && p.refs.some((name) => branchKey(name) === branchKey(local)))
    throw Error('已有同名本地分支，请直接选择本地分支')
  const occupied = () =>
    git(p.path, 'worktree', 'list', '--porcelain', '-z')
      .split('\0')
      .filter((item) => branchKey(item) === branchKey('branch ' + local)).length
  if (occupied()) throw Error('该分支已在其他工作目录检出，请切换到对应任务或另选分支')
  if (fs.lstatSync(t.dir, { throwIfNoEntry: false })) throw Error('工作目录已被占用')
  fs.mkdirSync(path.dirname(t.dir), { recursive: true })
  if (!isPlainPath(path.dirname(t.dir))) throw Error('任务目录不可用')
  const args = remote ? ['-b', t.branch, track ? '--track' : '--no-track'] : []
  git(
    p.path,
    'worktree',
    'add',
    '--no-guess-remote',
    ...args,
    '--',
    t.dir,
    remote ? source : t.branch,
  )
  try {
    inspect(p)
    if (
      !p.refs.includes(source) ||
      !p.refs.includes(local) ||
      branchTip(p.path, source) !== t.head ||
      occupied() !== 1 ||
      (track && git(t.dir, 'rev-parse', '--symbolic-full-name', '@{upstream}').trim() !== source)
    )
      throw Error('分支已变化，请刷新后重试')
    guard(t)
    if (paths(t.dir).length) throw Error('检出后工作目录有改动，请核对')
  } catch (error) {
    // Never delete a branch, a dirty directory or an existing checkout.
    try {
      if (safeToRemove(t.dir)) git(p.path, 'worktree', 'remove', t.dir)
      else throw Error()
    } catch {
      throw Error('检出后目录发生变化，已保留现场，请在 Git 核对 ' + t.dir)
    }
    throw error
  }
}
export function checkoutExisting(root: string, p: Project, t: Task, source: string) {
  if (
    !p.git ||
    t.pid !== p.id ||
    t.closed ||
    t.commit ||
    ![p.id, t.id].every((id) => /^[\w-]+$/.test(id))
  )
    throw Error('请选择 Git 项目和已有分支')
  inspect(p)
  const base = /^refs\/(heads|remotes)\//.test(t.base) ? t.base : 'refs/heads/' + t.base
  if (!p.refs.includes(source) || !p.refs.includes(base))
    throw Error('分支已变化，请刷新后重新选择')
  const remote = source.startsWith('refs/remotes/')
  const remotes =
    remote || base.startsWith('refs/remotes/')
      ? git(p.path, 'remote').split('\n').filter(Boolean)
      : []
  const name = (ref: string) => {
    if (ref.startsWith('refs/heads/')) return ref.slice('refs/heads/'.length)
    const full = ref.slice('refs/remotes/'.length)
    const match = remotes.filter((r) => full.startsWith(r + '/'))
    if (match.length > 1 || !full.includes('/')) throw Error('无法确认远端分支名')
    return full.slice((match[0]?.length ?? full.indexOf('/')) + 1)
  }
  const branch = name(source)
  if (branchKey(branch) === branchKey(name(base))) throw Error('工作分支不能与基准分支相同')
  const dir = path.join(root, 'worktrees', p.id, t.id)
  const head = branchTip(p.path, source)
  const track = remote && remotes.some((r) => source.startsWith('refs/remotes/' + r + '/'))
  openBranch(p, { ...t, base, branch, dir, head }, source, track)
  Object.assign(t, { base, branch, dir, head })
}
export function resume(p: Project, t: Task) {
  const tip = t.commit || t.head
  const local = 'refs/heads/' + t.branch
  inspect(p)
  if (!p.refs.includes(local) || branchTip(p.path, local) !== tip)
    throw Error('分支已移动，请核对后新建任务')
  if (t.closed) openBranch(p, { ...t, closed: false, commit: undefined, head: tip }, local)
  guard({ ...t, closed: false, commit: undefined, head: tip })
  if (paths(t.dir).length) throw Error('工作目录已有其他改动，请先核对')
  t.closed = false
}

// A follow-up may only ask a question. Preserve the receipt and test evidence
// until a new file change actually reaches the task checkout.
export function beginChanges(t: Task) {
  if (!t.commit) return
  const tip = t.commit
  t.previous = { head: t.head, commit: tip }
  Object.assign(t, {
    closed: false,
    head: tip,
    commit: undefined,
    test: undefined,
    verified: undefined,
    seen: [],
  })
}
// Permit common version-controlled dotfiles, but not package-manager credentials,
// account stores, private profiles, .git internals or arbitrary hidden directories.
const configFile =
  /^\.(?:gitignore|gitattributes|editorconfig|eslintignore|prettierignore|stylelintignore|dockerignore|browserslistrc|nvmrc|node-version|python-version|tool-versions|(?:eslint|prettier|stylelint|babel|postcss|lintstaged)rc(?:\.(?:json|ya?ml|[cm]?js|[cm]?ts))?)$/i
const privateName =
  /^(?:node_modules|credentials.*|secrets?.*|id_(?:rsa|ed25519|ecdsa|dsa).*|.*\.env(?:\..*)?|(?:auth|tokens?|service[-_]?account.*)\.json|.*\.(?:key|pem|p12|crt|pfx|jks|p8|cer|keystore))$/i
export function validatePath(rel: string) {
  const parts = rel.split('/')
  if (
    !rel ||
    rel.length > 512 ||
    /[\x00-\x1f:\\]/.test(rel) ||
    parts.some(
      (part, i) =>
        !part ||
        privateName.test(part) ||
        (part.startsWith('.') &&
          !(
            /^\.(?:github|vscode)$/i.test(part) ||
            (i === parts.length - 1 && configFile.test(part))
          )) ||
        (process.platform === 'win32' &&
          (/[. ]$/.test(part) || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part))),
    )
  )
    throw Error('已排除不安全路径、凭据、依赖目录和未识别的隐藏文件')
}

// Windows paths can differ in letter case, but never accept a symlink or junction
// just because it points to a similarly named target in a case-sensitive folder.
export function isPlainPath(file: string) {
  const real = fs.realpathSync.native(file)
  if (process.platform !== 'win32') return real === file
  if (path.relative(real, file)) return false
  for (let p = file; p !== path.dirname(p); p = path.dirname(p))
    if (fs.lstatSync(p).isSymbolicLink()) return false
  return true
}
export function assertNewPath(dir: string, rel: string) {
  validatePath(rel)
  let file = dir
  for (const part of rel.split('/')) {
    file = path.join(file, part)
    const st = fs.lstatSync(file, { throwIfNoEntry: false })
    if (st && (file === path.join(dir, rel) || !st.isDirectory() || !isPlainPath(file)))
      throw Error(rel + ' 已存在或路径不可用')
  }
  if (
    git(dir, 'ls-files', '--cached', '--', rel) ||
    git(dir, 'ls-tree', '--name-only', 'HEAD', '--', rel)
  )
    throw Error('不能重建已删除的文件')
  if (gitIgnores(dir, rel)) throw Error('路径被 Git 忽略')
  return file
}

export function gitIgnores(dir: string, rel: string) {
  // check-ignore rejects GIT_LITERAL_PATHSPECS. Retain the isolated Git
  // environment and hidden console used for the other managed operations.
  const { GIT_LITERAL_PATHSPECS, ...env } = gitOptions({}).env
  try {
    execFileSync('git', gitArgs(dir, ['check-ignore', '-q', '--', rel]), {
      env,
      stdio: 'ignore',
      timeout: 3000,
      windowsHide: true,
    })
    return true
  } catch (e) {
    if ((e as any).status === 1) return false
    throw Error('无法确认忽略规则')
  }
}
const referenceLimit = 100_000
const changeLimit = 5_000_000
function checkedFile(dir: string, rel: string, limit: number) {
  validatePath(rel)
  const file = path.join(dir, rel)
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || stat.nlink !== 1 || !isPlainPath(file)) throw Error('不支持链接或特殊文件')
  if (stat.size > limit) throw Error('文件大于 ' + limit / 1000 + ' KB')
  return { file, stat }
}
export function assertPath(dir: string, rel: string) {
  return checkedFile(dir, rel, referenceLimit).file
}
// Bound reads even if a CLI replaces the file after a result has appeared.
export function readBytes(file: string, stat: fs.Stats, max: number, headerOnly = false) {
  const fd = fs.openSync(
    file,
    fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
  )
  try {
    const now = fs.fstatSync(fd)
    if (
      now.dev !== stat.dev ||
      now.ino !== stat.ino ||
      !now.isFile() ||
      now.nlink !== 1 ||
      now.size !== stat.size ||
      (now.mode & 0o111) !== (stat.mode & 0o111)
    )
      throw Error('文件已变化，请重试')
    if (!headerOnly && now.size > max) throw Error('文件过大，请在文件管理器中查看')
    const bytes = Buffer.alloc(Math.min(now.size, max))
    const n = fs.readSync(fd, bytes, 0, bytes.length, 0)
    if (n !== bytes.length) throw Error('文件已变化，请重试')
    return bytes
  } finally {
    fs.closeSync(fd)
  }
}

// References enter prompts. Git delivery can process larger files, but their
// bodies and patches must never be included in a saved preview or model prompt.
function readText(dir: string, rel: string, limit: number) {
  const { file, stat } = checkedFile(dir, rel, limit)
  const bytes = readBytes(file, stat, limit)
  const text = bytes.toString('utf8')
  if (text.includes('\0') || !Buffer.from(text).equals(bytes)) throw Error('只支持 UTF-8 文本')
  return { text, size: bytes.length, mode: stat.mode }
}
export function projectFileKey(dir: string, rel: string) {
  const { file, stat } = checkedFile(dir, rel, changeLimit)
  return hash(readBytes(file, stat, changeLimit))
}
export function readProjectText(dir: string, rel: string) {
  return readText(dir, rel, changeLimit).text
}
export function read(dir: string, rel: string) {
  return readText(dir, rel, referenceLimit).text
}
export function paths(dir: string) {
  return git(dir, 'status', '--porcelain=v1', '--no-renames', '-uall', '-z')
    .split('\0')
    .filter(Boolean)
    .map((s) => s.slice(3))
}
export function worktree(root: string, p: Project, t: Task) {
  inspect(p)
  if (!p.refs.includes(t.base)) throw Error('基准分支已变化，请重新选择')
  if (!/^[A-Za-z0-9][a-zA-Z0-9._/-]{0,100}$/.test(t.branch))
    throw Error('分支名请使用字母、数字、点、斜杠、横线或下划线')
  git(p.path, 'check-ref-format', '--branch', t.branch)
  t.head = git(p.path, 'rev-parse', '--verify', t.base + '^{commit}').trim()
  t.dir = path.join(root, 'worktrees', p.id, t.id)
  fs.mkdirSync(path.dirname(t.dir), { recursive: true })
  git(p.path, 'worktree', 'add', '-b', t.branch, t.dir, t.head)
}
// Raster files have no line diff. Bind review and test versions to the actual
// bytes and keep binary data out of the model context and task snapshots.
function imageChange(t: Task, file: string): Change {
  validatePath(file)
  const full = path.join(t.dir, file)
  const stat = fs.lstatSync(full)
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    stat.size > 3_000_000 ||
    stat.mode & 0o111 ||
    !isPlainPath(full)
  )
    throw Error('图片无法在工作台中安全预览')
  const bytes = readBytes(full, stat, 3_000_000)
  const format = rasterType(bytes)
  if (!format || path.extname(file).slice(1).toLowerCase().replace(/^jpg$/, 'jpeg') !== format)
    throw Error('请核对图片格式')
  const kind = git(t.dir, 'ls-tree', '--name-only', 'HEAD', '--', file) ? 'M' : 'A'
  const diff = format.toUpperCase() + ' 图片 · ' + bytes.length + ' 字节'
  return {
    path: file,
    kind,
    diff,
    plus: 0,
    minus: 0,
    key: hash(JSON.stringify([file, kind, hash(bytes)])),
  }
}
const diffArgs = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames']
const omittedDiff = '大文件 · 已省略内联差异，请在工作目录或 Git 中查看'
const bounded = (diff: string) => (Buffer.byteLength(diff) > 120_000 ? omittedDiff : diff)
// Look at both sides before asking Git for a patch. A deletion or a file
// replaced by a short string can otherwise pull a large old blob into context.
export function revisionDiff(dir: string, base: string, after: string, file: string) {
  validatePath(file)
  const metadata = executeGit(
    dir,
    {},
    ['cat-file', '--batch-check'],
    base + ':' + file + '\n' + after + ':' + file + '\n',
  )
  if (metadata.split('\n').some((line) => Number(line.split(' ').at(-1)) > referenceLimit))
    return omittedDiff
  return bounded(git(dir, ...diffArgs, base, after, '--', file))
}

// Query the two snapshots in path order. Git reports mode separately from object
// type (a symlink is also a blob). Only reuse complete, ordinary text patches.
export function revisionDiffs(dir: string, base: string, after: string, files: string[]) {
  const single = (file: string) => revisionDiff(dir, base, after, file)
  if (files.length < 2 || files.length > 80) return files.map(single)
  files.forEach(validatePath)
  let rows: string[]
  try {
    rows = executeGit(
      dir,
      {},
      ['cat-file', '--batch-check=%(objectmode) %(objecttype) %(objectsize)'],
      files.map((file) => base + ':' + file + '\n' + after + ':' + file + '\n').join(''),
    ).split('\n')
  } catch {
    // Older Git versions may not support objectmode.
    return files.map(single)
  }
  if (rows.pop() !== '' || rows.length !== files.length * 2) return files.map(single)
  const ordinary = /^(100(?:644|755)) blob (\d+)$/
  const pending = files.flatMap((file, i) => {
    const left = ordinary.exec(rows[i * 2])
    const right = ordinary.exec(rows[i * 2 + 1])
    if (!left || !right || left[1] !== right[1]) return []
    const old = Number(left[2])
    const next = Number(right[2])
    if (old > referenceLimit || next > referenceLimit) return []
    return [{ path: file, bytes: old + next }]
  })
  const patches = batchedPatches(pending, (names) =>
    git(dir, ...diffArgs, base, after, '--', ...names),
  )
  return files.map((file) => {
    const patch = patches.get(file)
    return patch === undefined ? single(file) : bounded(patch)
  })
}

// Use the same path conventions for both single and grouped diffs. Pathspecs
// are literal, and no project-defined diff command or text converter can run.
const worktreeDiff = (dir: string, files: string[], base: string) =>
  fromTree(
    dir,
    base,
    '-c',
    'diff.mnemonicPrefix=false',
    '-c',
    'diff.noPrefix=false',
    ...diffArgs,
    '--no-relative',
    '--no-color',
    '--src-prefix=a/',
    '--dst-prefix=b/',
    base,
    '--',
    ...files,
  )

function textChange(file: string, kind: Change['kind'], diff: string, digest: string): Change {
  return {
    path: file,
    kind,
    diff,
    plus: (diff.match(/^\+(?!\+\+)/gm) || []).length,
    minus: (diff.match(/^-(?!--)/gm) || []).length,
    ...(diff === omittedDiff ? { omitted: true as const } : {}),
    key: hash(JSON.stringify([file, kind, diff, digest])),
  }
}

function checkedDiff(diff: string) {
  if (!diff.trim() || diff.includes('GIT binary patch') || diff.includes('Binary files '))
    throw Error('请用外部工具检查此文件')
  return diff
}

// Only a task switch can reuse these entries. A key pins one checkout,
// commit and path set. Never retain task objects, file bytes or live diffs.
const baselines = new Map<string, Map<string, number | null>>()
const fromTree = (dir: string, base: string, ...args: string[]) =>
  base === 'HEAD' ? git(dir, ...args) : git(dir, '--no-replace-objects', ...args)

function changedPaths(t: Task) {
  const files = paths(t.dir).sort()
  if (files.length > 80) throw Error('变更超过 80 个文件，请在外部工具核对')
  return files
}

function treeSizes(dir: string, files: string[], base: string) {
  // Missing entry = addition. A null entry marks a link or special file.
  const entries = new Map<string, number | null>()
  const stride = files.join('   ').length > 12000 ? 16 : files.length
  for (let i = 0; i < files.length; i += stride) {
    const group = files.slice(i, i + stride)
    for (const line of fromTree(
      dir,
      base,
      'ls-tree',
      '--long',
      '-z',
      base,
      '--',
      ...group,
    ).split('\0')) {
      const tab = line.indexOf('\t')
      if (tab === -1) continue
      const old = /^100(?:644|755) blob [a-f0-9]+\s+(\d+)\t/.exec(line)
      entries.set(line.slice(tab + 1), old ? Number(old[1]) : null)
    }
  }
  return entries
}

export const changeVersion = (t: Task, files: Change[]) =>
  hash(JSON.stringify([files.map((x) => x.key), t.head, t.branch]))

export function changes(t: Task) {
  const files = changedPaths(t)
  return files.length ? readChanges(t, files, treeSizes(t.dir, files, 'HEAD'), 'HEAD') : []
}

export function checkedChanges(t: Task, selecting = false) {
  const active = t.branch && !t.commit && !t.closed
  if (selecting && active && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(t.head)) {
    const files = changedPaths(t)
    if (!files.length) {
      guard(t)
      return []
    }
    const key = JSON.stringify([t.id, t.dir, t.branch, t.head, files])
    const sizes = baselines.get(key) ?? treeSizes(t.dir, files, t.head)
    const result = readChanges(t, files, sizes, t.head)
    // Validate *after* reading. Replacements can redirect an immutable object.
    // In that case discard the preview and re-read through the ordinary path.
    if (!verifyBranch(t, true).hasReplacements) {
      baselines.delete(key)
      if (key.length <= 12000) baselines.set(key, sizes)
      if (baselines.size > 16) baselines.delete(baselines.keys().next().value!)
      return result
    }
  }
  const result = changes(t)
  if (t.branch && !t.commit) guard(t)
  return result
}

function readChanges(
  t: Task,
  files: string[],
  entries: Map<string, number | null>,
  base: string,
): Change[] {
  const pending: { path: string; bytes: number; digest: string; kind: 'M' | 'D' }[] = []
  function verified(file: string, kind: Change['kind'], diff: string, digest: string) {
    if (kind === 'D' && fs.lstatSync(path.join(t.dir, file), { throwIfNoEntry: false }))
      throw Error('已删除的文件重新出现，请刷新改动')
    return textChange(file, kind, checkedDiff(diff), digest)
  }
  const prepared = files.map((file): Change | undefined => {
    const full = path.join(t.dir, file)
    if (path.isAbsolute(file) || file.split('/').includes('..')) throw Error('异常路径')
    let diff = '',
      kind: Change['kind'] = 'M',
      digest = ''
    try {
      validatePath(file)
      const exists = !!fs.lstatSync(full, { throwIfNoEntry: false })
      if (exists && /\.(png|jpe?g|webp|gif)$/i.test(file)) return imageChange(t, file)
      const current = exists ? readText(t.dir, file, changeLimit) : undefined
      digest = hash(current?.text || '') + (current && current.mode & 0o111 ? ':x' : '')
      const old = entries.get(file)
      if (old === null) throw Error('不支持链接或特殊文件')
      if (old === undefined && !current) throw Error('无法确认变更，请在 Git 中查看')
      kind = old === undefined ? 'A' : current ? 'M' : 'D'
      if ((current?.size || 0) > referenceLimit || (old ?? 0) > referenceLimit) {
        if (
          old !== undefined &&
          fromTree(t.dir, base, ...diffArgs, '--numstat', base, '--', file).startsWith('-\t-')
        )
          throw Error('请用外部工具检查此文件')
        diff = omittedDiff
      } else if (old === undefined) {
        diff = bounded(createPatch(file, '', current!.text))
      } else if ((current || old > 0) && !/[\x00-\x1f"\\]/.test(file)) {
        // Only plain, allowed files enter a grouped call. Keep their content
        // hashes, never their bodies. The map below restores path order.
        pending.push({
          path: file,
          bytes: (current?.size ?? 0) + old,
          digest,
          kind: current ? 'M' : 'D',
        })
        return
      } else {
        diff = bounded(worktreeDiff(t.dir, [file], base))
      }
      return verified(file, kind, diff, digest)
    } catch (e) {
      return textChange(file, '?', (e as Error).message, digest)
    }
  })
  const read = (names: string[]) => worktreeDiff(t.dir, names, base)
  const patches = {
    M: batchedPatches(
      pending.filter((x) => x.kind === 'M'),
      read,
    ),
    D: batchedPatches(
      pending.filter((x) => x.kind === 'D'),
      read,
      splitDeletions,
    ),
  }
  let index = 0
  return prepared.map((change) => {
    if (change) return change
    const { path: file, digest, kind } = pending[index++]
    try {
      const patch = patches[kind].get(file) ?? read([file])
      return verified(file, kind, bounded(patch), digest)
    } catch (e) {
      return textChange(file, '?', (e as Error).message, digest)
    }
  })
}
// Keep the current task receipt and merged diff together. Loading one must not
// evict the other on every refresh. Never reuse a live checkout diff.
const receipts = new Map<string, Change[]>()
export function committedChanges(dir: string, t: Task): Change[] {
  if (!t.commit || ![t.head, t.commit].every((v) => /^[a-f0-9]{40,64}$/.test(v)))
    throw Error('提交版本不可用')
  const key = JSON.stringify([dir, t.head, t.commit])
  const cached = receipts.get(key)
  if (cached) return cached.map((c) => ({ ...c }))
  const names = git(dir, ...diffArgs, '--name-status', '-z', t.head, t.commit, '--').split('\0')
  const files: string[] = []
  for (let i = 0; i < names.length - 1; i += 2) {
    if (files.length >= 80 || !['A', 'M', 'D'].includes(names[i]))
      throw Error('请在 Git 查看完整提交')
    files.push(names[i + 1])
  }
  const result = revisionDiffs(dir, t.head, t.commit, files).map((diff, i): Change => {
    const file = files[i]
    return {
      path: file,
      kind: names[i * 2] as Change['kind'],
      diff,
      ...(diff === omittedDiff ? { omitted: true as const } : {}),
      key: hash(JSON.stringify([file, t.head, t.commit, diff])),
      plus: (diff.match(/^\+(?!\+\+)/gm) || []).length,
      minus: (diff.match(/^-(?!--)/gm) || []).length,
    }
  })
  if (receipts.size >= 2) receipts.delete(receipts.keys().next().value!)
  receipts.set(
    key,
    result.map((c) => ({ ...c })),
  )
  return result
}
// Resolve both values after reading the diff. A detached HEAD has no matching
// branch, and ambiguous output must never authorize a write.
function verifyBranch(t: Task, withReplacements = false) {
  const issue = '任务工作树或分支已改变，已停止写入，请在 Git 中核对'
  if (
    !t.branch ||
    t.closed ||
    t.commit ||
    !isPlainPath(t.dir) ||
    !fs.lstatSync(path.join(t.dir, '.git')).isFile()
  )
    throw Error(issue)
  const [head, branch, ...refs] = git(
    t.dir,
    'rev-parse',
    'HEAD',
    '--symbolic-full-name',
    'HEAD',
    ...(withReplacements ? ['--glob=refs/replace/*'] : []),
  ).split(/\r?\n/)
  const end = refs.pop()
  if (
    head !== t.head ||
    branch !== 'refs/heads/' + t.branch ||
    end !== '' ||
    refs.some((ref) => !withReplacements || !ref.startsWith('refs/replace/'))
  )
    throw Error(issue)
  return { hasReplacements: refs.length > 0 }
}
export function guard(t: Task) {
  verifyBranch(t)
}
// The saved commit is still useful if the working copy can no longer be
// verified. Do not associate the two across branch or object replacements.
export function matchesReceipt(t: Task) {
  if (!t.commit) return false
  try {
    return !verifyBranch({ ...t, commit: undefined, head: t.commit }, true).hasReplacements
  } catch {
    return false
  }
}
export const proposalKey = (proposal?: Proposal) =>
  hash(proposal?.create || proposal?.more?.length ? JSON.stringify(proposal) : proposal?.diff || '')
export function apply(t: Task) {
  guard(t)
  if (!t.proposal) throw Error('没有待应用的建议')
  const items = edits(t.proposal).map((edit) => {
    if (edit.create)
      return {
        edit,
        file: assertNewPath(t.dir, edit.path),
        mode: 0o644,
        inode: 'new:' + edit.path.normalize().toLowerCase(),
      }
    const file = assertPath(t.dir, edit.path)
    const stat = fs.statSync(file)
    if (read(t.dir, edit.path) !== edit.before)
      throw Error(edit.path + ' 在预览后已变化，拒绝覆盖。请重新生成')
    return { edit, file, mode: stat.mode & 0o777, inode: stat.dev + ':' + stat.ino }
  })
  if (new Set(items.map((x) => x.inode)).size !== items.length) throw Error('文件路径重复')
  const written: typeof items = [],
    created: string[] = []
  try {
    for (const item of items) {
      const { edit, file, mode } = item
      if (edit.create) {
        assertNewPath(t.dir, edit.path)
        let parent = t.dir
        for (const part of edit.path.split('/').slice(0, -1)) {
          parent = path.join(parent, part)
          if (!fs.existsSync(parent)) {
            fs.mkdirSync(parent)
            created.push(parent)
          }
          if (!fs.lstatSync(parent).isDirectory() || !isPlainPath(parent))
            throw Error('新建目录已变化')
        }
        const temp = path.join(parent, '.' + randomUUID() + '.tmp')
        try {
          fs.writeFileSync(temp, edit.content, { flag: 'wx', mode, flush: true })
          fs.linkSync(temp, file)
          written.push(item)
        } finally {
          fs.rmSync(temp, { force: true })
        }
        continue
      }
      if (read(t.dir, edit.path) !== edit.before) throw Error(edit.path + ' 已变化，拒绝覆盖')
      atomic(file, edit.content)
      written.push(item)
      fs.chmodSync(file, mode)
    }
  } catch (e) {
    const failed: string[] = []
    for (const { file, edit, mode } of written.reverse()) {
      try {
        if (read(t.dir, edit.path) !== edit.content) throw Error()
        if (edit.create) {
          fs.unlinkSync(file)
          continue
        }
        atomic(file, edit.before)
        fs.chmodSync(file, mode)
      } catch {
        failed.push(edit.path)
      }
    }
    for (const folder of created.reverse()) {
      try {
        fs.rmdirSync(folder)
      } catch {}
    }
    if (failed.length) throw Error('部分文件无法恢复，请核对 ' + failed.join('、'))
    throw e
  }
  t.proposal = undefined
}
export function assertIdleGit(metadata: string) {
  for (const marker of [
    'MERGE_HEAD',
    'REBASE_HEAD',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'BISECT_LOG',
    'BISECT_START',
    'HEAD.lock',
    'sequencer',
    'rebase-apply',
    'rebase-merge',
    'index.lock',
  ]) {
    if (fs.existsSync(path.join(metadata, marker))) throw Error('仓库有未结束的 Git 操作，请先完成')
  }
}
export function checkWhitespace(t: Task, files: Change[], root: string) {
  // An ordinary git diff misses untracked files. Check the candidate in an isolated index.
  const index = path.join(root, 'index-' + randomUUID())
  const check = (...args: string[]) => executeGit(t.dir, { GIT_INDEX_FILE: index }, args)
  try {
    check('read-tree', 'HEAD')
    check('add', '--', ...files.map((x) => x.path))
    check('diff', '--cached', '--check')
  } finally {
    fs.rmSync(index, { force: true })
    fs.rmSync(index + '.lock', { force: true })
  }
}
export function commit(t: Task, files: Change[], batch = false) {
  guard(t)
  if (files.some((f) => f.kind === '?' || (!batch && !t.seen.includes(f.key))) || !files.length)
    throw Error('仍有未确认的改动')
  const version = changeVersion(t, files)
  const reviewed = t.runs.some(
    (r) => r.state === '已完成' && reviewStatus(r, version + '/') === 'current',
  )
  git(t.dir, 'add', '--', ...files.map((f) => f.path))
  // Capture the staged tree before checking the working files again.
  const tree = reviewed ? git(t.dir, 'write-tree').trim() : undefined
  if (JSON.stringify(files) !== JSON.stringify(changes(t)))
    throw Error('暂存时内容变化，请重新核对')
  git(t.dir, 'diff', '--cached', '--check')
  if (tree) git(t.dir, '--no-replace-objects', ...diffArgs, '--quiet', tree, '--')
  const { hasReplacements } = verifyBranch(t, reviewed)
  git(t.dir, 'commit', '-m', t.title)
  t.commitRunId = t.runs.at(-1)?.id || 'initial'
  t.commit = ref(t.dir)
  delete t.commitReview
  // Record a historical review only for a single expected parent and tree.
  if (tree && !hasReplacements) {
    try {
      const saved = git(
        t.dir,
        '--no-replace-objects',
        'show',
        '-s',
        '--no-show-signature',
        '--format=%P %T',
        t.commit,
      )
      if (saved.trim() === t.head + ' ' + tree)
        t.commitReview = { head: t.head, commit: t.commit, version }
    } catch {
      // A failed read after a successful commit cannot justify a second commit.
    }
  }
}
