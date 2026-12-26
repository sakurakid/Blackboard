import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { sameAnswer } from '../src/renderer/same-answer'
import { taskIndicator } from '../src/renderer/task-indicator'
import type { Run, Snapshot } from '../src/shared'
import { applyPreview, RefreshQueue } from '../src/renderer/refresh'
import { mayHaveMath, optionalModule } from '../src/renderer/formatting'

test('追加回复时，仅复用字段完全相同的已完成独立回答', () => {
  const reply = {
    id: 'stable',
    provider: 'codex',
    state: '已完成',
    time: '2026-01-01',
    mode: '讨论',
    answer: '甲的答复',
    prompt: '原问题',
    context: '',
    attachments: [],
    account: 'local',
    model: 'example',
  } satisfies Run
  const copy = structuredClone(reply)
  assert.notEqual(copy.attachments, reply.attachments)
  assert(sameAnswer(reply, copy))
  assert(sameAnswer(copy, reply))

  // Any field added to Run in the future also participates in the comparison.
  for (const key of Object.keys(reply)) {
    const altered = { ...copy, [key]: 'changed' }
    assert(!sameAnswer(reply, altered), key)
  }
  assert(!sameAnswer(reply, { ...copy, error: undefined }))
  assert(!sameAnswer({ ...reply, error: undefined }, { ...copy, effort: undefined }))
  const future = { ...reply, statusText: '未发送' }
  const changed = { ...future, statusText: '已重试' }
  assert(!sameAnswer(future, changed))
})

test('预览、附件和调度等复杂记录不递归比较，同引用的其他步骤仍可复用', () => {
  for (const data of [
    { state: '执行中' },
    { state: '失败' },
    { state: '已中断' },
    { preview: '流式内容' },
    { attachments: [{ src: 'image' }] },
    { dispatch: { id: 'group' } },
    { images: [{ src: 'image' }] },
    { files: ['src/a.ts'] },
    { actions: ['检查'] },
    { nextField: { value: true } },
  ]) {
    const record = { id: 'r', state: '已完成', ...data } as Run
    assert(sameAnswer(record, record))
    assert(!sameAnswer(record, structuredClone(record)))
  }
})

test('并发刷新合并为一次在途读取和一次尾刷新，用户操作结束后再读取', async () => {
  const calls: (() => void)[] = []
  const queue = new RefreshQueue(() => new Promise<void>((resolve) => calls.push(resolve)))
  for (let i = 0; i < 200; i++) queue.request()
  assert.equal(calls.length, 1)
  calls[0]()
  await setImmediate()
  assert.equal(calls.length, 2)
  queue.begin()
  for (let i = 0; i < 200; i++) queue.request()
  calls[1]()
  await setImmediate()
  assert.equal(calls.length, 2)
  queue.end()
  assert.equal(calls.length, 3)
  calls[2]()
  await setImmediate()
  assert.equal(calls.length, 3)
})

test('失效的后台读取不能替换切换后的对话，切回原任务也一样', () => {
  const queue = new RefreshQueue(async () => {})
  const old = queue.capture('A')
  queue.begin()
  const during = queue.capture('A')
  assert(!during('A'))
  queue.end()
  assert(!old('B'))
  assert(!old('A'))
  assert(!during('A'))
  const first = queue.capture('B'),
    second = queue.capture('B')
  assert(second('B'))
  assert(!first('B'))
  assert(!queue.capture('B')('A'))
})

test('流式回答只替换当前一步，保留其他模型、历史和未发草稿', () => {
  const step = {
    id: 'live',
    dispatch: { id: 'group', planner: { id: 'root' } },
    mode: '审阅',
    state: '执行中',
    preview: '先读',
    previewSequence: 2,
  } as Run
  const db = {
    current: 'A',
    tasks: [
      { id: 'B', runs: [] },
      { id: 'A', draft: '待发送', runs: [{ id: 'old' }, step, { id: 'peer' }] },
    ],
  } as Snapshot
  const frame = { task: 'A', root: 'root', run: 'live', sequence: 4, text: '先读完整，再检查' }
  const next = applyPreview(db, frame)!
  assert.equal(next.tasks[0], db.tasks[0])
  assert.equal(next.tasks[1].runs[0], db.tasks[1].runs[0])
  assert.equal(next.tasks[1].runs[2], db.tasks[1].runs[2])
  assert.equal(next.tasks[1].draft, '待发送')
  assert.equal(next.tasks[1].runs[1].preview, frame.text)
  assert.equal(step.preview, '先读')
  assert.equal(applyPreview(next, frame), next)
  assert.equal(applyPreview(next, { ...frame, sequence: 3, text: '迟到' }), next)
  for (const change of [{ task: 'B' }, { root: 'group' }, { run: 'retry' }]) {
    assert.equal(applyPreview(db, { ...frame, ...change }), db)
  }
  for (const change of [
    { state: '已完成' },
    { state: '已中断' },
    { state: '失败' },
    { mode: '修改' },
    { native: true },
    { actions: ['读取文件'] },
    { preview: undefined },
  ] as Partial<Run>[]) {
    db.tasks[1].runs[1] = { ...step, ...change }
    assert.equal(applyPreview(db, frame), db)
  }
})

test('切任务或刷新期间只取完整结果，较早的账号读取不能覆盖更新的文字', async () => {
  const queue = new RefreshQueue(async () => {})
  const read = queue.capture('A')
  assert(queue.acceptPreview())
  assert(!read('A'))
  queue.begin()
  assert(!queue.acceptPreview())
  queue.request()
  queue.end()
  assert(!queue.acceptPreview())
  await setImmediate()
  assert(queue.acceptPreview())
})

test('只在公式出现时载入数学模块，区分代码、金额和转义', () => {
  for (const text of [
    '普通消息',
    '价格 $10 或 $20',
    '税费 $1.99',
    '\\$x\\$',
    '`$x$`',
    '```ts\nconst a = "$a$"\n```',
    '~~~\n$$\n~~~',
  ])
    assert.equal(mayHaveMath(text), false, text)
  for (const text of [
    '求 $x^2 + y$ 的解',
    '$$\n\\frac{1}{2}\n$$',
    '```math\nx^2\n```',
    '示例 `$a$` 和 $b$',
  ])
    assert.equal(mayHaveMath(text), true, text)
})

test('并行回复共享一次可选模块加载，失败不会永久锁住重试', async () => {
  let attempts = 0
  const chunk = optionalModule(async () => {
    if (++attempts === 1) throw Error('failed')
    return 'ready'
  })
  const p = chunk.get()
  assert.equal(p, chunk.get())
  await assert.rejects(p, /failed/)
  assert.equal(chunk.current(), undefined)
  assert.equal(await chunk.get(), 'ready')
  assert.equal(chunk.current(), 'ready')
  assert.equal(await chunk.get(), 'ready')
  assert.equal(attempts, 2)
})

test('每个任务只显示一个优先状态，失败不会被未读或草稿遮住', () => {
  for (const state of ['失败', '测试失败', '待核对', '待写入', '已中断']) {
    const mark = taskIndicator(state, true, true)
    assert.equal(mark.text, state)
    assert(mark.blocked && !mark.running)
  }
  for (const state of ['执行中', '测试中']) {
    const mark = taskIndicator(state, true, true)
    assert.equal(mark.text, state)
    assert(mark.running && !mark.blocked)
  }
  assert.equal(taskIndicator('已回复', true, true).text, '已回复')
  assert.equal(taskIndicator('已回复', false, true).text, '草稿')
  assert.equal(taskIndicator('已回复', false, false).text, '')
})
