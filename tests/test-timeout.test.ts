import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { TestReport } from '../src/main/test-evidence'
import { watchTests } from '../src/main/test-timeout'

const minute = 60_000
function watch(ctx: TestContext) {
  ctx.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 })
  const tick = (duration: number) => ctx.mock.timers.tick(duration)
  function run(node = true, now = Date.now) {
    const reasons: string[] = []
    const clock = watchTests((message) => reasons.push(message), node, now)
    ctx.after(clock.close)
    const report = new TestReport(undefined, clock.line)
    return { reasons, report, close: clock.close }
  }
  return { tick, run }
}

test('只有完整的 Node 用例进展才能跨过五分钟，不能替代测试报告', (ctx) => {
  const { tick, run } = watch(ctx)
  const spec = run(),
    tap = run(),
    failed = run(),
    foreign = run(false),
    quiet = run()
  tick(4 * minute)
  const specLine = '  \x1b[32m✔ 支付 (11.22ms)\x1b[0m\r\n'
  const tapCase = '  # Subtest: 支付\n  ok 1 - 支付\n    ---\n    duration_ms: 11.22\n    ...\n'
  for (const char of specLine) spec.report.append(char)
  for (const char of tapCase) tap.report.append(char)
  failed.report.append('✖ 未通过 (0.5ms)\n')
  foreign.report.append(specLine + tapCase)
  tick(minute)
  for (const current of [spec, tap, failed]) assert.deepEqual(current.reasons, [])
  assert.match(quiet.reasons[0], /5 分钟/)
  assert.match(foreign.reasons[0], /5 分钟/)
  tick(4 * minute - 1)
  assert.deepEqual(spec.reasons, [])
  tick(1)
  for (const current of [spec, tap, failed]) assert.match(current.reasons[0], /5 分钟/)
  assert.equal(spec.report.finish().state, 'unknown')
  assert.equal(tap.report.finish().state, 'unknown')
})

test('跳过、待办、无关刷屏、缺损 TAP、独立汇总和截断行都不续时', (ctx) => {
  const { tick, run } = watch(ctx)
  const idle = run()
  tick(4 * minute)
  for (const line of [
    '✔ missing time',
    'ordinary (1ms)',
    '...',
    '✖ failing tests:',
    '﹣ 离线 (1ms) # SKIP',
    '✔ 稍后 (0.1ms) # TODO',
    '✔ no (15ms) extra',
    'ℹ tests 1\nℹ suites 0\nℹ pass 1\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0',
    '# Subtest: a\nok 1 - b\n  ---\n  duration_ms: 10',
    '# Subtest: a\nok 1 - a # SKIP\n  ---\n  duration_ms: 10',
    '# Subtest: b\nok 1 - b # TODO\n  ---\n  duration_ms: 10',
    'ok 1 - a\n  ---\n  duration_ms: 10',
    '# Subtest: a\nok 1 - a\n  duration_ms: 10',
    '# Subtest: a\nok 1 - a\n  ---\n  duration_ms: no',
    'x'.repeat(9000) + '✔ payment (10ms)',
  ])
    idle.report.append(line + '\r\n')
  tick(minute)
  assert.match(idle.reasons[0], /5 分钟/)
})

test('重复报告同一项不续时，持续完成用例也有十分钟总上限，提前关闭不再回调', (ctx) => {
  const { tick, run } = watch(ctx)
  const active = run(),
    duplicate = run(),
    closed = run()
  tick(3 * minute)
  const proof = '✔ done (2ms)\n'
  for (const current of [active, duplicate, closed]) current.report.append(proof)
  closed.close()
  tick(3 * minute)
  duplicate.report.append('again\n✔ done (3ms)\n')
  active.report.append('# Subtest: error\nnot ok 2 - error\n  ---\n  duration_ms: 2\n')
  tick(2 * minute)
  assert.match(duplicate.reasons[0], /5 分钟/)
  tick(2 * minute - 1)
  assert.deepEqual(active.reasons, [])
  tick(1)
  assert.match(active.reasons[0], /10 分钟上限/)
  tick(12 * minute)
  assert.equal(active.reasons.length, 1)
  assert.equal(duplicate.reasons.length, 1)
  assert.deepEqual(closed.reasons, [])
})

test('事件循环积压时，迟到的一行不能救活已超时的命令', (ctx) => {
  const { run } = watch(ctx)
  let time = 0
  const late = run(true, () => time)
  time = 5 * minute
  late.report.append('✔ late (1ms)\n✔ later (1ms)\n')
  assert.equal(late.reasons.length, 1)
  assert.match(late.reasons[0], /5 分钟/)
})
