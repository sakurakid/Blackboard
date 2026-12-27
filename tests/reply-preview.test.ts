import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import type { Run } from '../src/shared'
import { InterruptedReplies, replyPreview, usedTool } from '../src/main/reply-preview'
import { step, plan, scenario, until } from './team-fixture'

function sample(overrides: Partial<Run> = {}) {
  const run: Run = {
    provider: 'codex',
    model: '默认',
    id: 'one',
    mode: '讨论',
    account: '本机',
    state: '执行中',
    prompt: '',
    context: '',
    answer: '先核对范围，再选择方案。',
    time: '',
    ...overrides,
  }
  const frames: string[] = []
  const live = replyPreview(run, (text) => frames.push(text))
  return { run, frames, ...live }
}

const clock = (ctx: TestContext) => {
  ctx.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  return ctx.mock.timers
}

test('只读回答在慢退出期间只预览一次，179 毫秒内退出或停止不闪现', (ctx) => {
  const time = clock(ctx)
  const fast = sample()
  const stop = sample()
  const late = sample({ mode: '审阅' })
  for (const step of [fast, stop, late]) step.completed()
  time.tick(179)
  assert.deepEqual(late.frames, [])
  fast.close()
  stop.withdraw()
  time.tick(1)
  assert.deepEqual(late.frames, [late.run.answer])
  assert.equal(late.run.state, '执行中')
  late.completed()
  time.tick(5000)
  assert.deepEqual(fast.frames, [])
  assert.deepEqual(stop.frames, [])
  assert.deepEqual(late.frames, [late.run.answer])
  late.withdraw()
  late.completed()
  time.tick(5000)
  assert.deepEqual(late.frames, [late.run.answer, ''])
})

test('预览仅补足相符的部分文本，矛盾时撤下，完整增量不重复发送', (ctx) => {
  const time = clock(ctx)
  const complete = sample()
  complete.delta(complete.run.answer)
  const partial = sample()
  partial.delta('先核对')
  const changed = sample()
  changed.delta('完全不同')
  const secret = sample({ answer: '凭证 token=[已隐藏]' })
  secret.delta('凭证 token=DO_NOT_SEND')
  for (const step of [partial, changed, complete, secret]) step.completed()
  time.tick(300)
  assert.deepEqual(partial.frames, ['先核对', partial.run.answer])
  assert.deepEqual(changed.frames, ['完全不同', ''])
  assert.deepEqual(complete.frames, [complete.run.answer])
  assert.deepEqual(secret.frames, ['凭证 token=[已隐藏]'])
})

test('修改轮、图片、超长回答、补丁、调度及工具事件不产生收尾预览', (ctx) => {
  const time = clock(ctx)
  for (const step of [
    sample({ mode: '修改' }),
    sample({ native: true, mode: '审阅' }),
    sample({ images: [{ name: '图', src: '1.png' }] }),
    ...[
      '   ',
      '  {"dispatch":[]}',
      '\n```json\n{}',
      ' ![图](data:image/png,test)',
      '*** Begin Patch',
      'diff --git a/f b/f',
      '--- a/entry',
      '长'.repeat(48001),
    ].map((answer) => sample({ answer })),
  ]) {
    step.completed()
    time.tick(500)
    assert.deepEqual(step.frames, [])
  }
  const events = [
    { type: 'item.started', item: { type: 'mcp_tool_call' } },
    { type: 'stream_event', event: { content_block: { type: 'tool_use' } } },
    { type: 'assistant', message: { content: [{ type: 'tool_use' }] } },
    { step_update: { tool_info: { name: 'read_file' } } },
  ]
  assert(events.every(usedTool))
  assert(!usedTool({ type: 'item.completed', item: { type: 'agent_message' } }))
  const boundary = sample({ answer: '字'.repeat(48000) })
  boundary.completed()
  time.tick(200)
  assert.equal(boundary.frames[0].length, 48000)
})

test('各家只读收尾预览不提前触发下游，非零退出丢弃回答和后继', async (ctx) => {
  for (const [author, check, fail] of [
    ['claude', 'google', false],
    ['google', 'claude', true],
  ] as const) {
    const text = '先确认升级不会覆盖用户配置'
    const { t, e, act, send, done, release, called, stdin } = scenario(ctx, {
      codex: [plan(step('write', author), step('verify', check, 'write'))],
      [author]: [{ answer: text, exitGate: 'release-author', exitCode: fail ? 2 : 0 }],
      [check]: [{ answer: '复查完成' }],
    })
    send('只读，先拟一段升级说明，然后由另一位查看是否有遗漏。')
    await until(() => t.runs.some((r) => r.preview === text), '没有收到收尾预览')
    const pending = t.runs.find((r) => r.preview === text)!
    assert.equal(pending.state, '执行中')
    assert.equal(pending.answer, '')
    assert(!e.detail(t).context.includes(text))
    assert(!called(check + '-0'))
    act('draft', '下一轮独立草稿')
    release('release-author')
    await done()
    assert.equal(pending.state, fail ? '失败' : '已完成')
    assert.equal(pending.answer, fail ? '' : text)
    assert.equal(pending.preview, undefined)
    assert.equal(called(check + '-0'), !fail)
    if (!fail) assert(stdin(check + '-0').includes(text))
    assert.equal(t.draft, '下一轮独立草稿')
  }
})

test('临时片段与步骤绑定，按任务淘汰，拒绝未授权的内容并按字节保留开头', () => {
  const notes = new InterruptedReplies()
  const { run } = sample({ state: '已中断' })
  const key = 'active'
  for (const override of [
    { state: '执行中' },
    { state: '失败' },
    { state: '已完成' },
    { mode: '修改' },
    { native: true },
    { actions: ['read_file'] },
    { images: [{ src: 'x', name: '图' }] },
    { attachments: [{ src: 'x', name: '图' }] },
    { dispatch: { id: 'pair' } },
  ] as Partial<Run>[]) {
    notes.keep(key, { ...run, ...override }, '不应可见')
    assert.equal(notes.get(key, run), undefined)
  }
  for (const text of [
    '',
    '\n',
    '正文\ndiff --git a/a b/a',
    '{"dispatch":[]}',
    '先看 "dispatch": [',
    '图 data:image/png;base64,AA',
  ]) {
    notes.keep(key, run, text)
    assert.equal(notes.get(key, run), undefined)
  }
  const sensitive = [
    'token="MISSING_QUOTE',
    "api-key='MISSING_QUOTE\\",
    'ghp_abc',
    'password="BEFORE\nAFTER',
    'sk-abc',
    'aB1cD2eF3gH4iJ5kL6mN7oP8qR9sT0',
  ]
  for (const secret of sensitive) {
    notes.keep(key, run, '前提。 ' + secret)
    const saved = notes.get(key, run)!
    assert.match(saved, /前提。 .*\[已隐藏\]/)
    assert.doesNotMatch(saved, /MISSING|BEFORE|AFTER|ghp_|sk-|aB1c/)
  }
  const long = '适用前提：仅限本机。' + '查🐈'.repeat(4000) + '结尾'
  notes.keep(key, run, long)
  const text = notes.get(key, run)!
  assert(text.startsWith('适用前提：仅限本机。'))
  assert(text.endsWith('（仅保留开头）'))
  assert(!text.includes('�') && !text.includes('结尾'))
  assert(Buffer.byteLength(text) <= 16384)
  assert.equal(notes.get(key, { ...run, id: 'another' }), undefined)
  assert.equal(notes.get('other', run), undefined)
  for (let i = 0; i < 23; i++) notes.keep(String(i), run, String(i))
  assert.equal(notes.get(key, run), text)
  notes.keep('next', run, '新任务')
  assert.equal(notes.get(key, run), undefined)
  assert.equal(notes.get('next', run), '新任务')
  notes.clear('next')
  assert.equal(notes.get('next', run), undefined)
})

test('撤下的片段、未展示的尾帧、半截凭据不能被停止操作取回', (ctx) => {
  const time = clock(ctx)
  for (const kind of ['工具', '图片', '过长', '未发布', '手动']) {
    let shown = ''
    let kept = ''
    const { run } = sample()
    const live = replyPreview(run, (frame, interrupted) => {
      if (interrupted) kept = shown
      shown = frame
    })
    live.delta('已显示 token="SENSITIVE')
    assert.equal(shown, '已显示 token="[已隐藏]"')
    if (kind === '工具') live.withdraw()
    if (kind === '图片') live.delta(' data:image/png;base64,XXX')
    if (kind === '过长') live.delta('x'.repeat(48000))
    if (kind === '未发布') live.delta('LATER')
    live.withdraw(true)
    live.delta('不再接收')
    time.tick(500)
    assert.equal(shown, '')
    assert.equal(kept, ['未发布', '手动'].includes(kind) ? '已显示 token="[已隐藏]"' : '')
  }
})

for (const timed of [false, true]) {
  test(
    (timed ? '超时' : '手动停止') + '后只在原步骤展示，切换任务可找回，重发不带片段',
    async (ctx) => {
      const fragment = '这句只为中断检查'
      const marked = fragment + ' token=LOCAL_ABCD'
      const message = '只读，帮我查看计划。'
      const { e, t, act, calls, send, release, stdin, done } = scenario(ctx, {
        codex: [
          { answer: '不应采纳', partial: marked, gate: 'end' },
          { answer: '重新检查完成', gate: 'retry' },
        ],
      })
      let offset = 0
      const now = performance.now.bind(performance)
      if (timed) ctx.mock.method(performance, 'now', () => now() + offset)
      send(message)
      await until(() => !!t.runs[0]?.preview, '没有读到首帧')
      const step = t.runs[0].id
      assert.equal(e.inspect(step).interrupted, undefined)
      if (timed) {
        offset = 301000
        release('end')
      } else act('stop')
      await done()
      assert.deepEqual(calls(), ['codex-0.txt'])
      const r = t.runs[0]
      assert.equal(r.state, '已中断')
      if (timed) assert.match(r.error!, /5 分钟/)
      assert.equal(r.answer, '')
      assert.equal(r.preview, undefined)
      assert.equal(t.draft, message)
      assert.equal(e.inspect(step).interrupted, fragment + ' token=[已隐藏]')
      assert(!JSON.stringify(e.snapshot()).includes(fragment))
      assert(!e.detail(t).context.includes(fragment))
      e.handle({ action: 'talk' })
      assert.equal(e.inspect(step).interrupted, fragment + ' token=[已隐藏]')
      act('select')
      assert.equal(e.inspect(step).interrupted, fragment + ' token=[已隐藏]')
      if (timed) {
        act('archive', 'yes')
        act('archive', 'no')
        assert.equal(e.inspect(step).interrupted, undefined)
      }
      send(message)
      assert.equal(e.inspect(step).interrupted, undefined)
      release('retry')
      await done()
      assert(!stdin('codex-1').includes(fragment))
      assert.equal(t.runs.at(-1)?.answer, '重新检查完成')
      assert.deepEqual(calls(), ['codex-0.txt', 'codex-1.txt'])
    },
  )
}

test('普通失败和被停止的多人分工均不保留片段，后继不启动', async (ctx) => {
  const { e, t, act, calls, send, done } = scenario(ctx, {
    codex: [
      { answer: '', partial: '短暂预览', fail: true },
      plan(step('a', 'claude'), step('b', 'google', 'a')),
    ],
    claude: [{ answer: '终态', partial: '不完整的调查', gate: 'wait' }],
  })
  send('只读，先拟一个提纲')
  await done()
  assert.equal(t.runs[0].state, '失败')
  assert.equal(e.inspect(t.runs[0].id).interrupted, undefined)
  send('只读，先拟提纲，再复核')
  await until(() => t.runs.at(-1)?.preview === '不完整的调查', '未开始分工')
  act('stop')
  await done()
  assert.equal(e.inspect(t.runs.at(-1)!.id).interrupted, undefined)
  assert.deepEqual(calls(), ['claude-0.txt', 'codex-0.txt', 'codex-1.txt'])
})
