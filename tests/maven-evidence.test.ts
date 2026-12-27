import assert from 'node:assert/strict'
import test from 'node:test'
import { TestReport } from '../src/main/test-evidence'

const start = '[INFO] --- surefire:3.2.5:test (default-test) @ fixture ---'
const header = '[INFO] Results:'
const summary = '[WARNING] Tests run: 2, Failures: 0, Errors: 0, Skipped: 1'
const final = '[INFO] BUILD SUCCESS'
const passed = [start, summary + ', Time elapsed: 0.06 s -- in DeskTest', header, summary]
function parse(...lines: string[]) {
  const log = lines.join('\r\n')
  const report = new TestReport('maven')
  for (let i = 0; i < log.length; i += 17) report.append(log.slice(i, i + 17))
  return report.finish()
}

test('Maven 只按每批 Surefire 最后一次汇总计数，类级统计和测试自己打印的结果不重复计算', () => {
  assert.deepEqual(parse(...passed, final), { state: 'passed', counts: '1/2' })
  assert.deepEqual(
    parse(
      ...passed,
      '[INFO] --- maven-surefire-plugin:2.22.2:test (second) @ fixture ---',
      'OK (300 tests)',
      'Results :',
      'Tests run: 3, Failures: 0, Errors: 0, Skipped: 0',
      '\x1b[32m' + final + '\x1b[0m',
    ),
    { state: 'passed', counts: '4/5' },
  )
})

test('Maven 构建成功也不能掩盖失败、错误、整批跳过或空跑', () => {
  for (const field of ['Failures', 'Errors']) {
    const bad = summary.replace(field + ': 0', field + ': 1')
    assert.deepEqual(parse(start, header, bad, final), { state: 'failed', counts: '0/2' })
    assert.equal(
      parse(
        start,
        bad + ', Time elapsed: 0.03 s <<< FAILURE! -- in DeskTest',
        'x'.repeat(50000),
        header,
        summary,
        final,
      ).state,
      'failed',
    )
  }
  assert.equal(parse(...passed, '[INFO] BUILD FAILURE').state, 'failed')
  assert.equal(parse(...passed, '[ERROR] There are test failures.', final).state, 'failed')
  for (const lines of [
    ['[INFO] No tests to run.'],
    ['[INFO] Tests are skipped.'],
    [header, summary.replace('Skipped: 1', 'Skipped: 2')],
    [header, summary.replace('2,', '0,').replace('Skipped: 1', 'Skipped: 0')],
  ]) {
    assert.equal(parse(start, ...lines, final).empty, 'all')
    assert.equal(parse(...passed, start, ...lines, final).empty, 'partial')
  }
})

test('Maven 缺少构建结论、缺批、矛盾或乱序的汇总不能成为通过证据', () => {
  for (const lines of [
    [final],
    [start, final],
    [start, 'OK (2 tests)', final],
    [start, '# tests 1', '# pass 1', '# fail 0', final],
    [...passed],
    [summary, final],
    [header, summary, final],
    [start, summary, final],
    [start, ...passed, final],
    [...passed, start, final],
    [...passed, summary, final],
    [...passed, final, final],
    [...passed, summary + 'x'.repeat(4500), final],
    [start, header, summary.replace('Skipped: 1', 'Skipped: 3'), final],
    [start, header, summary.replace('2,', '9007199254740992,'), final],
    [start, header, summary + ', Time elapsed: 0.03 s -- in DeskTest', final],
    [start, header, summary + ', Flakes: 1', final],
  ]) {
    const result = parse(...lines)
    assert.equal(result.state, 'unknown', lines.join(' '))
    assert.equal(result.counts, undefined)
  }
})
