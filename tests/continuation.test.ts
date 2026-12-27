import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { Engine } from '../src/main/engine'
import { apply, git, commit, changes, resume, beginChanges } from '../src/main/workspace'
import { suggestion } from './legacy-proposal'
import { quotaCache, codexWindows } from '../src/main/accounts'
import { capture, svg } from '../src/main/images'
import { closeVersion, type Run } from '../src/shared'

function fixture() {
  const base = path.resolve('.local-data/checks')
  fs.mkdirSync(base, { recursive: true })
  const root = fs.mkdtempSync(path.join(base, 'start-'))
  const dir = path.join(root, 'project')
  fs.mkdirSync(dir)
  const e = new Engine(root)
  e.handle({ action: 'add', value: dir })
  const p = e.db.projects[0]
  assert(p.empty)
  e.handle({ action: 'initialize', id: p.id })
  assert.throws(() => e.handle({ action: 'initialize', id: p.id }))
  git(dir, 'config', 'user.name', 'QA')
  git(dir, 'config', 'user.email', 'qa@localhost')
  git(dir, 'config', 'commit.gpgsign', 'false')
  const t = e.newTask(p.id, 'first', p.base, 'test/new')
  const proposal = (...paths: string[]) =>
    suggestion(
      JSON.stringify({ summary: '新增', files: paths.map((path) => ({ path, content: 'ok\n' })) }),
      new Map(),
      t.dir,
    ).proposal
  return { e, t, p, proposal }
}
test('从空目录开始，拒绝冲突、隐藏目录、链接和未引用的已有文件，写入时复核', (ctx) => {
  const { t, proposal } = fixture()
  const link = path.join(t.dir, 'other')
  fs.symlinkSync(path.dirname(t.dir), link)
  ctx.after(() => fs.unlinkSync(link))
  for (const name of [
    '.git/config',
    '../evil',
    '/file',
    'a/../z',
    'other/out',
    'secret.key',
    'dir/.env',
  ])
    assert.throws(() => proposal(name))
  assert.throws(() => proposal('A', 'a'))
  assert.throws(() => proposal('a', 'a/b'))
  t.proposal = proposal('src/a.txt', 'b.txt')
  assert(!fs.existsSync(path.join(t.dir, 'src')))
  fs.writeFileSync(path.join(t.dir, 'b.txt'), 'mine')
  assert.throws(() => proposal('b.txt'))
  assert.throws(() => apply(t))
  assert(!fs.existsSync(path.join(t.dir, 'src')))
  assert.equal(fs.readFileSync(path.join(t.dir, 'b.txt'), 'utf8'), 'mine')
})
test('已提交与已清理均可继续对话，恢复原分支可再次提交，分支移动后拒绝恢复', async () => {
  const { t, p, proposal, e } = fixture()
  const id = t.id
  function save(file: string) {
    t.proposal = proposal(file)
    apply(t)
    const list = changes(t)
    t.seen = list.map((x) => x.key)
    commit(t, list)
    assert.equal(list.length, 1)
  }
  save('src/a.md')
  const first = t.commit!
  e.handle({ action: 'draft', id, value: '继续' })
  assert.match(e.detail(t).context, /src\/a.md/)
  await e.request({ action: 'close', id, version: closeVersion(t) })
  assert.match(e.detail(t).context, /src\/a.md/)
  assert(!fs.existsSync(t.dir))
  resume(p, t)
  assert.equal(t.commit, first)
  beginChanges(t)
  assert.equal(t.head, first)
  assert.equal(t.draft, '继续')
  assert.match(e.detail(t).context, /src\/a.md/)
  save('src/b.md')
  assert.equal(git(t.dir, 'rev-parse', 'HEAD^').trim(), first)
  await e.request({ action: 'close', id, version: closeVersion(t) })
  git(p.path, 'branch', '-f', t.branch, first)
  assert.throws(() => resume(p, t), /移动/)
})
test('额度读取兼容返回结构，缓存不跨账号和重置时间，0% 仍有意义', () => {
  const read = quotaCache(),
    now = Date.now()
  const windows = codexWindows({
    rateLimitsByLimitId: { codex: {} },
    rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: now + 15000 } },
  })
  assert.equal(windows[0].remaining, 0)
  const error = { windows: [], note: '超时', updated: now }
  read('a', { windows, note: '', updated: now })
  assert(read('a', error).cached)
  assert(!read('b', error).cached)
  windows[0].reset = new Date(now - 100).toISOString()
  assert(!read('a', error).cached)
})
test('仅展示内嵌图片、请求目录内图片及受限 SVG，拒绝脚本和任意文件读取', () => {
  const r = { mode: '讨论' } as Run
  const dir = fs.mkdtempSync(path.resolve('.local-data/checks/image-'))
  const data =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
  fs.writeFileSync(path.join(dir, 'ok.png'), Buffer.from(data, 'base64'))
  assert.equal(capture(r, {}, '说明 ![图](ok.png)', dir), '说明')
  capture(r, { message: { content: [{ type: 'image', source: { data } }] } }, '', dir)
  assert.equal(r.images?.length, 1)
  const r2 = { mode: '讨论' } as Run
  capture(r2, {}, '![图](../ok.png)', path.join(dir, 'other'))
  svg(r2, '<svg><script>alert(1)</script></svg>', 'bad')
  svg(r2, '<svg onload="x"></svg>', 'bad')
  assert.equal(Boolean(r2.images), false)
  assert.equal(capture(r2, {}, '![图](data:image/png;base64,' + data + ')', dir), '')
  assert.equal(r2.images?.[0]?.src, 'data:image/png;base64,' + data)
})
test('新增文件的空白检查不污染用户暂存区', () => {
  const { e, t } = fixture()
  fs.writeFileSync(path.join(t.dir, 'new.js'), 'unsafe  \n')
  const check = () => e.handle({ id: t.id, action: 'check', version: e.detail(t).version })
  assert.throws(check, /new.js/)
  assert.equal(git(t.dir, 'diff', '--cached'), '')
  fs.writeFileSync(path.join(t.dir, 'new.js'), 'clean\n')
  check()
  assert(t.verified)
  assert.equal(git(t.dir, 'diff', '--cached'), '')
})

test('重启只恢复已核对身份的有效额度，磁盘不保存账号信息', () => {
  const dir = fs.mkdtempSync(path.resolve('.local-data/checks/cache-'))
  const key = 'a'.repeat(64)
  const empty = { updated: Date.now(), note: '暂不可用', windows: [] }
  quotaCache(dir)(key, {
    ...empty,
    identity: 'user@example.test',
    windows: [{ label: '7 天', remaining: 42, reset: new Date(Date.now() + 90000).toISOString() }],
  })
  const fresh = quotaCache(dir)
  assert.equal(fresh(key, empty).windows[0].remaining, 42)
  assert(!fresh('b'.repeat(64), empty).cached)
  assert(!fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8').includes('@'))
})
