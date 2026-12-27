import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import { closeVersion } from '../src/shared'
import { Engine } from '../src/main/engine'
import { cleanup, removalConfirmed } from '../src/main/worktree-cleanup'
import { git, resume } from '../src/main/workspace'

function fixture(ctx: TestContext) {
  const base = path.resolve('.local-data/checks')
  fs.mkdirSync(base, { recursive: true })
  const root = fs.mkdtempSync(path.join(base, '清理 回归-'))
  ctx.after(() => {
    assert.equal(path.dirname(fs.realpathSync(root)), fs.realpathSync(base))
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  })
  const e = new Engine(root)
  e.handle({ action: 'sample' })
  const t = e.db.tasks[0],
    p = e.db.projects[0]
  const dir = t.dir,
    id = t.id
  const repo = (...args: string[]) => git(p.path, ...args).trim()
  const run = (...args: string[]) => git(dir, ...args).trim()
  run('restore', '--', 'rotation.ts')
  const file = path.join(dir, 'rotation.ts')
  const metadata = run('rev-parse', '--absolute-git-dir')
  const close = () => e.request({ action: 'close', id, version: closeVersion(t) })
  const saved = () =>
    JSON.parse(fs.readFileSync(e.file, 'utf8')).tasks.find((v: { id: string }) => v.id === id)
  const intact = () => {
    assert(!t.closed && !t.cleaning)
    assert(!e.stops.has(id))
    assert.equal(repo('rev-parse', 'refs/heads/' + t.branch), t.head)
    assert.equal(run('branch', '--show-current'), t.branch)
    assert(!fs.readdirSync(root).some((n) => n.startsWith('index-')))
  }
  return { root, e, t, p, id, dir, repo, run, file, metadata, close, saved, intact }
}

test('相同时间和大小的隐藏改写不得清理，保留原索引、分支与工作副本', async (ctx) => {
  const { run, file, metadata, close, intact } = fixture(ctx)
  run('config', 'core.trustctime', 'false')
  run('config', 'core.checkStat', 'minimal')
  const time = new Date('2020-01-01T00:00:00Z')
  fs.utimesSync(file, time, time)
  run('update-index', '--refresh')
  const index = path.join(metadata, 'index')
  const before = fs.readFileSync(index)
  const old = fs.readFileSync(file, 'utf8')
  const value = old.replace('next', 'prev')
  assert.notEqual(old, value)
  fs.writeFileSync(file, value)
  fs.utimesSync(file, time, time)
  assert.equal(run('status', '--porcelain', '--ignored', '-uall'), '')
  assert.equal(run('ls-files', '-v'), 'H rotation.ts')
  await assert.rejects(close(), /未提交的改动「rotation.ts」/)
  assert.deepEqual(fs.readFileSync(index), before)
  assert.equal(fs.readFileSync(file, 'utf8'), value)
  intact()
})

test('不能清理主仓、同仓外部工作树，或锁定、分离和变基中的任务', async (ctx) => {
  const { root, p, t, repo, run, dir, file, metadata, close, intact } = fixture(ctx)
  const external = path.join(root, 'outside')
  repo('worktree', 'add', '-b', 'private', external, t.head)
  await assert.rejects(cleanup(root, p, { ...t, dir: p.path, branch: 'main' }), /属于当前任务/)
  await assert.rejects(
    cleanup(root, p, { ...t, dir: external, branch: 'private' }),
    /属于当前任务/,
  )
  assert(fs.existsSync(path.join(external, 'rotation.ts')))
  repo('worktree', 'lock', dir)
  await assert.rejects(close(), /锁定/)
  repo('worktree', 'unlock', dir)
  for (const marker of [
    'index.lock',
    'BISECT_LOG',
    'MERGE_HEAD',
    'REBASE_HEAD',
    'REVERT_HEAD',
    'CHERRY_PICK_HEAD',
  ]) {
    const dest = path.join(metadata, marker)
    fs.writeFileSync(dest, t.head + '\n', { flag: 'wx' })
    await assert.rejects(close(), /未结束|保留现场/)
    fs.unlinkSync(dest)
  }
  run('switch', '--detach')
  await assert.rejects(close(), /登记/)
  assert(fs.existsSync(file))
  run('switch', t.branch)
  intact()
})

test('临时索引核对后才写入的忽略文件仍须拦截，取消不删除', async (ctx) => {
  const { e, root, dir, p, id, close, intact } = fixture(ctx)
  fs.appendFileSync(path.join(p.path, '.git/info/exclude'), '\n*.cache\n')
  const local = path.join(dir, 'editor.cache')
  const remove = fs.rmSync
  const hook = ctx.mock.method(fs, 'rmSync', (name: fs.PathLike, options?: fs.RmOptions) => {
    remove(name, options)
    if (
      path.dirname(String(name)) === root &&
      path.basename(String(name)).startsWith('index-') &&
      !fs.existsSync(local)
    )
      fs.writeFileSync(local, 'unsaved')
  })
  try {
    await assert.rejects(close(), /忽略文件「editor.cache」/)
  } finally {
    hook.mock.restore()
  }
  assert.equal(fs.readFileSync(local, 'utf8'), 'unsaved')
  fs.unlinkSync(local)
  const other = e.newTask(p.id, '同时写文档', '', '')
  e.handle({ action: 'select', id })
  const running = close()
  assert(e.stops.has(id))
  await assert.rejects(close(), /正在执行/)
  e.handle({ action: 'draft', id: other.id, value: '保留这份草稿' })
  assert(e.stops.has(id))
  e.handle({ action: 'stop', id })
  await assert.rejects(running, /取消清理/)
  assert.equal(new Engine(root).db.tasks.find((v) => v.id === other.id)?.draft, '保留这份草稿')
  intact()
})

test('带内容过滤器的文件不调用过滤命令，跳过索引与未跟踪项均保留', async (ctx) => {
  const { root, p, dir, run, close, intact } = fixture(ctx)
  const attr = path.join(p.path, '.git/info/attributes')
  const marker = path.join(root, 'filter-ran')
  fs.writeFileSync(attr, 'rotation.ts filter=check\n')
  run('config', 'filter.check.clean', 'echo unsafe > "' + marker.replaceAll('\\', '/') + '"')
  await assert.rejects(close(), /过滤器/)
  assert(!fs.existsSync(marker))
  fs.unlinkSync(attr)
  run('update-index', '--skip-worktree', 'rotation.ts')
  await assert.rejects(close(), /索引/)
  run('update-index', '--no-skip-worktree', 'rotation.ts')
  const local = path.join(dir, 'untracked.txt')
  fs.writeFileSync(local, 'keep')
  await assert.rejects(close(), /未跟踪/)
  assert.equal(fs.readFileSync(local, 'utf8'), 'keep')
  intact()
})

test('清理意图写入失败不触碰工作树，意图落盘后中断也绝不重删', async (ctx) => {
  const { e, root, t, file, close, intact, saved } = fixture(ctx)
  const rename = fs.renameSync
  const lock = ctx.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (to === e.file) throw Object.assign(Error('full'), { code: 'ENOSPC' })
    rename(from, to)
  })
  try {
    await assert.rejects(close(), /未开始清理.*磁盘/)
  } finally {
    lock.mock.restore()
  }
  assert(!saved().cleaning)
  intact()
  t.cleaning = true
  e.save()
  const restored = new Engine(root).db.tasks[0]
  assert(!restored.cleaning && !restored.closed)
  assert(fs.existsSync(file))
})

test('清理成功但最终保存失败，重启核实登记与分支后恢复记录，仍可继续', async (ctx) => {
  const { e, root, p, t, dir, close, saved, repo } = fixture(ctx)
  // Let Git write a clean Windows checkout and populate its own stat cache.
  const file = path.join(dir, 'rotation.ts')
  git(dir, 'config', 'core.autocrlf', 'true')
  fs.unlinkSync(file)
  git(dir, 'restore', '--', 'rotation.ts')
  assert(fs.readFileSync(file, 'utf8').includes('\r\n'))
  assert.equal(git(dir, 'status', '--porcelain'), '')
  const rename = fs.renameSync
  const lock = ctx.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (to === e.file && t.closed) throw Object.assign(Error('busy'), { code: 'EBUSY' })
    rename(from, to)
  })
  try {
    await close()
  } finally {
    lock.mock.restore()
  }
  assert(e.saveIssue)
  assert(!fs.existsSync(dir))
  assert(saved().cleaning && !saved().closed)
  assert.equal(repo('rev-parse', t.branch), t.head)
  const before = saved()
  assert(removalConfirmed(root, p, before))
  assert(!removalConfirmed(root, p, { ...before, head: '1'.repeat(40) }))
  const restored = new Engine(root)
  const task = restored.db.tasks[0]
  assert(task.closed && !task.cleaning && !task.archived)
  assert.equal(task.draft, t.draft)
  assert.equal(task.ref, '')
  assert(!saved().cleaning)
  resume(restored.db.projects[0], task)
  assert(fs.existsSync(path.join(dir, 'rotation.ts')))
  assert.equal(repo('rev-parse', task.branch), task.head)
})

test('检查结束前新增的跳过索引项不能绕过内容核对', async (ctx) => {
  const { root, run, close, intact, file } = fixture(ctx)
  const remove = fs.rmSync
  let injected = false
  const hook = ctx.mock.method(fs, 'rmSync', (name: fs.PathLike, opts?: fs.RmOptions) => {
    remove(name, opts)
    if (
      !injected &&
      path.dirname(String(name)) === root &&
      path.basename(String(name)).startsWith('index-')
    ) {
      injected = true
      run('update-index', '--assume-unchanged', 'rotation.ts')
      fs.writeFileSync(file, 'leave this alone\n')
    }
  })
  try {
    await assert.rejects(close(), /索引/)
  } finally {
    hook.mock.restore()
  }
  assert(injected)
  assert.equal(fs.readFileSync(file, 'utf8'), 'leave this alone\n')
  intact()
})

test('任务目录改成链接，或 Git 把任务登记到别处时保留现场', async (ctx) => {
  const { root, repo, dir, close, e, t, p } = fixture(ctx)
  const elsewhere = path.join(root, 'other worktree')
  repo('worktree', 'move', dir, elsewhere)
  assert(!removalConfirmed(root, p, t))
  await assert.rejects(close(), /登记/)
  fs.symlinkSync(elsewhere, dir, process.platform === 'win32' ? 'junction' : 'dir')
  try {
    assert(!removalConfirmed(root, p, t))
    await assert.rejects(close())
    assert(fs.existsSync(path.join(elsewhere, 'rotation.ts')))
    assert(!e.stops.size)
    assert(!t.closed)
  } finally {
    fs.unlinkSync(dir)
  }
})

test('仅重试最终记录写入，已移除的路径即使重新出现也不再操作', async (ctx) => {
  const { e, dir, close, saved } = fixture(ctx)
  const rename = fs.renameSync
  let attempts = 0
  const lock = ctx.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (to === e.file && ++attempts === 2) throw Object.assign(Error('busy'), { code: 'EPERM' })
    rename(from, to)
  })
  try {
    await close()
  } finally {
    lock.mock.restore()
  }
  assert(e.saveIssue)
  assert(!fs.existsSync(dir))
  fs.mkdirSync(dir)
  const local = path.join(dir, 'new.txt')
  fs.writeFileSync(local, 'new file at old path')
  e.handle({ action: 'retrySave' })
  assert(!e.saveIssue)
  assert(!saved().cleaning && saved().closed)
  assert.equal(fs.readFileSync(local, 'utf8'), 'new file at old path')
})

test('清理确认绑定任务和分支，等待核对时切到另一任务也会保留目录', async (ctx) => {
  const { e, p, t, id, file, close, saved, intact } = fixture(ctx)
  await assert.rejects(e.request({ action: 'close', id }), /重新确认/)
  for (const changed of [
    { branch: 'other' },
    { dir: p.path },
    { commit: '1'.repeat(40) },
    {
      integration: { source: t.head, state: '已合并' as const, commit: t.head, target: 'main' },
    },
  ]) {
    const version = closeVersion({ ...t, ...changed })
    await assert.rejects(e.request({ action: 'close', id, version }), /重新确认/)
  }
  assert(!saved().cleaning)
  intact()
  const other = e.newTask(p.id, '只读任务', '', '')
  await assert.rejects(close(), /重新确认/)
  e.handle({ action: 'select', id })
  const started = close()
  e.handle({ action: 'select', id: other.id })
  await assert.rejects(started, /重新确认/)
  assert(fs.existsSync(file))
  assert(!saved().cleaning)
  intact()
  await e.request({ action: 'close', id: other.id, version: closeVersion(other) })
  assert(other.closed)
  assert(fs.existsSync(p.path))
  assert(fs.existsSync(file))
})

test('清理只提示一条相对路径，先报已跟踪的改动，忽略项隐藏凭据和控制字符', async (ctx) => {
  const { p, file, run, dir, close, intact } = fixture(ctx)
  fs.appendFileSync(path.join(p.path, '.git/info/exclude'), '\n*.cache\n')
  const visible = path.join(dir, '用户备忘.txt')
  const secret = path.join(dir, '令牌\u202e token=mock-credential.cache')
  fs.writeFileSync(secret, 'private')
  fs.writeFileSync(visible, 'draft')
  fs.appendFileSync(file, '// later\n')
  await assert.rejects(close(), /未提交的改动「rotation.ts」等 3 处/)
  run('restore', '--', 'rotation.ts')
  await assert.rejects(close(), /未跟踪文件「用户备忘.txt」等 2 处/)
  assert.equal(fs.readFileSync(visible, 'utf8'), 'draft')
  fs.unlinkSync(visible)
  await assert.rejects(close(), (error: Error) => {
    assert.match(error.message, /忽略文件「令牌.*token=\[已隐藏\]」/)
    assert(!error.message.includes(dir))
    assert.doesNotMatch(error.message, /mock-credential|\u202e|private/)
    return true
  })
  assert.equal(fs.readFileSync(secret, 'utf8'), 'private')
  const long = path.join(dir, '本地' + '文件'.repeat(39) + '草稿.cache')
  fs.renameSync(secret, long)
  await assert.rejects(close(), (error: Error) => {
    assert.match(error.message, /「本地.*….*草稿.cache」/)
    assert(error.message.length < 105)
    return true
  })
  assert.equal(fs.readFileSync(long, 'utf8'), 'private')
  intact()
})
