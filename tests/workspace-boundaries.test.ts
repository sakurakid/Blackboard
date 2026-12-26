import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import fs from 'node:fs'
import path from 'node:path'
import { Engine } from '../src/main/engine'
import { NativeWork } from '../src/main/native-work'
import { resolveOutput } from '../src/main/outputs'
import { beginChanges, changes, git, gitFetch, read, validatePath } from '../src/main/workspace'
import type { Run } from '../src/shared'

function fixture(ctx: TestContext) {
  const base = path.resolve('.local-data/checks')
  fs.mkdirSync(base, { recursive: true })
  const root = fs.mkdtempSync(path.join(base, 'delivery-files-'))
  ctx.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const engine = new Engine(root)
  engine.handle({ action: 'sample' })
  const task = engine.db.tasks[0]
  const repo = engine.db.projects[0].path
  git(repo, 'config', 'user.name', 'Desk QA')
  git(repo, 'config', 'user.email', 'test@example.invalid')
  git(repo, 'config', 'commit.gpgsign', 'false')
  const detail = () => engine.detail(task)
  const call = (action: string, version: string) => engine.handle({ id: task.id, action, version })
  const output = (value: string) => resolveOutput(root, engine.db, { value, id: task.id })
  return { root, repo, engine, task, detail, call, output }
}
function put(dir: string, file: string, data: string | Buffer) {
  const full = path.join(dir, file)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, data)
  return full
}

test('并行工作树中的开发配置与 200 KB 锁文件可测试提交，大文件内容不进入预览或模型上下文', async (ctx) => {
  const { repo, engine, task, detail, call, output } = fixture(ctx)
  const work = new NativeWork(engine, task)
  const run = { id: randomUUID(), state: '已完成', mode: '修改', native: true } as Run
  const checkout = work.open(run, true, [])
  const workflow = '.github/workflows/ci.yml'
  const lock = 'package-lock.json'
  const lockText = (letter: string) => JSON.stringify({ sample: letter.repeat(200000) }) + '\n'
  put(checkout, lock, lockText('a'))
  put(checkout, workflow, 'name: CI\n')
  put(
    checkout,
    'ok.test.mjs',
    "import test from 'node:test';test('lockfile',()=>JSON.parse(readFileSync('package-lock.json','utf8')))\nimport {readFileSync} from 'node:fs'\n",
  )
  work.finish(run, 'write', [])
  work.flush()
  task.runs.push(run)
  const previews = engine.inspect(run.id).changes[run.id]
  task.runs.pop()
  assert.match(previews.find((c) => c.path === lock)!.diff, /大文件/)
  assert.equal(output(workflow).kind, 'text')
  assert.equal(read(task.dir, workflow), 'name: CI\n')
  assert.throws(() => read(task.dir, lock), /100 KB/)
  const current = detail()
  assert.equal(current.warning, '')
  assert.equal(current.changes.find((c) => c.path === workflow)?.kind, 'A')
  assert.equal(current.changes.find((c) => c.path === lock)?.omitted, true)
  assert.equal(current.changes.find((c) => c.path === lock)?.kind, 'A')
  assert.match(current.context, /package-lock\.json/)
  assert(!current.context.includes('a'.repeat(50)))
  const runTests = async (version: string) => {
    call('test', version)
    for (let n = 0; n < 300 && engine.stops.size; n++) await delay(30)
    assert.equal(task.test?.state, '通过', task.test?.output)
  }
  await runTests(current.version)
  put(task.dir, lock, lockText('b'))
  const newer = detail()
  assert.notEqual(current.version, newer.version)
  assert.equal(task.test?.state, '已过期')
  assert.throws(() => call('deliver', current.version), /变化/)
  assert.throws(() => call('deliver', newer.version), /项目测试/)
  await runTests(newer.version)
  call('deliver', newer.version)
  assert(task.commit)
  assert.equal(git(repo, 'show', task.commit + ':' + lock), lockText('b'))
  assert.equal(git(repo, 'rev-parse', 'HEAD').trim(), task.head)
  assert.equal(detail().committed?.find((c) => c.path === lock)?.omitted, true)
  assert(!detail().context.includes('b'.repeat(50)))
  beginChanges(task)
  put(task.dir, lock, '{}\n')
  const replacement = changes(task).find((c) => c.path === lock)
  assert.equal(replacement?.kind, 'M')
  assert(replacement?.omitted)
  fs.unlinkSync(path.join(task.dir, lock))
  const removed = changes(task).find((c) => c.path === lock)
  assert.equal(removed?.kind, 'D')
  assert(removed?.omitted)
})

test('开发点文件可预览，凭据、隐藏目录、硬链接和二进制内容不可提交或作为引用', (ctx) => {
  const { root, task, output } = fixture(ctx)
  const approved = [
    '.editorconfig',
    '.eslintrc',
    '.eslintrc.cjs',
    '.prettierrc.json',
    '.vscode/settings.json',
    '.github/workflows/检查.yml',
  ]
  for (const file of approved) {
    put(task.dir, file, '{}\n')
    assert.equal(output(file).kind, 'text')
    assert.equal(read(task.dir, file), '{}\n')
  }
  const rejected = [
    '.git/config',
    '.npmrc',
    '.env',
    '.env.local',
    'src/x.env',
    '.github/.env.prod',
    'id_ed25519',
    'ssh/id_rsa',
    'key.p12',
    'secrets.yml',
    'token.json',
    'credentials.json',
    '.hidden/data',
    'node_modules/x/a.txt',
    '../source',
  ]
  for (const file of rejected) {
    assert.throws(() => validatePath(file))
    assert.throws(() => output(file))
  }
  const outside = put(root, 'sensitive-source.txt', 'PRIVATE_MARKER')
  fs.linkSync(outside, path.join(task.dir, 'visible.txt'))
  put(task.dir, '.vscode/.env.local', 'PRIVATE_MARKER')
  put(task.dir, 'invalid.bin', Buffer.alloc(210000))
  for (const file of ['visible.txt', '.vscode/.env.local', 'invalid.bin']) {
    assert.throws(() => read(task.dir, file))
  }
  const list = changes(task)
  assert(!JSON.stringify(list).includes('PRIVATE_MARKER'))
  for (const f of approved) assert.equal(list.find((c) => c.path === f)?.kind, 'A', f)
  for (const f of ['visible.txt', '.vscode/.env.local', 'invalid.bin'])
    assert.equal(list.find((c) => c.path === f)?.kind, '?', f)
})

test('本地 fetch 可异步更新远端引用，主仓库和关联工作树均禁用自定义钩子', async (ctx) => {
  const { root, repo, task } = fixture(ctx)
  const mirror = path.join(root, 'mirror')
  fs.mkdirSync(mirror)
  git(mirror, 'init', '-b', 'main')
  git(mirror, 'remote', 'add', 'origin', repo)
  for (const dir of [repo, task.dir])
    assert.equal(git(dir, 'config', '--get', 'core.hooksPath').trim(), '/dev/null')
  await gitFetch(mirror)
  assert.equal(git(mirror, 'rev-parse', 'refs/remotes/origin/main'), git(repo, 'rev-parse', 'HEAD'))
})
