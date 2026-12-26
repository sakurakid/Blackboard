import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import type { Run } from '../src/shared'
import { replyPreview, usedTool } from '../src/main/reply-preview'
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
