import assert from 'node:assert/strict'
import test from 'node:test'
import { reviewRevision } from '../src/direct'
import { providers, type Provider, type Run } from '../src/shared'
import { Engine } from '../src/main/engine'
import { reviewOptions, preserveWriters } from '../src/reviewers'
import { hash } from '../src/main/workspace'
import { file, plan, scenario, step } from './team-fixture'

test('两位模型先后写过同一份说明，换掉当前模型也不能让早期作者独立复核', async (ctx) => {
  const { t, e, act, send, done, calls } = scenario(ctx, {
    codex: [
      plan(step('draft', 'claude'), step('edit', 'google', 'draft')),
      { answer: '缺启动说明' },
    ],
    claude: [file('说明.md', '下载并解压。')],
    google: [file('说明.md', '下载并解压。保留数据目录。')],
  })
  send('实现版本说明，编写说明.md，再补上升级步骤。')
  await done()
  assert.deepEqual(
    t.runs.map((r) => [r.provider, r.state, r.files]),
    [
      ['claude', '已完成', ['说明.md']],
      ['google', '已完成', ['说明.md']],
    ],
  )
  act('draft', '确认安装步骤是否有遗漏')
  const choose = (provider: Provider) =>
    e.handle({
      action: 'direct',
      id: t.id,
      value: 'review',
      recipients: [provider],
      version: reviewRevision(t, e.detail(t)),
    })
  e.handle({
    action: 'model',
    id: t.id,
    provider: 'claude',
    model: e.catalog('claude')[0].label,
  })
  const initial = calls()
  assert.throws(() => choose('claude'), /写入|参与/)
  assert.throws(() => choose('google'), /写入|参与/)
  assert(!t.direct)
  assert.equal(t.draft, '确认安装步骤是否有遗漏')
  choose('codex')
  assert.deepEqual(calls(), initial)
  send(t.draft)
  await done()
  assert.deepEqual(calls(), ['claude-0.txt', 'codex-0.txt', 'codex-1.txt', 'google-0.txt'])
  assert.equal(t.runs.at(-1)?.answer, '缺启动说明')
  assert.equal(t.runs.at(-1)?.mode, '审阅')
  assert.equal(t.provider, 'claude')
})

test('写入后失败再改派，早期作者仍不能复核留下的内容，重启后保持一致', async (ctx) => {
  const { t, e, root, send, done, calls } = scenario(ctx, {
    codex: [plan(step('file', 'claude'), step('read', 'codex', 'file')), { answer: '完成' }],
    claude: [{ ...file('说明.md', '暂存内容'), fail: true }],
    google: [file('补充.md', '补充升级步骤')],
  })
  send('编写说明.md，然后整理发布内容')
  await done()
  const failed = t.runs[0]
  assert.equal(failed.state, '失败')
  assert.deepEqual(failed.files, ['说明.md'])
  assert(!failed.isolated)
  e.handle({
    action: 'retry',
    id: t.id,
    value: failed.dispatch!.id,
    step: failed.id,
    provider: 'google',
    version: hash(e.detail(t).context),
  })
  await done()
  assert(
    t.runs.every((r) => r.state === '已完成'),
    t.runs.map((r) => r.error || '').join(';'),
  )
  assert(!t.runs.includes(failed))
  assert.deepEqual(calls(), ['claude-0.txt', 'codex-0.txt', 'codex-1.txt', 'google-0.txt'])
  const check = (engine: Engine) => {
    const task = engine.db.tasks[0]
    const detail = engine.detail(task)
    assert(detail.changes.some((c) => c.path === '说明.md'))
    assert.deepEqual(reviewOptions(task, detail, providers, (p) => engine.catalog(p)).choices, [
      'codex',
    ])
    assert.throws(
      () =>
        engine.handle({
          action: 'direct',
          id: t.id,
          value: 'review',
          recipients: ['claude'],
          version: reviewRevision(task, detail),
        }),
      /参与/,
    )
  }
  check(e)
  check(new Engine(root))
})

test('审阅只看实际改动路径，包含大小写、已提交的删除与新增，不使用未汇入的写入记录', (ctx) => {
  const { t, e } = scenario(ctx, {})
  const changed = e.detail(t).changes[0]
  const detail = { changes: [changed] }
  const result = () => reviewOptions(t, detail, providers, (p) => e.catalog(p))
  assert(result().unknown)
  const run: Run = {
    id: 'writer',
    time: '',
    provider: 'google',
    modelId: 'gemini-test',
    model: 'fixture',
    account: 'local',
    state: '已中断',
    mode: '修改',
    prompt: '',
    context: '',
    answer: '',
    files: ['ROTATION.TS'],
  }
  t.runs = [
    run,
    { ...run, id: 'other', provider: 'codex', modelId: undefined, files: ['old.js'] },
    { ...run, id: 'isolated', provider: 'claude', modelId: 'claude-sonnet', isolated: true },
  ]
  assert.deepEqual(result(), {
    authors: ['google'],
    choices: ['codex', 'claude'],
    unknown: false,
  })
  t.runs[2].isolated = false
  assert.deepEqual(result().choices, ['codex'])
  assert.equal(
    reviewOptions(t, detail, ['google', 'claude'], (p) => e.catalog(p)).choices.length,
    0,
  )
  const commit = {
    changes: [],
    committed: [
      { ...changed, kind: 'D' as const, path: 'old.js' },
      { ...changed, kind: 'A' as const, path: 'rotation.ts' },
    ],
  }
  assert.deepEqual(reviewOptions(t, commit, providers, (p) => e.catalog(p)).choices, [])
  t.runs[0].files = []
  assert.deepEqual(result().choices, ['codex', 'google'])
  const other = {
    ...run,
    provider: 'codex' as const,
    modelId: 'gpt-test',
    files: ['rotation.ts'],
  }
  preserveWriters(t, [
    other,
    { ...other, modelId: 'gpt-next' },
    { ...other, isolated: true, files: ['ignore.js'] },
  ])
  assert.deepEqual(
    t.earlierWrites?.map((e) => e.files),
    [['rotation.ts']],
  )
  assert.deepEqual(result().choices, ['google'])
  assert.deepEqual(
    reviewOptions(t, { changes: [{ ...changed, path: 'fresh.js' }] }, providers, (p) =>
      e.catalog(p),
    ).choices,
    providers,
  )
})

test('同一明确型号经不同工具出现时不算独立，切换账号也不能让作者重新入选', (ctx) => {
  const { t, e } = scenario(ctx, {})
  const detail = e.detail(t)
  t.runs = [
    {
      id: 'other',
      state: '已完成',
      mode: '修改',
      prompt: '',
      context: '',
      time: '',
      model: 'fixture',
      account: 'local',
      provider: 'codex',
      modelId: 'claude-opus-5-high',
      answer: '',
      files: ['rotation.ts'],
    },
  ]
  assert.deepEqual(reviewOptions(t, detail, providers, (p) => e.catalog(p)).choices, ['google'])
  t.runs[0].modelId = 'gpt-test'
  t.runs[0].account = 'old'
  e.db.tools.claude.catalog = [{ id: 'gpt-test', label: 'relay' }]
  assert.deepEqual(reviewOptions(t, detail, providers, (p) => e.catalog(p)).choices, ['google'])
})

test('恢复旧版审阅选择、重试失败复核时仍核对参与者，不自动替换接收人或启动模型', async (ctx) => {
  const { t, e, act, calls, send, done } = scenario(ctx, {
    codex: [file('rotation.ts', 'export default 1')],
    claude: [{ answer: '', fail: true }],
  })
  act('single', 'yes')
  send('修改 rotation.ts 返回 1')
  await done()
  assert.deepEqual(t.runs[0].files, ['rotation.ts'])
  act('single', 'no')
  const version = reviewRevision(t, e.detail(t))!
  t.direct = { kind: 'review', providers: ['codex'], revision: version }
  assert.throws(() => send('请独立复核'), /参与/)
  assert.equal(t.draft, '请独立复核')
  assert.deepEqual(calls(), ['codex-0.txt'])
  e.handle({ action: 'direct', id: t.id, value: 'review', recipients: ['claude'], version })
  send(t.draft)
  await done()
  const last = t.runs.at(-1)!
  assert.equal(last.state, '失败')
  assert.equal(last.dispatch!.direct!.kind, 'review')
  // Simulate an old task recording that this failed reviewer also wrote the file.
  t.runs[0].provider = 'claude'
  e.sync(t)
  e.save()
  assert.throws(() => act('retry', last.dispatch!.id, hash(e.detail(t).context)), /参与/)
  assert.deepEqual(calls(), ['claude-0.txt', 'codex-0.txt'])
})
