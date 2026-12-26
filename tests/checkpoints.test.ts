import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Run } from '../src/shared'
import { Engine } from '../src/main/engine'
import { NativeWork } from '../src/main/native-work'
import { git, hash, project } from '../src/main/workspace'
import { undo } from '../src/main/checkpoints'

const name = 'src/费用 test.txt'
function put(dir: string, file: string, text: string | Buffer) {
  const target = path.join(dir, file)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, text)
}
function fixture(ctx: TestContext) {
  const base = path.resolve('.local-data/checks')
  fs.mkdirSync(base, { recursive: true })
  const root = fs.realpathSync(fs.mkdtempSync(path.join(base, 'undo-')))
  ctx.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const repo = path.join(root, 'repo')
  put(repo, name, 'old\n')
  put(repo, 'deleted.txt', 'back\n')
  put(repo, '.gitignore', 'cache/\n')
  git(repo, 'init', '-b', 'main')
  git(repo, 'add', '.')
  git(
    repo,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=t@example.org',
    'commit',
    '--no-gpg-sign',
    '-m',
    'seed',
  )
  const home = path.join(root, 'engine')
  const engine = new Engine(home)
  const p = project(repo)
  engine.db.projects.push(p)
  const t = engine.newTask(p.id, '撤回测试', p.base, 'task-checkpoint')
  const dir = t.dir
  const at = (file: string) => path.join(dir, file)
  const write = (file: string, content: string | Buffer) => put(dir, file, content)
  const read = (file: string) => fs.readFileSync(at(file), 'utf8')
  const work = () => new NativeWork(engine, t)
  const change = (work: NativeWork, edit: (dir: string) => void, independent = false) => {
    const r = { id: randomUUID(), mode: '修改', state: '已完成', native: true } as Run
    edit(work.open(r, independent, []))
    work.finish(r, r.id, [])
  }
  const round = (edit: (dir: string) => void, group = randomUUID() as string) => {
    const w = work()
    change(w, edit)
    w.checkpoint(group)
    return t.undo!.id
  }
  return { home, engine, t, repo, dir, at, read, write, work, change, round }
}

test('单文件、剩余整轮均回到轮前版本，保留暂存内容、早先未提交改动、草稿及原仓库', (ctx) => {
  const { engine, t, repo, dir, at, read, write, round } = fixture(ctx)
  write(name, 'staged\n')
  git(dir, 'add', '--', name)
  write(name, 'prior edits\n')
  write('prior.txt', 'before')
  const index = git(dir, 'ls-files', '--stage')
  const original = git(dir, 'status', '--porcelain=v1', '-uall')
  t.draft = '保留草稿'
  const id = round(() => {
    write(name, 'new\n')
    fs.unlinkSync(at('deleted.txt'))
    write('docs/new file.txt', 'new file')
    write('prior.txt', 'changed')
  })
  t.test = { state: '通过', command: 'test', version: 'test', output: '' }
  t.verified = 'before'
  const restore = (version: string, value?: string) =>
    engine.handle({ action: 'undo', id: t.id, version, value })
  const effects = () =>
    Object.fromEntries(t.undo!.files.map((file, i) => [file, t.undo!.effects![i]]))
  assert.deepEqual(effects(), {
    [name]: 'revert',
    'prior.txt': 'revert',
    'deleted.txt': 'restore',
    'docs/new file.txt': 'remove',
  })
  restore(id, name)
  assert(t.restored?.retest)
  assert.deepEqual(effects(), {
    'prior.txt': 'revert',
    'deleted.txt': 'restore',
    'docs/new file.txt': 'remove',
  })
  assert.equal(read(name), 'prior edits\n')
  assert.equal(read('docs/new file.txt'), 'new file')
  assert.notEqual(t.undo!.id, id)
  assert.equal(t.test, undefined)
  assert.equal(t.verified, undefined)
  assert.throws(() => restore(id), /记录已变化/)
  assert.throws(() => restore(t.undo!.id, '../repo'), /不在本轮/)
  assert.throws(() => restore(t.undo!.id, name), /不在本轮/)
  restore(t.undo!.id)
  assert.equal(read('prior.txt'), 'before')
  assert.equal(read('deleted.txt'), 'back\n')
  assert(!fs.existsSync(at('docs/new file.txt')))
  assert.equal(t.undo, undefined)
  assert(t.restored?.retest)
  assert.equal(t.draft, '保留草稿')
  assert.deepEqual(
    t.restored?.files.slice().sort(),
    [name, 'prior.txt', 'deleted.txt', 'docs/new file.txt'].sort(),
  )
  assert.equal(git(dir, 'ls-files', '--stage'), index)
  assert.equal(git(dir, 'status', '--porcelain=v1', '-uall'), original)
  assert.equal(git(repo, 'status', '--porcelain'), '')
  assert.equal(git(dir, 'rev-parse', 'HEAD'), git(repo, 'rev-parse', 'HEAD'))
})

test('并行步骤及后继修改合为一轮，重启并清理悬空对象后仍可精确恢复', (ctx) => {
  const { home, engine, t, repo, dir, at, read, write, work, change } = fixture(ctx)
  write(name, 'mine\n')
  const w = work()
  change(w, (d) => put(d, name, 'first\n'), true)
  change(w, (d) => put(d, 'new.txt', 'second'), true)
  w.flush()
  change(w, (d) => put(d, name, 'combined\n'))
  w.checkpoint('batch')
  const id = t.undo!.id
  engine.save()
  git(repo, 'prune', '--expire=now')
  const restarted = new Engine(home)
  const active = restarted.db.tasks[0]
  assert.equal(active.undo?.id, id)
  undo(home, active, id)
  assert.equal(read(name), 'mine\n')
  assert(!fs.existsSync(at('new.txt')))
  assert.equal(git(dir, 'status', '--porcelain=v1', '-z'), ' M ' + name + '\0')
})

test('新轮次只撤最近的改动，同轮重试合并保留第一次写入前的原稿', (ctx) => {
  const { home, t, at, read, write, round } = fixture(ctx)
  const first = round(() => write(name, 'version 1'))
  round(() => write(name, 'version 2'), 'batch')
  const next = round(() => write('b.txt', 'second part'), 'batch')
  assert.throws(() => undo(home, t, first), /记录已变化/)
  undo(home, t, next)
  assert.equal(read(name), 'version 1')
  assert(!fs.existsSync(at('b.txt')))
})

test('撤回动作取自上次写入而非累计差异，摘要被改、遗漏时整批停止', (ctx) => {
  const { home, engine, t, dir, read, write, round } = fixture(ctx)
  write(name, 'previous\n')
  write('scratch.txt', 'original')
  const id = round(() => {
    write(name, 'old\n')
    write('scratch.txt', 'latest')
    write('another.txt', 'new')
  })
  const record = t.undo!
  assert(!git(dir, 'status', '--porcelain=v1', '--', name).trim())
  assert.deepEqual(
    record.files.map((file, i) => [file, record.effects![i]]),
    [
      ['another.txt', 'remove'],
      ['scratch.txt', 'revert'],
      [name, 'revert'],
    ],
  )
  const expected = record.effects
  record.effects = ['revert', 'remove', 'restore']
  assert.throws(() => undo(home, t, id), /记录已变化/)
  delete record.effects
  assert.throws(() => undo(home, t, id), /记录已变化/)
  assert.equal(read('another.txt'), 'new')
  assert.equal(read(name), 'old\n')
  record.effects = expected
  engine.handle({ action: 'undo', id: t.id, version: id, value: 'another.txt' })
  assert.deepEqual(t.undo?.effects, ['revert', 'revert'])
  assert(!t.restored?.retest)
  undo(home, t, t.undo!.id)
  assert.equal(read(name), 'previous\n')
  assert.equal(read('scratch.txt'), 'original')
})

test('升级前的撤回记录仍可逐项撤回，余下文件重新标出影响', (ctx) => {
  const { home, engine, t, at, read, write, round } = fixture(ctx)
  round(() => {
    fs.unlinkSync(at('deleted.txt'))
    write('extra.txt', 'new')
  })
  const json = path.join(home, 'tasks', t.id, 'undo.json')
  const prior = JSON.parse(fs.readFileSync(json, 'utf8'))
  delete prior.effects
  const encoded = JSON.stringify(prior)
  fs.writeFileSync(json, encoded)
  delete t.undo!.effects
  t.undo!.id = hash(encoded)
  engine.save()
  const active = new Engine(home).db.tasks[0]
  undo(home, active, active.undo!.id, 'extra.txt')
  assert(!fs.existsSync(at('extra.txt')))
  assert.deepEqual(active.undo?.files, ['deleted.txt'])
  assert.deepEqual(active.undo?.effects, ['restore'])
  undo(home, active, active.undo!.id)
  assert.equal(read('deleted.txt'), 'back\n')
})

test('外部改动、重新暂存、重建已删除文件、分支移动或记录被篡改时，整批拒绝', (ctx) => {
  const { home, t, dir, at, read, write, round } = fixture(ctx)
  const id = round(() => {
    write(name, 'output\n')
    fs.unlinkSync(at('deleted.txt'))
  })
  const attempt = () => undo(home, t, id)
  write(name, 'editor\n')
  assert.throws(attempt, /其他改动/)
  assert.equal(read(name), 'editor\n')
  write(name, 'output\n')
  write('outside.txt', 'external')
  assert.throws(() => undo(home, t, id, name), /其他改动/)
  fs.unlinkSync(at('outside.txt'))
  write('deleted.txt', 'new')
  assert.throws(attempt, /其他改动/)
  assert.equal(read('deleted.txt'), 'new')
  fs.unlinkSync(at('deleted.txt'))
  git(dir, 'add', '--', name)
  assert.throws(attempt, /其他改动/)
  git(dir, 'restore', '--staged', '--', name)
  git(dir, 'switch', '-c', 'changed')
  assert.throws(attempt, /分支已改变/)
  git(dir, 'switch', t.branch)
  fs.appendFileSync(path.join(home, 'tasks', t.id, 'undo.json'), ' ')
  assert.throws(attempt, /记录已变化/)
  assert.equal(read(name), 'output\n')
  assert(!fs.existsSync(at('deleted.txt')))
})

test('拒绝链接、被忽略文件冲突和 Git 规范化后隐藏的外部编辑', (ctx) => {
  const { home, t, dir, at, read, write, round } = fixture(ctx)
  git(dir, 'config', 'core.autocrlf', 'input')
  write('scratch.txt', 'prior')
  const id = round(() => {
    write(name, 'output\n')
    fs.unlinkSync(at('scratch.txt'))
  })
  const attempt = () => undo(home, t, id)
  write(name, 'output\r\n')
  assert.throws(attempt, /其他改动/)
  write(name, 'output\n')
  const excludes = path.join(home, 'extra-excludes')
  fs.writeFileSync(excludes, 'scratch.txt\n')
  git(dir, 'config', 'core.excludesFile', excludes)
  write('scratch.txt', 'ignored')
  assert.throws(attempt, /其他改动/)
  assert.equal(read('scratch.txt'), 'ignored')
  fs.unlinkSync(at('scratch.txt'))
  write('cache/link.txt', 'outside')
  fs.symlinkSync(at('cache/link.txt'), at('scratch.txt'))
  assert.throws(attempt)
  assert.equal(read('cache/link.txt'), 'outside')
  assert.equal(read(name), 'output\n')
})

test('支持原始二进制文件恢复，整轮未写入时保留最近一次有效撤回', (ctx) => {
  const { home, t, at, write, round, work } = fixture(ctx)
  const bytes = Buffer.from([0, 255, 254, 3, 7])
  write('pic.png', bytes)
  const id = round(() => write('pic.png', Buffer.from([0, 1, 2])))
  work().checkpoint('empty')
  assert.equal(t.undo!.id, id)
  undo(home, t, id)
  assert.deepEqual(fs.readFileSync(at('pic.png')), bytes)
})

test('原有未提交文件若不能按字节还原，不生成可能丢失 CRLF 的撤回', (ctx) => {
  const { home, t, dir, read, write, round } = fixture(ctx)
  git(dir, 'config', 'core.autocrlf', 'input')
  write(name, 'prior\r\n')
  let id
  try {
    id = round(() => write(name, 'output\n'))
  } catch (e) {
    assert.match((e as Error).message, /还原/)
    assert.equal(t.undo, undefined)
    return
  }
  undo(home, t, id)
  assert.equal(read(name), 'prior\r\n')
})

test('原未跟踪文件被模型删除且随后被忽略，不能写回再报校验失败', (ctx) => {
  const { home, t, dir, at, read, write, round } = fixture(ctx)
  write('scratch.txt', 'prior')
  const id = round(() => {
    write(name, 'output\n')
    fs.unlinkSync(at('scratch.txt'))
  })
  const excludes = path.join(home, 'excludes')
  fs.writeFileSync(excludes, 'scratch.txt\n')
  git(dir, 'config', 'core.excludesFile', excludes)
  assert.throws(() => undo(home, t, id))
  assert(!fs.existsSync(at('scratch.txt')))
  assert.equal(read(name), 'output\n')
})

test('提交后的下一轮可撤回，保留已交付提交并恢复该提交的展示', (ctx) => {
  const { engine, t, dir, round, read, write } = fixture(ctx)
  git(dir, 'config', 'user.name', 'Test')
  git(dir, 'config', 'user.email', 't@example.org')
  git(dir, 'config', 'commit.gpgsign', 'false')
  round(() => write(name, 'submitted\n'))
  const original = t.head
  engine.handle({ action: 'deliver', id: t.id, version: engine.detail(t).version })
  const receipt = t.commit
  assert(receipt)
  assert(!t.undo)
  const id = round(() => write(name, 'follow up\n'))
  assert.equal(t.head, receipt)
  assert.equal(t.commit, undefined)
  engine.handle({ action: 'undo', id: t.id, version: id })
  assert.equal(t.commit, receipt)
  assert.equal(t.head, original)
  assert(!t.previous)
  assert.equal(read(name), 'submitted\n')
  assert.equal(git(dir, 'status', '--porcelain'), '')
})
