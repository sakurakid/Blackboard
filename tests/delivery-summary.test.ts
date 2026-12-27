import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Integration, Task, TestResult } from '../src/shared'
import { deliverySummary } from '../src/renderer/delivery-summary'

const commit = 'a'.repeat(40)
const base = {
  id: 'a',
  commit,
  branch: 'exclude/branch',
  board: 'exclude topic',
  title: 'exclude question',
  dir: 'C:/exclude',
  runs: [{ prompt: 'exclude user input' }],
} as Task
const verified: TestResult = {
  version: 'v1',
  state: '通过',
  exitCode: 0,
  evidence: { version: 1, counts: '4/6' },
  command: 'node --test',
  output: 'exclude · private test output',
}
const integration: Integration = {
  source: commit,
  state: '已合并',
  target: 'exclude branch',
  before: 'b'.repeat(40),
  commit: 'c'.repeat(40),
  message: 'exclude merge output',
  test: 'npm test · 通过 17/17',
}

function summary(test?: TestResult, job?: Integration) {
  const { text } = deliverySummary({ ...base, test, integration: job }, 3)!
  assert(!text.includes('exclude'))
  return text
}

test('交付摘要分清提交前的实测、本地合并验证和未测试，固定字段不回显原文', () => {
  assert.equal(summary(), '本地提交 aaaaaaaa · 3 个文件\n提交前 · 无项目测试记录')
  assert.equal(
    summary(verified, integration),
    '本地提交 aaaaaaaa · 3 个文件\n提交前 · node --test 通过 4/6\n本地合并 cccccccc · npm test 通过 17/17',
  )
  assert.match(
    summary(
      { ...verified, command: 'pnpm test' },
      { ...integration, test: 'pnpm test · 通过 1/1' },
    ),
    /pnpm test 通过 4\/6\n本地合并 cccccccc · pnpm test 通过 1\/1$/,
  )
  assert.match(
    summary(
      { ...verified, command: 'python -m pytest' },
      { ...integration, test: 'python -m pytest · 通过 2/3' },
    ),
    /python -m pytest 通过 4\/6\n本地合并 cccccccc · python -m pytest 通过 2\/3$/,
  )
  assert.match(
    summary(
      { ...verified, command: 'go test -json -count=1 ./...' },
      { ...integration, test: 'go test -json -count=1 ./... · 通过 2/4' },
    ),
    /go test -json -count=1 \.\/\.\.\. 通过 4\/6\n本地合并 cccccccc · go test -json -count=1 \.\/\.\.\. 通过 2\/4$/,
  )
  assert.equal(summary(verified, { ...integration, source: 'b'.repeat(40) }), summary(verified))
  assert.match(summary(verified, { ...integration, state: '失败' }), /本地合并失败$/)
  assert.match(
    summary(verified, { ...integration, before: integration.commit }),
    /已包含提交，未重新测试$/,
  )
  assert.match(
    summary(verified, { ...integration, test: '仅 Git 检查 · 未识别项目测试' }),
    /仅 Git 检查，未运行项目测试$/,
  )
  assert.match(
    summary(verified, { ...integration, test: 'npm test · 通过' }),
    /合并 cccccccc · npm test 通过$/,
  )
  assert.match(
    summary({ ...verified, command: 'JUnit 4 exclude.CustomTest' }),
    /JVM 单测 通过 4\/6$/,
  )
  assert.match(summary({ ...verified, command: 'npm test --exclude' }), /项目测试 通过 4\/6$/)
})

test('Maven 交付摘要分别显示两次实测，附加参数和矛盾计数不作为合并依据', () => {
  const command = 'mvn -o -B test'
  const receipt = (name: string, counts = '2/3') =>
    summary(
      { ...verified, command: name },
      { ...integration, test: name + ' · 通过 ' + counts },
    )
  assert.equal(
    receipt(command),
    '本地提交 aaaaaaaa · 3 个文件\n提交前 · mvn -o -B test 通过 4/6\n本地合并 cccccccc · mvn -o -B test 通过 2/3',
  )
  assert.match(
    receipt(command + ' -Dexclude=true'),
    /提交前 · 项目测试 通过 4\/6\n本地合并 cccccccc · 项目测试未核实$/,
  )
  assert.match(receipt(command, '3/2'), /本地合并 cccccccc · 项目测试未核实$/)
  assert.match(
    summary(
      { ...verified, command, evidence: { version: 1, counts: '3/2' } },
      { ...integration, test: command + ' · 通过 2/3' },
    ),
    /提交前 · 项目测试未核实\n本地合并 cccccccc · mvn -o -B test 通过 2\/3$/,
  )
})

test('提交前与合并实测的跳过、待办分别核对，不补猜旧报告或复制原文', () => {
  const source = {
    ...verified,
    evidence: { version: 1 as const, counts: '4/6', breakdown: { skipped: 2, todo: 0 } },
  }
  const job = {
    ...integration,
    test: 'npm test · 通过 2/4',
    testBreakdown: { skipped: 1, todo: 1 },
  }
  assert.equal(
    summary(source, job),
    '本地提交 aaaaaaaa · 3 个文件\n提交前 · node --test 通过 4/6 · 跳过 2\n本地合并 cccccccc · npm test 通过 2/4 · 跳过 1 · 待办 1',
  )
  assert.match(summary(verified, job), /4\/6\n本地合并 .*2\/4 · 跳过 1 · 待办 1$/)
  assert.match(summary(source, integration), /4\/6 · 跳过 2\n本地合并 .*17\/17$/)
  assert.match(summary(source, { ...job, testBreakdown: undefined }), /通过 2\/4$/)
  assert.match(
    summary({ ...source, command: 'pnpm test' }, { ...job, test: 'npm test · 通过' }),
    /pnpm test 通过 4\/6 · 跳过 2\n本地合并 .*npm test 通过$/,
  )
  assert.match(
    summary(source, { ...job, test: 'npm test · 通过 2/4 · 跳过 2 exclude' }),
    /合并 cccccccc · 项目测试未核实$/,
  )
  for (const invalid of [
    { skipped: 1, todo: 0 },
    { skipped: -1, todo: 3 },
    { skipped: 0.5, todo: 1.5 },
    { skipped: 'exclude', todo: 2 } as unknown as { skipped: number; todo: number },
  ]) {
    const other = { ...source, evidence: { ...source.evidence, breakdown: invalid } }
    assert.doesNotMatch(summary(other, { ...job, testBreakdown: invalid }), /跳过|待办/)
  }
  for (const command of ['npm test --exclude', 'mvn -o -B test'])
    assert.doesNotMatch(
      summary({ ...source, command }, { ...job, test: command + ' · 通过 2/4' }),
      /跳过|待办/,
    )
})

test('过期、人工确认与未知记录不能被摘要升级成测试通过', () => {
  assert.match(summary({ ...verified, state: '人工确认' }), /人工确认，未核实用例通过$/)
  assert.match(summary({ ...verified, state: '仅命令成功' }), /仅命令成功，未核实用例通过$/)
  assert.match(summary({ ...verified, state: '已过期' }), /已过期$/)
  for (const test of [
    { ...verified, exitCode: 1 },
    { ...verified, evidence: undefined },
    { ...verified, evidence: { version: 1 as const, empty: 'all' as const } },
    ...['0/0', '2/1', '1/3\nexclude', '1/2 exclude'].map((counts) => ({
      ...verified,
      evidence: { version: 1 as const, counts },
    })),
  ])
    assert.match(summary(test), /未核实$/)
  for (const test of [
    undefined,
    'npm test · 通过 2/1',
    'exclude · 通过 2/2',
    'npm test · 通过 1/2\nexclude',
    'npm test · 通过 3/2',
    'npm test · 仅命令成功',
  ])
    assert.match(summary(verified, { ...integration, test }), /合并 cccccccc · 项目测试未核实$/)
})

test('同短号的其他项目、任务和完整版本变化都使原预览失效', () => {
  const original = deliverySummary(base, 3)!
  for (const task of [
    { ...base, id: 'other' },
    { ...base, commit: 'a'.repeat(39) + 'b' },
  ]) {
    const next = deliverySummary(task, 3)!
    assert.equal(next.text, original.text)
    assert.notEqual(next.key, original.key)
  }
  assert.notEqual(deliverySummary({ ...base, test: verified }, 3)?.key, original.key)
  assert.equal(deliverySummary({ ...base, commit: 'a'.repeat(64) }, 3)?.text, original.text)
  assert.equal(deliverySummary(base, 0), undefined)
  for (const id of [undefined, '1a1a1a1a', commit + 'a', 'z'.repeat(40), commit + '\nexclude'])
    assert.equal(deliverySummary({ ...base, commit: id }, 3), undefined)
})
