import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { Engine } from '../src/main/engine'
import { git, proposalKey, hash } from '../src/main/workspace'
import { sources } from '../src/main/suggestions'
import { suggestion } from './legacy-proposal'

const root = path.resolve('.local-data/checks')
fs.mkdirSync(root, { recursive: true })
function fixture() {
  const engine = new Engine(fs.mkdtempSync(path.join(root, 'workflow-')))
  engine.handle({ action: 'sample' })
  const t = engine.db.tasks[0]
  const call = (action: string, value = '', version?: string) =>
    engine.handle({ id: t.id, action, value, version })
  const detail = () => engine.detail(t)
  const write = (name: string, v: string) => fs.writeFileSync(path.join(t.dir, name), v)
  const read = (name: string) => fs.readFileSync(path.join(t.dir, name), 'utf8')
  const wait = async () => {
    for (let i = 0; i < 250 && engine.stops.size; i++) await delay(35)
    assert.equal(engine.stops.size, 0)
  }
  return { engine, t, call, detail, write, read, wait }
}

test('多选追加和去重，拒绝未授权路径及重复响应，预览后变化则整批不写', () => {
  const { engine, t, call, write, read, detail } = fixture()
  write('second.js', 'before\n')
  call('addRefs', JSON.stringify(['rotation.ts', 'second.js']))
  assert.deepEqual(t.refs, ['rotation.ts', 'second.js'])
  assert.throws(() => call('addRefs', JSON.stringify(['../other'])))
  const before = sources(t)
  const parse = (paths: string[]) =>
    suggestion(
      JSON.stringify({
        summary: 'summary',
        files: paths.map((path) => ({ path, content: 'after\n' })),
      }),
      before,
    )
  assert.throws(() => parse(['other.js']))
  assert.throws(() => parse(['second.js', 'second.js']))
  assert.throws(() => parse(['../secret']))
  t.proposal = parse(['rotation.ts', 'second.js']).proposal
  t.runs.push({
    id: t.id,
    provider: 'codex',
    account: 'local',
    model: 'cli',
    mode: '修改',
    prompt: 'update',
    context: detail().context,
    answer: 'summary（建议待确认）',
    time: 'now',
    state: '已完成',
  })
  engine.save()
  const key = proposalKey(t.proposal)
  assert.equal(proposalKey(new Engine(engine.root).db.tasks[0].proposal), key)
  assert.throws(() => call('apply', '', hash(t.proposal!.diff)))
  write('second.js', 'external')
  assert.throws(() => call('apply', '', key), /拒绝覆盖/)
  assert.equal(read('rotation.ts'), before.get('rotation.ts'))
  write('second.js', 'before\n')
  call('apply', '', key)
  for (const file of t.refs!) assert.equal(read(file), 'after\n')
  call('removeRef', 'rotation.ts')
  assert.equal(t.ref, 'second.js')
  assert(detail().context.includes('diff --git a/rotation.ts'))
  call('includeDiff', 'no')
  assert(!detail().context.includes('diff --git a/rotation.ts'))
  assert(!detail().context.includes('引用文件 rotation.ts'))
})

test('项目测试失败拦截提交，失败输出可选，变更使旧测试失效，重测通过再提交', async () => {
  const { engine, t, call, write, detail, wait } = fixture()
  const run = async () => {
    call('test', '', detail().version)
    await wait()
  }
  function review() {
    const d = detail()
    for (const c of d.changes) if (!t.seen.includes(c.key)) call('mark', c.key, d.version)
    call('check', '', d.version)
    return d.version
  }
  write('one.test.mjs', "console.log('fixture_'+'output'); process.exitCode=1")
  await run()
  assert.equal(t.test?.state, '失败')
  assert(!detail().context.includes('fixture_output'))
  call('includeOutput', 'yes')
  assert(detail().context.includes('fixture_output'))
  const rejected = review()
  assert.throws(() => call('commit', '', rejected), /项目测试/)
  const good = "import test from 'node:test';test('ok',()=>{})\n"
  write('one.test.mjs', good)
  assert.throws(() => call('test', '', rejected), /变化/)
  await run()
  assert.equal(t.test?.state, '通过')
  write('one.test.mjs', good + '// edit\n')
  const stale = review()
  assert.equal(t.test?.state, '已过期')
  assert.throws(() => call('commit', '', stale), /项目测试/)
  await run()
  git(t.dir, 'config', 'user.name', 'Desk QA')
  git(t.dir, 'config', 'user.email', 'test@example.invalid')
  call('commit', '', stale)
  assert(t.commit)
  assert.equal(new Engine(engine.root).db.tasks[0].test?.state, '通过')
})

test('执行中可停止测试，不能并发写入，重启不会伪报成功', async () => {
  const { engine, t, call, write, detail, wait } = fixture()
  write('one.test.mjs', 'setTimeout(()=>{},30000)')
  call('test', '', detail().version)
  assert.throws(() => call('send', '', hash(detail().context)), /正在执行/)
  assert.equal(new Engine(engine.root).db.tasks[0].test?.state, '已中断')
  call('stop')
  await wait()
  assert.equal(t.test?.state, '已停止')
})

test('位图可提交，同名同长度内容变化使已有测试与提交失效，伪造扩展名被拦截', async () => {
  const { t, call, detail, write, wait } = fixture()
  git(t.dir, 'config', 'user.name', 'Desk QA')
  git(t.dir, 'config', 'user.email', 'test@example.invalid')
  const logo = path.join(t.dir, 'logo.png')
  write('logo.png', 'not an image')
  assert.equal(detail().changes.find((c) => c.path === 'logo.png')?.kind, '?')
  const original = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
    'base64',
  )
  const changed = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  )
  assert.equal(original.length, changed.length)
  fs.writeFileSync(logo, original)
  write('ok.test.mjs', "import test from 'node:test';test('ok',()=>{})\n")
  const d = detail()
  assert.equal(d.changes.find((c) => c.path === 'logo.png')?.kind, 'A')
  call('test', '', d.version)
  await wait()
  assert.equal(t.test?.state, '通过')
  fs.writeFileSync(logo, changed)
  const next = detail()
  assert.notEqual(next.version, d.version)
  assert.equal(t.test?.state, '已过期')
  assert.throws(() => call('deliver', '', d.version), /变化/)
  assert.throws(() => call('deliver', '', next.version), /项目测试/)
  call('test', '', next.version)
  await wait()
  call('deliver', '', next.version)
  assert(t.commit)
  assert.equal(git(t.dir, 'rev-parse', 'HEAD:logo.png'), git(t.dir, 'hash-object', 'logo.png'))
  assert.equal(detail().committed?.find((c) => c.path === 'logo.png')?.kind, 'A')
})
