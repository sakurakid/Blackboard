import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { Engine } from '../src/main/engine'
import { NativeWork } from '../src/main/native-work'
import { git, project } from '../src/main/workspace'
import type { Run } from '../src/shared'

const name = 'src/费用 test.txt'
const lines = (a = 'a', b = 'b', c = 'c') =>
  [a, 'line 2', 'line 3', b, 'line 5', 'line 6', c, ''].join('\n')
const write = (dir: string, content: string, file = name) =>
  fs.writeFileSync(path.join(dir, file), content)
const read = (dir: string) => fs.readFileSync(path.join(dir, name), 'utf8')

function fixture(t: TestContext) {
  const checks = path.resolve('.local-data/checks')
  fs.mkdirSync(checks, { recursive: true })
  const root = fs.realpathSync(fs.mkdtempSync(path.join(checks, 'merge-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const repo = path.join(root, 'repo')
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true })
  git(repo, 'init', '-b', 'main')
  git(repo, 'config', 'merge.test.driver', 'touch should-not-run')
  write(repo, '*.txt merge=test\n', '.gitattributes')
  write(repo, lines())
  git(repo, 'add', '.')
  git(repo, '-c', 'user.name=Test', '-c', 'user.email=t@example.org', 'commit', '-m', 'seed')
  const tool = () => ({
    path: '',
    paths: [],
    version: '',
    account: '',
    profiles: [{ name: '', windows: [] }],
  })
  const engine = new Engine(path.join(root, 'engine'), undefined, false, {
    codex: tool(),
    claude: tool(),
    google: tool(),
  })
  const p = project(repo)
  engine.db.projects.push(p)
  const task = engine.newTask(p.id, 'merge', p.base, 'merge-test')
  const work = () => new NativeWork(engine, task)
  const patch = (r: Run) => path.join(engine.root, 'tasks', task.id, 'runs', r.id, 'change.patch')
  return { dir: task.dir, work, patch }
}

function step(recovery?: Run['recovery']): Run {
  return {
    id: randomUUID(),
    native: true,
    mode: '修改',
    state: '已完成',
    provider: 'codex',
    account: '',
    model: '',
    prompt: '',
    context: '',
    answer: '',
    time: '',
    recovery,
  }
}

test('用真实依赖树进行三方合并，保留各步补丁、工作树未提交内容和私有索引隔离', (t) => {
  const { dir, work, patch } = fixture(t)
  write(dir, lines('user'))
  const w = work()
  const a = step(),
    b = step(),
    c = step()
  write(w.open(a, true, []), lines('user', 'one'))
  write(w.open(b, true, []), lines('user', 'b', 'two'))
  w.finish(a, 'a', [])
  w.finish(b, 'b', [])
  assert.deepEqual(b.mergedFiles, [name])
  assert.equal(read(dir), lines('user'))
  const child = w.open(c, true, ['b'])
  assert.equal(read(child), lines('user', 'b', 'two'))
  write(child, lines('user', 'b', 'child'))
  w.finish(c, 'c', ['b'])
  assert.match(fs.readFileSync(patch(b), 'utf8'), /\+two/)
  assert.doesNotMatch(fs.readFileSync(patch(b), 'utf8'), /\+one/)
  // A delayed retry can outlive loose objects made by the private index.
  git(dir, 'prune', '--expire=now')
  const restarted = work()
  restarted.restore('b', b)
  restarted.restore('a', a)
  restarted.restore('c', c)
  restarted.flush()
  assert.equal(read(dir), lines('user', 'one', 'child'))
  assert.equal(git(dir, 'diff', '--cached'), '')
  assert.equal(fs.existsSync(path.join(dir, 'should-not-run')), false)
})

test('两个步骤产生相同文本，去重后只汇入一份', (t) => {
  const { dir, work } = fixture(t)
  const w = work()
  for (const id of ['a', 'b']) {
    const r = step()
    write(w.open(r, true, []), lines('same'))
    w.finish(r, id, [])
    if (id === 'b') assert.deepEqual(r.mergedFiles, [name])
  }
  w.flush()
  assert.equal(read(dir), lines('same'))
})

test('真实文本冲突只在隔离目录接力，原补丁不变，拒绝缺失、越界、覆盖与冲突标记', (t) => {
  const { dir, work, patch } = fixture(t)
  const w = work()
  const a = step(),
    b = step()
  const first = w.open(a, true, [])
  write(first, lines('winner'))
  write(first, 'shared', 'shared.txt')
  const edit = w.open(b, true, [])
  write(edit, lines('other'))
  write(edit, 'needed', 'new.txt')
  write(edit, 'shared', 'shared.txt')
  w.finish(a, 'a', [])
  assert.throws(() => w.finish(b, 'b', []), /并行步骤同时/)
  assert.equal(b.textConflict, true)
  assert.deepEqual(b.conflicts, ['a'])
  const original = fs.readFileSync(patch(b), 'utf8')
  assert.match(original, /\+other/)
  for (const action of ['none', 'missing', 'extra', 'markers', 'overwrite', 'valid']) {
    const r = step({ from: b.id, files: b.files! })
    const retry = w.open(r, false, ['a'])
    assert.notEqual(retry, dir)
    assert.equal(read(retry), lines('winner'))
    assert.equal(fs.readFileSync(path.join(retry, 'shared.txt'), 'utf8'), 'shared')
    assert.equal(read(dir), lines())
    if (action !== 'none')
      write(
        retry,
        lines(action === 'markers' ? '<<<<<<< HEAD' : action === 'overwrite' ? 'other' : 'both'),
      )
    if (!['none', 'missing'].includes(action)) write(retry, 'needed', 'new.txt')
    if (action === 'extra') write(retry, 'extra', 'extra.txt')
    if (action === 'valid') w.finish(r, 'b', ['a'])
    else assert.throws(() => w.finish(r, 'b', ['a']), /接力|冲突标记/)
    assert.equal(read(dir), lines())
  }
  w.flush()
  assert.equal(read(dir), lines('both'))
  assert.equal(fs.readFileSync(path.join(dir, 'shared.txt'), 'utf8'), 'shared')
  assert.equal(fs.readFileSync(path.join(dir, 'new.txt'), 'utf8'), 'needed')
  assert.equal(fs.readFileSync(patch(b), 'utf8'), original)
})

for (const kind of ['binary', 'delete', 'alias'])
  test('不对危险重叠进行文本接力 · ' + kind, (t) => {
    const { dir, work } = fixture(t)
    const w = work()
    const a = step(),
      b = step()
    const left = w.open(a, true, [])
    const right = w.open(b, true, [])
    if (kind === 'alias') {
      write(left, 'a', 'Foo.txt')
      write(right, 'b', 'foo.txt')
    } else {
      write(left, lines('x'))
      if (kind === 'delete') fs.unlinkSync(path.join(right, name))
      else write(right, 'hello\0world')
    }
    w.finish(a, 'a', [])
    assert.throws(() => w.finish(b, 'b', []))
    assert.deepEqual(b.conflicts, ['a'])
    assert(!b.textConflict)
    assert.equal(read(dir), lines())
  })

test('汇入前用户修改文件，拒绝覆盖', (t) => {
  const { dir, work } = fixture(t)
  const w = work()
  const r = step()
  write(w.open(r, true, []), lines('one'))
  w.finish(r, 'a', [])
  write(dir, lines('human'))
  assert.throws(() => w.flush(), /其他改动/)
  assert.equal(read(dir), lines('human'))
})

test('旧版补丁可原位重放，但不能借相似上下文套用到偏移的位置', (t) => {
  const { dir, work, patch } = fixture(t)
  const w = work()
  const r = step()
  write(w.open(r, true, []), lines('a', 'b', 'tail'))
  w.finish(r, 'a', [])
  fs.rmSync(patch(r) + '.json')
  const shifted = 'extra\n' + lines()
  write(dir, shifted)
  const moved = work()
  moved.restore('a', r)
  assert.throws(() => moved.flush())
  assert.equal(read(dir), shifted)
  write(dir, lines())
  const original = work()
  original.restore('a', r)
  original.flush()
  assert.equal(read(dir), lines('a', 'b', 'tail'))
})

test('接力必须保留多处冲突外的双方成果和可无冲突汇入的同批文件', (t) => {
  const { dir, work } = fixture(t)
  const body = (number: number, left: string, right: string) => {
    const rows = Array.from({ length: 25 }, (_, i) => 'fixed ' + i)
    for (const i of [4, 12, 20]) rows[i] = 'value = ' + number
    rows[0] = left + ' prefix'
    rows[8] = right + ' middle A'
    rows[16] = left + ' middle B'
    rows[24] = right + ' tail'
    return rows.join('\n') + '\n'
  }
  write(dir, body(1, 'old', 'old'))
  write(dir, lines(), 'clean.txt')
  const w = work()
  const a = step(),
    b = step()
  const left = w.open(a, true, [])
  const right = w.open(b, true, [])
  write(left, body(2, 'left', 'old'))
  write(left, lines('left'), 'clean.txt')
  write(right, body(3, 'old', 'right'))
  write(right, lines('a', 'b', 'right'), 'clean.txt')
  w.finish(a, 'a', [])
  assert.throws(() => w.finish(b, 'b', []), /并行步骤同时/)
  const resolved = body(4, 'left', 'right')
  const expected = lines('left', 'b', 'right')
  const integrate = (result: string, sibling = expected) => {
    const r = step({ from: b.id, files: b.files! })
    const retry = w.open(r, false, ['a'])
    write(retry, result)
    write(retry, sibling, 'clean.txt')
    w.finish(r, 'b', ['a'])
  }
  for (const bad of [
    resolved.replace('left prefix', 'old prefix'),
    resolved.replace('right tail', 'old tail'),
    resolved.replace('right middle A', 'typo'),
    resolved.replace(/(right middle A)([\s\S]*)(left middle B)/, '$3$2$1'),
    resolved.replace('value = 4', 'value = 3'),
  ])
    assert.throws(() => integrate(bad), /接力/)
  assert.throws(() => integrate(resolved, expected + 'extra'), /接力/)
  assert.equal(read(dir), body(1, 'old', 'old'))
  integrate(resolved)
  w.flush()
  assert.equal(read(dir), resolved)
  assert.equal(fs.readFileSync(path.join(dir, 'clean.txt'), 'utf8'), expected)
})

test('同一位置各插入一行，接力保留两项，可决定顺序', (t) => {
  const { dir, work } = fixture(t)
  const w = work()
  const a = step(),
    b = step()
  const insert = (value: string) => lines().replace('line 2', value + '\nline 2')
  write(w.open(a, true, []), insert('first()'))
  write(w.open(b, true, []), insert('second()'))
  w.finish(a, 'a', [])
  assert.throws(() => w.finish(b, 'b', []), /并行步骤同时/)
  const integrate = (value: string) => {
    const r = step({ from: b.id, files: b.files! })
    write(w.open(r, false, ['a']), insert(value))
    w.finish(r, 'b', ['a'])
  }
  assert.throws(() => integrate('second()\nunrelated()'), /接力/)
  integrate('second()\nfirst()')
  w.flush()
  assert.equal(read(dir), insert('second()\nfirst()'))
})
