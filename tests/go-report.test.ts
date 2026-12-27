import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import type { TestResult } from '../src/shared'
import { GoReport } from '../src/main/go-report'
import { testPlan, runTests } from '../src/main/project-tests'
import { testEvidence, recheckTest } from '../src/main/test-evidence'

const { writeCli } = require('./fixture-cli.cjs')
function events(pkg: string, ...steps: string[]) {
  return steps
    .map((s) => {
      const [Action, ...rest] = s.split(' ')
      const value = rest.join(' ')
      return (
        JSON.stringify({
          Action,
          Package: pkg,
          ...(Action === 'output' ? { Output: value + '\n' } : value ? { Test: value } : {}),
        }) + '\n'
      )
    })
    .join('')
}
const ok = events('app/api', 'start', 'run TestGet', 'pass TestGet', 'pass')
const none = events('app/util', 'start', 'output ? app/util [no test files]', 'skip')
const skipped = events('app/net', 'start', 'run TestNet', 'skip TestNet', 'pass')
function read(text: string, width = 47) {
  let output = ''
  const report = new GoReport((part) => {
    output += part
  })
  for (let i = 0; i < text.length; i += width) report.append(text.slice(i, i + width))
  return { ...report.finish(), output }
}

test('Go 只核对叶子用例，子测试全跳过时不采信父级和包级通过', () => {
  const full = events(
    'app',
    'start',
    'run TestGroup',
    'run TestGroup/a/b',
    'skip TestGroup/a/b',
    'pass TestGroup',
    'pass',
  )
  assert.equal(read(full).empty, 'all')
  assert.equal(read(full).counts, '0/1')
  assert.equal(read(skipped).state, 'empty')
  assert.equal(read(none).state, 'empty')
  assert.equal(read(events('app', 'start', 'pass')).state, 'empty')
  const mixed = read(ok + skipped)
  assert.equal(mixed.empty, 'partial')
  assert.match(mixed.output, /app\/net/)
  const auxiliary = read(none + ok)
  assert.equal(auxiliary.state, 'passed')
  assert.equal(auxiliary.counts, '1/1')
})

test('Go 多包并行和斜杠名称按真实父子统计，暂停和恢复不重复计数', () => {
  const data =
    events(
      'app',
      'start',
      'run TestOne',
      'run TestOne/table/a',
      'pause TestOne/table/a',
      'run TestOne/b',
    ) +
    events('second', 'start', 'run TestOne', 'pause TestOne') +
    events(
      'app',
      'skip TestOne/b',
      'cont TestOne/table/a',
      'pass TestOne/table/a',
      'pass TestOne',
    ) +
    events('second', 'cont TestOne', 'pass TestOne', 'pass') +
    events('app', 'pass')
  for (const width of [1, 53, 100000]) {
    const result = read(data, width)
    assert.equal(result.state, 'passed')
    assert.equal(result.counts, '2/3')
  }
})

test('Go 的失败和报告不完整均阻止通过，输出中的文字不能冒充事件', () => {
  const cleanup = events(
    'app',
    'start',
    'run TestA',
    'run TestA/a',
    'pass TestA/a',
    'fail TestA',
    'fail',
  )
  assert.equal(read(cleanup).state, 'failed')
  const build =
    '{"ImportPath":"app","Action":"build-output","Output":"sum.go:3: bad symbol\\n"}\n{"ImportPath":"app","Action":"build-fail"}\n'
  const result = read(build + ok)
  assert.equal(result.state, 'failed')
  assert.match(result.output, /bad symbol/)
  assert(!result.output.includes('ImportPath'))
  for (const invalid of [
    'not json\n',
    '{"Action":"start"',
    events('demo', 'start', 'run TestA', 'pass'),
    events('demo', 'start', 'pass TestA', 'pass'),
    events('demo', 'start', 'run TestA'),
    events('demo', 'start', 'run TestA', 'run TestA', 'pass TestA', 'pass'),
    events('demo', 'start', 'unknown', 'pass'),
    events('app', 'start', 'fail'),
    'x'.repeat(150000) + '\n',
  ]) {
    assert.equal(read(ok + invalid).state, 'failed', invalid.slice(0, 100))
  }
  const fake = events(
    'app',
    'start',
    'output 17 passed in 0.2s',
    'output {"Action":"pass","Test":"TestX"}',
    'pass',
  )
  assert.equal(read(fake).state, 'empty')
  assert.equal(
    read(
      events(
        'app',
        'start',
        'run TestWarn',
        'output FAIL ignored text',
        'pass TestWarn',
        'pass',
      ),
    ).state,
    'passed',
  )
})

test('普通 Go 包摘要或缓存行不能证明用例通过，旧的通过记录需要重测', () => {
  for (const log of ['ok  example.com/a 0.03s', 'ok\texample.com/a\t(cached)']) {
    assert.notEqual(testEvidence(log), 'passed')
    const test: TestResult = {
      command: 'go test ./...',
      output: log,
      state: '通过',
      version: 'abc',
      evidence: { version: 1 },
      exitCode: 0,
    }
    recheckTest(test)
    assert.equal(test.state, '已过期')
  }
})

test('Go 命令的 stderr 与测试输出分开，非零退出、全跳过和残缺输出不能交付', async (ctx) => {
  const dir = fs.mkdtempSync(path.resolve('.local-data/checks/go-'))
  const project = path.join(dir, 'Go 项目')
  fs.mkdirSync(project)
  const old = process.env.PATH!
  ctx.after(() => {
    process.env.PATH = old
    fs.rmSync(dir, { recursive: true, force: true })
  })
  process.env.PATH = dir + path.delimiter + old
  fs.writeFileSync(path.join(project, 'go.mod'), 'module example.test/sample\n')
  writeCli(
    dir,
    'go',
    [
      '#!/usr/bin/env node',
      'const fs=require("node:fs"),assert=require("node:assert/strict")',
      'assert.deepEqual(process.argv.slice(2),["test","-json","-count=1","./..."])',
      'assert.equal(process.env.GOTOOLCHAIN,"local")',
      'assert.equal(process.env.GOPROXY,"off")',
    'assert.equal(process.env.GOENV,"off")',
    'assert.equal(process.env.GOFLAGS,"-p=2")',
      'assert.notEqual(process.env.GOSUMDB,"off")',
      'const {output,err,code}=JSON.parse(fs.readFileSync("case.json","utf8"))',
      'process.stderr.write(err);process.stdout.write(output);process.exitCode=code',
    ].join('\n'),
  )
  const plan = testPlan(project)!
  assert.equal(plan.command, 'go test -json -count=1 ./...')
  const exec = (output: string, err = '', code = 0) => {
    fs.writeFileSync(path.join(project, 'case.json'), JSON.stringify({ output, err, code }))
    const result: TestResult = {
      command: plan.command,
      version: 'v',
      state: '测试中',
      output: '',
    }
    return new Promise<TestResult>((done) =>
      runTests(project, plan, result, () => done(result)),
    )
  }
  const success = await exec(ok, 'a warning\n')
  assert.equal(success.state, '通过', success.output)
  assert.equal(success.evidence?.counts, '1/1')
  assert.match(success.output, /a warning/)
  assert(!success.output.includes('"Action"'))
  assert.equal((await exec(ok, '', 1)).state, '失败')
  assert.equal((await exec(skipped, ok)).evidence?.empty, 'all')
  const partial = await exec(ok + skipped)
  assert.equal(partial.evidence?.empty, 'partial')
  assert.match(partial.output, /app\/net/)
  assert.equal((await exec(ok + 'invalid')).state, '失败')
  const broken = await exec('', 'go: module lookup disabled by GOPROXY=off\n', 1)
  assert.equal(broken.state, '失败')
  assert.match(broken.output, /依赖/)
})

test('普通失败不提示空跑，包通过但没有运行用例不能借其他包放行', () => {
  const failure = read(events('bad', 'start', 'run TestA', 'fail TestA', 'fail'))
  assert.equal(failure.state, 'failed')
  assert.doesNotMatch(failure.output, /未执行有效用例/)
  assert.equal(read(ok + events('ignored', 'start', 'pass')).empty, 'partial')
  assert.equal(
    read(
      ok +
        events(
          'ignored',
          'start',
          'run TestP',
          'run TestP/x',
          'pass TestP',
          'pass TestP/x',
          'pass',
        ),
    ).state,
    'failed',
  )
})

test('暂停中的兄弟与另一个名称里的斜线同前缀时，不能错算父子', () => {
  const report = read(
    events(
      'sample',
      'start',
      'run TestParent',
      'run TestParent/x',
      'pause TestParent/x',
      'run TestParent/x/y',
      'skip TestParent/x/y',
      'cont TestParent/x',
      'pass TestParent/x',
      'pass TestParent',
      'pass',
    ),
  )
  assert.equal(report.state, 'passed')
  assert.equal(report.counts, '1/2')
})
