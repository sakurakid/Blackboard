import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { redact } from '../src/main/providers'
import { Engine } from '../src/main/engine'
import { savedText } from '../src/main/history'
import { commandOutput, executables } from '../src/main/commands'
import { canWrite, editPermission } from '../src/intent'
import { questionOnly } from '../src/main/task-context'
import { type Run } from '../src/shared'
import { git } from '../src/main/workspace'
const { clean, oldBuilds, fingerprint, managed } = require('../scripts/cleanup.cjs')

function temp(ctx: TestContext) {
  const dir = path.resolve('.local-data/checks')
  fs.mkdirSync(dir, { recursive: true })
  const root = fs.mkdtempSync(path.join(dir, 'reliability-'))
  ctx.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return root
}
function setup(ctx: TestContext) {
  const root = temp(ctx)
  const e = new Engine(root)
  e.handle({ action: 'sample' })
  const t = e.db.tasks[0]
  const doTask = (action: string, value = '', version?: string) =>
    e.handle({ id: t.id, action, value, version })
  return { root, e, t, doTask }
}
test('桌面连续输入一次保存、退出立即落盘，其他操作见到最新草稿', async (ctx) => {
  const { e, t, root } = setup(ctx)
  const before = fs.readFileSync(e.file, 'utf8')
  const write = (value: string) => e.request({ action: 'draft', id: t.id, value })
  for (let i = 0; i < 80; i++) await write('草稿 ' + i)
  assert.equal(fs.readFileSync(e.file, 'utf8'), before)
  assert.equal(t.draft, '草稿 79')
  await delay(400)
  assert.equal(JSON.parse(fs.readFileSync(e.file, 'utf8')).tasks[0].draft, '草稿 79')
  await write('还没到 300ms 就退出')
  e.flushDrafts()
  assert.equal(new Engine(root).db.tasks[0].draft, t.draft)
})
test('桌面切换任务立即保存旧稿，拒绝迟来的旧发送和正文不符的发送', async (ctx) => {
  const { e, t, root } = setup(ctx)
  const original = t.id
  await e.request({ action: 'draft', id: original, value: '甲的草稿' })
  await e.request({ action: 'talk' })
  const next = e.db.current
  assert.notEqual(original, next)
  await e.request({ action: 'draft', id: next, value: '乙的草稿' })
  await e.request({ action: 'select', id: original })
  const stored = new Engine(root)
  assert.equal(stored.db.current, original)
  assert.equal(stored.db.tasks.find((row) => row.id === next)?.draft, '乙的草稿')
  await assert.rejects(e.request({ action: 'send', id: next, value: '乙的草稿' }), /任务已切换/)
  for (const value of ['', '不同的内容']) {
    await assert.rejects(e.request({ action: 'send', id: original, value }), /草稿有变化/)
  }
  assert.equal(t.draft, '甲的草稿')
  assert.equal(e.db.tasks.find((row) => row.id === next)?.draft, '乙的草稿')
  assert(e.db.tasks.every((row) => row.runs.length === 0))
})
test('任务重命名，黑板结论在日志截断后保留、不会重复或覆盖外部修订，仅提示规则文件', (ctx) => {
  const { root, e, t, doTask } = setup(ctx)
  doTask('rename', '持久的接口约定')
  const r = {
    id: randomUUID(),
    state: '已完成',
    answer: '接口固定为 POST /orders，token=secret123456',
    provider: 'claude',
    time: '2026-12-25',
    prompt: '结论',
  } as Run
  t.runs.push(r, { ...r, id: randomUUID(), answer: '后'.repeat(17000) })
  e.sync(t)
  fs.writeFileSync(path.join(t.dir, 'AGENTS.md'), 'secret-rule')
  fs.writeFileSync(path.join(t.dir, 'CLAUDE.md'), 'private-directive')
  const before = e.detail(t)
  assert(!before.context.includes('POST /orders'))
  assert.deepEqual(before.rules, ['AGENTS.md', 'CLAUDE.md'])
  assert(!/secret-rule|private-directive/.test(before.context))
  doTask('pinAnswer', r.id)
  const restored = new Engine(root)
  const task = restored.db.tasks[0]
  assert.equal(task.title, '持久的接口约定')
  const context = restored.detail(task).context
  assert.match(context, /POST \/orders/)
  assert(!context.includes('secret123456'))
  assert.throws(() => doTask('pinAnswer', r.id), /已在黑板/)
  const file = path.join(e.board(t), 'issue.md')
  fs.writeFileSync(file, '外部编辑')
  assert.throws(() => doTask('pinAnswer', r.id), /外部改动/)
  assert.equal(fs.readFileSync(file, 'utf8'), '外部编辑')
})
test('带错误修复只生成草稿，保留原文、脱敏日志且不能引用过期结果', (ctx) => {
  const { e, t, doTask } = setup(ctx)
  fs.writeFileSync(path.join(t.dir, 'case.test.js'), '// test')
  const d = e.detail(t)
  t.test = {
    command: 'node --test',
    version: d.version,
    state: '失败',
    output: 'test failed password=abcdef1234',
  }
  const old = t.draft
  doTask('fixTests', old, d.version)
  assert(t.draft.startsWith(old))
  assert(t.draft.includes('test failed'))
  assert(!t.draft.includes('abcdef1234'))
  assert.equal(t.runs.length, 0)
  assert.throws(() => doTask('fixTests', old, d.version), /草稿/)
  fs.writeFileSync(path.join(t.dir, 'case.test.js'), '// changed')
  assert.throws(() => doTask('fixTests', t.draft, d.version), /变化/)
})
test('只对明确的快捷问答省略工作树，混合开发仍隔离', () => {
  for (const x of [
    '请解释下这个项目',
    '梳理下目前开发进度如何 跟竞品有那些改动',
    '先给我讲讲方案，暂时不要动代码',
    '方案 B 呢',
    '开发进度如何？',
    '修改了哪些文件',
    '实现这个需要多少时间？',
    '写一份方案',
    '如何理解现有重试机制？',
    '介绍代码结构',
    '分账结果对吗',
    '你好',
    'Explain this project',
    'How to fix the layout?',
  ])
    assert(questionOnly(x), x)
  for (const x of [
    '新建一个页面',
    '加一个导出账单按钮',
    '解释方案，然后修改实现',
    '检查下，顺便改掉 bug',
    '把 README 改成中文',
    '帮我跑测试',
    '帮我修改 app.ts，可以吗？',
    '帮我调整样式好吗？',
    'Can you add a test?',
    'Claude 写代码，Google 评审',
  ])
    assert(!questionOnly(x), x)
})
test('权限下拉与执行共用同一判断，明确的只读要求优先于本轮可写', () => {
  for (const [text, automatic, restricted] of [
    ['只读检查升级流程', false, true],
    ['帮我检查这个变更', false, false],
    ['打包 Windows 版本', true, false],
    ['修复升级脚本，不要修改文件', false, true],
    ['Claude 实现，Google 评审，别改代码', true, false],
    ['\n   Read-only: check version  \n', false, true],
  ] as const) {
    for (const access of [undefined, 'read', 'write'] as const) {
      const allowed = access === 'read' ? false : access === 'write' ? !restricted : automatic
      assert.deepEqual(editPermission(text, access), { automatic, restricted, allowed }, text)
      assert.equal(canWrite(text, access), allowed, text)
      assert.equal(questionOnly(text), !automatic, text)
    }
  }
})
test('无首提交的 Git 项目仍可以查看上下文', (ctx) => {
  const root = temp(ctx),
    repo = path.join(root, 'repo')
  fs.mkdirSync(repo)
  git(repo, 'init', '-b', 'main')
  fs.writeFileSync(path.join(repo, 'note.txt'), 'hello')
  const e = new Engine(root)
  e.handle({ action: 'add', value: repo })
  const t = e.newTask(e.db.projects[0].id, 'test', '', '')
  e.handle({ action: 'ref', id: t.id, value: 'note.txt' })
  const d = e.detail(t)
  assert.equal(d.warning, '')
  assert.match(d.context, /hello/)
})
test('Windows 路径按搜索目录和 exe/cmd/bat 顺序解析，不搜索当前目录', async (ctx) => {
  const dir = String.raw`C:\Program Files\Node`
  assert.deepEqual(
    executables('npm', ['.', '"' + dir + '"', dir], true),
    ['exe', 'cmd', 'bat'].map((s) => dir + '\\npm.' + s),
  )
  assert.deepEqual(executables('codex', ['/usr/local/bin', '.'], false), [
    '/usr/local/bin/codex',
  ])
  if (process.platform === 'win32') {
    const d = temp(ctx)
    for (const ext of ['cmd', 'bat']) {
      const script = path.join(d, 'cli with space.' + ext)
      fs.writeFileSync(script, '@echo off\r\necho %~1\r\n')
      assert.equal(
        (await commandOutput(script, ['--version'], { timeout: 3000 })).stdout.trim(),
        '--version',
      )
    }
  }
})
test('慢版本探测不阻塞草稿，后发请求优先', async (ctx) => {
  if (process.platform === 'win32') return
  const { root, e, t } = setup(ctx)
  const fake = (name: string, ms: number) => {
    const f = path.join(root, name)
    fs.writeFileSync(
      f,
      "#!/usr/bin/env node\nsetTimeout(()=>console.log('" + name + "')," + ms + ')',
      { mode: 0o700 },
    )
    return f
  }
  const query = (value: string) => e.request({ action: 'pin', provider: 'codex', value })
  const slow = query(fake('slow', 700))
  const fast = query(fake('fast', 1))
  assert.equal(await e.request({ action: 'draft', id: t.id, value: '继续输入' }), 'saved')
  assert.equal(t.draft, '继续输入')
  await Promise.all([slow, fast])
  assert.equal(e.db.tools.codex.version, 'fast')
})
test('清理只处理测试缓存并保留最近的应用，拒绝伪造路径、外链、正式数据和任务', (ctx) => {
  const root = temp(ctx)
  const touch = (name: string, value = '') => {
    const f = path.join(root, name)
    fs.mkdirSync(path.dirname(f), { recursive: true })
    fs.writeFileSync(f, value)
  }
  for (const name of [
    'desktop',
    'smoke-9999999',
    'smoke-9999999-abc2ab12',
    'smoke-' + process.pid + '-12345678',
    'not-smoke-123',
  ]) {
    touch(name + '/state.json', '{}')
    touch(name + '/sessionData/Cache/item')
    touch(name + '/tasks/demo')
  }
  if (process.platform !== 'win32')
    fs.symlinkSync(
      path.join(root, 'desktop/sessionData/Cache'),
      path.join(root, 'smoke-9999999/sessionData/GPUCache'),
    )
  const planned = clean(root, false)
  assert.deepEqual(
    planned.sort(),
    ['smoke-9999999-abc2ab12', 'smoke-9999999']
      .map((name) => path.join(root, name, 'sessionData/Cache'))
      .sort(),
  )
  assert(fs.existsSync(planned[0]))
  clean(root, true)
  assert(!fs.existsSync(planned[0]))
  for (const name of [
    'desktop/sessionData/Cache/item',
    'not-smoke-123/sessionData/Cache/item',
    'smoke-' + process.pid + '-12345678/sessionData/Cache/item',
    'smoke-9999999/state.json',
    'smoke-9999999/tasks/demo',
  ])
    assert(fs.existsSync(path.join(root, name)))
  const app = (i: number) => 'prior-170000000000' + i + '.app'
  for (const i of [1, 2, 3]) touch(app(i) + '/Contents/Resources/app/blackboard-build', 'local')
  touch(app(3) + '/custom-file')
  touch(app(4) + '/Contents/Resources/app/blackboard-build', 'foreign')
  assert.deepEqual(oldBuilds(root), [path.join(root, app(1))])
})

test('探测超时不等待持有管道的子进程，超大输出直接停止', async () => {
  if (process.platform === 'win32') return
  const command =
    "require('node:child_process').spawn(process.execPath,['-e','setTimeout(()=>{},4000)'],{stdio:'inherit'}).unref()"
  await assert.rejects(
    commandOutput(process.execPath, ['-e', command], { timeout: 450 }),
    /超时/,
  )
  await assert.rejects(
    commandOutput(process.execPath, ['-e', "process.stdout.write('a'.repeat(1100000))"], {
      timeout: 4000,
    }),
    /输出过长/,
  )
})

test('带引号和下划线的 JSON 凭据不会原样进入黑板或修复草稿', () => {
  const log = JSON.stringify({
    token: 'fixture_private_token',
    password: 'fixture_private_password',
    apiKey: 'fixture_private_key',
    access_token: 'secret with spaces',
    client_secret: 'another_secret',
  })
  assert.deepEqual(Object.values(JSON.parse(redact(log))), Array(5).fill('[已隐藏]'))
  assert(!redact("api-key='abc def'").includes('abc'))
  assert.equal(redact(log), redact(redact(log)))
})
test('桌面手动测试只运行已显示的计划，即使 Git 忽略了锁文件且文件大小和时间未变', async (ctx) => {
  const { e, t } = setup(ctx)
  const put = (file: string, content: string) =>
    fs.writeFileSync(path.join(t.dir, file), content)
  put('.gitignore', 'node_modules/\npackage-lock.json\npnpm-lock.yaml\n')
  put('package.json', JSON.stringify({ scripts: { test: 'node --test' } }))
  const initial = e.detail(t)
  assert(initial.testKey)
  const attempt = (testKey?: string, version = initial.version) =>
    e.request({ action: 'test', id: t.id, version, testKey })
  const unchanged = structuredClone(t.events)
  await assert.rejects(attempt(), /变化/)
  const lock = path.join(t.dir, 'package-lock.json')
  put('package-lock.json', '{"v":1}')
  const first = e.detail(t)
  assert.equal(initial.version, first.version)
  await assert.rejects(attempt(initial.testKey), /变化/)
  const timestamp = fs.statSync(lock)
  put('package-lock.json', '{"v":2}')
  fs.utimesSync(lock, timestamp.atime, timestamp.mtime)
  const rewritten = e.detail(t)
  assert.equal(first.version, rewritten.version)
  assert.notEqual(first.testKey, rewritten.testKey)
  await assert.rejects(attempt(first.testKey), /变化/)
  fs.renameSync(lock, path.join(t.dir, 'pnpm-lock.yaml'))
  const switched = e.detail(t)
  assert.equal(switched.version, initial.version)
  assert.equal(switched.testPlan?.command, 'pnpm test')
  await assert.rejects(attempt(rewritten.testKey), /变化/)
  put('new.test.js', '// changed\n')
  await assert.rejects(attempt(switched.testKey), /变化/)
  assert.equal(t.test, undefined)
  assert.equal(e.stops.size, 0)
  assert.deepEqual(t.events, unchanged)
})

test('已通过 npm 后换成 pnpm，不得用旧绿灯、旧依赖或人工确认提交', async (ctx) => {
  const { e, t, doTask } = setup(ctx)
  const put = (file: string, content: string) =>
    fs.writeFileSync(path.join(t.dir, file), content)
  put('.gitignore', 'node_modules/\npnpm-lock.yaml\n')
  put('package.json', JSON.stringify({ scripts: { test: 'node --test' } }))
  put('sample.test.js', "require('node:test')('ok',()=>{})\n")
  const check = async () => {
    doTask('test', '', e.detail(t).version)
    for (let i = 0; i < 300 && e.stops.size; i++) await delay(30)
    assert.equal(e.stops.size, 0)
    return t.test!
  }
  const before = e.detail(t)
  assert.equal((await check()).state, '通过', t.test?.output)
  // Even an ignored root lock can change the command without changing the Git diff.
  put('pnpm-lock.yaml', 'lockfileVersion: 9.0\n')
  const after = e.detail(t)
  assert.equal(before.version, after.version)
  assert.equal(after.testPlan?.command, 'pnpm test')
  assert.equal(t.test?.state, '已过期')
  assert(!after.canBorrow)
  assert.throws(() => doTask('deliver', '', after.version), /项目测试/)
  assert.throws(() => doTask('test', 'dependencies', after.version), /变化/)
  fs.mkdirSync(path.join(t.dir, 'node_modules'))
  put('node_modules/.package-lock.json', '{}')
  assert((await check()).missingDependency)
  put('yarn.lock', '')
  const blocked = await check()
  assert(blocked.unavailable)
  assert.match(blocked.output, /冲突/)
  assert.throws(() => doTask('confirmTest', '', blocked.version), /重新测试/)
  assert.throws(() => doTask('deliver', '', blocked.version), /项目测试/)
  assert(!t.commit)
})

test('临时依赖回收完成前不发布或保存通过，停止与回收失败都不能交付', async (ctx) => {
  const { e, t, root, doTask } = setup(ctx)
  const src = e.db.projects[0].path
  for (const dir of [src, t.dir]) {
    fs.writeFileSync(path.join(dir, 'package.json'), '{"scripts":{"test":"node --test"}}\n')
    fs.writeFileSync(path.join(dir, 'package-lock.json'), '{"lockfileVersion":3}\n')
  }
  fs.mkdirSync(path.join(src, 'node_modules'))
  fs.writeFileSync(
    path.join(t.dir, 'demo.test.cjs'),
    "require('node:test')('real-case',()=>{})\n",
  )
  const remove = fs.promises.rm
  const version = e.detail(t).version
  for (const mode of ['pass', 'stop', 'fail', 'stop-fail']) {
    let release!: () => void
    let pending = false
    const resume = new Promise<void>((resolve) => (release = resolve))
    const lock = ctx.mock.method(
      fs.promises,
      'rm',
      async (f: fs.PathLike, options?: fs.RmOptions) => {
        const name = String(f)
        if (path.dirname(name) === root && path.basename(name).startsWith('test-deps-')) {
          pending = true
          await resume
          if (mode.endsWith('fail')) throw Error('fixture-cleanup')
        }
        return remove(f, options)
      },
    )
    try {
      doTask('test', 'dependencies', version)
      for (let i = 0; !pending && e.stops.size && i < 300; i++) await delay(50)
      assert(pending, t.test?.output)
      const current = e.snapshot().tasks[0]
      assert('test' in current)
      assert.equal(current.test?.state, '测试中')
      assert.equal(t.test?.evidence, undefined)
      doTask('draft', '清理期间的草稿 ' + mode)
      e.flushDrafts()
      const saved = JSON.parse(fs.readFileSync(e.file, 'utf8')).tasks[0]
      assert.equal(saved.test.state, '测试中')
      assert.equal(saved.draft, t.draft)
      assert.throws(() => doTask('deliver', '', version), /正在执行/)
      if (mode.startsWith('stop')) doTask('stop')
    } finally {
      release()
      for (let i = 0; e.stops.size && i < 300; i++) await delay(30)
      lock.mock.restore()
    }
    assert.equal(e.stops.size, 0)
    assert(!fs.existsSync(path.join(t.dir, 'node_modules')))
    const actual = t.test!
    assert.match(actual.output, /real-case/)
    if (mode === 'pass') {
      assert.equal(actual.state, '通过')
      assert.equal(actual.evidence?.counts, '1/1')
      continue
    }
    assert.equal(actual.state, mode.startsWith('stop') ? '已停止' : '失败')
    assert.equal(actual.evidence, undefined)
    if (mode.endsWith('fail')) assert.match(actual.output, /用例通过.*清理.*fixture-cleanup/)
    if (mode.startsWith('stop')) assert.match(actual.output, /已手动停止/)
    assert.throws(() => doTask('deliver', '', version), /测试/)
  }
})

test('真实 npm test 可按需使用临时依赖副本，不污染原项目也不泄漏环境文件', async (ctx) => {
  const { e, t, root, doTask } = setup(ctx)
  const src = e.db.projects[0].path
  function put(dir: string, f: string, data: string) {
    const name = path.join(dir, f)
    fs.mkdirSync(path.dirname(name), { recursive: true })
    fs.writeFileSync(name, data)
  }
  for (const dir of [src, t.dir]) {
    put(
      dir,
      'package.json',
      JSON.stringify({
        name: 'desk-fixture',
        private: true,
        scripts: { test: 'node --test' },
        dependencies: { 'test-value': '1.0.0' },
      }),
    )
    put(
      dir,
      'package-lock.json',
      JSON.stringify({
        name: 'desk-fixture',
        lockfileVersion: 3,
        packages: {},
      }),
    )
  }
  put(src, 'node_modules/test-value/index.js', 'module.exports=42\n')
  put(src, 'node_modules/test-value/package.json', '{"name":"test-value","version":"1.0.0"}')
  put(src, 'node_modules/test-value/.env.local', 'INTERNAL=fake')
  put(src, '.env.local', 'INTERNAL=fake')
  put(
    t.dir,
    'deps.test.js',
    [
      "const fs=require('node:fs'),assert=require('node:assert/strict')",
      "require('node:test')('assert private dependency',()=>{",
      "assert.equal(require('test-value'),42)",
      "assert(!fs.existsSync('node_modules/test-value/.env.local'))",
      "assert(!fs.existsSync('.env.local'))",
      "fs.writeFileSync('node_modules/test-value/index.js','changed by test')",
      '})',
    ].join('\n'),
  )
  const check = async (mode: string) => {
    doTask('test', mode, e.detail(t).version)
    for (let i = 0; i < 300 && e.stops.size; i++) await delay(30)
    assert.equal(e.stops.size, 0)
    return t.test!
  }
  put(src, 'node_modules/.modules.yaml', 'packageManager: pnpm')
  assert(!e.detail(t).canBorrow)
  fs.unlinkSync(path.join(src, 'node_modules/.modules.yaml'))
  assert.equal(e.detail(t).canBorrow, true)
  const failed = await check('')
  assert.equal(failed.state, '失败')
  assert.match(failed.output, /Cannot find module 'test-value'/)
  assert.equal(e.detail(t).borrowHint, 'test-value')
  assert.equal(failed.exitCode, 1)
  assert(!failed.missingDependency)
  put(src, 'package-lock.json', '{"lockfileVersion":2}')
  assert(!e.detail(t).borrowHint)
  put(src, 'package-lock.json', fs.readFileSync(path.join(t.dir, 'package-lock.json'), 'utf8'))
  assert.equal(e.detail(t).borrowHint, 'test-value')
  const result = await check('dependencies')
  assert(!e.detail(t).borrowHint)
  assert.equal(result.state, '通过', result.output)
  assert(result.localDependencies)
  assert(!fs.existsSync(path.join(t.dir, 'node_modules')))
  assert(!fs.readdirSync(root).some((x) => x.startsWith('test-deps-')))
  assert.equal(
    fs.readFileSync(path.join(src, 'node_modules/test-value/index.js'), 'utf8'),
    'module.exports=42\n',
  )
  if (process.platform !== 'win32') {
    fs.symlinkSync(src, path.join(src, 'node_modules/vendor'))
    assert.match((await check('dependencies')).output, /外部链接/)
    assert(!fs.existsSync(path.join(t.dir, 'node_modules')))
  }
  put(t.dir, 'package-lock.json', '{"lockfileVersion":2}')
  assert(!e.detail(t).canBorrow)
  assert.throws(() => doTask('test', 'dependencies', e.detail(t).version), /变化/)
})

test('未改动的 Windows 构建允许轮换，含用户文件或变更的目录不覆盖', (ctx) => {
  const root = temp(ctx),
    resources = path.join(root, 'resources/app')
  fs.mkdirSync(resources, { recursive: true })
  fs.writeFileSync(path.join(resources, 'blackboard-build'), 'local')
  fs.writeFileSync(path.join(root, '.build-inventory'), fingerprint(root))
  assert(managed(root, false))
  fs.writeFileSync(path.join(resources, 'notes.txt'), 'extra data')
  assert(!managed(root, false))
})

test('保护未就绪时仅读取所选对话，旧版索引也不迁移，不导出隐藏上下文', (ctx) => {
  const dir = temp(ctx)
  const file = path.join(dir, 'state.json')
  assert.deepEqual(savedText(file, '保护未就绪'), { reason: '保护未就绪', items: [], text: '' })
  const state = {
    projects: [{ id: 'p', name: '计划' }],
    current: '2',
    tasks: ['1', '2'].map((id) => ({
      id,
      pid: 'p',
      title: '任务' + id,
      draft: '草稿' + id,
      board: '记录' + id,
      runs: [
        {
          id: 'u',
          state: '已完成',
          dispatch: { id: 'd', message: '问题' + id },
          answer: '答复' + id,
          provider: 'codex',
          context: '隐藏的上下文',
          prompt: '内部指令',
        },
        {
          id: 'v',
          state: '已完成',
          dispatch: { id: 'd', message: '问题' + id },
          answer: '补充' + id,
          provider: 'google',
          prompt: '另一个内部指令',
        },
      ],
    })),
  }
  const raw = JSON.stringify(state)
  fs.writeFileSync(file, raw)
  const saved = savedText(file, '保护未就绪')
  assert.equal(saved.current, '2')
  assert.equal(saved.items.length, 2)
  assert.match(saved.text, /草稿2[\s\S]*记录2[\s\S]*问题2[\s\S]*答复2[\s\S]*补充2/)
  assert(!/答复1|隐藏|指令/.test(saved.text))
  assert.equal(saved.text.split('问题2').length, 2)
  assert.match(savedText(file, '', '1').text, /答复1/)
  assert.deepEqual(fs.readdirSync(dir), ['state.json'])
  assert.equal(fs.readFileSync(file, 'utf8'), raw)
})

test('保护未就绪时损坏的历史保留草稿，索引损坏能区分于空任务', (ctx) => {
  const dir = temp(ctx)
  const file = path.join(dir, 'state.json')
  const task = {
    id: '1',
    title: '保留',
    draft: '后续要求',
    history: { runs: 1, digest: '0'.repeat(64), status: '已完成', provider: 'codex' },
  }
  fs.writeFileSync(file, JSON.stringify({ historyVersion: 1, projects: [], tasks: [task] }))
  const result = savedText(file, '未就绪')
  assert.match(result.text, /后续要求[\s\S]*无法读取这份对话/)
  fs.writeFileSync(file, '{')
  assert.match(savedText(file, '未就绪').text, /无法读取任务列表/)
  assert.equal(fs.readFileSync(file, 'utf8'), '{')
})

test('便携版发行清单拒绝构建前混入的杂文件、凭据及个人内容', (ctx) => {
  const { allowed, inventory } = require('../scripts/portable.cjs')
  for (const name of [
    '.env',
    '.local-data/desktop/state.json',
    'resources/app/.git/config',
    'resources/app/out/main/token.txt',
    'resources/app/out/main/Blackboard.Job.exe.bak',
    'resources/app/out/main/Blackboard.Job.ps1',
    'resources/app/out/main/other.exe',
    'locales/../test.pak',
    'resources/app/out/renderer/assets/user.js',
    'resources/app/out/renderer/assets/index-x.js.map',
    'resources/notes.md',
  ])
    assert(!allowed(name), name)
  assert(allowed('resources/app/out/renderer/assets/index-M_0-1.js'))
  assert(allowed('resources/app/out/main/Blackboard.Job.exe'))
  assert(allowed('locales/zh-CN.pak'))
  const root = temp(ctx)
  fs.mkdirSync(path.join(root, 'resources/app'), { recursive: true })
  fs.writeFileSync(path.join(root, 'resources/app/blackboard-build'), 'local')
  fs.writeFileSync(path.join(root, 'private.txt'), 'local-only')
  fs.writeFileSync(path.join(root, '.build-inventory'), fingerprint(root))
  assert(managed(root, false))
  assert.throws(() => inventory(root), /未列入发行清单/)
  fs.mkdirSync(path.join(root, '.local-data'))
  assert.throws(() => inventory(root), /个人数据/)
})

test('分块校验与旧版构建指纹一致，覆盖非整块文件及末尾变化', (ctx) => {
  const { createHash } = require('node:crypto')
  const { fileDigest } = require('../scripts/cleanup.cjs')
  const root = temp(ctx)
  const binary = Buffer.alloc(1024 * 1024 + 31, 0x4a)
  const name = 'Blackboard.exe'
  const exe = path.join(root, name)
  fs.writeFileSync(exe, binary)
  const old = createHash('sha256').update(binary).digest()
  assert.deepEqual(fileDigest(exe), old)
  const previous = createHash('sha256').update(JSON.stringify(name)).update(old).digest('hex')
  assert.equal(fingerprint(root), previous)
  binary[binary.length - 1] = 0x21
  fs.writeFileSync(exe, binary)
  assert.notEqual(fingerprint(root), previous)
})

test('构建逐文件复制中文空格和空目录，保留字节及权限，拒绝覆盖和递归复制自身', (ctx) => {
  const { copyTree } = require('../scripts/copy-tree.cjs')
  const root = temp(ctx)
  const source = path.join(root, '原始 文件')
  const target = path.join(root, '输出 文件')
  fs.mkdirSync(path.join(source, '空 目录'), { recursive: true })
  const name = '图表 🖥️.bin'
  const data = Buffer.from([0, 13, 10, 0x80, 0xff])
  fs.writeFileSync(path.join(source, name), data, { mode: 0o755 })
  copyTree(source, target)
  assert.deepEqual(fs.readdirSync(root).sort(), ['原始 文件', '输出 文件'].sort())
  assert.deepEqual(fs.readdirSync(path.join(target, '空 目录')), [])
  assert.deepEqual(fs.readFileSync(path.join(target, name)), data)
  assert.equal(
    fs.statSync(path.join(target, name)).mode,
    fs.statSync(path.join(source, name)).mode,
  )
  assert.throws(() => copyTree(source, target), /不覆盖/)
  assert.throws(() => copyTree(source, path.join(source, '嵌套')), /源目录内/)
  assert(!fs.existsSync(path.join(source, '嵌套')))
})

test('构建只复制普通独立文件，不沿目录链接或硬链接带入外部内容', (ctx) => {
  const { copyTree } = require('../scripts/copy-tree.cjs')
  const root = temp(ctx)
  const external = path.join(root, 'outside')
  const source = path.join(root, 'source')
  fs.mkdirSync(source)
  fs.mkdirSync(external)
  fs.writeFileSync(path.join(external, 'private'), 'private')
  fs.linkSync(path.join(external, 'private'), path.join(source, 'linked'))
  assert.throws(() => copyTree(source, path.join(root, 'output')), /链接/)
  fs.unlinkSync(path.join(source, 'linked'))
  fs.symlinkSync(
    external,
    path.join(source, 'alias'),
    process.platform === 'win32' ? 'junction' : 'dir',
  )
  assert.throws(() => copyTree(source, path.join(root, 'output')), /链接/)
  assert.deepEqual(fs.readdirSync(path.join(root, 'output')), [])
})
