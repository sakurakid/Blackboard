import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import {
  committedChanges,
  executeGit,
  git,
  hash,
  revisionDiff,
  revisionDiffs,
} from '../src/main/workspace'
import type { Task } from '../src/shared'

function repo(ctx: TestContext) {
  const root = path.resolve('.local-data/checks')
  fs.mkdirSync(root, { recursive: true })
  const dir = fs.mkdtempSync(path.join(root, 'tree-patches-'))
  ctx.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const run = (...args: string[]) => git(dir, ...args).trim()
  run('init', '-b', 'main')
  run('config', 'core.autocrlf', 'false')
  const put = (file: string, body: string | Buffer) =>
    fs.writeFileSync(path.join(dir, file), body)
  const tree = () => {
    run('add', '.')
    return run('write-tree')
  }
  return { dir, run, put, tree }
}

test('48 个文件按原顺序分批，结果和提交回执与单文件 Git 差异一致', (ctx) => {
  const { dir, run, put, tree } = repo(ctx)
  const files = [
    '-flag',
    '[ab]',
    'a',
    'b',
    'x y',
    '中文',
    ...Array.from({ length: 42 }, (_, i) => 'file-' + i),
  ].sort()
  const body = Array.from({ length: 36 }, (_, i) => 'line ' + i).join('\n')
  for (const file of files) put(file, body + ' / ' + file)
  const head = tree()
  for (const file of files)
    put(file, body.replace('line 2\n', 'diff --git a/b b/b\n') + ' new ' + file)
  const commit = tree()
  const task = { head, commit } as Task
  // Older Git may not understand the optional mode atom. The same data must
  // still reach both consumers through the one-file fallback.
  let mode = ''
  try {
    mode = executeGit(dir, {}, ['cat-file', '--batch-check=%(objectmode)'], head + ':a\n')
  } catch {}
  const trace = path.resolve(dir, '.git', 'revision.jsonl').replaceAll('\\', '/')
  const prior = process.env.GIT_TRACE2_EVENT
  const batch = () => revisionDiffs(dir, head, commit, files)
  let actual: string[]
  try {
    process.env.GIT_TRACE2_EVENT = trace
    actual = batch()
  } finally {
    if (prior === undefined) delete process.env.GIT_TRACE2_EVENT
    else process.env.GIT_TRACE2_EVENT = prior
  }
  if (mode.trim() === '100644' && fs.existsSync(trace)) {
    const starts = fs
      .readFileSync(trace, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .filter((e) => e.event === 'start')
    assert.equal(starts.filter((e) => e.argv.includes('cat-file')).length, 1)
    assert.equal(starts.filter((e) => e.argv.includes('diff')).length, 2)
  }
  const raw = files.map((file) =>
    git(
      dir,
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-renames',
      head,
      commit,
      '--',
      file,
    ),
  )
  assert.deepEqual(actual, raw)
  const receipt = committedChanges(dir, task)
  assert.deepEqual(
    receipt.map((c) => c.path),
    files,
  )
  for (const [i, c] of receipt.entries()) {
    assert.equal(c.diff, raw[i])
    assert.equal(c.key, hash(JSON.stringify([c.path, head, commit, c.diff])))
    assert.equal(c.kind, 'M')
    assert.deepEqual([c.plus, c.minus], [2, 2])
  }
  assert.throws(() => revisionDiffs(dir, head, commit, ['a', 'notes/.env', '中文']), /排除/)
  assert.throws(() => revisionDiffs(dir, head, commit, ['a', 'b\nother']), /排除/)
  // A reordered request and custom project prefixes are both ineligible for splitting.
  const names = ['中文', 'b', 'a']
  assert.deepEqual(
    revisionDiffs(dir, head, commit, names),
    names.map((f) => revisionDiff(dir, head, commit, f)),
  )
  run('config', 'diff.noprefix', 'true')
  assert.deepEqual(
    revisionDiffs(dir, head, commit, ['a', 'b']),
    ['a', 'b'].map((f) => revisionDiff(dir, head, commit, f)),
  )
})

test('混合快照保留删除、新增、模式变化、链接、二进制、省略与替换对象语义', (ctx) => {
  const { dir, run, put, tree } = repo(ctx)
  const oversized = 'do not include this'.repeat(5400)
  const plain = ['a.txt', 'b.txt', 'c.txt']
  for (const file of [...plain, 'mode', 'gone', 'grow', 'bin', 'link'])
    put(file, 'old ' + file + '\n')
  put('shrink', oversized)
  put('long-diff', 'X'.repeat(75000))
  tree()
  const link = () =>
    run('update-index', '--cacheinfo', '120000,' + run('rev-parse', ':link') + ',link')
  link()
  const head = run('write-tree')
  for (const file of plain) put(file, 'new ' + file + '\n')
  fs.unlinkSync(path.join(dir, 'gone'))
  put('new', 'added\n')
  put('grow', oversized)
  put('shrink', 'tiny')
  put('long-diff', 'Y'.repeat(75000))
  put('bin', Buffer.from([0, 1, 2]))
  put('link', 'other-target')
  tree()
  link()
  run('update-index', '--chmod=+x', 'mode')
  const commit = run('write-tree')
  const files = run('diff', '--name-only', '--no-renames', '-z', head, commit, '--')
    .split('\0')
    .filter(Boolean)
  const check = (names: string[]) => {
    const got = revisionDiffs(dir, head, commit, names)
    assert.deepEqual(
      got,
      names.map((file) => revisionDiff(dir, head, commit, file)),
    )
    return (file: string) => got[names.indexOf(file)]
  }
  const get = check(files)
  for (const file of ['shrink', 'grow', 'long-diff']) assert.match(get(file), /已省略/)
  assert.match(get('link'), /120000/)
  assert.match(get('mode'), /100755/)
  assert.match(get('gone'), /deleted file mode/)
  assert.match(get('new'), /new file mode/)
  assert(!get('bin').includes('\0'))
  // A replacement can change a blob's size. Never mix no-replacement metadata
  // from the live-checkout path with a revision diff that honors replacements.
  run('replace', run('rev-parse', head + ':a.txt'), run('rev-parse', head + ':shrink'))
  assert.match(check(plain)('a.txt'), /已省略/)
})
