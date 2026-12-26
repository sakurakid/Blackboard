import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { test, type TestContext } from 'node:test'
import type { Task, State } from '../src/shared'
import { resolveOutput, presentOutput } from '../src/main/outputs'

function fixture(ctx: TestContext) {
  const root = path.resolve('.local-data/checks')
  fs.mkdirSync(root, { recursive: true })
  const home = fs.mkdtempSync(path.join(root, 'outputs-'))
  ctx.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const dir = path.join(home, 'worktree')
  fs.mkdirSync(dir)
  const dispatch = { id: 'turn', planner: { id: 'p' } }
  const t = {
    id: 'a',
    pid: 'project',
    branch: 'local',
    dir,
    runs: [
      { id: 'r1', dispatch, state: '已完成', native: true, isolated: false },
      { id: 'r2', dispatch, state: '已完成', native: true },
      { id: 'r3', state: '已完成', native: true, isolated: true },
      { id: 'r4', state: '失败', native: true, isolated: true },
      { id: 'r5', state: '已完成' },
    ],
  } as Task
  const db = {
    projects: [{ id: 'project', path: dir, git: true }],
    current: t.id,
    tasks: [t, { id: 'b', dir: home, runs: [{ id: 'other' }] }],
  } as State
  const get = (value: string, id = 'r2', panelRoot?: string) =>
    resolveOutput(home, db, { value, id, panelRoot })
  const write = (file: string, content: string | Buffer) => {
    const full = path.join(dir, file)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, content)
    return full
  }
  const opens: string[] = []
  const shell = {
    async openExternal(url: string) {
      opens.push('url ' + url)
    },
    async openPath(file: string) {
      opens.push('file ' + file)
      return ''
    },
    showItemInFolder(file: string) {
      opens.push('reveal ' + file)
    },
  }
  return { home, db, dir, t, write, get, opens, shell }
}

test('自由讨论只提供网页链接，不解析本地文件', (ctx) => {
  const { get, db, write } = fixture(ctx)
  db.projects[0].discussion = true
  write('note.txt', 'text')
  assert.throws(() => get('note.txt'), /自由讨论/)
  assert.equal(get('https://example.invalid').kind, 'url')
})

test('网页链接仅将 HTTP(S) 地址交给系统，保留参数、中文和锚点', async (ctx) => {
  const { get, shell, opens } = fixture(ctx)
  const url = 'https://example.org/示例?i=1&j=2#title'
  assert.deepEqual(await presentOutput(get(url), shell), { kind: 'opened' })
  await presentOutput(get('http://localhost:5173/a'), shell)
  assert.deepEqual(opens, ['url ' + new URL(url).href, 'url http://localhost:5173/a'])
  for (const raw of [
    'javascript:alert(0)',
    'data:text/html,<div>',
    'file://remote/x',
    'file:///etc/hosts',
    '//example.org',
    'ftp://example.org',
    'vscode://link',
    'https://secret@example.org',
    'https://host\nscript',
  ])
    assert.throws(() => get(raw))
  await assert.rejects(
    presentOutput(get(url), {
      ...shell,
      async openExternal() {
        throw Error('failed')
      },
    }),
    /默认浏览器/,
  )
})

test('源文件行号链接、中文空格路径和图片在应用内预览，无系统调用', async (ctx) => {
  const { write, get, shell, opens } = fixture(ctx)
  const file = write('说明/新 文件.md', '代码\n说明')
  for (const v of [
    './说明/新 文件.md:1:3',
    '说明/新%20文件.md#L3-L5',
    file + ':1',
    file.split(path.sep).join('/') + '#L1',
    pathToFileURL(file).href + '#L2',
  ]) {
    assert.deepEqual(await presentOutput(get(v), shell), {
      kind: 'text',
      name: '新 文件.md',
      relative: '说明/新 文件.md',
      content: '代码\n说明',
    })
  }
  write(
    'a.png',
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    ),
  )
  write('b.svg', '<svg><circle r="2"/></svg>')
  write('script.svg', '<svg><script>alert(1)</script></svg>')
  write('invalid.jpg', 'not an image')
  write('huge.md', 'x'.repeat(512001))
  for (const file of ['a.png', 'b.svg']) {
    const out = await presentOutput(get(file), shell)
    assert(out.kind === 'image')
    assert.match(out.content, /^data:image\//)
  }
  for (const file of ['script.svg', 'invalid.jpg', 'huge.md']) assert.throws(() => get(file))
  assert.deepEqual(opens, [])
})

test('工作树中的 HTML、PDF 使用默认应用，脚本、未知文件和目录只定位', async (ctx) => {
  const { write, home, db, get, shell, opens } = fixture(ctx)
  const html = write('demo/index.html', '<!doctype html><html></html>')
  const pdf = write('doc.pdf', '%PDF-1.7\n')
  const script = write('run.command', '#!/bin/bash')
  const unsafe = write('run.htm', '#!/bin/sh')
  const invalid = write('doc2.pdf', 'not pdf')
  const reveal = [path.dirname(html), script, unsafe, invalid]
  // Windows chmod only controls writability. Check an executable script type there.
  if (process.platform === 'win32') reveal.push(write('run.cmd', '@echo off\r\n'))
  else {
    const exec = write('exec.html', '<div/>')
    fs.chmodSync(exec, 0o755)
    reveal.push(exec)
  }
  for (const file of [html, pdf])
    assert.equal((await presentOutput(get(file, 'a'), shell)).kind, 'opened')
  for (const file of reveal)
    assert.equal((await presentOutput(get(file), shell)).kind, 'revealed')
  await presentOutput(
    resolveOutput(home, db, { id: 'a', intent: 'reveal', value: html }),
    shell,
  )
  assert.deepEqual(opens, [
    'file ' + html,
    'file ' + pdf,
    ...reveal.map((f) => 'reveal ' + f),
    'reveal ' + html,
  ])
  await assert.rejects(
    presentOutput(get(html), {
      ...shell,
      async openPath() {
        return 'cannot open'
      },
    }),
    /默认应用/,
  )
})

test('忽略不在本轮或当前任务下的请求，已合入并行文件转向任务目录，失败步骤不能误开同名文件', (ctx) => {
  const { home, get, write, t } = fixture(ctx)
  write('a.md', 'task')
  assert.equal(get('a.md', 'a').kind, 'text')
  assert.equal(get('a.md', 'r1', 'p').kind, 'text')
  assert.equal(get('a.md', 'r2', 'r1').kind, 'text')
  for (const id of ['b', 'other', 'unknown']) assert.throws(() => get('a.md', id))
  for (const id of ['a', 'other', 'r5']) assert.throws(() => get('a.md', id, 'p'))
  const parallel = (id: string) => path.join(home, 'parallel', 'a', id, 'a.md')
  const mapped = get(pathToFileURL(parallel('r1')).href)
  assert(mapped.kind === 'text' && mapped.relative === 'a.md')
  for (const id of ['r3', 'r4']) {
    assert.throws(() => get('a.md', id), /尚未合入/)
    assert.throws(() => get(parallel(id)), /尚未合入/)
  }
  t.closed = true
  assert.throws(() => get('a.md'), /已清理/)
  assert.equal(get('https://example.org').kind, 'url')
})

test('拒绝隐藏文件、凭据、越界、符号链接、硬链接，重新核对系统打开前的路径', async (ctx) => {
  const { write, dir, get, shell, opens } = fixture(ctx)
  const outside = write('../outside.txt', 'outside')
  const inside = write('notes.txt', 'notes')
  fs.symlinkSync(outside, path.join(dir, 'link.txt'))
  fs.linkSync(outside, path.join(dir, 'hard.txt'))
  fs.symlinkSync(inside, path.join(dir, 'inside.txt'))
  fs.symlinkSync(path.dirname(dir), path.join(dir, 'up'))
  for (const file of [
    '.env',
    '.git/config',
    'secret.txt',
    'sub/credentials.json',
    'id_ed25519',
    'key.pem',
    'folder/.settings/file.txt',
    'node_modules/dependency/config.json',
  ]) {
    write(file, 'private')
    assert.throws(() => get(file), /普通文件/)
  }
  for (const file of [
    '../outside.txt',
    '%2e%2e%2foutside.txt',
    outside,
    'link.txt',
    'hard.txt',
    'inside.txt',
    'up/outside.txt',
  ])
    assert.throws(() => get(file), /普通文件/)
  assert.throws(() => get('gone.txt'), /不存在/)
  const page = write('test.html', '<html></html>')
  const target = get(page)
  fs.unlinkSync(page)
  fs.symlinkSync(outside, page)
  await assert.rejects(presentOutput(target, shell), /普通文件/)
  assert.deepEqual(opens, [])
})
