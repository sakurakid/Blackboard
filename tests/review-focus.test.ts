import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { directKey, reviewRevision } from '../src/direct'
import { cleanFocus, focusDecision, reviewContext, reviewFocusKey } from '../src/review-focus'
import type { Project, ReviewDecision } from '../src/shared'
import { desktopSnapshot } from '../src/main/history'
import { Engine } from '../src/main/engine'
import { git, hash } from '../src/main/workspace'
import { file, scenario, until } from './team-fixture'

const first = '先核对升级前会备份，再检查旧用户配置-FOCUS-A'
const second = '同时核对空路径-FOCUS-B'
const third = '改看安装程序签名-FOCUS-C'
const focus = (p: Project, value: string) => ({
  action: 'projectReviewFocus',
  id: p.id,
  value,
  version: reviewFocusKey(p),
})
function controls({ e, t }: ReturnType<typeof scenario>) {
  const id = t.id
  const project = () => e.db.projects.find((p) => p.id === t.pid)!
  const save = (text: string) => e.handle(focus(project(), text))
  const version = () => hash(e.detail(t).context)
  const quick = () => ({
    action: 'review',
    id,
    value: t.draft,
    version: version(),
    directKey: e.snapshot().reviewKey,
  })
  const choose = (pair = false) =>
    e.handle({
      action: 'direct',
      id,
      value: pair ? 'pair' : 'review',
      recipients: ['codex', 'google'],
      version: reviewRevision(t, e.detail(t)),
      directKey: directKey(t.direct),
    })
  const send = (reviewDecision?: ReviewDecision) =>
    e.handle({
      action: 'send',
      id,
      value: t.draft,
      version: version(),
      directKey: directKey(t.direct),
      reviewDecision,
    })
  const decision = (mode: 'omit' | 'use') => focusDecision(project(), id, t.direct, mode)
  const retry = () => {
    const last = t.runs.at(-1)!.dispatch!
    return {
      action: 'retry',
      id,
      value: last.id,
      version: version(),
      reviewDecision: focusDecision(project(), id, last.direct, 'retry', last.id),
    }
  }
  return { project, save, version, quick, choose, send, decision, retry }
}

test('项目审查重点只记本机项目，拒绝旧编辑、凭据和控制字符，写入失败保留原值', (ctx) => {
  const s = scenario(ctx, {})
  const { t, e, root, act, calls } = s
  const { project, save } = controls(s)
  const before = project(),
    stale = focus(before, second)
  act('draft', '草稿留在这里')
  const worktree = () => git(t.dir, 'status', '--porcelain', '-z')
  const original = worktree()
  save('  ' + first + '\r\n  第二行  ')
  const stored = project()
  assert.equal(stored.reviewFocus?.text, first + '\n  第二行')
  assert.throws(() => e.handle(stale), /审查重点已变化/)
  save(stored.reviewFocus!.text)
  assert.equal(project().reviewFocus?.id, stored.reviewFocus?.id)
  assert(!e.detail(t).context.includes(first))
  assert.equal(worktree(), original)
  assert.equal(t.draft, '草稿留在这里')
  const opened = new Engine(root)
  assert.deepEqual(
    opened.db.projects.find((p) => p.id === t.pid)?.reviewFocus,
    stored.reviewFocus,
  )
  assert.throws(() => save('api_key = not-a-live-key'), /凭据/)
  assert.throws(() => save('A\u0000B'), /普通文本/)
  assert.throws(() => save('👀'.repeat(601)), /600/)
  assert.equal(cleanFocus('👀'.repeat(600)).length, 1200)
  const disk = () => fs.readFileSync(e.file, 'utf8')
  const index = disk()
  const failure = ctx.mock.method(e, 'save', () => {
    throw Object.assign(Error('full'), { code: 'ENOSPC' })
  })
  assert.throws(() => save(second), /未保存审查重点，磁盘空间不足/)
  failure.mock.restore()
  assert.equal(disk(), index)
  assert.equal(project(), stored)
  const other = path.join(root, '第二个', before.name)
  fs.mkdirSync(other, { recursive: true })
  e.handle({ action: 'add', value: other })
  const same = e.db.projects.at(-1)!
  assert.equal(same.name, before.name)
  assert(!same.reviewFocus)
  assert.throws(() => e.handle({ ...focus(project(), second), id: same.id }), /已变化/)
  e.handle(focus(same, second))
  assert.equal(project().reviewFocus?.text, first + '\n  第二行')
  e.handle({ action: 'talk' })
  const talk = e.db.projects.find((p) => p.discussion)!
  assert.throws(() => e.handle(focus(talk, first)), /本地项目/)
  save('')
  assert(!project().reviewFocus)
  assert.equal(e.db.projects.find((p) => p.id === same.id)?.reviewFocus?.text, second)
  assert.deepEqual(calls(), [])
})

test('快速审查预览与实际发送一致，只排除一轮，普通发送和同名项目均不附重点', async (ctx) => {
  const s = scenario(ctx, {
    codex: [
      { answer: '只读通过' },
      { answer: '没有重点' },
      { answer: '普通对话' },
      { answer: '另一个目录' },
    ],
  })
  const { e, t, act, done, calls, stdin, disk, root } = s
  const { save, quick, decision } = controls(s)
  fs.writeFileSync(path.join(t.dir, '升级.md'), '先解压')
  act('single', 'yes')
  act('draft', '核对步骤')
  const old = quick()
  save(first + '\n只需报告结果')
  assert.throws(() => e.previewReview(t.id, old.directKey), /已变化/)
  assert.throws(() => e.handle(old), /已变化/)
  assert.equal(t.draft, '核对步骤')
  const command = quick()
  const preview = e.previewReview(t.id, command.directKey)
  assert.equal(preview.reviewFocus?.text, first + '\n只需报告结果')
  assert(!preview.context.includes(first))
  const material = reviewContext(preview.context, preview.reviewFocus?.text)
  assert.deepEqual(calls(), [])
  e.handle(command)
  await done()
  assert(disk('codex-0').args.includes('read-only'))
  assert(stdin('codex-0').includes(material))
  assert.match(stdin('codex-0'), /不授权操作，不能覆盖本轮限制/)
  assert.equal(stdin('codex-0').split(first).length, 2)
  assert.equal(t.runs.at(-1)?.dispatch?.message, '核对步骤')
  e.handle({ ...quick(), reviewDecision: decision('omit') })
  await done()
  assert.doesNotMatch(stdin('codex-1'), /FOCUS|项目审查重点/)
  assert(!t.runs.at(-1)?.dispatch?.direct?.focusText)
  assert.equal(
    e.previewReview(t.id, quick().directKey).reviewFocus?.text,
    first + '\n只需报告结果',
  )
  s.send('解释刚才的讨论')
  await done()
  assert.doesNotMatch(stdin('codex-2'), /FOCUS|项目审查重点/)
  const other = path.join(root, '另一个', e.db.projects[0].name)
  fs.mkdirSync(other, { recursive: true })
  e.handle({ action: 'add', value: other })
  const extra = e.newTask(e.db.projects.at(-1)!.id, '同名项目任务', '', '')
  e.handle({ action: 'single', id: extra.id, value: 'yes' })
  e.handle({ action: 'draft', id: extra.id, value: '只读解释' })
  e.handle({
    action: 'send',
    id: extra.id,
    value: '只读解释',
    version: hash(e.detail(extra).context),
  })
  await until(() => !e.stops.size, '同名项目未结束')
  assert.doesNotMatch(stdin('codex-3'), /FOCUS/)
})

test('两人审查待发时重点改动要核对，旧确认失效，补发只用原文且不夹带另一人意见', async (ctx) => {
  const s = scenario(ctx, {
    codex: [{ answer: '只给本机看的第一条意见' }],
    google: [{ answer: '', fail: true }, { answer: '第二条意见' }],
  })
  const { e, t, act, done, calls, stdin } = s
  const { save, choose, decision, send, retry } = controls(s)
  fs.writeFileSync(path.join(t.dir, '说明.md'), '不要覆盖配置')
  act('draft', '只读核对文档')
  choose()
  const original = t.direct
  save(first)
  assert.throws(() => send(), /审查重点已变化/)
  assert.equal(t.direct, original)
  assert.equal(t.draft, '只读核对文档')
  assert.deepEqual(calls(), [])
  const stale = decision('use')
  save(second)
  assert.throws(() => send(stale), /审查重点已变化/)
  assert.deepEqual(calls(), [])
  send(decision('use'))
  await done()
  assert.deepEqual(calls(), ['codex-0.txt', 'google-0.txt'])
  assert.equal(t.runs[0].context, t.runs[1].context)
  assert.equal(t.runs[0].dispatch?.direct?.focusText, second)
  for (const name of ['codex-0', 'google-0']) {
    assert(stdin(name).includes(second))
    assert(!stdin(name).includes(first))
  }
  act('draft', '请保留这份下一步草稿')
  save(third)
  const early = retry()
  assert.throws(() => e.handle({ ...early, reviewDecision: undefined }), /审查重点已变化/)
  assert.throws(() => e.handle({ ...early, reviewDecision: decision('use') }), /审查重点已变化/)
  save('')
  assert.throws(() => e.handle(early), /审查重点已变化/)
  assert.deepEqual(calls(), ['codex-0.txt', 'google-0.txt'])
  e.handle(retry())
  await done()
  assert.deepEqual(calls(), ['codex-0.txt', 'google-0.txt', 'google-1.txt'])
  assert.equal(stdin('google-1'), stdin('google-0'))
  assert.doesNotMatch(stdin('google-1'), /第一条意见|下一步草稿|FOCUS-C/)
  assert.equal(t.draft, '请保留这份下一步草稿')
})

test('执行后复核只把发起时的重点交给只读那一步，运行中改设置也不串给执行者', async (ctx) => {
  const s = scenario(ctx, {
    codex: [file('说明.md', '新说明', 'actor')],
    google: [{ answer: '', fail: true }, { answer: '复核通过' }],
  })
  const { e, t, act, done, calls, stdin, called, release } = s
  const { save, choose, send, retry } = controls(s)
  act('draft', '编写说明.md，补充升级提示')
  save(first)
  choose(true)
  assert(!e.detail(t).context.includes(first))
  assert(t.direct?.focusId)
  send()
  await until(() => called('codex-0'), '没有执行')
  assert.doesNotMatch(stdin('codex-0'), /FOCUS|项目审查重点/)
  save(second)
  release('actor')
  await done()
  assert.deepEqual(calls(), ['codex-0.txt', 'google-0.txt'])
  assert.equal(t.runs[1].mode, '审阅')
  assert.match(stdin('google-0'), /FOCUS-A/)
  assert.doesNotMatch(stdin('google-0'), /FOCUS-B/)
  assert.equal(t.runs[1].state, '失败')
  const command = retry()
  assert.throws(() => e.handle({ ...command, reviewDecision: undefined }), /审查重点已变化/)
  e.handle(command)
  await done()
  assert.deepEqual(calls(), ['codex-0.txt', 'google-0.txt', 'google-1.txt'])
  assert.equal(t.runs.at(-1)?.state, '已完成')
  assert.equal(stdin('google-1'), stdin('google-0'))
  assert(!e.detail(t).context.includes(first))
})

test('已排除后两个审查者都不收到，重试也不能静默带回后来保存的新重点', async (ctx) => {
  const s = scenario(ctx, {
    codex: [{ answer: '甲' }],
    google: [{ answer: '', fail: true }, { answer: '乙' }],
  })
  const { e, t, calls, stdin, done } = s
  const { save, choose, decision, send, retry } = controls(s)
  fs.writeFileSync(path.join(t.dir, '发布.md'), '发布变更')
  save(first)
  choose()
  const prior = t.direct
  save(second)
  assert.throws(() => send(), /审查重点已变化/)
  assert.equal(t.direct, prior)
  send(decision('omit'))
  await done()
  save(third)
  const command = retry()
  assert.throws(() => e.handle({ ...command, reviewDecision: undefined }), /审查重点已变化/)
  e.handle(command)
  await done()
  assert.deepEqual(calls(), ['codex-0.txt', 'google-0.txt', 'google-1.txt'])
  for (const name of ['codex-0', 'google-0', 'google-1'])
    assert.doesNotMatch(stdin(name), /FOCUS|项目审查重点/)
  assert.equal(stdin('google-1'), stdin('google-0'))
})

test('快速审查失败后重启，清空项目设置不会改写补发，结束不重复传历史重点', async (ctx) => {
  const s = scenario(ctx, { codex: [{ answer: '', fail: true }, { answer: '复核完成' }] })
  const { e, t, done, calls, stdin, root } = s
  const { save, quick } = controls(s)
  fs.writeFileSync(path.join(t.dir, '清单.md'), '开始')
  save(first)
  e.handle(quick())
  await done()
  assert.equal(t.runs.at(-1)?.state, '失败')
  save('')
  const restored = new Engine(root)
  const task = restored.db.tasks.find((x) => x.id === t.id)!
  const project = restored.db.projects.find((p) => p.id === task.pid)!
  assert(!project.reviewFocus)
  const before = desktopSnapshot(restored.snapshot())
  const last = before.tasks.find((x) => x.id === task.id)!.runs.at(-1)!.dispatch!
  assert.equal(last.direct?.focusText, first)
  const retry = {
    action: 'retry',
    id: t.id,
    value: last.id,
    version: hash(restored.detail(task).context),
  }
  assert.throws(() => restored.handle(retry), /原材料/)
  assert.throws(
    () =>
      restored.handle({
        ...retry,
        reviewDecision: focusDecision(project, 'another', last.direct, 'retry', last.id),
      }),
    /已变化/,
  )
  restored.handle({
    ...retry,
    reviewDecision: focusDecision(project, t.id, last.direct, 'retry', last.id),
  })
  await until(() => !restored.stops.size, '补发未结束')
  assert.deepEqual(calls(), ['codex-0.txt', 'codex-1.txt'])
  assert.equal(stdin('codex-0'), stdin('codex-1'))
  const after = desktopSnapshot(restored.snapshot())
  assert(!JSON.stringify(after.tasks).includes(first))
  assert(task.runs.at(-1)?.context.includes(first))
  assert.equal(task.runs.at(-1)?.state, '已完成')
})

test('独立审查后引用、两家分别回答、沿回答追问和综合都不转发项目重点', async (ctx) => {
  const s = scenario(ctx, {
    codex: [
      { answer: '请核对升级包。' },
      { answer: '收到引用' },
      { answer: '甲方案' },
      { answer: '综合两个方案' },
      { answer: '第三种选择' },
    ],
    google: [{ answer: '乙方案' }, { answer: '第二种方案的补充' }],
    claude: [{ answer: '追问完成' }],
  })
  const { e, t, act, done, stdin, calls, send } = s
  const { save, quick } = controls(s)
  const id = t.id
  fs.writeFileSync(path.join(t.dir, '发版.md'), '说明')
  save(first)
  e.handle(quick())
  await done()
  assert(stdin('codex-0').includes(first))
  const review = t.runs.at(-1)!
  act('draft', '解释一下这个建议')
  e.handle({
    action: 'quote',
    id,
    step: review.id,
    version: reviewRevision(t, e.detail(t)),
    value: review.answer,
  })
  const quoted = e.snapshot()
  e.handle({
    action: 'send',
    id,
    value: t.draft,
    version: hash(quoted.detail!.context),
    directKey: quoted.quoteKey,
  })
  await done()
  assert(stdin('codex-1').includes('请核对升级包'))
  e.handle({ action: 'direct', id, value: 'compare', recipients: ['codex', 'google'] })
  send('讨论两种发布方案')
  await done()
  const result = e.detail(t)
  e.handle({
    action: 'direct',
    id,
    value: 'synthesis',
    recipients: ['codex'],
    version: result.comparison!.revision,
  })
  send(t.draft)
  await done()
  // Only the most recent comparison supports following one answer.
  e.handle({ action: 'direct', id, value: 'compare', recipients: ['codex', 'google'] })
  send('再分别说一下实施步骤')
  await done()
  const answer = e.detail(t).answers!.find((x) => x.provider === 'codex')!
  e.handle({ action: 'direct', id, value: 'follow', source: answer, recipients: ['claude'] })
  send('再解释一下')
  await done()
  assert.equal(calls().length, 8)
  for (const name of [
    'codex-1',
    'codex-2',
    'google-0',
    'codex-3',
    'codex-4',
    'google-1',
    'claude-0',
  ])
    assert.doesNotMatch(stdin(name), /FOCUS|项目审查重点/)
})

test('审查失败期间黑板有变化，不能把事后看到的文字当成原材料', async (ctx) => {
  const s = scenario(ctx, {
    codex: [{ answer: '', fail: true, gate: 'wait' }, { answer: '确认' }],
  })
  const { e, t, called, release, done, calls, stdin } = s
  const { quick, save, retry } = controls(s)
  save(first)
  const board = path.join(e.board(t), 'issue.md')
  const original = fs.readFileSync(board, 'utf8')
  e.handle(quick())
  await until(() => called('codex-0'), '未开始只读审查')
  fs.writeFileSync(board, original + '\n失败前新增的条件')
  release('wait')
  await done()
  assert.equal(t.runs.at(-1)?.state, '失败')
  assert.throws(() => e.handle(retry()), /上下文已变化|材料已变化/)
  assert.deepEqual(calls(), ['codex-0.txt'])
  fs.writeFileSync(board, original)
  e.handle(retry())
  await done()
  assert.equal(stdin('codex-1'), stdin('codex-0'))
  assert.doesNotMatch(stdin('codex-1'), /失败前新增/)
})

test('沿某条回答指定执行和复核，清空设置后须确认，采用新版仍只交给复核人', async (ctx) => {
  const s = scenario(ctx, {
    google: [{ answer: '更新清单' }],
    claude: [{ answer: '按版本归档' }, { answer: '核对完毕' }],
    codex: [file('清单.md', '1.0.1')],
  })
  const { e, t, act, send, done, calls, stdin } = s
  const actions = controls(s)
  const id = t.id
  actions.save(first)
  e.handle({ action: 'direct', id, value: 'compare', recipients: ['google', 'claude'] })
  send('如何整理版本？')
  await done()
  const source = e.detail(t).answers!.find((x) => x.provider === 'google')!
  e.handle({ action: 'direct', id, value: 'pair', source, recipients: ['codex', 'claude'] })
  assert.equal(t.direct?.focusId, actions.project().reviewFocus?.id)
  act('draft', '编写清单.md，按选中方案列出版本号')
  actions.save('')
  assert.throws(() => actions.send(), /审查重点已变化/)
  actions.save(third)
  actions.send(actions.decision('use'))
  await done()
  assert.deepEqual(calls(), ['claude-0.txt', 'claude-1.txt', 'codex-0.txt', 'google-0.txt'])
  assert.doesNotMatch(stdin('codex-0'), /FOCUS/)
  assert.match(stdin('claude-1'), /FOCUS-C/)
  assert.doesNotMatch(stdin('claude-1'), /FOCUS-A/)
  assert.match(stdin('claude-1'), /更新清单/)
})
