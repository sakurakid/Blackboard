import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import {
  directKey,
  reviewPrompt,
  reviewRevision,
  reviewSnapshot,
  reviewStatus,
} from '../src/direct'
import { reviewOptions, reviewPairs } from '../src/reviewers'
import { Engine } from '../src/main/engine'
import { commit, git, hash } from '../src/main/workspace'
import { blockedDetail, providers, status, taskFlags, type Provider } from '../src/shared'
import { file, scenario, until } from './team-fixture'

function controls({ e, t, act }: ReturnType<typeof scenario>) {
  const choice = (recipients: Provider[] = ['codex', 'google']) => ({
    action: 'direct',
    id: t.id,
    value: 'review',
    recipients,
    version: reviewRevision(t, e.detail(t)),
    directKey: directKey(t.direct),
  })
  const select = (recipients?: Provider[]) => e.handle(choice(recipients))
  const retry = () => act('retry', t.runs.at(-1)!.dispatch!.id, hash(e.detail(t).context))
  return { choice, select, retry }
}

test('两人同看一份改动，独立只读并发，不附作者结论、不互喂、不增派裁判', async (ctx) => {
  const self = '这部分我已经查过-WRITER-CLAIM'
  const a = '第一份意见-only-a'
  const b = '第二份意见-only-b'
  const s = scenario(
    ctx,
    {
      claude: [{ ...file('升级.md', '旧配置直接覆盖。'), answer: self }],
      codex: [{ answer: a, gate: 'ok-a' }],
      google: [{ answer: b, gate: 'ok-b' }],
    },
    'claude',
  )
  const { e, t, act, send, done, calls, stdin, disk, release, root } = s
  const { select } = controls(s)
  const goal = '编写升级.md，先检查配置备份'
  act('single', 'yes')
  send(goal)
  await done()
  assert.equal(t.runs[0].answer, self)
  assert.throws(() => select(), /一个模型/)
  act('single', 'no')
  const focus = '只核对是否会丢失用户设置'
  act('draft', focus)
  for (const pair of [
    ['claude', 'codex'],
    ['google', 'claude'],
  ] as Provider[][])
    assert.throws(() => select(pair), /参与.*写入/)
  assert(!t.direct)
  select()
  assert.equal(t.draft, focus)
  assert.deepEqual(calls(), ['claude-0.txt'])
  assert(!e.snapshot().reviewKey)
  const material = e.detail(t).context
  assert(material.includes(goal))
  assert(!material.includes(self))
  assert(directKey(t.direct)!.length <= 300)
  send(focus)
  await until(() => calls().length === 3, '两路必须都能在对方返回前开始')
  assert(t.runs.slice(-2).every((r) => r.state === '执行中'))
  assert.throws(() => act('send', focus, hash(e.detail(t).context)), /正在执行/)
  for (const name of ['codex-0', 'google-0']) {
    const body = stdin(name)
    assert(body.includes(material))
    assert(body.includes(focus))
    assert(body.includes('旧配置直接覆盖'))
    assert(!body.includes(self) && !body.includes(a) && !body.includes(b))
    assert.equal(disk(name).cwd, t.dir)
  }
  assert(disk('codex-0').args.includes('read-only'))
  const args = disk('google-0').args
  const denied = JSON.parse(args[args.indexOf('--settings') + 1]).permissions.deny
  assert(denied.includes('command(*)') && denied.includes('write_file(*)'))
  const [r1, r2] = t.runs.slice(-2)
  assert.equal(r1.context, r2.context)
  assert.equal(r1.reviewedVersion, r2.reviewedVersion)
  release('ok-b')
  await until(() => r2.state === '已完成', '后一路先完成')
  assert.equal(r1.state, '执行中')
  release('ok-a')
  await done()
  assert.deepEqual([r1.answer, r2.answer], [a, b])
  const saved = new Engine(root)
  const current = saved.db.tasks.find((x) => x.id === t.id)!
  const snapshot = reviewSnapshot(current, saved.detail(current))
  for (const r of current.runs.slice(-2)) {
    assert.equal(r.mode, '审阅')
    assert(!r.native && !r.isolated)
    assert.equal(reviewStatus(r, snapshot), 'current')
    assert(r.dispatch?.steps.every((step) => !step.after?.length))
  }
  assert.equal(t.direct, undefined)
  assert.equal(t.provider, 'claude')
  assert.equal(t.draft, '')
  act('deliver', '', e.detail(t).version)
  const d = e.detail(t)
  for (const r of [r1, r2])
    assert.equal(reviewStatus(r, reviewSnapshot(t, d), d.reviewedBeforeCommit), 'before')
  assert.deepEqual(calls(), ['claude-0.txt', 'codex-0.txt', 'google-0.txt'])
})

test('一方失败仅重试该方，双方的账号和工具都要保持一致，保留下一条草稿', async (ctx) => {
  const s = scenario(ctx, {
    codex: [{ answer: '已完成的机密意见' }],
    google: [{ answer: '', fail: true }, { answer: '补发意见' }],
  })
  const { e, t, act, send, done, calls, stdin } = s
  const { select, retry } = controls(s)
  select()
  send('核对边界')
  await done()
  assert.deepEqual(
    t.runs.map((r) => r.state),
    ['已完成', '失败'],
  )
  assert(!t.direct)
  assert.equal(t.draft, '核对边界')
  assert.equal(status(t), '审查 1/2')
  assert.deepEqual(taskFlags(status(t)), { failed: false, blocked: true, running: false })
  const ok = t.runs[0].id
  const basis = e.detail(t, { excluding: t.runs[0].dispatch!.id })
  assert(!basis.warning)
  assert(!basis.customLog, 'Omitting our own successful answer is not a user edit')
  assert.equal(t.runs[0].context, basis.context + '\n\n本次审阅要求\n核对边界')
  const log = path.join(e.board(t), 'thread-log.md')
  const saved = fs.readFileSync(log, 'utf8')
  fs.appendFileSync(log, '\n用户在外部编辑过的历史')
  assert(e.detail(t).customLog)
  assert.throws(retry, /历史内容已变化/)
  assert.equal(fs.readFileSync(log, 'utf8'), saved + '\n用户在外部编辑过的历史')
  fs.writeFileSync(log, saved)
  act('draft', '我下一条写的内容')
  for (const provider of ['codex', 'google'] as const) {
    const tool = e.db.tools[provider]
    for (const key of ['account', 'path'] as const) {
      const saved = tool[key]
      tool[key] += '-changed'
      assert(e.snapshot().changedReviewRetry)
      assert.throws(retry, /型号或账号已变化/)
      tool[key] = saved
    }
  }
  assert.deepEqual(calls(), ['codex-0.txt', 'google-0.txt'])
  retry()
  await done()
  assert.equal(t.runs[0].id, ok)
  assert(!taskFlags(status(t)).blocked)
  assert.deepEqual(
    t.runs.map((r) => r.answer),
    ['已完成的机密意见', '补发意见'],
  )
  assert.deepEqual(calls(), ['codex-0.txt', 'google-0.txt', 'google-1.txt'])
  assert.equal(t.draft, '我下一条写的内容')
  assert(!t.direct)
  assert.equal(stdin('google-1'), stdin('google-0'))
  assert(!stdin('google-1').includes('已完成的机密意见'))
})

test('直接审查不能选同一家两次、三家或同一底层模型，作者切换工具仍排除', (ctx) => {
  const s = scenario(ctx, {})
  const { e, t, calls } = s
  const { select } = controls(s)
  const catalog = (p: Provider) => e.catalog(p)
  assert.equal(reviewPairs(t, providers, catalog).length, 3)
  assert.throws(() => select(['codex', 'codex']), /接收/)
  assert.throws(() => select([...providers]), /接收/)
  e.db.tools.google.catalog = [{ id: 'claude-opus-x', label: '代理 Claude' }]
  assert.deepEqual(reviewPairs(t, ['claude', 'google'], catalog), [])
  assert.throws(() => select(['claude', 'google']), /不同来源/)
  t.earlierWrites = [{ provider: 'claude', files: ['rotation.ts'] }]
  assert.deepEqual(reviewOptions(t, e.detail(t), providers, catalog).choices, ['codex'])
  assert.throws(() => select(), /参与.*写入/)
  assert.deepEqual(calls(), [])
})

test('改动或型号失效的旧选择都不启动，旧菜单不得覆盖已经选中的两人', (ctx) => {
  const s = scenario(ctx, {})
  const { e, t, act, send, calls } = s
  const { choice, select } = controls(s)
  const old = choice(['google', 'claude'])
  act('draft', '不能丢')
  select()
  assert.throws(() => e.handle(old), /任务或审查人/)
  const command = {
    action: 'send',
    id: t.id,
    value: t.draft,
    directKey: directKey(t.direct),
    version: hash(e.detail(t).context),
  }
  select(['google', 'claude'])
  assert.throws(() => e.handle(command), /接收模型/)
  assert(!e.snapshot().changedRecipients)
  const oldModel = e.db.tools.google.catalog
  e.db.tools.google.catalog = [{ id: 'gemini-next', label: '下一版' }]
  assert(e.snapshot().changedRecipients)
  assert.throws(() => send(t.draft), /型号或账号/)
  e.db.tools.google.catalog = oldModel
  e.db.tools.google.version = ''
  assert.throws(() => send(t.draft), /CLI/)
  e.db.tools.google.version = 'fixture'
  fs.appendFileSync(path.join(t.dir, 'rotation.ts'), '// 手动修改\n')
  assert.throws(() => send(t.draft), /变化/)
  assert.equal(t.draft, '不能丢')
  assert.deepEqual(calls(), [])
})

test('有人先完成后本地改写，另一方撤回答案，先前意见标旧版，不允许补发', async (ctx) => {
  const s = scenario(ctx, {
    codex: [{ answer: '最先完成' }],
    google: [{ answer: '不要展示\n```svg\n<svg><text>stale</text></svg>\n```', gate: 'later' }],
  })
  const { e, t, send, done, calls, release, root } = s
  const { select, retry } = controls(s)
  select()
  send('')
  await until(() => t.runs[0]?.state === '已完成' && calls().length === 2, '等待一路先结束')
  const f = path.join(t.dir, 'rotation.ts')
  const before = fs.statSync(f)
  const body = fs.readFileSync(f, 'utf8')
  const replacement = body.replace('rotate', 'rename')
  assert.notEqual(replacement, body)
  fs.writeFileSync(f, replacement)
  fs.utimesSync(f, before.atime, before.mtime)
  release('later')
  await done()
  assert.equal(t.runs[0].dispatch?.message, reviewPrompt)
  assert.deepEqual(
    t.runs.map((r) => r.answer),
    ['最先完成', ''],
  )
  assert.equal(t.runs[1].state, '失败')
  assert(!t.runs[1].images?.length)
  assert(!t.draft && !t.direct)
  assert.equal(reviewStatus(t.runs[0], reviewSnapshot(t, e.detail(t))), 'stale')
  fs.writeFileSync(f, body)
  const replay = new Engine(root)
  const restored = replay.db.tasks[0]
  assert.equal(
    reviewStatus(restored.runs[0], reviewSnapshot(restored, replay.detail(restored))),
    'stale',
  )
  assert.throws(retry, /变化/)
  assert.equal(calls().length, 2)
})

test('本地提交未动但分支切走、暂存变动或有合并标记，旧双审不启动', async (ctx) => {
  const s = scenario(ctx, { codex: [{ answer: '查过了' }], google: [{ answer: '没有结论' }] })
  const { t, e, send, act, calls, done } = s
  const { select } = controls(s)
  const run = (...args: string[]) => git(t.dir, ...args).trim()
  select()
  run('add', 'rotation.ts')
  assert.throws(() => send('确认'), /变化/)
  assert.equal(t.draft, '确认')
  act('direct', '')
  run('restore', '--staged', 'rotation.ts')
  const meta = run('rev-parse', '--absolute-git-dir')
  const marker = path.join(meta, 'MERGE_HEAD')
  fs.writeFileSync(marker, t.head + '\n', { flag: 'wx' })
  assert.throws(() => select(), /未结束/)
  fs.unlinkSync(marker)
  commit(t, e.detail(t).changes, true)
  assert(e.detail(t).committed?.length)
  select()
  run('switch', '-c', 'same-commit')
  assert.equal(run('rev-parse', 'HEAD'), t.commit)
  assert.throws(() => send('确认'), /工作树|分支/)
  act('direct', '')
  assert.throws(() => select(), /分支/)
  assert.deepEqual(calls(), [])
  run('switch', t.branch)
  select()
  send('确认')
  await done()
  assert.deepEqual(
    t.runs.map((r) => r.state),
    ['已完成', '已完成'],
  )
  assert.equal(t.runs[0].context, t.runs[1].context)
  assert.equal(t.runs[0].dispatch?.direct?.revision, reviewSnapshot(t, e.detail(t)))
  assert.equal(run('rev-parse', 'HEAD'), t.commit)
})

test('原目录只读任务即使同一份补丁也不能在另一分支误发，取消后保留草稿', (ctx) => {
  const s = scenario(ctx, {})
  const { e, t, calls } = s
  const p = e.db.projects[0]
  const read = e.newTask(p.id, '核对文档', '', '')
  const id = read.id
  assert(!read.branch && read.dir === p.path)
  fs.writeFileSync(path.join(p.path, '版本.txt'), 'same contents\n')
  e.handle({ action: 'draft', id, value: '核对格式' })
  const version = reviewRevision(read, e.detail(read))
  e.handle({ action: 'direct', id, value: 'review', recipients: ['google', 'codex'], version })
  git(p.path, 'switch', '-c', 'same-diff')
  assert.equal(version, reviewRevision(read, e.detail(read)))
  assert.throws(
    () =>
      e.handle({
        action: 'send',
        id,
        value: read.draft,
        directKey: directKey(read.direct),
        version: hash(e.detail(read).context),
      }),
    /工作目录或版本/,
  )
  assert.deepEqual(calls(), [])
  assert(!e.stops.has(t.id))
  e.handle({ action: 'direct', id, value: '' })
  assert.equal(read.draft, '核对格式')
})

test('任何一路启动前保存都要成功，第二步日志写不进不调用任何一家', async (ctx) => {
  const s = scenario(ctx, { codex: [{ answer: 'a' }], google: [{ answer: 'b' }] })
  const { e, t, act, send, done, calls } = s
  const { select } = controls(s)
  act('draft', '保留意见')
  select()
  const selected = directKey(t.direct)
  const write = fs.renameSync
  let n = 0
  const hook = ctx.mock.method(
    fs,
    'renameSync',
    (...args: Parameters<typeof fs.renameSync>) => {
      if (String(args[1]).endsWith('events.jsonl') && ++n === 2)
        throw Object.assign(Error('no space'), { code: 'ENOSPC' })
      return write(...args)
    },
  )
  try {
    assert.throws(() => send(t.draft), /未发送/)
  } finally {
    hook.mock.restore()
  }
  assert.equal(n, 2)
  assert.equal(t.draft, '保留意见')
  assert.equal(directKey(t.direct), selected)
  assert.equal(t.runs.length, 0)
  assert.equal(e.stops.size, 0)
  assert.deepEqual(calls(), [])
  send(t.draft)
  await done()
  assert.equal(calls().length, 2)
})

test('手动停止两路后不会自动重发，保留已输入的下一条和未完成状态', async (ctx) => {
  const s = scenario(ctx, {
    codex: [{ answer: '不应出现', gate: 'stop' }],
    google: [{ answer: '不应出现', gate: 'stop' }],
  })
  const { t, act, send, done, calls } = s
  const { select } = controls(s)
  select()
  send('核对需求')
  await until(() => calls().length === 2, '两路待停止')
  act('draft', '写到一半的文档要求')
  act('stop')
  await done()
  assert.deepEqual(
    t.runs.map((r) => r.state),
    ['已中断', '已中断'],
  )
  assert(t.runs.every((r) => !r.answer && !r.preview))
  assert.equal(t.draft, '写到一半的文档要求')
  assert(!t.direct)
  assert.equal(calls().length, 2)
})

test('重试首位只发送原版材料，下一条草稿和另一位的意见均不转发', async (ctx) => {
  const s = scenario(ctx, {
    codex: [{ answer: '', fail: true }, { answer: '补交的第一份' }],
    claude: [{ answer: '保留另一份意见' }],
  })
  const { t, e, send, act, done, calls, stdin } = s
  const { select, retry } = controls(s)
  select(['codex', 'claude'])
  send('首位失败')
  await done()
  assert.deepEqual(
    t.runs.map((r) => r.state),
    ['失败', '已完成'],
  )
  assert.equal(status(t), '审查 1/2')
  assert.equal(blockedDetail(t), 'Codex 审查未完成')
  const first = t.runs[0]
  const before = t.board
  act('board', '新增的约束')
  assert.throws(retry, /上下文|材料/)
  act('board', before)
  const switched = e.handle({ action: 'talk' })
  assert(typeof switched !== 'string')
  const sidebar = switched.tasks.find((item) => item.id === t.id)!
  assert.equal(status(sidebar), '审查 1/2')
  assert.equal(sidebar.summary?.detail, 'Codex 审查未完成')
  assert.throws(retry, /切换/)
  act('select')
  assert.equal(calls().length, 2)
  act('draft', '独立的下一条')
  retry()
  await done()
  assert(!t.runs.some((r) => r.id === first.id))
  assert.equal(t.draft, '独立的下一条')
  assert.equal(stdin('codex-0'), stdin('codex-1'))
  assert(!stdin('codex-1').includes('保留另一份意见'))
  assert.deepEqual(calls(), ['claude-0.txt', 'codex-0.txt', 'codex-1.txt'])
  assert.equal(t.runs.length, 2)
  assert(t.runs.every((r) => r.state === '已完成'))
})

test('含无法核对的文件不发双审，不把隐藏配置内容当成普通审查材料', (ctx) => {
  const s = scenario(ctx, {})
  const { t, e, calls } = s
  const { select } = controls(s)
  fs.writeFileSync(path.join(t.dir, '.env'), 'FAKE_TEST_ONLY=1\n')
  assert(e.detail(t).changes.some((c) => c.kind === '?'))
  assert.throws(() => select(), /无法核对/)
  assert(!t.direct)
  assert.deepEqual(calls(), [])
})
