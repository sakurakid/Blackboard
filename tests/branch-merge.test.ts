import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { Engine } from '../src/main/engine'
import { git } from '../src/main/workspace'
import { closeVersion, status } from '../src/shared'

const oldFile = 'export const sum = (a, b) => a + b\n'
const newFile = 'export const sum = (a, b = 0) => a + b\n'
const suite = `import test from 'node:test'
import assert from 'node:assert/strict'
import { sum } from './sum.mjs'
test('integer addition', () => assert.equal(sum(2, 3), 5))
`
function write(dir: string, name: string, data: string) {
  const dest = path.join(dir, name)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.writeFileSync(dest, data)
  return dest
}

async function until(done: () => boolean) {
  for (let i = 0; i < 750 && !done(); i++) await wait(20)
  assert(done(), '操作超时')
}

async function setup(ctx: TestContext, extraFile?: string) {
  const checks = path.resolve('.local-data/checks')
  fs.mkdirSync(checks, { recursive: true })
  const root = fs.mkdtempSync(path.join(checks, 'branch-merge-'))
  const repo = path.join(root, 'repo')
  fs.mkdirSync(repo)
  const engine = new Engine(root)
  ctx.after(async () => {
    for (const stop of engine.stops.values()) stop()
    await until(() => !engine.stops.size)
    fs.rmSync(root, { recursive: true, force: true })
  })
  const run = (...args: string[]) => git(repo, ...args).trim()
  run('init', '-b', 'main')
  run('config', 'user.name', 'Merge QA')
  run('config', 'user.email', 'merge@example.invalid')
  run('config', 'commit.gpgsign', 'false')
  const advance = (name: string, text: string) => {
    write(repo, name, text)
    run('add', '--', name)
    run('commit', '-m', 'Independent change')
    return run('rev-parse', 'HEAD')
  }
  write(repo, 'sum.test.mjs', suite)
  run('add', 'sum.test.mjs')
  const before = advance('sum.mjs', oldFile)
  run('branch', 'feature/sum')
  engine.handle({ action: 'add', value: repo })
  const p = engine.db.projects[0]
  engine.handle({
    action: 'new',
    value: '单个数字求和',
    id: p.id,
    checkout: 'refs/heads/feature/sum',
    base: 'refs/heads/main',
  })
  const t = engine.db.tasks[0]
  const id = t.id
  assert.equal(t.branch, 'feature/sum')
  write(t.dir, 'sum.mjs', newFile)
  write(t.dir, 'sum.test.mjs', suite + "test('single input', () => assert.equal(sum(7), 7))\n")
  if (extraFile) write(t.dir, extraFile, 'source\n')
  const finish = () => until(() => engine.stops.size === 0)
  const version = engine.detail(t).version
  engine.handle({ action: 'test', id, version })
  await finish()
  assert.equal(t.test?.state, '通过', t.test?.output)
  engine.handle({ action: 'deliver', id, version })
  const source = t.commit!
  assert.equal(run('rev-parse', 'refs/heads/feature/sum'), source)
  const target = () => run('rev-parse', 'refs/heads/main')
  const merge = (version = source, base = 'main') =>
    engine.handle({ action: 'merge', id, base, version })
  const done = async (expected = source) => {
    await finish()
    assert(t.integration)
    assert.equal(t.integration.target, 'main')
    assert.equal(t.integration.source, expected)
    assert(!fs.readdirSync(root).some((name) => name.startsWith('integrate-')))
    return t.integration
  }
  const duringTests = async () => {
    merge()
    await until(() => t.integration?.state === '测试中' || !engine.stops.size)
    assert.equal(t.integration?.state, '测试中', t.integration?.message)
  }
  return { engine, run, repo, root, t, source, target, before, advance, merge, done, duringTests }
}

test('合并首次保存失败不创建合并工作区、不移动分支，保留上次结果并可重试', async (ctx) => {
  const { engine, t, root, merge, done, source, target, before, run } = await setup(ctx)
  const notes: string[] = []
  engine.onResult = (_, label) => notes.push(label)
  const prior = (t.integration = {
    state: '已停止',
    source,
    target: 'main',
    message: '原合并已停止',
  })
  t.unread = 'old'
  t.draft = '准备交付'
  engine.save()
  const reflog = () => run('reflog', 'show', 'main')
  const log = reflog()
  const original = t.events.slice()
  const dirs = ctx.mock.method(fs, 'mkdtempSync')
  const replace = fs.renameSync
  const lock = ctx.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (to === engine.file) throw Object.assign(Error('fixture'), { code: 'ENOSPC' })
    return replace(from, to)
  })
  let error: unknown
  try {
    merge()
  } catch (err) {
    error = err
  } finally {
    lock.mock.restore()
  }
  await until(() => !engine.stops.size)
  assert.equal(target(), before)
  assert.equal(reflog(), log)
  assert(
    !dirs.mock.calls.some(({ arguments: [prefix] }) =>
      String(prefix).startsWith(path.join(root, 'integrate-')),
    ),
  )
  dirs.mock.restore()
  assert.match(String(error), /未开始合并.*空间不足/)
  assert.equal(t.integration, prior)
  assert.equal(t.draft, '准备交付')
  assert.equal(t.unread, 'old')
  assert.deepEqual(t.events, original)
  assert.deepEqual(notes, [])
  assert.equal(engine.saveIssue, undefined)
  merge()
  assert.equal((await done()).state, '已合并')
  assert.equal(target(), source)
  assert.equal(reflog().split('\n').length, log.split('\n').length + 1)
  assert.deepEqual(notes, ['分支已合并'])
})

test('合并已落到 Git 后状态保存失败，只补存记录，保持分支、提交和通知唯一', async (ctx) => {
  const { engine, t, run, root, merge, done, source, target } = await setup(ctx)
  const notes: string[] = []
  engine.onResult = (_, label) => notes.push(label)
  const replace = fs.renameSync
  const lock = ctx.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (to === engine.file && t.integration?.state === '已合并')
      throw Object.assign(Error('busy'), { code: 'EBUSY' })
    return replace(from, to)
  })
  merge()
  const job = await done()
  lock.mock.restore()
  assert.equal(job.state, '已合并')
  assert.equal(target(), source)
  const before = run('reflog', 'show', 'main')
  assert(engine.saveIssue)
  assert.deepEqual(notes, [])
  assert.throws(() => merge(), /先重试保存/)
  engine.handle({ action: 'retrySave' })
  engine.handle({ action: 'retrySave' })
  assert.deepEqual(notes, ['分支已合并'])
  assert.equal(run('reflog', 'show', 'main'), before)
  assert.equal(target(), source)
  const reopened = new Engine(root)
  assert.equal(reopened.db.tasks[0].integration?.commit, source)
})

test('合回当前干净基准走快进，真实项目复测通过，保留任务分支和重启后的交付记录', async (ctx) => {
  const { engine, root, run, repo, t, source, target, before, merge, done } = await setup(ctx)
  assert.equal(target(), before)
  assert.throws(() => merge(before), /刷新|变化/)
  assert.throws(() => merge(source, 'feature/sum'), /目标|分支/)
  merge()
  assert.throws(() => merge(), /正在执行|当前任务/)
  const job = await done()
  assert.equal(job.state, '已合并', job.message)
  assert.match(job.test!, /node --test.*通过/)
  assert.equal(target(), source)
  assert.equal(job.commit, source)
  assert.equal(run('symbolic-ref', 'HEAD'), 'refs/heads/main')
  assert.equal(run('status', '--porcelain'), '')
  assert.equal(fs.readFileSync(path.join(repo, 'sum.mjs'), 'utf8'), newFile)
  assert.equal(run('rev-parse', 'feature/sum'), source)
  assert.equal(git(t.dir, 'rev-parse', 'HEAD').trim(), source)
  assert.equal(status(t), '已合并')
  assert(t.unread)
  engine.flushDrafts()
  const reopened = new Engine(root)
  assert.deepEqual(reopened.db.tasks[0].integration, job)
  assert.equal(job.before, before)
  assert.deepEqual(reopened.snapshot().detail?.integrated, reopened.snapshot().detail?.committed)
})

test('目标未检出且双方各自有提交，原目录在另一分支并带暂存、草稿和未跟踪文件', async (ctx) => {
  const { run, repo, source, target, advance, merge, done } = await setup(ctx)
  const base = advance('doc.md', 'base\n')
  run('switch', '-c', 'personal')
  write(repo, 'sum.mjs', 'staged\n')
  run('add', 'sum.mjs')
  write(repo, 'sum.mjs', 'local edits\n')
  write(repo, 'draft.txt', 'unsaved\n')
  const dirty = run('status', '--porcelain', '-uall')
  merge()
  const result = await done()
  assert.equal(result.state, '已合并', result.message)
  assert.equal(run('show', '-s', '--format=%P', target()), base + ' ' + source)
  assert.equal(run('show', 'main:doc.md'), 'base')
  assert.equal(run('show', 'main:sum.mjs'), newFile.trim())
  assert.equal(run('symbolic-ref', 'HEAD'), 'refs/heads/personal')
  assert.equal(run('rev-parse', 'HEAD'), base)
  assert.equal(run('show', ':sum.mjs'), 'staged')
  assert.equal(fs.readFileSync(path.join(repo, 'sum.mjs'), 'utf8'), 'local edits\n')
  assert.equal(run('status', '--porcelain', '-uall'), dirty)
})

test('已检出的基准有独立提交，清理任务工作树后仍能合并并保留双方结果', async (ctx) => {
  const { engine, run, repo, t, source, target, advance, merge, done } = await setup(ctx)
  const base = advance('doc.md', 'base\n')
  await engine.request({ action: 'close', id: t.id, version: closeVersion(t) })
  assert(!fs.existsSync(t.dir))
  merge()
  const job = await done()
  assert.equal(job.state, '已合并', job.message)
  assert.equal(run('show', '-s', '--format=%P', target()), base + ' ' + source)
  assert.equal(run('status', '--porcelain'), '')
  assert.equal(fs.readFileSync(path.join(repo, 'sum.mjs'), 'utf8'), newFile)
  assert.equal(fs.readFileSync(path.join(repo, 'doc.md'), 'utf8'), 'base\n')
})

test('原仓、任务目录有改动或基准在其他工作树时拒绝合并，不切换分支', async (ctx) => {
  const { root, repo, run, t, target, before, merge } = await setup(ctx)
  const draft = write(repo, 'draft.txt', 'local')
  assert.throws(() => merge(), /改动/)
  assert.equal(fs.readFileSync(draft, 'utf8'), 'local')
  fs.unlinkSync(draft)
  const edit = write(t.dir, 'edit.txt', 'task')
  assert.throws(() => merge(), /改动/)
  assert.equal(fs.readFileSync(edit, 'utf8'), 'task')
  fs.unlinkSync(edit)
  run('switch', '-c', 'other')
  run('worktree', 'add', path.join(root, 'elsewhere'), 'main')
  assert.throws(() => merge(), /其他工作树/)
  assert.equal(target(), before)
  assert.equal(run('symbolic-ref', 'HEAD'), 'refs/heads/other')
})

test('同名忽略文件不会被合并覆盖', async (ctx) => {
  const { repo, run, target, advance, merge, done } = await setup(ctx, 'local.txt')
  const base = advance('.gitignore', 'local.txt\n')
  const ignored = write(repo, 'local.txt', 'user only\n')
  assert.equal(run('status', '--porcelain'), '')
  merge()
  const job = await done()
  assert.equal(job.state, '失败')
  assert.match(job.message!, /忽略/)
  assert.equal(target(), base)
  assert.equal(fs.readFileSync(ignored, 'utf8'), 'user only\n')
  assert.equal(run('status', '--porcelain'), '')
})

test('合并后包管理器冲突不回退已有 Node 单测，不移动基准分支', async (ctx) => {
  const { target, advance, merge, done, t } = await setup(ctx)
  advance(
    'package.json',
    JSON.stringify({
      packageManager: 'pnpm@10.33.0',
      scripts: { test: 'node --test' },
    }),
  )
  const base = advance('package-lock.json', '{}')
  merge()
  const job = await done()
  assert.equal(job.state, '失败')
  assert.match(job.test!, /测试未运行/)
  assert.match(job.message!, /包管理器配置冲突/)
  assert.equal(t.test?.state, '通过')
  assert.equal(target(), base)
})

test('合并遇到损坏的测试声明时不改跑已有 Node 单测或移动基准分支', async (ctx) => {
  const { target, advance, merge, done, t } = await setup(ctx)
  const base = advance('package.json', JSON.stringify({ scripts: { test: [] } }))
  merge()
  const job = await done()
  assert.equal(job.state, '失败')
  assert.match(job.test!, /测试未运行/)
  assert.match(job.message!, /package\.json/)
  assert.equal(t.test?.state, '通过')
  assert.equal(target(), base)
})

test('合并后追加的跳过与待办独立保存，重启不改写提交前成绩', async (ctx) => {
  const { root, advance, t, merge, done } = await setup(ctx)
  advance(
    'extra.test.mjs',
    "import test from 'node:test';test.skip('external');test.todo('offline')\n",
  )
  merge()
  const job = await done()
  assert.equal(job.state, '已合并', job.message)
  assert.equal(job.test, 'node --test · 通过 2/4')
  assert.deepEqual(job.testBreakdown, { skipped: 1, todo: 1 })
  assert.equal(t.test?.evidence?.counts, '2/2')
  assert.equal(t.test?.evidence?.breakdown, undefined)
  const saved = new Engine(root).db.tasks[0]
  assert.deepEqual(saved.integration?.testBreakdown, job.testBreakdown)
  assert.equal(saved.test?.evidence?.breakdown, undefined)
})

test('合并后 npm test 仅打印通过字样，保留原提交且基准分支不前进', async (ctx) => {
  const { target, advance, merge, done, t } = await setup(ctx)
  const base = advance(
    'package.json',
    JSON.stringify({ scripts: { test: 'node -e "console.log(\'1 passed\')"' } }),
  )
  merge()
  const job = await done()
  assert.equal(job.state, '失败')
  assert.equal(job.test, 'npm test · 仅命令成功')
  assert.match(job.message!, /无法确认/)
  assert.equal(t.test?.state, '通过')
  assert.equal(t.test?.evidence?.counts, '2/2')
  assert.equal(target(), base)
})

test('任务提交通过但合并后基准新增的真实 Node 断言失败，只影响合并结果', async (ctx) => {
  const { repo, run, target, advance, merge, done, t } = await setup(ctx)
  const base = advance(
    'legacy.test.mjs',
    suite + "test('legacy', () => assert(Number.isNaN(sum(1))))\n",
  )
  merge()
  const job = await done()
  assert.equal(job.state, '失败')
  assert.match(job.test!, /node --test.*失败/)
  assert.equal(t.test?.state, '通过')
  assert.equal(target(), base)
  assert.equal(fs.readFileSync(path.join(repo, 'sum.mjs'), 'utf8'), oldFile)
  assert.equal(run('status', '--porcelain'), '')
})

test('验证脚本即使退出码为零，也不能将测试中改写的文件合到基准', async (ctx) => {
  const { repo, target, advance, merge, done } = await setup(ctx)
  const base = advance(
    'side-effect.test.mjs',
    // Do not race the other Node worker importing sum.mjs. This script
    // completes successfully but mutates its own tracked test file.
    suite + "import fs from 'node:fs'\nfs.appendFileSync(new URL(import.meta.url),'// altered')\n",
  )
  merge()
  const job = await done()
  assert.equal(job.state, '失败')
  assert.match(job.message!, /测试目录|变化/)
  assert.equal(target(), base)
  assert.equal(fs.readFileSync(path.join(repo, 'sum.mjs'), 'utf8'), oldFile)
})

test('合并验证期间基准分支并发前进，保留外部提交', async (ctx) => {
  const { run, target, advance, duringTests, done } = await setup(ctx)
  advance('slow.test.mjs', suite + 'await new Promise(r=>setTimeout(r,400))\n')
  await duringTests()
  const current = advance('new.md', 'external edit\n')
  const job = await done()
  assert.equal(job.state, '失败')
  assert.match(job.message!, /基准.*变化/)
  assert.equal(target(), current)
  assert.equal(run('show', 'main:new.md'), 'external edit')
  assert.equal(run('status', '--porcelain'), '')
})

test('验证阶段停止，已提交的任务和基准保持各自版本', async (ctx) => {
  const { engine, run, target, t, source, advance, duringTests, done } = await setup(ctx)
  const base = advance('slow.test.mjs', suite + 'await new Promise(r=>setTimeout(r,1500))\n')
  await duringTests()
  engine.handle({ action: 'stop', id: t.id })
  const job = await done()
  assert.equal(job.state, '已停止', job.message)
  assert.equal(target(), base)
  assert.equal(run('rev-parse', 'feature/sum'), source)
  assert.equal(run('status', '--porcelain'), '')
})

test('用户合并默认值包含 squash 也必须真正移动分支，不留下暂存改动', async (ctx) => {
  const { run, source, target, merge, done } = await setup(ctx)
  run('config', 'branch.main.mergeOptions', '--squash')
  merge()
  const job = await done()
  assert.equal(job.state, '已合并', job.message)
  assert.equal(target(), source)
  assert.equal(run('status', '--porcelain'), '')
  assert.equal(run('config', 'branch.main.mergeOptions'), '--squash')
})

test('本地基准与标签同名，明确更新分支并保留原标签', async (ctx) => {
  const { run, source, target, before, merge, done } = await setup(ctx)
  run('tag', 'main', before)
  merge()
  const job = await done()
  assert.equal(job.state, '已合并', job.message)
  assert.equal(target(), source)
  assert.equal(run('rev-parse', 'refs/tags/main'), before)
  assert.equal(run('status', '--porcelain'), '')
})

test('原仓分离 HEAD，未检出的目标可独立合并，原仓仍停在原提交', async (ctx) => {
  const { run, repo, source, target, before, merge, done } = await setup(ctx)
  run('switch', '--detach', before)
  merge()
  const job = await done()
  assert.equal(job.state, '已合并', job.message)
  assert.equal(target(), source)
  assert.equal(run('rev-parse', 'HEAD'), before)
  assert.equal(fs.readFileSync(path.join(repo, 'sum.mjs'), 'utf8'), oldFile)
  assert.equal(run('status', '--porcelain'), '')
})

test('合并验证中任务分支被外部提交，旧合并不可再生效', async (ctx) => {
  const { t, target, advance, duringTests, done } = await setup(ctx)
  const base = advance('slow.test.mjs', suite + 'await new Promise(r=>setTimeout(r,400))\n')
  await duringTests()
  git(t.dir, 'commit', '--allow-empty', '-m', 'external')
  const changed = git(t.dir, 'rev-parse', 'HEAD')
  const job = await done()
  assert.equal(job.state, '失败')
  assert.match(job.message!, /分支|提交/)
  assert.equal(target(), base)
  assert.equal(git(t.dir, 'rev-parse', 'HEAD'), changed)
})

test('目标分支变基期间即使 HEAD 已分离也不能合入', async (ctx) => {
  const { run, repo, merge, target, before } = await setup(ctx)
  run('switch', '--detach')
  const marker = write(repo, '.git/rebase-merge/head-name', 'refs/heads/main\n')
  assert.throws(() => merge(), /变基|未结束/)
  assert.equal(target(), before)
  fs.unlinkSync(marker)
})

test('隐藏的手工改动既不能被合回覆盖也不能被工作树清理删除', async (ctx) => {
  const { engine, repo, t, run, merge, done, before, target } = await setup(ctx)
  run('update-index', '--assume-unchanged', 'sum.mjs')
  const local = write(repo, 'sum.mjs', 'keep\n')
  assert.equal(run('status', '--porcelain'), '')
  merge()
  assert.equal((await done()).state, '失败')
  assert.equal(target(), before)
  assert.equal(fs.readFileSync(local, 'utf8'), 'keep\n')
  git(t.dir, 'update-index', '--skip-worktree', 'sum.mjs')
  const hidden = write(t.dir, 'sum.mjs', 'local work\n')
  await assert.rejects(
    engine.request({ action: 'close', id: t.id, version: closeVersion(t) }),
    /保留现场/,
  )
  assert.equal(fs.readFileSync(hidden, 'utf8'), 'local work\n')
})

test('识别真正的双边文本冲突，忽略当前仓库静默丢一侧的合并驱动', async (ctx) => {
  const { planMerge } = await import('../src/main/branch-merge')
  const { conflictInputs } = await import('../src/main/merge')
  const { repo, root, source, run, advance, engine, t } = await setup(ctx)
  advance('.gitattributes', '*.mjs merge=local-driver\n')
  run('config', 'merge.local-driver.driver', 'true')
  const target = advance('sum.mjs', 'export const sum = (a = 0, b) => a + b\n')
  const plan = planMerge(repo, target, source, root)
  assert.deepEqual(plan.conflicts, ['sum.mjs'])
  const inputs = conflictInputs(engine.root, repo, plan.ancestor, target, source, plan.conflicts)
  assert.equal(inputs.length, 1)
  assert(inputs[0].text.includes('<<<<<<< ours') && inputs[0].text.includes('>>>>>>> theirs'))
  assert.equal(run('rev-parse', 'HEAD'), target)
  assert.equal(git(t.dir, 'rev-parse', 'HEAD').trim(), source)
  assert.equal(run('status', '--porcelain'), '')
})

test('重试合并已包含的提交不再生成提交，注明基准已有结果', async (ctx) => {
  const { merge, done, source, run } = await setup(ctx)
  merge()
  assert.equal((await done()).state, '已合并')
  merge()
  const job = await done()
  assert.equal(job.message, '基准已包含该提交')
  assert.equal(run('rev-parse', 'HEAD'), source)
})

test('分叉基准回执包含任务此前的改动，原任务提交可单独对照', async (ctx) => {
  const { engine, t, run, advance, merge, done, repo } = await setup(ctx)
  const before = advance('README.md', 'from base\n')
  write(t.dir, 'notes.md', 'from task\n')
  const d = engine.detail(t)
  assert.equal(d.changes.length, 1)
  const { beginChanges } = await import('../src/main/workspace')
  beginChanges(t)
  const version = engine.detail(t).version
  engine.handle({ action: 'test', id: t.id, version })
  await until(() => !engine.stops.size)
  engine.handle({ action: 'deliver', id: t.id, version })
  merge(t.commit)
  const job = await done(t.commit)
  assert.equal(job.state, '已合并', job.message)
  assert.equal(job.before, before)
  const detail = engine.snapshot().detail!
  assert.deepEqual(
    detail.committed?.map((f) => f.path),
    ['notes.md'],
  )
  assert.deepEqual(
    detail.integrated?.map((f) => f.path),
    ['notes.md', 'sum.mjs', 'sum.test.mjs'],
  )
  assert.equal(run('status', '--porcelain'), '')
  assert.equal(fs.readFileSync(path.join(repo, 'README.md'), 'utf8'), 'from base\n')
})
