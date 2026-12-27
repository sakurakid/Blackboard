import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { status, taskFlags } from '../src/shared'
import { History } from '../src/main/history'
import { projectEvidence } from '../src/main/thread'
import { TestReport, testEvidence } from '../src/main/test-evidence'
import { Engine } from '../src/main/engine'

test('框架摘要只认可实际用例，失败优先于混合输出和零退出码', () => {
  for (const log of [
    '# tests 10\n# pass 9\n# fail 0\n# skipped 1',
    'ℹ tests 1\nℹ pass 1\nℹ fail 0',
    'test result: ok. 3 passed; 0 failed; 0 ignored\nrunning 0 tests',
    '==== 3 passed in 0.24s ====',
    'Tests: 4 passed, 4 total',
    '  Tests  8 passed (8)',
    '  2 passing (18ms)',
    'OK (2 tests)',
  ])
    assert.equal(testEvidence(log), 'passed', log)
  for (const log of [
    'ℹ pass 2\nℹ fail 1',
    '# pass 0\nnot ok 1 - failed',
    '==== 1 failed, 2 passed in 0.24s ====',
    'Tests: 1 failed, 2 passed, 3 total',
    '  Tests  1 failed | 2 passed (3)\n# pass 4',
    'test result: FAILED. 2 passed; 1 failed',
    'FAIL\tdemo\nok\tother\t0.001s',
  ])
    assert.equal(testEvidence(log), 'failed', log)
  for (const log of [
    '# tests 0',
    'ℹ pass 0\nℹ skipped 3',
    'running 0 tests',
    '?  demo [no test files]',
    '1 skipped in 0.2s',
    'Tests: 3 skipped, 3 total',
  ])
    assert.equal(testEvidence(log), 'empty', log)
  for (const log of ['', 'v24.14.1', 'ok', '> echo 3 passed', '测试全部成功'])
    assert.equal(testEvidence(log), 'unknown', log)
})

test('孤立宣称、矛盾摘要或整批跳过均不能显示通过', () => {
  for (const log of [
    '1 passed',
    'ok  example.com/demo  0.18s',
    'ok\texample.net/demo\t(cached)\n?\texample.net/api\t[no test files]',
    '# pass 1',
    '1 passed last week\nNo tests found',
    '# tests 1\n# pass 2\n# fail 0',
    '# pass 9\n# Subtest: none\nok 1 - none # SKIP\n1..1\n# tests 1\n# suites 0\n# pass 0\n# fail 0\n# cancelled 0\n# skipped 1\n# todo 0',
    '1 passed previously\nℹ tests 1\nℹ pass 0\nℹ fail 0\nℹ skipped 1',
    'ℹ tests 1\nℹ pass 1',
    'ℹ tests 1\n# pass 1\nℹ fail 0',
    'ℹ tests 1\nℹ pass 1\nℹ pass 1\nℹ fail 0',
    'Tests: 2 passed, 1 total',
    'Tests 3 passed | 1 skipped (5)',
    '1 passed on my machine',
    '1 passing (yesterday)',
    'Tests: 1 passed',
    'ℹ tests 1\nℹ pass 1\nℹ fail 0\nℹ tests 3\nℹ pass 1',
    '# tests 1\n# pass 1\n# fail 0\nBail out! Timeout',
    '1 passed in 0.41s\nNo tests found',
    'Tests: 1 passed, 1 total\n# tests 1\n# pass 0\n# fail 0\n# skipped 1',
    'Tests: 1 passed, 1 total\n= 1 passed, 1 error in 0.2s =',
  ])
    assert.notEqual(testEvidence(log), 'passed', log)
})

test('多包执行时允许无用例的附属包，独立失败或中止仍须优先', () => {
  for (const log of [
    'test result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.12s\nrunning 0 tests\ntest result: ok. 0 passed; 0 failed; 0 ignored',
    '5 passed, 1 skipped, 2 warnings in 0.13s',
    ' Tests  4 passed | 1 skipped (5)',
    'Tests: 2 skipped, 4 passed, 6 total',
    '  2 passing (1s)\n  1 pending',
  ])
    assert.equal(testEvidence(log), 'passed', log)
  for (const log of [
    '2 passing (18ms)\n1 failing',
    '# tests 3\n# pass 2\n# fail 0\n# cancelled 1',
    'Bail out! interrupted\n1 passed in 0.1s',
    'Tests: 2 passed, 2 total\nTest Suites: 1 failed, 1 passed, 2 total',
    '1 passed in 0.4s\n= 1 error, 2 passed in 1.2s =',
  ])
    assert.equal(testEvidence(log), 'failed', log)
})

test('跨数据块汇总真实用例，失败和跳过不会被截断日志冲掉', () => {
  const aggregate = (...parts: string[]) => {
    const parser = new TestReport()
    for (const part of parts) parser.append(part)
    return parser.finish()
  }
  const clean = 'ℹ tests 1\nℹ pass 1\nℹ fail 0'
  const batch =
    '# tests 5\n# suites 1\n# pass 3\n# fail 0\n# cancelled 0\n# skipped 1\n# todo 1'
  const log =
    '\x1b[32m# pass 99\x1b[0m\n' +
    batch.replaceAll('\n', '\r\n') +
    '\n# duration_ms 40\n' +
    clean
  for (let i = 0; i <= log.length; i++)
    assert.deepEqual(aggregate(log.slice(0, i), log.slice(i)), {
      state: 'passed',
      counts: '4/6',
    })
  assert.deepEqual(aggregate(...log), { state: 'passed', counts: '4/6' })
  assert.deepEqual(aggregate(clean, '\n# tests 1\n# pass 2\n# fail 0'), {
    state: 'unknown',
    counts: undefined,
  })
  assert.deepEqual(aggregate(clean, '\n# tests 1\n# pass 0\n# fail 0\n# skipped 1'), {
    state: 'empty',
    counts: undefined,
    empty: 'partial',
  })
  assert.deepEqual(aggregate('Bail out!\n', 'x'.repeat(90000), '\n', clean), {
    state: 'failed',
    counts: undefined,
  })
  assert.equal(aggregate('Bail out! ', 'x'.repeat(90000), '\n', clean).state, 'failed')
  assert.equal(aggregate('x'.repeat(90000), clean).state, 'unknown')
  assert.equal(aggregate('No tests found\n', 'x'.repeat(90000), '\n', clean).state, 'empty')
  assert.equal(
    aggregate('# tests 9007199254740992\n# pass 9007199254740992\n# fail 0').state,
    'unknown',
  )
  assert.deepEqual(aggregate('# tests 3\n# pass 2\n# fail 1'), {
    state: 'failed',
    counts: '2/3',
  })
})

test('旧版测试只复验完整、正常退出的摘要，不读取冷对话或改动已有提交', (ctx) => {
  const base = path.resolve('.local-data/checks')
  fs.mkdirSync(base, { recursive: true })
  const dir = fs.mkdtempSync(path.join(base, 'old-report-'))
  ctx.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'state.json')
  const valid = 'ℹ tests 1\nℹ pass 1\nℹ fail 0'
  const clipped = valid.padStart(16000, ' ')
  const task = (id: string, output: string, exitCode: number | null = 0) => ({
    id,
    test: { state: '通过', command: 'npm test', version: 'old', output, exitCode },
    history: { runs: 1, digest: 'a'.repeat(64), provider: 'codex', status: '测试通过' },
  })
  const tasks = [
    task('good', valid),
    task('lone', '1 passed'),
    task('conflict', '# tests 1\n# pass 2\n# fail 0'),
    task('clipped', clipped),
    task('missing', valid, null),
    task('error', valid, 1),
    { ...task('done', '# pass 9'), commit: 'abc123' },
    {
      ...task('fresh', clipped),
      test: { ...task('fresh', clipped).test, evidence: { version: 1, counts: '100/100' } },
    },
  ]
  tasks[6].history.status = '已提交'
  const raw = JSON.stringify({ historyVersion: 1, tasks })
  fs.writeFileSync(file, raw)
  assert.equal(new History(file).load(true)?.tasks[1].test?.state, '通过')
  const history = new History(file)
  const saved = history.load()!
  const old = saved.tasks
  assert.equal(old[0].test?.evidence?.counts, '1/1')
  assert.equal(history.summary(old[0]).status, '测试通过')
  for (const item of old.slice(1, 6)) {
    assert.equal(history.summary(item).status, '有改动')
    assert.equal(item.test?.state, '已过期')
    assert(!history.loaded(item))
    assert.doesNotMatch(projectEvidence(item.test, true, true), / · 通过|测试输出/)
  }
  assert.equal(old[6].commit, 'abc123')
  assert.equal(history.summary(old[6]).status, '已提交')
  assert.equal(old[7].test?.evidence?.counts, '100/100')
  assert.equal(old[7].test?.state, '通过')
  assert.equal(fs.readFileSync(file, 'utf8'), raw)
  history.save(saved, new Map())
  assert.equal(new History(file).load()?.tasks[1].test?.state, '已过期')
})

test('真实 Node 两种报告均拒绝用例全部跳过的日志，复核与提交不采信孤立输出', async (ctx) => {
  const base = path.resolve('.local-data/checks')
  fs.mkdirSync(base, { recursive: true })
  const dir = fs.mkdtempSync(path.join(base, 'runner-report-'))
  ctx.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const e = new Engine(dir)
  e.handle({ action: 'sample' })
  const t = e.db.tasks[0]
  const run = async (command: string, content: string) => {
    fs.writeFileSync(
      path.join(t.dir, 'package.json'),
      JSON.stringify({ scripts: { test: command } }),
    )
    fs.writeFileSync(path.join(t.dir, 'probe.test.cjs'), content + '\n')
    e.handle({ action: 'test', id: t.id, version: e.detail(t).version })
    for (let n = 0; n < 400 && e.stops.size; n++) await delay(50)
    assert.equal(e.stops.size, 0)
    assert.equal(t.test?.exitCode, 0, t.test?.output)
    return t.test!
  }
  const submit = () => e.handle({ action: 'deliver', id: t.id, version: e.detail(t).version })
  for (const reporter of ['tap', 'spec']) {
    const cmd = 'node --test --test-reporter=' + reporter
    const noise =
      "console.log('pass 9'); console.log('1 passed previously'); require('node:test')"
    const skipped = await run(cmd, noise + ".skip('none',()=>{})")
    assert.equal(skipped.state, '失败')
    assert.equal(skipped.evidence?.counts, '0/1')
    assert.equal(status(t), '无有效用例')
    assert(taskFlags(status(t)).blocked)
    assert.match(projectEvidence(skipped, false, true), /无有效用例 0\/1/)
    assert.throws(submit, /测试/)
    const valid = await run(cmd, noise + "('real',()=>{})")
    assert.equal(valid.state, '通过')
    assert.equal(valid.evidence?.counts, '1/1')
    assert.match(projectEvidence(valid, false, true), /通过 1\/1/)
  }
  const claim = await run('node probe.test.cjs', "console.log('1 passed')")
  assert.equal(claim.state, '仅命令成功')
  assert.match(projectEvidence(claim, true, true), /按未验证处理/)
  assert.throws(submit, /测试/)
  const stored = JSON.parse(fs.readFileSync(e.file, 'utf8'))
  stored.tasks[0].test.state = '通过'
  delete stored.tasks[0].test.evidence
  fs.writeFileSync(e.file, JSON.stringify(stored))
  const restored = new Engine(dir)
  const old = restored.db.tasks[0]
  assert.equal(old.test?.state, '已过期')
  assert.throws(
    () =>
      restored.handle({ action: 'deliver', id: old.id, version: restored.detail(old).version }),
    /测试/,
  )
})

test('空命令不能洗掉失败用例，人工确认仅限原版本，本地合并仍须有证据', async (ctx) => {
  const base = path.resolve('.local-data/checks')
  fs.mkdirSync(base, { recursive: true })
  const dir = fs.mkdtempSync(path.join(base, 'evidence-'))
  const e = new Engine(dir)
  e.handle({ action: 'sample' })
  const t = e.db.tasks[0]
  ctx.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const invoke = (action: string, version = e.detail(t).version) =>
    e.handle({ action, id: t.id, version })
  const finish = async () => {
    for (let n = 0; n < 400 && e.stops.size; n++) await delay(50)
    assert.equal(e.stops.size, 0)
  }
  const run = async (command: string) => {
    fs.writeFileSync(
      path.join(t.dir, 'package.json'),
      JSON.stringify({ scripts: { test: command } }),
    )
    invoke('test')
    await finish()
    return t.test?.state
  }
  fs.writeFileSync(
    path.join(t.dir, 'broken.test.cjs'),
    "require('node:test')('bad',()=>{throw Error('bad')})\n",
  )
  assert.equal(await run('node --test'), '失败')
  assert.equal(await run('node --test || node --version'), '失败')
  assert.equal(await run('node --version'), '仅命令成功')
  assert.throws(() => invoke('deliver'), /测试/)
  const version = e.detail(t).version
  invoke('confirmTest')
  assert.equal(t.test?.state, '人工确认')
  fs.appendFileSync(path.join(t.dir, 'rotation.ts'), '// next\n')
  assert.throws(() => invoke('confirmTest', version), /变化/)
  assert.throws(() => invoke('deliver'), /测试/)
  assert.equal(await run('node --version'), '仅命令成功')
  invoke('confirmTest')
  invoke('deliver')
  assert(t.commit)
  e.handle({ action: 'merge', id: t.id, base: 'main', version: t.commit })
  await finish()
  assert.equal(t.integration?.state, '失败')
  assert.match(t.integration?.message || '', /无法确认/)
})
