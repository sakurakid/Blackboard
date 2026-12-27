import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { batchedPatches, splitDeletions, splitPatches } from '../src/main/diff-batch'
import { changes, git, hash } from '../src/main/workspace'
import type { Task } from '../src/shared'

function patch(file: string, body: string) {
  return (
    'diff --git a/' +
    file +
    ' b/' +
    file +
    '\nindex a1b2c3d..e4f5a6b 100644\n--- a/' +
    file +
    '\n+++ b/' +
    file +
    '\n' +
    body
  )
}

test('按两个行数核对每个块，头部形状的正文、无换行标记和多段补丁不会串文件', () => {
  const a = patch(
    'a',
    '@@ -1,2 +1,3 @@ name\n first\n-diff --git a/b b/b\n+--- a/b\n++++ b/b\n@@ -18 +19 @@\n-old\n\\ No newline at end of file\n+new\n\\ No newline at end of file\n',
  )
  const b = patch('b', '@@ -0,0 +1 @@\n+aa\n')
  assert.deepEqual(
    splitPatches(a + b, ['a', 'b']),
    new Map([
      ['a', a],
      ['b', b],
    ]),
  )
  for (const raw of [
    a,
    b,
    b + a,
    a + b + 'junk',
    a + b.slice(0, -1),
    a + a,
    (a + b).replace('@@ -1,2', '@@ -1,3'),
    (a + b).replace('first', 'first\nextra line'),
    (a + b).replace('+++ b/a', '+++ b/b'),
    (a + b).replace('+new', 'diff --git a/b b/b'),
  ])
    assert.equal(splitPatches(raw, ['a', 'b']), undefined)
})

test('总大小、路径参数和批量数量分别受限，错误时不复用部分结果', () => {
  for (const [count, length, bytes, max] of [
    [80, 10, 20, 40],
    [30, 495, 100, 12],
    [12, 12, 180000, 4],
  ]) {
    const items = Array.from({ length: count }, (_, i) => ({
      path: ('f' + i).padEnd(length, 'a'),
      bytes,
    }))
    const groups: number[] = []
    const result = batchedPatches(items, (files) => {
      groups.push(files.length)
      if (groups.length === 1) throw Error('temporary git failure')
      return 'truncated'
    })
    assert.equal(result.size, 0)
    assert.equal(Math.max(...groups), max)
  }
})

test('真实 Git 批量差异等同单文件，保留部分暂存、中文空格、特殊路径和版本指纹', (ctx) => {
  const root = path.resolve('.local-data/checks')
  fs.mkdirSync(root, { recursive: true })
  const dir = fs.mkdtempSync(path.join(root, 'diff-test-'))
  ctx.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const task = { dir } as Task
  const put = (file: string, value: string | Buffer) =>
    fs.writeFileSync(path.join(dir, file), value)
  git(dir, 'init', '-b', 'main')
  git(dir, 'config', 'core.autocrlf', 'false')
  const files = ['-flag.ts', '[ab].ts', 'a.ts', 'b.ts', 'c.ts', 'x y.ts', '中文.ts']
  const base = Array.from({ length: 32 }, (_, i) => 'line ' + i).join('\n')
  for (const file of files) put(file, base)
  for (const file of ['.env', 'large.txt', 'bin.dat', 'deleted.ts']) put(file, 'before\n')
  git(dir, 'add', '.')
  git(
    dir,
    '-c',
    'user.name=Local QA',
    '-c',
    'user.email=qa@example.invalid',
    'commit',
    '--no-gpg-sign',
    '-m',
    'base',
  )
  const individual = new Map<string, string>()
  for (const file of files) {
    put(file, base.replace('line 0', 'diff --git a/b.ts b/b.ts\n--- a/b.ts\n+++ b/b.ts'))
    if (file === 'b.ts') git(dir, 'add', '--', file)
    put(file, fs.readFileSync(path.join(dir, file), 'utf8') + '\n@@ -4 +5 @@\n' + file)
    individual.set(
      file,
      git(dir, 'diff', '--no-ext-diff', '--no-textconv', '--no-renames', 'HEAD', '--', file),
    )
  }
  const batch = git(
    dir,
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--no-renames',
    'HEAD',
    '--',
    ...files,
  )
  assert.deepEqual(splitPatches(batch, files), individual)
  put('.env', 'DO_NOT_EXPORT=private')
  put('large.txt', 'huge'.repeat(35000))
  put('bin.dat', Buffer.from([0, 255, 1, 2]))
  put('new.ts', 'new file')
  fs.unlinkSync(path.join(dir, 'deleted.ts'))
  git(dir, 'config', 'diff.noprefix', 'true')
  git(dir, 'config', 'diff.mnemonicPrefix', 'true')
  git(dir, 'config', 'diff.relative', 'true')
  const result = changes(task)
  const get = (file: string) => result.find((c) => c.path === file)!
  for (const [file, diff] of individual) {
    assert.equal(get(file).diff, diff, file)
    assert.equal(get(file).kind, 'M')
    const digest = hash(fs.readFileSync(path.join(dir, file)))
    assert.equal(get(file).key, hash(JSON.stringify([file, 'M', diff, digest])))
  }
  assert.equal(get('new.ts').kind, 'A')
  assert.equal(get('deleted.ts').kind, 'D')
  assert.equal(get('.env').kind, '?')
  assert.equal(get('bin.dat').kind, '?')
  assert(get('large.txt').omitted)
  assert.doesNotMatch(JSON.stringify(result), /DO_NOT_EXPORT|hugehuge/)
  // A custom order invalidates batching. Individual file queries must still match.
  put('order.txt', 'b.ts\na.ts\n')
  git(dir, 'config', 'diff.orderFile', 'order.txt')
  const ordered = changes(task)
  for (const file of files)
    assert.deepEqual(
      ordered.find((c) => c.path === file),
      get(file),
    )
  put('a.ts', 'replacement')
  assert.notEqual(changes(task).find((c) => c.path === 'a.ts')!.key, get('a.ts').key)
  for (let i = 0; i <= 80; i++) put('additional-' + i + '.ts', 'a')
  assert.throws(() => changes(task), /超过 80/)
})

function deletion(file: string, content = 'old') {
  const lines = content.split('\n')
  const count = lines.length > 1 ? ',' + lines.length : ''
  return [
    'diff --git a/' + file + ' b/' + file,
    'deleted file mode 100644',
    'index 1234567..0000000',
    '--- a/' + file,
    '+++ /dev/null',
    '@@ -1' + count + ' +0,0 @@',
    ...lines.map((l) => '-' + l),
    '',
  ].join('\n')
}

test('删除补丁只接纳完整的纯删除，正文不会串到另一个文件', () => {
  const first = deletion('a', 'old\r\ndiff --git a/b b/b\n@@ -2 +3 @@\n--- /dev/null\n--- old')
  const middle = deletion('b', 'one line') + '\\ No newline at end of file\n'
  const last = deletion('c').replace('mode 100644', 'mode 100755')
  const files = ['a', 'b', 'c']
  assert.deepEqual(
    splitDeletions(first + middle + last, files),
    new Map([
      ['a', first],
      ['b', middle],
      ['c', last],
    ]),
  )
  for (const input of [
    '',
    patch('b', '@@ -1 +1 @@\n-old\n+new\n'),
    middle.replace('--- a/b', '--- a/x'),
    middle.replace('/dev/null', 'b/b'),
    middle.replace('0000000', '0000001'),
    middle.replace('100644', '120000'),
    middle.replace('@@ -1', '@@ -2'),
    middle.replace('@@ -1', '@@ -1,2'),
    middle.replace('+0,0', '+1,1'),
    middle.replace('-one line', '+one line'),
    middle + 'extra\n',
  ]) {
    assert.deepEqual(
      splitDeletions(first + input + last, files),
      new Map([
        ['a', first],
        ['c', last],
      ]),
    )
  }
  assert.deepEqual(splitDeletions(first + middle.slice(0, -1), files), new Map([['a', first]]))
  for (const raw of [
    first + last + middle,
    first + middle + middle,
    first + deletion('other'),
    'junk\n' + first,
  ])
    assert.equal(splitDeletions(raw, files), undefined)
})

test('真实 Git 混合删除与独立读取逐字一致，含空文件、二进制、已暂存和无末尾换行', (ctx) => {
  const base = path.resolve('.local-data/checks')
  fs.mkdirSync(base, { recursive: true })
  const dir = fs.mkdtempSync(path.join(base, 'deleted-'))
  ctx.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const task = { dir } as Task
  git(dir, 'init', '-b', 'main')
  git(dir, 'config', 'core.autocrlf', 'false')
  const inputs = new Map<string, string | Buffer>([
    ['a.ts', 'line 1\r\nline 2\r\n'],
    ['b.ts', '没有末尾换行'],
    ['c.ts', 'a\rdiff --git a/b b/b\n'],
    ['n.md', 'diff --git a/a.ts b/a.ts\n'],
    ['空 格.txt', '第一行\n第二行\n'],
    ['-flag.ts', '删除\n'],
    ['[src].js', 'zero\n'],
    ['plain.txt', ''],
    ['large.ts', 'x'.repeat(110000)],
    ['binary.dat', Buffer.from([0, 1, 255])],
    ['keep.ts', 'a\n'],
  ])
  const full = (file: string) => path.join(dir, file)
  for (const [file, data] of inputs) fs.writeFileSync(full(file), data)
  git(dir, 'add', '.')
  git(
    dir,
    '-c',
    'user.name=QA',
    '-c',
    'user.email=qa@example.invalid',
    'commit',
    '--no-gpg-sign',
    '-m',
    'base',
  )
  const files = [...inputs.keys()].filter((f) => f !== 'keep.ts').sort()
  for (const file of files) fs.unlinkSync(full(file))
  git(dir, 'add', '--', 'b.ts')
  fs.writeFileSync(full('moved.ts'), inputs.get('a.ts')!)
  fs.writeFileSync(full('keep.ts'), 'b\n')
  const single = (f: string) =>
    git(dir, 'diff', '--no-ext-diff', '--no-textconv', '--no-renames', 'HEAD', '--', f)
  const expected = changes(task)
  const find = (file: string) => expected.find((c) => c.path === file)!
  for (const f of files) {
    if (f === 'binary.dat') {
      assert.equal(find(f).kind, '?')
      continue
    }
    assert.equal(find(f).kind, 'D', f)
    if (f === 'large.ts') {
      assert(find(f).omitted)
      continue
    }
    const diff = single(f)
    assert.equal(find(f).diff, diff, f)
    assert.equal(find(f).key, hash(JSON.stringify([f, 'D', diff, hash('')])), f)
  }
  assert.equal(find('moved.ts').kind, 'A')
  assert.equal(find('keep.ts').kind, 'M')
  const ordinary = files.filter((f) => !['large.ts', 'binary.dat', 'plain.txt'].includes(f))
  const raw = git(
    dir,
    'diff',
    '--no-renames',
    '--no-ext-diff',
    '--no-textconv',
    'HEAD',
    '--',
    ...ordinary,
  )
  assert.deepEqual(splitDeletions(raw, ordinary), new Map(ordinary.map((f) => [f, single(f)])))

  // Recreate a path between listing deletions and returning the batch.
  const stat = fs.lstatSync
  let calls = 0
  const mock = ctx.mock.method(fs, 'lstatSync', (...args: Parameters<typeof stat>) => {
    if (args[0] === full('a.ts') && ++calls === 2)
      fs.writeFileSync(full('a.ts'), 'from editor\n')
    return stat(...args)
  })
  const stale = changes(task)
  mock.mock.restore()
  const returned = stale.find((c) => c.path === 'a.ts')!
  assert.equal(returned.kind, '?')
  assert.match(returned.diff, /重新出现/)
  assert.equal(fs.readFileSync(full('a.ts'), 'utf8'), 'from editor\n')
  assert.deepEqual(
    stale.find((c) => c.path === 'b.ts'),
    find('b.ts'),
  )
  assert.equal(changes(task).find((c) => c.path === 'a.ts')!.kind, 'M')
})
