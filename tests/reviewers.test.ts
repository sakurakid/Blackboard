import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { directKey, reviewRevision } from '../src/direct'
import { providers, type Provider, type Run } from '../src/shared'
import { reviewRequests } from '../src/main/thread'
import { Engine } from '../src/main/engine'
import { reviewOptions, preserveWriters } from '../src/reviewers'
import { git, hash } from '../src/main/workspace'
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

test('复核只带相关需求和实际改动，不采信前一位的自评，手工精简过的记录不回捞', async (ctx) => {
  const claim = '作者自评已全部通过-DO-NOT-PASS'
  const { t, e, act, send, done, calls, stdin, disk } = scenario(ctx, {
    codex: [
      { answer: '无关聊天历史' },
      { ...file('说明.md', '导出前直接覆盖原文件。'), answer: claim },
    ],
    google: [{ answer: '指出同名冲突处理与原需求不符' }],
  })
  act('single', 'yes')
  send('只读，讨论一次无关的采购方案')
  await done()
  const request = '编写说明.md，同名文件必须先询问，禁止直接覆盖。'
  send(request)
  await done()
  assert.equal(t.runs[1].state, '已完成')
  assert.deepEqual(t.runs[1].files, ['说明.md'])
  act('single', 'no')
  const before = e.detail(t)
  assert(before.context.includes(claim))
  const choose = () =>
    e.handle({
      action: 'direct',
      id: t.id,
      value: 'review',
      recipients: ['google'],
      version: reviewRevision(t, e.detail(t)),
    })
  choose()
  const preview = e.detail(t).context
  assert(preview.includes(request))
  assert(preview.includes('导出前直接覆盖原文件'))
  assert(!preview.includes(claim))
  assert.doesNotMatch(preview, /无关聊天|采购方案|thread-log\.md/)
  assert.match(preview, /未验证/)
  const log = path.join(e.board(t), 'thread-log.md')
  const stored = fs.readFileSync(log, 'utf8')
  fs.writeFileSync(log, '手工精简后的记录')
  const manual = e.detail(t)
  assert(!manual.context.includes(request))
  assert(!manual.context.includes(claim))
  assert(!manual.context.includes('手工精简后的记录'))
  assert.match(manual.context, /手动编辑/)
  assert.throws(
    () =>
      e.handle({
        action: 'send',
        id: t.id,
        directKey: directKey(t.direct),
        version: hash(preview),
      }),
    /上下文已变化/,
  )
  assert.deepEqual(calls(), ['codex-0.txt', 'codex-1.txt'])
  fs.writeFileSync(log, stored)
  act('direct')
  assert.equal(e.detail(t).context, before.context)
  choose()
  send('检查同名文件的处理方式')
  await done()
  const sent = stdin('google-0')
  assert(sent.includes(preview))
  assert(sent.includes('检查同名文件的处理方式'))
  assert(!sent.includes(claim))
  assert(!sent.includes('采购方案'))
  const args = disk('google-0').args
  assert(!args.includes('accept-edits'))
  const rules = JSON.parse(args[args.indexOf('--settings') + 1]).permissions.deny
  assert(rules.includes('command(*)') && rules.includes('write_file(*)'))
  assert.equal(t.runs.at(-1)?.mode, '审阅')
  assert.equal(t.runs.at(-1)?.answer, '指出同名冲突处理与原需求不符')
  assert.equal(calls().length, 3)
  assert.equal(fs.readFileSync(path.join(t.dir, '说明.md'), 'utf8'), '导出前直接覆盖原文件。')
})

test('审阅绑定写入请求与真实测试记录，重试不带回拆分指令、作者回答或另一个草稿', async (ctx) => {
  const { t, e, act, send, done, stdin, calls } = scenario(ctx, {
    codex: [
      plan({ ...step('write', 'claude'), instruction: '内部指令不要复制' }),
      { answer: '不应有新调用' },
    ],
    claude: [{ ...file('rotation.ts', 'export default 4'), answer: '我验过了XX88' }],
    google: [{ answer: '', fail: true }, { answer: '需要核对步骤' }],
  })
  const prompt = '实现轮转逻辑，按上面的方案处理'
  send(prompt)
  await done()
  assert.deepEqual(t.runs[0].files, ['rotation.ts'])
  const choose = () =>
    e.handle({
      action: 'direct',
      id: t.id,
      value: 'review',
      recipients: ['google'],
      version: reviewRevision(t, e.detail(t)),
    })
  choose()
  const version = e.detail(t).context
  assert.match(version, /轮转逻辑/)
  assert.doesNotMatch(version, /内部指令|我验过/)
  assert.match(version, /未附|未包含/)
  send('只验证原始要求')
  await done()
  const last = t.runs.at(-1)!
  assert.equal(last.state, '失败')
  act('direct')
  act('draft', '留给下次的草稿')
  act('retry', last.dispatch!.id, hash(e.detail(t).context))
  await done()
  assert.equal(t.draft, '留给下次的草稿')
  for (const file of ['google-0', 'google-1']) {
    const sent = stdin(file)
    assert(sent.includes(version))
    assert.equal(sent.split(prompt).length, 2)
    assert.doesNotMatch(sent, /内部指令|我验过|下次的草稿/)
  }
  assert.equal(calls().length, 4)
})

test('失败测试和只附路径不会包装成通过，测试输出仅按用户选择进入审阅', async (ctx) => {
  const { e, t, act, send, done, stdin } = scenario(ctx, {
    codex: [
      {
        ...file(
          'amount.test.mjs',
          "import test from 'node:test';test('amount',()=>{throw Error('真实失败-amount')})",
        ),
        answer: '已通过全部测试 SELF_OK',
      },
    ],
    claude: [{ answer: '本次测试未通过' }],
  })
  act('single', 'yes')
  send('编写一个金额的测试文件')
  await done()
  assert.equal(t.test?.state, '失败')
  act('single', 'no')
  act('includeDiff', 'no')
  e.handle({
    action: 'direct',
    id: t.id,
    value: 'review',
    recipients: ['claude'],
    version: reviewRevision(t, e.detail(t)),
  })
  const snapshot = e.detail(t).context
  assert.match(snapshot, /项目测试[^\n]*失败/)
  assert(!snapshot.includes('SELF_OK'))
  assert(!snapshot.includes('真实失败-amount'))
  act('includeOutput', 'yes')
  assert(e.detail(t).context.includes('真实失败-amount'))
  send('核对运行结果')
  await done()
  assert.match(stdin('claude-0'), /真实失败-amount/)
  assert(!stdin('claude-0').includes('SELF_OK'))
})

test('同一轮只取一次要求，保留最早和最新的原话，按字符边界标明缺漏', () => {
  const record = (id: string, message: string, paths = ['UPPER/文件.MD']) =>
    ({
      id,
      files: paths,
      dispatch: { id, message },
      prompt: '不应出现的内部指令',
      answer: '不应附带的答案',
    }) as Run
  const first = '开头' + '👍🏾'.repeat(5200) + '保留首轮末句'
  const recent = '最后一条' + '👩‍💻'.repeat(4700) + '保留最新末句'
  const files = new Set(['upper/文件.md', '未记录.md'])
  const runs = [
    record('0', first),
    record('0', first),
    record('1', '中间一轮'),
    record('2', '无关原话', ['独立.md']),
    { ...record('3', '尚未收入'), isolated: true },
    record('4', recent),
  ]
  const basis = reviewRequests({ runs }, files, false)
  assert.equal(basis.count, 2)
  assert(basis.partial && basis.clipped)
  assert.match(basis.text, /部分文件没有/)
  assert.match(basis.text, /有省略/)
  assert.doesNotMatch(basis.text, /不应|中间一轮|无关|尚未收入/)
  const body = basis.text.slice(basis.text.indexOf('开头'))
  assert(body.length <= 16000)
  assert.match(
    body,
    /^开头(?:👍🏾)+\n…（中间内容已省略）…\n(?:👍🏾)+保留首轮末句\n\n最后一条(?:👩‍💻)+\n…（中间内容已省略）…\n(?:👩‍💻)+保留最新末句$/u,
  )
  const same = reviewRequests(
    { runs: [record('0', '原始要求'), record('0', '原始要求')] },
    new Set(['upper/文件.md']),
    false,
  )
  assert.equal(same.count, 1)
  assert.equal(same.text.split('原始要求').length, 2)
  assert(!same.clipped && !same.partial)
})

test('原来通过的提交后又有新改动，复核不得沿用旧测试输出', async (ctx) => {
  const { t, e, act, send, done } = scenario(ctx, {
    codex: [
      file(
        'invoice.test.mjs',
        "import test from 'node:test';test('output-invoice-7',()=>{})\n",
      ),
    ],
  })
  git(t.dir, 'config', 'user.name', 'Blackboard')
  git(t.dir, 'config', 'user.email', 'example@localhost')
  act('single', 'yes')
  send('新增账单测试')
  await done()
  assert.equal(t.test?.state, '通过')
  act('single', 'no')
  act('includeOutput', 'yes')
  const choose = () =>
    e.handle({
      action: 'direct',
      id: t.id,
      value: 'review',
      recipients: ['claude'],
      version: reviewRevision(t, e.detail(t)),
    })
  const before = e.detail(t)
  act('deliver', '', before.version)
  assert(t.commit)
  choose()
  const first = e.detail(t)
  assert.equal(first.reviewBasis?.test, '通过')
  assert.match(first.context, /项目测试 [^\n]*通过/)
  assert.match(first.context, /测试输出/)
  fs.writeFileSync(path.join(t.dir, 'rotation.ts'), 'export default 7\n')
  const changed = e.detail(t)
  assert.equal(changed.warning, '')
  assert.equal(changed.reviewBasis?.test, '已过期')
  assert.match(changed.context, /项目测试 [^\n]*已过期/)
  assert.match(changed.context, /未验证/)
  assert.doesNotMatch(changed.context, /测试输出|output-invoice-7/)
  assert.equal(t.test?.state, '通过')
  assert.throws(() => send('请逐项复核'), /已变化/)
})
