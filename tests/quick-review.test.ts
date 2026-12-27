import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import fs from 'node:fs'
import { reviewPrompt, reviewRole, reviewSnapshot, reviewStatus } from '../src/direct'
import { Engine } from '../src/main/engine'
import { git, hash } from '../src/main/workspace'
import { file, scenario, step, plan } from './team-fixture'
import type { Provider } from '../src/shared'

function controls({ e, t }: ReturnType<typeof scenario>) {
  const id = t.id
  const select = (provider: Provider) =>
    e.handle({ action: 'model', id, provider, model: e.catalog(provider)[0].label })
  const review = () => {
    const { reviewKey, detail } = e.snapshot()
    assert(reviewKey)
    return {
      action: 'review',
      id,
      value: t.draft,
      version: hash(detail!.context),
      directKey: reviewKey,
    }
  }
  return { select, review }
}

test('在同一个任务中从 Claude 切到 Gemini，点击审查单独只读发一次，预览不改草稿', async (ctx) => {
  const claim = '作者表示已经全测过了-CANNOT-BE-PROOF'
  const s = scenario(
    ctx,
    {
      claude: [{ ...file('说明.md', '解压后覆盖全部旧文件。'), answer: claim }],
      google: [plan(step('delegate', 'claude')), { answer: '普通问答' }],
    },
    'claude',
  )
  const { e, t, act, send, done, calls, stdin, disk } = s
  const { select, review } = controls(s)
  const goal = '编写升级说明.md，提醒先备份数据目录'
  act('single', 'yes')
  send(goal)
  await done()
  assert.equal(t.runs[0].state, '已完成')
  assert.throws(() => e.handle(review()), /写入/)
  assert.equal(t.direct, undefined)
  assert.equal(t.draft, '')
  select('google')
  const command = review()
  const first = e.previewReview(t.id, command.directKey)
  assert.equal(first.reviewBasis?.count, 1)
  assert(first.context.includes(goal))
  assert(!first.context.includes(claim))
  assert.equal(t.direct, undefined)
  assert.deepEqual(calls(), ['claude-0.txt'])
  e.handle(command)
  assert.throws(() => e.handle(command), /正在执行/)
  await done()
  assert.deepEqual(calls(), ['claude-0.txt', 'google-0.txt'])
  const check = t.runs.at(-1)!
  assert.equal(check.provider, 'google')
  assert.equal(check.modelId, 'gemini-check')
  assert.equal(check.dispatch?.message, reviewPrompt)
  assert.equal(check.mode, '审阅')
  assert.equal(check.reviewedVersion, e.detail(t).version)
  const snapshot = reviewSnapshot(t, e.detail(t))
  assert.equal(reviewRole(check), '审查')
  assert.equal(reviewStatus(check, snapshot), 'current')
  assert.equal(reviewStatus(check, snapshot + 'other-commit'), 'stale')
  assert.equal(reviewStatus({ ...check, reviewedVersion: 'unexpected' }, snapshot), 'unknown')
  assert.equal(check.solo, true)
  assert.equal(t.direct, undefined)
  assert.equal(t.draft, '')
  const body = stdin('google-0')
  assert(body.includes(first.context))
  assert(!body.includes(claim))
  const args = disk('google-0').args
  const deny = JSON.parse(args[args.indexOf('--settings') + 1]).permissions.deny
  assert(deny.includes('command(*)') && deny.includes('write_file(*)'))
  assert(!args.includes('accept-edits'))
  send('这份文档一共几句话？')
  await done()
  assert.equal(t.runs.at(-1)?.dispatch, undefined)
  assert.equal(t.provider, 'google')
  assert.deepEqual(calls(), ['claude-0.txt', 'google-0.txt', 'google-1.txt'])
})

test('审查可填重点。切换型号、账号、草稿、写入权限和文件后旧按钮不能误发', async (ctx) => {
  const s = scenario(ctx, { google: [{ answer: '请补充升级步骤' }] })
  const { e, t, act, calls, done, stdin } = s
  const { select, review } = controls(s)
  select('google')
  const blank = review()
  const focus = '只核对并发限制，不要改文件'
  act('draft', focus)
  assert.throws(() => e.handle(blank), /草稿/)
  const chosen = review()
  select('claude')
  assert.throws(() => e.handle(chosen), /变化/)
  assert.throws(() => e.previewReview(t.id, chosen.directKey), /变化/)
  select('google')
  const tool = e.db.tools.google,
    account = tool.account
  tool.account = '另一个账号'
  assert.throws(() => e.handle(chosen), /变化/)
  tool.account = account
  act('access', 'write')
  assert(!e.snapshot().reviewKey)
  assert.throws(() => e.handle(chosen), /变化/)
  act('access', 'read')
  const fresh = review()
  const source = path.join(t.dir, 'rotation.ts')
  fs.appendFileSync(source, '\n// 已变化\n')
  assert.throws(() => e.handle(fresh), /变化/)
  assert.equal(t.draft, focus)
  assert.equal(t.direct, undefined)
  assert.deepEqual(calls(), [])
  e.handle(review())
  await done()
  assert.equal(t.runs.at(-1)?.dispatch?.message, focus)
  assert(stdin('google-0').includes(focus))
  assert.equal(t.access, 'read')
  assert.equal(t.draft, '')
  assert.equal(t.direct, undefined)
})

test('审查失败不把普通输入框变成审查模式。换账号不能静默重试，重试不吞下一条草稿', async (ctx) => {
  const s = scenario(ctx, {
    codex: [{ answer: '', fail: true }, { answer: '文件第 2 行有误' }],
  })
  const { e, t, act, calls, done, stdin } = s
  const { review } = controls(s)
  const prompt = '检查冷却时长'
  act('draft', prompt)
  e.handle(review())
  await done()
  assert.equal(t.runs.at(-1)?.state, '失败')
  assert.equal(t.direct, undefined)
  assert.equal(t.draft, prompt)
  act('draft', '下一条问题')
  const retry = () => act('retry', t.runs.at(-1)!.dispatch!.id, hash(e.detail(t).context))
  const tool = e.db.tools.codex,
    account = tool.account
  tool.account = '其他'
  assert.throws(retry, /变化/)
  tool.account = account
  retry()
  await done()
  assert.deepEqual(calls(), ['codex-0.txt', 'codex-1.txt'])
  assert(stdin('codex-1').includes(prompt))
  assert(!stdin('codex-1').includes('下一条问题'))
  assert.equal(t.runs.at(-1)?.state, '已完成')
  assert.equal(t.draft, '下一条问题')
})

test('轻量讨论没有待审文件，不能伪造审查或预览其他任务', (ctx) => {
  const s = scenario(ctx, {})
  const { e, t, calls } = s
  const saved = controls(s).review()
  e.handle({ action: 'talk' })
  assert(!e.snapshot().reviewKey)
  assert.throws(() => e.handle(saved), /任务/)
  assert.throws(() => e.previewReview(t.id, saved.directKey), /任务/)
  assert.deepEqual(calls(), [])
})

test('提交前审查跟随核对过的本地提交，提交后的检查与引用各有自己的版本', async (ctx) => {
  const s = scenario(ctx, {
    google: [{ answer: '需要覆盖旧版本。' }, { answer: '已核对提交。' }],
    codex: [{ answer: '说明收到。' }],
  })
  const { e, t, done, calls, act, root, stdin } = s
  const { select, review } = controls(s)
  const status = (run = t.runs[0], d = e.detail(t)) =>
    reviewStatus(run, reviewSnapshot(t, d), d.reviewedBeforeCommit)
  select('google')
  e.handle(review())
  await done()
  const before = e.detail(t)
  assert.equal(status(), 'current')
  act('deliver', '', before.version)
  assert(t.commit)
  const d = e.detail(t)
  assert.equal(d.reviewedBeforeCommit, before.version)
  assert.equal(status(), 'before')
  assert.equal(reviewStatus(t.runs[0], reviewSnapshot(t, d)), 'stale')
  assert.equal(status({ ...t.runs[0], reviewChanged: true }), 'stale')
  assert.equal(status({ ...t.runs[0], state: '失败' }), 'stale')
  assert.equal(status({ ...t.runs[0], reviewedVersion: undefined }), 'unknown')
  assert.equal(e.detail({ ...t, commitReview: undefined }).reviewedBeforeCommit, undefined)
  const prior = t.commitReview!
  for (const key of ['head', 'commit'] as const) {
    const changed = { ...t, commitReview: { ...prior, [key]: 'b'.repeat(40) } }
    assert.equal(e.detail(changed).reviewedBeforeCommit, undefined)
  }
  const restored = new Engine(root)
  const task = restored.db.tasks.find((v) => v.id === t.id)!
  const after = restored.detail(task)
  assert.equal(
    reviewStatus(task.runs[0], reviewSnapshot(task, after), after.reviewedBeforeCommit),
    'before',
  )
  const run = (...args: string[]) => git(t.dir, ...args)
  const other = run(
    'commit-tree',
    t.commit + '^{tree}',
    '-p',
    t.head,
    '-m',
    'equivalent',
  ).trim()
  run('replace', t.commit, other)
  assert.equal(status(), 'stale')
  run('replace', '-d', t.commit)
  assert.equal(status(), 'before')
  run('switch', '-c', 'same-tree')
  assert.equal(status(), 'stale')
  run('switch', t.branch)
  assert.equal(status(), 'before')
  const file = path.join(t.dir, 'rotation.ts')
  const original = fs.readFileSync(file)
  fs.appendFileSync(file, '// 后续工作\n')
  assert.equal(status(), 'stale')
  fs.writeFileSync(file, original)
  assert.equal(status(), 'before')
  e.handle(review())
  await done()
  assert.equal(status(t.runs[1]), 'current')
  assert.equal(status(), 'before')
  select('codex')
  e.handle({
    action: 'quote',
    id: t.id,
    step: t.runs[0].id,
    version: reviewSnapshot(t, e.detail(t)),
    value: '需要覆盖旧版本。',
  })
  assert.equal(e.detail(t).quoteStatus, 'before')
  assert.match(e.detail(t).context, /提交前.*核对当前文件/)
  act('draft', '解释一下这条意见，仅作讨论。')
  const selected = e.snapshot()
  e.handle({
    action: 'send',
    id: t.id,
    value: t.draft,
    version: hash(selected.detail!.context),
    directKey: selected.quoteKey,
  })
  await done()
  assert.match(stdin('codex-0'), /提交前.*核对当前文件/)
  assert(t.runs.at(-1)?.quote?.beforeCommit)
  assert.deepEqual(calls(), ['codex-0.txt', 'google-0.txt', 'google-1.txt'])
})

test('审查后再编辑并提交不显示提交前审查', async (ctx) => {
  const s = scenario(ctx, { google: [{ answer: '只看过第一版。' }] })
  const { e, t, done, act } = s
  const { select, review } = controls(s)
  select('google')
  e.handle(review())
  await done()
  fs.appendFileSync(path.join(t.dir, 'rotation.ts'), '// 多了一行\n')
  act('deliver', '', e.detail(t).version)
  const d = e.detail(t)
  assert(t.commit)
  assert(!t.commitReview)
  assert.equal(reviewStatus(t.runs[0], reviewSnapshot(t, d), d.reviewedBeforeCommit), 'stale')
})

test('单独送审区分原始要求和实际差异是否齐全，完整省略时不暗示已有行级差异', async (ctx) => {
  const secret = 'ONLY-IN-WORKSPACE-'
  const s = scenario(
    ctx,
    {
      claude: [{ ...file('notes.md', secret.repeat(6500)), answer: 'ONLY-WRITER-CLAIM' }],
      google: [{ answer: '收到原始要求和摘要' }],
    },
    'claude',
  )
  const { e, t, act, send, done, calls, stdin } = s
  const { select, review } = controls(s)
  // The default sample already contains an unrelated edit.
  git(t.dir, 'restore', '--', 'rotation.ts')
  t.ref = ''
  const request = '编写 notes.md，整理版本变更清单'
  act('single', 'yes')
  send(request)
  await done()
  select('google')
  const focus = '请只读核对手册里的版本号'
  act('draft', focus)
  const get = () => e.previewReview(t.id, review().directKey)
  const initial = get()
  assert.equal(initial.diffSummary, '仅附文件摘要')
  assert.equal(initial.reviewBasis?.count, 1)
  assert(!initial.reviewBasis?.partial && !initial.reviewBasis?.clipped)
  assert(initial.context.includes(request))
  assert.match(initial.context, /未附行级差异/)
  assert.match(initial.context, /只看到现稿/)
  assert.doesNotMatch(e.detail(t).context, /只看到现稿/)
  assert.match(initial.context, /notes\.md · 大文件/)
  assert.doesNotMatch(initial.context, /部分文件|完整差异|ONLY-IN-WORKSPACE|ONLY-WRITER-CLAIM/)
  act('includeDiff', 'no')
  assert.equal(get().diffSummary, '仅附路径')
  assert.doesNotMatch(get().context, /已省略内联差异|ONLY-IN-WORKSPACE|只看到现稿/)
  act('includeDiff', 'yes')
  assert.deepEqual(calls(), ['claude-0.txt'])
  e.handle(review())
  await done()
  assert.equal(t.runs.at(-1)?.context, initial.context + '\n\n本次审阅要求\n' + focus)
  assert(stdin('google-0').includes(initial.context))
  fs.writeFileSync(path.join(t.dir, 'short.md'), '本次可读的行\n')
  const mixed = get()
  assert.equal(mixed.diffSummary, '部分文件仅附摘要')
  assert.match(mixed.context, /部分文件仅显示摘要/)
  assert.match(mixed.context, /只看到现稿/)
  assert.match(mixed.context, /本次可读的行/)
  assert.doesNotMatch(mixed.context, /ONLY-IN-WORKSPACE/)
})
