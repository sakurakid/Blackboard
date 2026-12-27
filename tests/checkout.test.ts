import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import type { Task } from '../src/shared'
import {
  changes,
  checkedChanges,
  executeGit,
  checkoutExisting,
  commit,
  git,
  guard,
  inspect,
  project,
  resume,
} from '../src/main/workspace'
import { cleanup } from '../src/main/worktree-cleanup'

function setup(ctx: TestContext) {
  const base = path.resolve('.local-data/checks')
  fs.mkdirSync(base, { recursive: true })
  const root = fs.mkdtempSync(path.join(base, 'checkout-'))
  ctx.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const repo = path.join(root, 'project')
  fs.mkdirSync(repo)
  const run = (...args: string[]) => git(repo, ...args).trim()
  run('init', '-b', 'main')
  run('config', 'user.name', 'Desk QA')
  run('config', 'user.email', 'desk@example.invalid')
  run('config', 'commit.gpgsign', 'false')
  const file = path.join(repo, 'app.js')
  fs.writeFileSync(file, 'original\n')
  run('add', 'app.js')
  run('commit', '-m', 'original')
  const main = run('rev-parse', 'HEAD')
  run('switch', '-c', 'feature/支付')
  fs.writeFileSync(file, 'feature\n')
  run('commit', '-am', 'existing')
  const tip = run('rev-parse', 'HEAD')
  run('switch', 'main')
  const p = project(repo)
  const task = (base = 'refs/heads/main'): Task => ({
    title: '继续修改',
    id: randomUUID(),
    pid: p.id,
    base,
    dir: repo,
    branch: '',
    head: '',
    draft: '',
    provider: 'codex',
    model: '',
    board: '',
    seen: [],
    original: [],
    events: [],
    closed: false,
    ref: '',
    runs: [],
  })
  return { root, repo, p, task, file, main, tip, run }
}

test('本地已有分支直接在独立目录继续，提交、清理和重新打开均不动原仓库的暂存和未暂存改动', async (ctx) => {
  const { root, p, task, file, main, tip, run } = setup(ctx)
  fs.writeFileSync(file, 'staged\n')
  run('add', 'app.js')
  fs.writeFileSync(file, 'draft\n')
  const t = task('main')
  checkoutExisting(root, p, t, 'refs/heads/feature/支付')
  assert.equal(t.base, 'refs/heads/main')
  assert.equal(t.branch, 'feature/支付')
  assert.equal(t.head, tip)
  assert.equal(t.dir, path.join(root, 'worktrees', p.id, t.id))
  assert.equal(fs.readFileSync(path.join(t.dir, 'app.js'), 'utf8'), 'feature\n')
  guard(t)
  assert.throws(
    () => checkoutExisting(root, p, task(), 'refs/heads/feature/支付'),
    /已在其他工作目录/,
  )
  fs.writeFileSync(path.join(t.dir, 'app.js'), 'follow-up\n')
  await assert.rejects(cleanup(root, p, t), /保留现场/)
  commit(t, changes(t), true)
  assert.equal(run('rev-parse', 'refs/heads/feature/支付'), t.commit)
  assert.equal(run('rev-parse', t.commit + '^'), tip)
  await cleanup(root, p, t)
  assert.equal(t.closed, true)
  assert(!fs.existsSync(t.dir))
  resume(p, t)
  assert.equal(t.closed, false)
  assert.equal(fs.readFileSync(path.join(t.dir, 'app.js'), 'utf8'), 'follow-up\n')
  await cleanup(root, p, t)
  run('update-ref', 'refs/heads/feature/支付', tip, t.commit!)
  assert.throws(() => resume(p, t), /分支已移动/)
  assert(!fs.existsSync(t.dir))
  assert.equal(run('rev-parse', 'HEAD'), main)
  assert.equal(run('symbolic-ref', 'HEAD'), 'refs/heads/main')
  assert.equal(run('show', ':app.js'), 'staged')
  assert.equal(fs.readFileSync(file, 'utf8'), 'draft\n')
})

test('工作树核对同时匹配完整分支名和提交，分离 HEAD、同提交换分支或新提交均被拒绝', (ctx) => {
  const { root, p, task, tip, run } = setup(ctx)
  const t = task()
  checkoutExisting(root, p, t, 'refs/heads/feature/支付')
  const here = (...args: string[]) => git(t.dir, ...args).trim()
  const changed = /任务工作树或分支已改变/
  fs.writeFileSync(path.join(t.dir, 'app.js'), 'pending\n')
  guard(t)
  assert.equal(checkedChanges(t, true).length, 1)
  here('switch', '--detach', tip)
  assert.throws(() => guard(t), changed)
  assert.throws(() => checkedChanges(t, true), changed)
  here('switch', '-c', 'feature/支付2')
  assert.equal(here('rev-parse', 'HEAD'), tip)
  assert.throws(() => guard(t), changed)
  assert.throws(() => checkedChanges(t, true), changed)
  here('switch', t.branch)
  run('tag', t.branch, tip)
  guard(t)
  here('commit', '--allow-empty', '-m', 'external change')
  assert.equal(here('branch', '--show-current'), t.branch)
  assert.throws(() => guard(t), changed)
  assert.throws(() => checkedChanges(t, true), changed)
  assert.throws(() => guard({ ...t, dir: p.path }), changed)
})

test('名为 HEAD 的标签干扰分支识别时保留工作树，不接受缺行的引用结果', (ctx) => {
  const { root, p, task, main, run } = setup(ctx)
  const t = task()
  checkoutExisting(root, p, t, 'refs/heads/feature/支付')
  checkedChanges(t, true)
  run('update-ref', 'refs/tags/HEAD', main)
  assert.throws(() => checkedChanges(t, true), /任务工作树或分支已改变/)
  assert.throws(() => guard(t), /任务工作树或分支已改变/)
  assert.equal(fs.readFileSync(path.join(t.dir, 'app.js'), 'utf8'), 'feature\n')
})

test('远端跟踪分支建立同名本地分支并关联上游，重选不覆盖已经存在的本地分支', async (ctx) => {
  const { root, p, task, repo, main, tip, run } = setup(ctx)
  run('remote', 'add', 'origin', repo)
  const source = 'refs/remotes/origin/feature/service'
  run('update-ref', source, tip)
  run('config', 'branch.autoSetupMerge', 'false')
  const t = task()
  checkoutExisting(root, p, t, source)
  assert.equal(t.branch, 'feature/service')
  assert.equal(t.head, tip)
  assert(p.refs.includes('refs/heads/feature/service'))
  assert.equal(git(t.dir, 'rev-parse', '--symbolic-full-name', '@{upstream}').trim(), source)
  await cleanup(root, p, t)
  run('update-ref', source, main)
  assert.throws(() => checkoutExisting(root, p, task(), source), /同名本地分支/)
  assert.equal(run('rev-parse', 'refs/heads/feature/service'), tip)
  assert.equal(run('rev-parse', source), main)
  assert.equal(run('rev-parse', 'HEAD'), main)
})

test('拒绝错误引用、符号引用、同名基准、已检出分支、已消失的源或基准', (ctx) => {
  const { root, p, task, run } = setup(ctx)
  const src = 'refs/heads/feature/支付'
  const alias = 'refs/heads/alias'
  run('symbolic-ref', alias, src)
  run('symbolic-ref', 'refs/remotes/origin/HEAD', src)
  run('update-ref', 'refs/remotes/origin/main', 'HEAD')
  run('tag', 'v1')
  inspect(p)
  assert(!p.refs.includes(alias))
  const list = run('worktree', 'list', '--porcelain')
  for (const bad of [
    alias,
    'refs/remotes/origin/HEAD',
    'feature/支付',
    'refs/tags/v1',
    'HEAD',
    src + '~1',
    src + '^{commit}',
    '--detach',
    'refs/heads/不存在',
  ]) {
    assert.throws(() => checkoutExisting(root, p, task(), bad), /分支已变化/)
  }
  assert.throws(() => checkoutExisting(root, p, task(alias), src), /分支已变化/)
  assert.throws(() => checkoutExisting(root, p, task(src), src), /基准分支相同/)
  assert.throws(() => checkoutExisting(root, p, task(), 'refs/remotes/origin/main'), /基准分支相同/)
  assert.throws(() => checkoutExisting(root, p, task(src), 'refs/heads/main'), /已在其他工作目录/)
  run('update-ref', '-d', src)
  assert.throws(() => checkoutExisting(root, p, task(), src), /分支已变化/)
  assert.equal(run('worktree', 'list', '--porcelain'), list)
})

test('任务路径已存在时拒绝检出，保留原文件', (ctx) => {
  const { root, p, task, run } = setup(ctx)
  const t = task()
  const dir = path.join(root, 'worktrees', p.id, t.id)
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'user.txt')
  fs.writeFileSync(file, 'keep')
  assert.throws(() => checkoutExisting(root, p, t, 'refs/heads/feature/支付'), /占用/)
  assert.equal(fs.readFileSync(file, 'utf8'), 'keep')
  assert.equal(run('worktree', 'list', '--porcelain').split('worktree ').length, 2)
})

test('连续切回同一提交重读实际内容及属性，版本变化与完整核对相同', (ctx) => {
  const { root, p, task, repo } = setup(ctx)
  const t = task()
  checkoutExisting(root, p, t, 'refs/heads/feature/支付')
  const file = path.join(t.dir, 'app.js')
  const preview = () => {
    const current = checkedChanges(t, true)
    assert.deepEqual(current, changes(t))
    return current
  }
  const write = (text: string) => {
    fs.writeFileSync(file, text)
    fs.utimesSync(file, 1201001000, 1201001000)
    return preview()[0]
  }
  assert.deepEqual(preview(), [])
  const first = write('aaaa\n')
  assert.equal(first.kind, 'M')
  assert.deepEqual(preview()[0], first)
  const again = write('bbbb\n')
  assert.match(again.diff, /\+bbbb/)
  assert.notEqual(again.key, first.key)
  const attrs = path.join(repo, '.git', 'info', 'attributes')
  fs.writeFileSync(attrs, 'app.js -diff\n')
  assert.equal(preview()[0].kind, '?')
  fs.writeFileSync(attrs, 'app.js diff\n')
  assert.equal(preview()[0].kind, 'M')
  fs.unlinkSync(file)
  assert.equal(preview()[0].kind, 'D')
  const added = path.join(t.dir, '中文 新文件.ts')
  fs.writeFileSync(added, '新文件\n')
  assert.deepEqual(
    preview().map((x) => x.kind),
    ['D', 'A'],
  )
  git(t.dir, 'add', '--', '中文 新文件.ts')
  assert.deepEqual(
    preview().map((x) => x.kind),
    ['D', 'A'],
  )
  assert.equal(write('x'.repeat(105000)).omitted, true)
  assert(!write('ccccc\n').omitted)
})

test('基准对象被替换时完整读取，包括打包引用和大文件，移除替换后恢复', (ctx) => {
  const { root, p, task, run, tip, main, repo } = setup(ctx)
  const t = task()
  checkoutExisting(root, p, t, 'refs/heads/feature/支付')
  fs.writeFileSync(path.join(t.dir, 'app.js'), 'working\n')
  const preview = () => {
    const current = checkedChanges(t, true)
    assert.deepEqual(current, changes(t))
    return current[0]
  }
  const original = preview()
  assert.match(original.diff, /-feature/)
  run('replace', tip, main)
  assert.match(preview().diff, /-original/)
  run('pack-refs', '--all')
  assert.match(preview().diff, /-original/)
  run('replace', '-d', tip)
  assert.deepEqual(preview(), original)
  const blob = run('rev-parse', tip + ':app.js')
  const large = executeGit(
    repo,
    {},
    ['hash-object', '-w', '--stdin'],
    'z'.repeat(105000) + '\n',
  ).trim()
  run('replace', blob, large)
  assert(preview().omitted)
  run('replace', '-d', blob)
  assert.deepEqual(preview(), original)
})
