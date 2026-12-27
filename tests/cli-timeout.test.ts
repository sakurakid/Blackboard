import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import type { Provider } from '../src/shared'
import { watchCli } from '../src/main/cli-timeout'

const second = 1000
const minute = 60 * second
const text = { type: 'response.output_text.delta', delta: '继续核对' }
const begin = (id: string) => ({
  type: 'item.started',
  item: { id, type: 'command_execution' },
})
const end = (id: string, code = 0) => ({
  type: 'item.completed',
  item: { id, type: 'command_execution', exit_code: code },
})

function clock(ctx: TestContext) {
  const timers = ctx.mock.timers
  timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 })
  return {
    tick: (ms: number) => timers.tick(ms),
    run(provider: Provider = 'codex', writing = false) {
      const reasons: string[] = []
      const watch = watchCli(provider, writing, (reason) => reasons.push(reason), Date.now)
      ctx.after(watch.close)
      return { ...watch, reasons }
    },
  }
}

test('真实正文跨过旧限制，心跳、空白、其他协议、未知记录均不续期', (ctx) => {
  const { tick, run } = clock(ctx)
  const idle = run(),
    active = run(),
    google = run('google'),
    claude = run('claude')
  tick(4 * minute)
  for (const event of [
    null,
    {},
    { type: 'ping' },
    { ...text, delta: '  ' },
    { type: 'item.started' },
    { type: 'item.completed', item: { type: 'unknown', text: '继续' } },
    { event: 'step_update', step_update: { text_delta: '其他协议' } },
  ])
    idle.event(event)
  active.event(text)
  claude.event({
    type: 'stream_event',
    event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '已分析' } },
  })
  tick(minute)
  assert.match(idle.reasons[0], /5 分钟/)
  tick(3 * minute)
  assert.match(google.reasons[0], /8 分钟/)
  assert.deepEqual(active.reasons, [])
  assert.deepEqual(claude.reasons, [])
  tick(minute)
  assert.match(active.reasons[0], /5 分钟/)
  assert.match(claude.reasons[0], /5 分钟/)
  idle.event(text)
  tick(40 * minute)
  assert.equal(idle.reasons.length, 1)
})

test('思考可跨静默窗，未产出不能一直延长，持久输出也受分步硬上限约束', (ctx) => {
  const { tick, run } = clock(ctx)
  const thinking = run('claude'),
    read = run(),
    write = run('codex', true)
  for (let i = 1; i <= 30; i++) {
    tick(minute)
    thinking.event({
      type: 'stream_event',
      event: {
        type: 'content_block_delta',
        delta: { type: 'thinking_delta', thinking: '思考信号' },
      },
    })
    read.event(text)
    write.event(text)
    assert.equal(thinking.reasons.length, i >= 12 ? 1 : 0)
    assert.equal(read.reasons.length, i >= 15 ? 1 : 0)
    assert.equal(write.reasons.length, i >= 30 ? 1 : 0)
  }
  assert.match(thinking.reasons[0], /12 分钟/)
  assert.match(read.reasons[0], /15 分钟上限/)
  assert.match(write.reasons[0], /30 分钟上限/)
})

test('同批长短工具共用首个等待窗口，最后一项成功后再计静默', (ctx) => {
  const { tick, run } = clock(ctx)
  const actual = run('codex', true),
    stuck = run('codex', true)
  tick(4 * minute)
  for (const w of [actual, stuck]) {
    w.event(begin('slow'))
    w.event(begin('fast'))
    w.event(end('fast'))
  }
  tick(8 * minute)
  stuck.event(begin('slow'))
  stuck.event(begin('later'))
  tick(minute)
  assert.deepEqual(actual.reasons, [])
  assert.deepEqual(stuck.reasons, [])
  actual.event(end('slow'))
  tick(minute)
  assert.match(stuck.reasons[0], /工具.*10 分钟/)
  tick(4 * minute)
  assert.match(actual.reasons[0], /5 分钟/)
})

test('失败、重复结束和未知工具不能伪造完成，合法在途工具不被思考上限截断', (ctx) => {
  const { tick, run } = clock(ctx)
  const failed = run(),
    tool = run('codex', true)
  tick(4 * minute)
  failed.event(begin('f'))
  failed.event(end('f', 1))
  failed.event(end('f'))
  failed.event(end('unknown'))
  tool.event(begin('long'))
  tick(minute)
  assert.match(failed.reasons[0], /5 分钟/)
  tick(8 * minute)
  tool.event(end('long'))
  assert.deepEqual(tool.reasons, [])
  tick(5 * minute)
  assert.match(tool.reasons[0], /5 分钟/)
})

test('反重力结构化事件和已核对会话的 ACP 进展分别续期，重复 ACTIVE 不延寿', (ctx) => {
  const { tick, run } = clock(ctx)
  const print = run('google', true),
    image = run('google', true),
    stuck = run('google', true)
  const step = {
    event: 'step_update',
    step_update: { step_index: 0, state: 'ACTIVE', tool_info: { name: 'read_file' } },
  }
  stuck.event(step)
  tick(7 * minute)
  print.event({
    event: 'step_update',
    step_update: { state: 'ACTIVE', text_delta: '新的段落' },
  })
  image.vision({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: '分析图表' },
  })
  stuck.event(step)
  tick(3 * minute)
  assert.match(stuck.reasons[0], /工具.*10 分钟/)
  print.event(step)
  image.vision({ sessionUpdate: 'tool_call', toolCallId: 'v' })
  tick(9 * minute)
  print.event({ ...step, step_update: { ...step.step_update, state: 'DONE' } })
  image.vision({ sessionUpdate: 'tool_call_update', toolCallId: 'v', status: 'completed' })
  assert.deepEqual(print.reasons, [])
  assert.deepEqual(image.reasons, [])
  tick(8 * minute)
  for (const w of [print, image]) assert.match(w.reasons[0], /8 分钟/)
})

test('终态只留一次退出时间，迟到的事件和清理后的定时器不能改变结果', (ctx) => {
  const { tick, run } = clock(ctx)
  const hung = run(),
    closed = run()
  tick(5 * minute - second)
  hung.terminal()
  closed.terminal()
  closed.close()
  tick(19 * second)
  assert.deepEqual(hung.reasons, [])
  hung.terminal()
  hung.event(text)
  tick(second)
  assert.match(hung.reasons[0], /20 秒.*未退出/)
  tick(30 * minute)
  assert.equal(hung.reasons.length, 1)
  assert.deepEqual(closed.reasons, [])
})

test('Claude 工具结果只认当前调用，Google 非零命令退出不为下一次请求续期', (ctx) => {
  const { run, tick } = clock(ctx)
  const claude = run('claude', true),
    google = run('google', true)
  const start = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'A' }] } }
  const reply = (id: string) => ({
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: id }] },
  })
  const command = (state: string) => ({
    event: 'step_update',
    step_update: {
      state,
      step_index: 0,
      tool_info: { name: 'run_command', output: 'Command exited with code 1.' },
    },
  })
  tick(4 * minute)
  claude.event(start)
  google.event(command('ACTIVE'))
  tick(3 * minute)
  claude.event(reply('B'))
  google.event(command('DONE'))
  tick(minute)
  assert.match(google.reasons[0], /8 分钟/)
  assert.deepEqual(claude.reasons, [])
  claude.event(reply('A'))
  tick(4 * minute)
  claude.event(reply('A'))
  tick(minute)
  assert.match(claude.reasons[0], /5 分钟/)
})

test('事件循环延迟时，迟到的正文、工具或结束事件不能抢在定时器前复活超时步骤', (ctx) => {
  const { run } = clock(ctx)
  const writer = run(),
    tool = run(),
    done = run()
  ctx.mock.timers.setTime(Date.now() + 6 * minute)
  writer.event(text)
  tool.event(begin('a'))
  done.terminal()
  for (const w of [writer, tool, done]) assert.match(w.reasons[0], /5 分钟/)
})
