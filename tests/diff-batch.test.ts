import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { batchedPatches, splitPatches } from '../src/main/diff-batch'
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
