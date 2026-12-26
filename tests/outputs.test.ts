import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { PackageReader } from '../src/main/package-reader'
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
      version: createHash('sha256').update('代码\n说明').digest('hex'),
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

test('返回和复制只允许重读本地预览，内容而非时间决定版本，不能退回到系统打开', async (ctx) => {
  const { write, shell, db, home, get, opens } = fixture(ctx)
  const open = (value: string, id = 'r2') =>
    resolveOutput(home, db, { value, id, intent: 'preview' })
  const file = write('docs/说明.md', '旧发布说明\n')
  fs.utimesSync(file, 1200000000, 1200000000)
  const old = get(file)
  assert(old.kind === 'text')
  assert.deepEqual(open(file), old)
  fs.writeFileSync(file, '新发布说明\n')
  fs.utimesSync(file, 1200000000, 1200000000)
  const fresh = await presentOutput(open(file), shell)
  assert(fresh.kind === 'text')
  assert.notEqual(fresh.version, old.version)
  assert.equal(fresh.content, '新发布说明\n')
  fs.utimesSync(file, 1200000010, 1200000010)
  assert.deepEqual(open(file), fresh)
  assert.throws(() => open(file, 'other'), /对应任务/)
  assert.throws(() => open(file, 'r3'), /合入/)
  const art = write('图标/logo.svg', '<svg><circle r="1"/></svg>')
  const image = open(art)
  assert(image.kind === 'image')
  assert.equal(image.relative, '图标/logo.svg')
  assert.deepEqual(image, get(art))
  fs.writeFileSync(art, '<svg><circle r="2"/></svg>')
  const other = open(art)
  assert(other.kind === 'image')
  assert.notEqual(image.version, other.version)
  for (const path of [
    'https://example.invalid/page.md',
    write('a.html', '<main></main>'),
    write('doc.pdf', '%PDF-1.7'),
    write('dist/package.zip', 'test'),
    write('launch.command', 'test'),
    write('binary.txt', 'a\0b'),
    write('bad.md', Buffer.from([255])),
    write('bad.svg', '<svg><script></script></svg>'),
    write('large.txt', 'a'.repeat(512001)),
    write('../outside.md', 'no'),
  ])
    assert.throws(() => open(path))
  fs.unlinkSync(file)
  assert.throws(() => open(file), /不存在/)
  fs.symlinkSync(art, file)
  assert.throws(() => open(file), /普通文件/)
  fs.unlinkSync(file)
  fs.mkdirSync(file)
  assert.throws(() => open(file), /无法预览/)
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

test('只在点包名时读元数据，ZIP、安装包和校验文件不交给系统执行', async (ctx) => {
  const { write, get, t, shell, opens, home, db } = fixture(ctx)
  const dir = '发布 准备/'
  t.runs[1].startedAt = Date.now() + 30000
  for (const ext of ['ZIP', '7z', 'rar', 'tar.gz', 'tgz', 'exe', 'msi', 'msix', 'apk', 'dmg']) {
    const name = '小黑板.' + ext
    const file = write(dir + name, 'local package')
    const target = get(dir + name)
    assert(target.kind === 'package')
    const info = await presentOutput(target, shell)
    assert(info.kind === 'package')
    assert.equal(info.name, name)
    assert.equal(info.relative, dir + name)
    assert.equal(info.size, 13)
    assert.equal(info.modified, fs.statSync(file).mtimeMs)
    assert.equal(info.sha256, undefined)
    assert.equal(info.predates, true)
    assert(!('file' in info || 'dir' in info || 'content' in info))
    assert(!JSON.stringify(info).includes(home))
    if (process.platform === 'win32') assert.equal(get('发布 准备\\' + name).kind, 'package')
  }
  const sidecar = write(dir + '小黑板.zip.sha256', 'example')
  assert.equal(get(sidecar).kind, 'text')
  assert.throws(
    () => resolveOutput(home, db, { id: t.id, value: sidecar, intent: 'info' }),
    /压缩包/,
  )
  assert.throws(
    () =>
      resolveOutput(home, db, {
        id: t.id,
        value: 'https://example.org/releases/app.zip',
        intent: 'info',
      }),
    /地址/,
  )
  assert.throws(() => get('dist/not-found.zip'), /不存在/)
  assert.throws(() => get('../other.zip'), /普通文件/)
  assert.throws(() => get(dir + '小黑板.7z', 'r3'), /尚未合入/)
  assert.deepEqual(opens, [])
  const packagePath = path.join(t.dir, dir + '小黑板.exe')
  await presentOutput(
    resolveOutput(home, db, { id: t.id, value: packagePath, intent: 'reveal' }),
    shell,
  )
  assert.deepEqual(opens, ['reveal ' + packagePath])
})

test('按需分块计算真实大小和内容，核对空包、同名替换、删除及链接', async (ctx) => {
  const { get, write, shell, opens, t } = fixture(ctx)
  const file = write('dist/file.zip', Buffer.alloc(1300003, 23))
  const locate = () => {
    const target = get(file)
    assert(target.kind === 'package')
    return target
  }
  const reader = new PackageReader()
  const first = locate()
  const command = { action: 'hash', token: 'file', version: first.info.version } as const
  const result = await reader.run('main', command, locate)
  assert(result.kind === 'package')
  const view = await presentOutput(result, shell)
  assert(view.kind === 'package')
  assert.equal(view.sha256, createHash('sha256').update(fs.readFileSync(file)).digest('hex'))
  fs.renameSync(file, file + '.old')
  fs.writeFileSync(file, Buffer.alloc(first.info.size, 24))
  fs.utimesSync(file, new Date(), new Date(first.info.modified))
  await assert.rejects(presentOutput(result, shell), /变化/)
  await assert.rejects(reader.run('main', command, locate), /变化/)
  const fresh = { ...command, version: locate().info.version }
  let n = 0
  await assert.rejects(
    reader.run('main', fresh, () => {
      if (++n === 2) fs.appendFileSync(file, 'changed')
      return locate()
    }),
    /变化/,
  )
  fs.truncateSync(file, 0)
  const empty = locate()
  assert.equal(empty.info.size, 0)
  await assert.rejects(
    reader.run('main', { ...command, version: empty.info.version }, locate),
    /空/,
  )
  fs.unlinkSync(file)
  await assert.rejects(reader.run('main', command, locate), /不存在/)
  fs.linkSync(file + '.old', file)
  assert.throws(locate, /普通文件/)
  assert.deepEqual(opens, [])
  assert.throws(() => get('secret.zip'), /普通文件/)
  assert.throws(() => get('..%2Fpackages%2Fdemo.zip'), /普通文件/)
  t.closed = true
  assert.throws(locate, /清理/)
})

test('按需核对同目录同名校验文件，保留本轮与文件先后关系，刷新不重复读包体', async (ctx) => {
  const { get, write, t, shell, opens } = fixture(ctx)
  const name = '小黑板 Office 1.0.zip'
  const file = write('发布 目录/' + name, 'contents')
  const side = file + '.sha256'
  const digest = createHash('sha256').update('contents').digest('hex')
  const line = digest.toUpperCase() + '  ' + name
  t.runs[1].startedAt = 1010000000000
  fs.utimesSync(file, 1020000000, 1020000000)
  const locate = () => {
    const target = get(file)
    assert(target.kind === 'package')
    return target
  }
  const reader = new PackageReader()
  const version = locate().info.version
  const read = async (action: 'hash' | 'checksum' = 'checksum') => {
    const result = await reader.run('main', { action, token: 'check', version }, locate)
    assert(result.kind === 'package')
    return result
  }
  const inspect = async () => (await read()).info.checksum
  assert.deepEqual((await read('hash')).info.checksum, { state: 'missing' })
  fs.writeFileSync(side, line + '\r\n')
  assert.equal(locate().info.checksum, undefined)
  const current = await read('hash')
  assert.equal(current.info.sha256, digest)
  assert.deepEqual(current.info.checksum, { state: 'read', expected: digest, older: undefined })
  fs.renameSync(side, side + '.bak')
  fs.writeFileSync(side, '0'.repeat(64) + '  ' + name + '\r\n')
  const view = await presentOutput(current, shell)
  assert(view.kind === 'package')
  assert.deepEqual(view.checksum, { state: 'changed' })
  assert.equal(view.sha256, digest)
  const updated = (await read()).info
  assert.equal(updated.sha256, undefined)
  assert.deepEqual(updated.checksum, {
    state: 'read',
    expected: '0'.repeat(64),
    older: undefined,
  })
  fs.writeFileSync(side, line + '\n')
  fs.utimesSync(side, 1000000000, 1000000000)
  assert.deepEqual(await inspect(), { state: 'read', expected: digest, older: 'run' })
  fs.writeFileSync(side, line)
  fs.utimesSync(side, 1015000000, 1015000000)
  assert.deepEqual(await inspect(), { state: 'read', expected: digest, older: 'package' })
  fs.appendFileSync(file, 'changed')
  assert.equal(await inspect(), undefined)
  assert.deepEqual(opens, [])
})

test('同名校验文件不采纳其他名字、路径、多行、异常编码及链接', async (ctx) => {
  const { get, write } = fixture(ctx)
  const file = write('dist/demo.zip', 'file')
  const side = file + '.sha256'
  const digest = 'a'.repeat(64)
  const line = digest + '  demo.zip'
  const reader = new PackageReader()
  const locate = () => {
    const target = get(file)
    assert(target.kind === 'package')
    return target
  }
  const intent = { action: 'checksum', token: 'one', version: locate().info.version } as const
  const inspect = async () => {
    const target = await reader.run('main', intent, locate)
    assert(target.kind === 'package')
    return target.info.checksum
  }
  for (const data of [
    digest,
    line.slice(1),
    'z' + line.slice(1),
    line + ' ',
    line + '\r',
    line + '\n\n',
    line + '\n' + line,
    digest + '  ../demo.zip',
    digest + '  C:\\dist\\demo.zip',
    digest + '  Demo.zip',
    digest + ' demo.zip',
    digest + '   demo.zip',
    Buffer.concat([Buffer.from(line), Buffer.from([0xff])]),
    Buffer.alloc(4097),
  ]) {
    fs.writeFileSync(side, data)
    assert.deepEqual(await inspect(), { state: 'format' })
  }
  fs.unlinkSync(side)
  const outside = write('../external.sha256', line)
  fs.symlinkSync(outside, side)
  assert.deepEqual(await inspect(), { state: 'unreadable' })
  fs.unlinkSync(side)
  fs.linkSync(outside, side)
  assert.deepEqual(await inspect(), { state: 'unreadable' })
  fs.unlinkSync(side)
  fs.mkdirSync(side)
  assert.deepEqual(await inspect(), { state: 'unreadable' })
})

test('读取期间可取消，重复点击被合并或拒绝，旧窗口不能取消后一次请求', async (ctx) => {
  const { get, write } = fixture(ctx)
  const file = write('dist/portable.zip', Buffer.alloc(2100000, 123))
  const reader = new PackageReader()
  const locate = () => {
    const target = get(file)
    assert(target.kind === 'package')
    return target
  }
  const one = { action: 'hash', token: '1', version: locate().info.version } as const
  const a = reader.run('main', one, locate)
  await assert.rejects(reader.run('main', one, locate), /上一次/)
  await reader.run('main', { ...one, action: 'cancel' }, locate)
  const two = { ...one, token: '2' }
  const b = reader.run('main', two, locate)
  await reader.run('main', { ...one, action: 'cancel' }, locate)
  await reader.run('other', { ...two, action: 'cancel' }, locate)
  assert.equal((await a).kind, 'cancelled')
  assert.equal((await b).kind, 'package')
  let reads = 0
  const pending = reader.run('main', one, () => {
    reads++
    return locate()
  })
  reader.cancelAll()
  assert.equal((await pending).kind, 'cancelled')
  assert.equal(reads, 1)
})
