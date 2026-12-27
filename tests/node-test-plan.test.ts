import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import type { TestResult } from '../src/shared'
import { borrowHint } from '../src/main/local-dependencies'
import { runTests, testPlan, testPlanKey } from '../src/main/project-tests'
import { projectEvidence } from '../src/main/thread'

const { writeCli } = require('./fixture-cli.cjs')

function fixture(ctx: TestContext) {
  const base = path.resolve('.local-data/checks')
  fs.mkdirSync(base, { recursive: true })
  const root = fs.mkdtempSync(path.join(base, '测试 选择-'))
  const dir = path.join(root, '项目')
  fs.mkdirSync(dir)
  ctx.after(() => fs.rmSync(root, { recursive: true, force: true }))
  function write(name: string, text = '') {
    const file = path.join(dir, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
    return file
  }
  function manifest(packageManager?: unknown, extra: object = {}) {
    write(
      'package.json',
      JSON.stringify({
        private: true,
        packageManager,
        scripts: { test: 'node --test' },
        ...extra,
      }),
    )
    return testPlan(dir)!
  }
  function run(plan = testPlan(dir)!) {
    const result: TestResult = {
      command: plan.command,
      state: '测试中',
      version: 'v',
      output: '',
    }
    let stop: () => void
    const done = new Promise<TestResult>((resolve) => {
      stop = runTests(dir, plan, result, () => resolve(result))
    })
    return { done, stop: () => stop() }
  }
  function stub() {
    const before = process.env.PATH!
    ctx.after(() => {
      process.env.PATH = before
    })
    process.env.PATH = root + path.delimiter + before
    const file = path.join(root, 'calls')
    for (const name of ['pnpm', 'npm'])
      writeCli(
        root,
        name,
        [
          '#!/usr/bin/env node',
          'const fs=require("node:fs")',
          'const args=process.argv.slice(2)',
          'const probe=args.at(-1)==="--version"',
          'const flags=["COREPACK_ENABLE_NETWORK","COREPACK_ENABLE_AUTO_PIN","COREPACK_ENV_FILE","COREPACK_ENABLE_PROJECT_SPEC"].map(k=>process.env[k])',
          'fs.appendFileSync(' +
            JSON.stringify(file) +
            ', JSON.stringify({name:"' +
            name +
            '",args,cwd:process.cwd(),flags})+"\\n")',
          'if(probe){ console.log("10.33.0"); if(fs.existsSync("pause"))setTimeout(()=>{},15000) }',
          'else console.log("TAP version 13\\nok 1 - addition\\n1..1\\n# tests 1\\n# pass 1\\n# fail 0")',
        ].join('\n'),
      )
    return () =>
      fs.existsSync(file)
        ? fs
            .readFileSync(file, 'utf8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line))
        : []
  }
  return { root, dir, write, manifest, run, stub }
}

test('仅用真实 Node 加载错误与已声明、已安装的包提示重测，保留原失败', (ctx) => {
  const { dir, write, manifest } = fixture(ctx)
  const scope = '@tools/runner'
  const declared = {
    devDependencies: {
      tsx: '^4',
      [scope]: '1',
      linked: '1',
      missing: '1',
      optional: '1',
      alias: 'npm:tsx@4',
    },
    optionalDependencies: { optional: '1' },
  }
  manifest(undefined, declared)
  for (const name of ['tsx', scope, 'optional', 'transitive', 'alias'])
    write(
      'node_modules/' + name + '/package.json',
      JSON.stringify({ name: name === 'alias' ? 'tsx' : name }),
    )
  const failure: TestResult = {
    state: '失败',
    command: 'npm test',
    output: '',
    exitCode: 1,
    version: 'v',
  }
  const cjs = (name: string) =>
    "Cannot find module '" + name + "'\nRequire stack:\n- .\\tests\\unit.cjs"
  const log = '> node tests/unit.cjs\n\n' + cjs('tsx/cli')
  const hint = (output: string, patch: Partial<TestResult> = {}) =>
    borrowHint(dir, Object.freeze({ ...failure, output, ...patch }))
  assert.equal(hint(log), 'tsx')
  assert.equal(hint('# Error: ' + cjs(scope + '/lib/run.js').replaceAll('\n', '\r\n# ')), scope)
  assert.equal(
    hint(
      "Error [ERR_MODULE_NOT_FOUND]: Cannot find package '@tools/runner' imported from ./tests/bin.mjs",
    ),
    scope,
  )
  for (const name of [
    './tsx',
    '../tsx',
    'tsx/../../other',
    'C:\\tsx',
    'node:tsx',
    '@/tsx',
    'alias',
    'optional',
    'transitive',
    'missing',
    '@tools',
    'tsx@4',
  ])
    assert.equal(hint(cjs(name)), undefined, name)
  for (const output of [
    "Cannot find module 'tsx'",
    "Cannot find package 'tsx' imported from ",
    'expected: ' + cjs('tsx'),
    'MODULE_NOT_FOUND',
    "Cannot find package 'tsx' in the cache",
  ])
    assert(!hint(output), output)
  const exceptions: Partial<TestResult>[] = [
    { state: '已过期' },
    { state: '已停止' },
    { command: 'pnpm test' },
    { exitCode: null },
    { exitCode: 0 },
    { unavailable: true },
    { missingDependency: 'tsx' },
    { localDependencies: true },
    { evidence: { version: 1, empty: 'partial' } },
  ]
  for (const patch of exceptions) assert(!hint(log, patch))
  const outside = write('another/package.json', '{"name":"linked"}')
  fs.linkSync(
    outside,
    path.join(path.dirname(write('node_modules/linked/index.js')), 'package.json'),
  )
  assert(!hint(cjs('linked')))
  write('node_modules/tsx/package.json', '{')
  assert(!hint(log))
})

test('精确声明或同一家根锁选测试工具，无声明无锁保留旧 npm 用法', (ctx) => {
  const { manifest, write } = fixture(ctx)
  const old = manifest()
  assert.equal(old.command, 'npm test')
  assert.match(old.manager!.source, /沿用/)
  assert.equal(manifest('npm@11.0.0').manager!.version, '11.0.0')
  const explicit = manifest('pnpm@10.33.0+sha512.' + 'a'.repeat(128))
  assert.equal(explicit.command, 'pnpm test')
  assert.equal(explicit.manager!.version, '10.33.0')
  assert.notEqual(testPlanKey(explicit), testPlanKey(manifest('pnpm@10.33.1')))
  const lock = write('pnpm-lock.yaml')
  assert.equal(manifest().command, 'pnpm test')
  assert.match(manifest().manager!.source, /pnpm-lock/)
  assert.match(manifest('npm@11.11.0').blocked!, /冲突/)
  fs.unlinkSync(lock)
  write('package-lock.json')
  write('npm-shrinkwrap.json')
  assert.equal(manifest().command, 'npm test')
  assert.notEqual(testPlanKey(old), testPlanKey(manifest()))
  assert.equal(manifest('pnpm@10.33.0', { scripts: {} }), undefined)
})

test('同名锁文件和 pnpm 工作区配置内容影响确认，无法核对时保留阻止原因', (ctx) => {
  const { manifest, write, dir } = fixture(ctx)
  const plan = () => testPlan(dir)!
  const key = () => testPlanKey(plan())
  manifest('pnpm@10.33.0')
  const initial = key()
  write('pnpm-workspace.yaml', 'packages: []')
  const first = key()
  assert.notEqual(first, initial)
  write('pnpm-workspace.yaml', 'packages: {}')
  assert.notEqual(key(), first)
  const lock = write('pnpm-lock.yaml', 'private-value-is-not-a-label')
  assert(!JSON.stringify(plan()).includes('private-value'))
  fs.truncateSync(lock, 5_000_001)
  assert.match(plan().blocked!, /5 MB/)
  fs.unlinkSync(lock)
  fs.mkdirSync(lock)
  assert.match(plan().blocked!, /锁文件/)
})

test('冲突、未知工具和无效声明不能执行脚本、注入命令或退到其他测试', async (ctx) => {
  const { manifest, write, run, stub } = fixture(ctx)
  const calls = stub()
  write('other.test.js')
  for (const spec of [
    'pnpm@latest',
    'secret@1.0.0',
    'npm test && echo secret',
    {},
    '',
    null,
    'yarn@4.2.0',
    'bun@1.0.0',
  ]) {
    const plan = manifest(spec)
    assert(plan.blocked)
    assert(!JSON.stringify(plan).includes('secret'))
    const result = await run().done
    assert.equal(result.state, '失败')
    assert(result.unavailable)
    assert.equal(result.exitCode, undefined)
    assert.match(projectEvidence(result, false, true), /测试未运行.*\n\n.*未验证/)
  }
  for (const name of ['yarn.lock', 'bun.lock', 'bun.lockb']) {
    const f = write(name)
    assert.match(manifest().blocked!, /暂不支持/)
    fs.unlinkSync(f)
  }
  write('pnpm-lock.yaml')
  write('package-lock.json')
  assert.match(manifest().blocked!, /冲突/)
  assert.match((await run().done).output, /冲突/)
  assert.deepEqual(calls(), [])
})

test('pnpm 探测避开项目配置，真实运行和探测共用同一个工具及本地限制', async (ctx) => {
  const { root, dir, manifest, run, stub } = fixture(ctx)
  const calls = stub()
  for (const name of ['pnpm', 'npm']) {
    manifest(name + '@10.33.0')
    const result = await run().done
    assert.equal(result.state, '通过', result.output)
    assert.equal(result.evidence?.counts, '1/1')
    assert(!result.output.includes('10.33.0'))
    const [probe, actual] = calls().slice(-2)
    assert.equal(probe.name, name)
    assert.equal(actual.name, name)
    assert.equal(probe.cwd, name === 'pnpm' ? root : dir)
    assert.equal(actual.cwd, dir)
    assert.deepEqual(probe.flags, ['0', '0', '0', '0'])
    assert.deepEqual(actual.flags, probe.flags)
    assert.deepEqual(probe.args.slice(0, -1), actual.args.slice(0, -1))
    assert.equal(probe.args.at(-1), '--version')
    assert.equal(actual.args.at(-1), 'test')
    if (name === 'pnpm') {
      assert(actual.args.includes('--config.manage-package-manager-versions=false'))
      assert(actual.args.includes('--config.verify-deps-before-run=false'))
      assert(actual.args.includes('--config.pm-on-fail=error'))
    } else assert.deepEqual(actual.args, ['test'])
  }
  assert.equal(calls().length, 4)
})

test('本地版本不匹配或探测期间取消时，不启动脚本或改跑 npm', async (ctx) => {
  const { root, manifest, run, stub } = fixture(ctx)
  const calls = stub()
  manifest('pnpm@10.22.0')
  const wrong = await run().done
  assert.equal(wrong.state, '失败')
  assert(wrong.unavailable)
  assert.match(wrong.output, /10\.22\.0.*10\.33\.0/)
  assert.equal(wrong.evidence, undefined)
  manifest('pnpm@10.33.0')
  fs.writeFileSync(path.join(root, 'pause'), '')
  const job = run()
  for (let i = 0; i < 200 && calls().length < 2; i++)
    await new Promise((r) => setTimeout(r, 20))
  job.stop()
  const result = await job.done
  assert.equal(result.state, '已停止')
  assert(!result.unavailable)
  assert.deepEqual(
    calls().map((c) => [c.name, c.args.at(-1)]),
    [
      ['pnpm', '--version'],
      ['pnpm', '--version'],
    ],
  )
})

test('pnpm 不拿原有 npm 安装、上层依赖或半成品作为本地依赖', async (ctx) => {
  const { write, manifest, run, stub } = fixture(ctx)
  const calls = stub()
  write('pnpm-lock.yaml')
  manifest(undefined, { devDependencies: { '@scope/some': '1.0.0' } })
  for (const placeholder of [
    'empty',
    'node_modules/.package-lock.json',
    'node_modules/.modules.yaml',
  ]) {
    write(placeholder)
    const r = await run().done
    assert.equal(r.state, '失败')
    assert(r.missingDependency)
    assert.match(r.output, /不会自动安装/)
  }
  assert.deepEqual(calls(), [])
  write('node_modules/@scope/some/package.json', '{}')
  assert.equal((await run().done).state, '通过')
  assert.deepEqual(
    calls().map((c) => c.name),
    ['pnpm'],
  )
})

test('本地 pnpm 未安装时不回落 npm，不运行仓库内的同名脚本', async (ctx) => {
  const { dir, manifest, stub, run } = fixture(ctx)
  const calls = stub()
  manifest('pnpm@10.33.0')
  writeCli(dir, 'pnpm', '#!/usr/bin/env node\nconsole.log("untrusted")')
  const original = fs.accessSync
  ctx.mock.method(fs, 'accessSync', (name: fs.PathLike, mode?: number) => {
    if (mode === fs.constants.X_OK && /[/\\]pnpm(?:\.(exe|cmd|bat))?$/i.test(String(name)))
      throw Error('missing')
    return original(name, mode)
  })
  const result = await run().done
  assert(result.unavailable)
  assert.match(result.output, /本机未找到 pnpm/)
  assert.equal(result.exitCode, undefined)
  assert.deepEqual(calls(), [])
})

test('版本检查时脚本发生变化，不执行更新后的项目命令', async (ctx) => {
  const { manifest, stub, run, write } = fixture(ctx)
  const calls = stub()
  manifest('pnpm@10.33.0')
  const job = run()
  write(
    'package.json',
    JSON.stringify({ packageManager: 'pnpm@10.33.0', scripts: { test: 'new-script' } }),
  )
  const result = await job.done
  assert(result.unavailable)
  assert.match(result.output, /变化/)
  assert.deepEqual(
    calls().map((x) => x.args.at(-1)),
    ['--version'],
  )
})

test('清单缺失或合法但没声明测试时，保留原有的混合项目入口', (ctx) => {
  const { dir, write } = fixture(ctx)
  write('demo.test.js')
  assert.equal(testPlan(dir)?.command, 'node --test')
  write('go.mod', 'module fixture\n')
  for (const text of ['{}', '{"scripts":{"lint":"check"}}', '\ufeff{"private":true}']) {
    write('package.json', text)
    assert.equal(testPlan(dir)?.command, 'go test -json -count=1 ./...')
  }
})

test('损坏的根清单或测试声明不能改跑其他测试，错误不包含原文', async (ctx) => {
  const { dir, write, run, stub } = fixture(ctx)
  const calls = stub()
  write('demo.test.js')
  for (const text of [
    '{"scripts":{"test":"secret-value"',
    'null',
    '[]',
    'false',
    '{"scripts":null}',
    '{"scripts":[]}',
    ...[null, 1, [], {}, ' ', ''].map((test) => JSON.stringify({ scripts: { test } })),
  ]) {
    write('package.json', text)
    const plan = testPlan(dir)
    assert.match(plan?.blocked ?? '', /package\.json/, text)
    assert(!JSON.stringify(plan).includes('secret-value'))
    const result = await run().done
    assert(result.unavailable)
    assert.equal(result.exitCode, undefined)
    assert(!result.output.includes('secret-value'))
  }
  const file = write('package.json', '{}')
  fs.truncateSync(file, 5_000_001)
  assert.match(testPlan(dir)?.blocked ?? '', /5 MB/)
  fs.unlinkSync(file)
  fs.mkdirSync(file)
  assert.match(testPlan(dir)?.blocked ?? '', /package\.json/)
  assert.deepEqual(calls(), [])
})

test('清单断链和硬链接都不能当作没有测试入口', (ctx) => {
  const { dir, write } = fixture(ctx)
  const file = path.join(dir, 'package.json')
  fs.linkSync(write('source.json', '{}'), file)
  assert.match(testPlan(dir)?.blocked ?? '', /package\.json/)
  fs.unlinkSync(file)
  fs.symlinkSync(
    path.join(dir, 'missing'),
    file,
    process.platform === 'win32' ? 'junction' : 'dir',
  )
  assert(!fs.existsSync(file))
  assert.match(testPlan(dir)?.blocked ?? '', /package\.json/)
})

test('带 BOM 的清单保留脚本、依赖检查和原字节核对', async (ctx) => {
  const { dir, write, run, stub } = fixture(ctx)
  const calls = stub()
  const raw = JSON.stringify({
    scripts: { test: 'node --test' },
    devDependencies: { local: '1' },
  })
  write('pnpm-lock.yaml')
  write('package.json', raw)
  const key = testPlanKey(testPlan(dir)!)
  write('package.json', '\ufeff' + raw)
  const plan = testPlan(dir)!
  assert.equal(plan?.command, 'pnpm test')
  assert.notEqual(testPlanKey(plan), key)
  const result = await run().done
  assert(result.missingDependency)
  assert.deepEqual(calls(), [])
})

test('无固定版本的测试计划在真正启动前再次核对，脚本或锁文件变化时不执行', async (ctx) => {
  const { dir, manifest, write, run, stub } = fixture(ctx)
  const calls = stub()
  write('demo.test.js')
  const builtin = testPlan(dir)!
  const plan = manifest()
  const disappeared = await run(builtin).done
  assert(disappeared.unavailable)
  assert.match(disappeared.output, /变化/)
  write('package.json', JSON.stringify({ scripts: { test: 'different' } }))
  const changed = await run(plan).done
  assert(changed.unavailable)
  assert.match(changed.output, /变化/)
  write('pnpm-lock.yaml', 'a')
  const lock = manifest()
  write('pnpm-lock.yaml', 'b')
  const stale = await run(lock).done
  assert(stale.unavailable)
  assert.match(stale.output, /变化/)
  assert.deepEqual(calls(), [])
})
