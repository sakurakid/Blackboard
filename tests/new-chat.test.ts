import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { contextInfo } from '../src/renderer/context-info'
import { Accounts } from '../src/main/accounts'
import { Engine } from '../src/main/engine'
import { hash } from '../src/main/workspace'
import { scenario, until } from './team-fixture'

const current = (e: Engine) => e.db.tasks.find((x) => x.id === e.db.current)!

test('快捷新建按当前型号重新判断权限，把旧空白保留给列表选择', async (ctx) => {
  const { e, t, act, disk, calls } = scenario(
    ctx,
    { codex: [{ answer: '查看结束' }], claude: [{ answer: '旧选择' }] },
    'claude',
  )
  act('quick')
  const old = current(e)
  e.handle({ id: old.id, action: 'access', value: 'write' })
  e.handle({ id: old.id, action: 'single', value: 'yes' })
  act('select')
  e.handle({ id: t.id, action: 'model', provider: 'codex', model: e.catalog('codex')[0].label })
  act('quick')
  const next = current(e)
  assert.notEqual(next.id, old.id)
  assert.equal(next.provider, 'codex')
  assert.equal(next.access, undefined)
  assert(!next.single)
  const value = '帮我检查这个变更'
  e.handle({ id: next.id, action: 'draft', value })
  e.handle({ id: next.id, action: 'send', value, version: hash(e.detail(next).context) })
  await until(() => !e.stops.has(next.id), '查看没有完成')
  assert.deepEqual(calls(), ['codex-0.txt'])
  assert(disk('codex-0').args.includes('read-only'))
  assert.equal(next.runs[0].state, '已完成')
  assert.equal(next.branch, '')
  e.handle({ id: old.id, action: 'select' })
  assert.equal(current(e).provider, 'claude')
  assert.equal(current(e).access, 'write')
  assert(current(e).single)
})

test('同型号下，读写权限、仅当前模型和资料选择分别阻止复用，连按新建只留一个空白', (ctx) => {
  const { e, act } = scenario(ctx, {})
  act('quick')
  for (const [action, value] of [
    ['access', 'write'],
    ['access', 'read'],
    ['single', 'yes'],
    ['includeDiff', 'no'],
    ['includeOutput', 'yes'],
  ]) {
    const before = current(e)
    e.handle({ id: before.id, action, value })
    e.handle({ id: before.id, action: 'quick' })
    const next = current(e)
    assert.notEqual(next.id, before.id, action + ' ' + value)
    assert(!next.access && !next.single)
    assert.equal(next.includeDiff, undefined)
    assert.equal(next.includeOutput, undefined)
    act('select')
    act('quick')
    assert.equal(e.db.current, next.id)
    e.handle({ id: next.id, action: 'quick' })
    assert.equal(e.db.current, next.id)
  }
  assert.equal(e.db.tasks.length, 7)
})

test('重开后，快捷新建不借用已经从外部写入或丢失记录文件的空白任务', (ctx) => {
  const { e, root, act, t } = scenario(ctx, {})
  act('quick')
  const board = (x: Engine, name: string) => path.join(x.board(current(x)), name)
  const issue = board(e, 'issue.md')
  fs.writeFileSync(issue, '另一个任务的验收条件')
  act('select')
  const reopened = new Engine(root)
  const quick = () => reopened.handle({ action: 'quick', id: t.id })
  quick()
  const log = board(reopened, 'thread-log.md')
  fs.writeFileSync(log, '另一个任务的外部记录')
  quick()
  fs.unlinkSync(board(reopened, 'issue.md'))
  quick()
  const blank = current(reopened)
  quick()
  assert.equal(current(reopened).id, blank.id)
  assert.equal(reopened.db.tasks.length, 5)
  assert.doesNotMatch(reopened.detail(blank).context, /另一个任务/)
  assert.equal(fs.readFileSync(issue, 'utf8'), '另一个任务的验收条件')
  assert.equal(fs.readFileSync(log, 'utf8'), '另一个任务的外部记录')
})

test('新建自由讨论保留来源型号和各家偏好，不重用其他选择，不改动原项目', (ctx) => {
  const { e, t, root, act } = scenario(ctx, {}, 'claude')
  act('talk')
  const discussion = current(e)
  e.handle({
    id: discussion.id,
    action: 'model',
    provider: 'google',
    model: e.catalog('google')[0].label,
  })
  act('select')
  act('talk')
  const blank = current(e)
  assert.notEqual(blank.id, discussion.id)
  assert.equal(blank.pid, discussion.pid)
  assert.notEqual(blank.pid, t.pid)
  assert.equal(blank.provider, 'claude')
  assert.equal(discussion.provider, 'google')
  assert.deepEqual(blank.preferences, t.preferences)
  assert.notEqual(blank.preferences, t.preferences)
  const reopened = new Engine(root)
  reopened.handle({ id: t.id, action: 'talk' })
  assert.equal(reopened.db.current, blank.id)
  reopened.handle({ id: blank.id, action: 'single', value: 'yes' })
  reopened.handle({ id: blank.id, action: 'talk' })
  assert.notEqual(reopened.db.current, blank.id)
  assert(!current(reopened).single)
})
test('快捷新建比较每个提供方的选择，原型号相同也不串用档位和速度', (ctx) => {
  const { e, t, act } = scenario(ctx, {})
  const model = { id: 'local', label: '本地测试', efforts: ['high', 'low'], fast: true }
  e.db.tools.codex.catalog = [model]
  const codex = { provider: 'codex', model: model.id }
  e.handle({ action: 'model', id: t.id, provider: 'codex', model: model.label })
  act('quick')
  const first = current(e)
  e.handle({ id: first.id, action: 'effort', value: 'high', ...codex })
  act('quick')
  const second = current(e)
  assert.notEqual(second.id, first.id)
  assert(!second.effort)
  e.handle({ id: second.id, action: 'speed', value: 'fast', ...codex })
  act('quick')
  const third = current(e)
  assert.notEqual(third.id, second.id)
  assert(!third.fast)
  e.handle({ id: third.id, action: 'model', provider: 'claude', model: 'Sonnet' })
  e.handle({ id: third.id, action: 'model', provider: 'codex', model: model.label })
  assert.equal(third.preferences?.claude?.model, 'Sonnet')
  assert.equal(t.preferences?.claude, undefined)
  act('quick')
  const fourth = current(e)
  assert.notEqual(fourth.id, third.id)
  assert.equal(fourth.preferences?.claude, undefined)
  e.handle({ id: first.id, action: 'quick' })
  assert.equal(current(e).id, first.id)
  assert.equal(current(e).effort, 'high')
  e.handle({ id: second.id, action: 'access', value: 'read' })
  e.handle({ id: second.id, action: 'quick' })
  assert.equal(current(e).fast, true)
  assert.equal(current(e).access, undefined)
})

test('切换型号记录账号并严格校验 ID，换账号后不沿用旧档位或速度', (ctx) => {
  const { e, t } = scenario(ctx, {})
  const model = { id: 'coder', label: 'Coder', efforts: ['low', 'high'], fast: true }
  const twin = { id: 'coder-v2', label: 'Coder' }
  e.db.tools.codex.catalog = [model, twin]
  assert.throws(() =>
    e.handle({ id: t.id, action: 'model', provider: 'codex', model: 'Coder', modelId: 'wrong' }),
  )
  e.handle({ id: t.id, action: 'model', provider: 'codex', model: 'Coder', modelId: 'coder' })
  e.handle({ id: t.id, action: 'effort', provider: 'codex', model: 'coder', value: 'high' })
  e.handle({ id: t.id, action: 'speed', provider: 'codex', model: 'coder', value: 'fast' })
  assert.equal(t.preferences?.codex?.account, e.db.tools.codex.account)
  assert.equal(t.preferences?.codex?.effort, 'high')
  assert.equal(t.preferences?.codex?.fast, true)
  e.handle({ id: t.id, action: 'model', provider: 'claude', model: 'Sonnet' })
  e.db.tools.codex.profiles.push({ name: '工作', windows: [] })
  e.db.tools.codex.account = '工作'
  e.handle({ id: t.id, action: 'model', provider: 'codex', model: 'Coder', modelId: 'coder' })
  assert.equal(t.effort, undefined)
  assert.equal(t.fast, false)
  assert.equal(t.preferences?.codex?.account, '工作')
})

test('切换账号后不可借用旧档位，回原账号可继续，新账号点同型号从标准开始', async (ctx) => {
  const { e, t, act, send, done, calls, disk } = scenario(ctx, {
    codex: [{ answer: '核对完毕' }],
  })
  e.db.tools.codex.catalog = [{ id: 'coder', label: 'Coder', efforts: ['high'], fast: true }]
  const choose = () =>
    e.handle({ id: t.id, action: 'model', provider: 'codex', model: 'Coder', modelId: 'coder' })
  const tune = (action: 'speed' | 'effort', value: string) =>
    e.handle({ id: t.id, action, provider: 'codex', model: 'coder', value })
  const original = e.db.tools.codex.account
  choose()
  tune('speed', 'fast')
  tune('effort', 'high')
  e.handle({ action: 'profile', provider: 'codex', value: '工作' })
  const text = '请检查这份方案'
  assert.throws(() => send(text), /账号已切换/)
  assert.throws(() => tune('speed', 'standard'), /账号已切换/)
  assert.throws(() => tune('effort', 'high'), /账号已切换/)
  assert.equal(t.draft, text)
  assert.equal(t.runs.length, 0)
  assert.deepEqual(calls(), [])
  e.handle({ action: 'account', provider: 'codex', value: original })
  choose()
  assert.equal(t.effort, 'high')
  assert.equal(t.fast, true)
  e.handle({ action: 'account', provider: 'codex', value: '工作' })
  choose()
  assert.equal(t.preferences?.codex?.account, '工作')
  assert.equal(t.fast, false)
  assert.equal(t.effort, undefined)
  assert.equal(t.draft, text)
  act('single', 'yes')
  send(text)
  await done()
  assert.deepEqual(calls(), ['codex-0.txt'])
  assert.equal(t.runs[0].account, '工作')
  assert.doesNotMatch(disk('codex-0').args.join(' '), /model_reasoning_effort=|service_tier=/)
})

test('切到其他模型不会覆盖旧账号归属，分别回答和自动协作都不借旧账号', async (ctx) => {
  const { e, t, root, send, done, calls, stdin } = scenario(ctx, {
    claude: [{ answer: '独立完成' }],
  })
  const codex = e.db.tools.codex.account
  e.handle({ action: 'profile', provider: 'codex', value: '工作' })
  e.handle({ id: t.id, action: 'model', provider: 'claude', model: 'Sonnet' })
  assert.equal(t.preferences?.claude?.account, e.db.tools.claude.account)
  assert.equal(t.preferences?.codex?.account, codex)
  const reopened = new Engine(root)
  assert.equal(current(reopened).preferences?.codex?.account, codex)
  assert.throws(
    () =>
      e.handle({
        id: t.id,
        action: 'direct',
        value: 'compare',
        recipients: ['codex', 'claude'],
      }),
    /账号已切换/,
  )
  assert.equal(t.direct, undefined)
  send('只读，简要讨论备选方案')
  await done()
  assert.deepEqual(calls(), ['claude-0.txt'])
  const available = /可用模型：([^。]+)。/.exec(stdin('claude-0'))?.[1].split(', ')
  assert.deepEqual(available?.sort(), ['claude', 'google'])
  assert.equal(t.runs[0].state, '已完成')
})

test('旧任务首次切账号留住归属，快捷新建不复用另一个账号的同型号空白', (ctx) => {
  const { e, t, act } = scenario(ctx, {})
  const original = e.db.tools.codex.account
  t.preferences = undefined
  act('quick')
  const blank = current(e)
  e.handle({ action: 'profile', provider: 'codex', value: '工作' })
  assert.equal(current(e).preferences?.codex?.account, original)
  assert.equal(e.db.tasks.find((x) => x.id === t.id)?.preferences?.codex?.account, original)
  e.handle({ id: blank.id, action: 'model', provider: 'codex', model: blank.model })
  assert.equal(blank.preferences?.codex?.account, '工作')
  act('quick')
  assert.notEqual(current(e).id, blank.id)
  assert.equal(current(e).preferences?.codex?.account, original)
  assert.equal(blank.preferences?.codex?.account, '工作')
})

test('同一配置下的本机登录变更同时拦住预览和执行，身份短暂缺失时保留原记录', (ctx) => {
  const { e, t, act, root, calls } = scenario(ctx, {})
  const tool = e.db.tools.codex
  tool.profiles.find((p) => p.name === tool.account)!.native = true
  tool.catalog = [{ id: 'coder', label: 'Coder', fast: true }]
  const accounts = (e.accounts = new Accounts(e.db, root, () => {}))
  ctx.after(() => accounts.stop())
  const login = (identity?: string) => {
    accounts.info.codex = { identity, updated: Date.now(), windows: [], note: '' }
  }
  const choose = () =>
    e.handle({ id: t.id, action: 'model', provider: 'codex', model: 'Coder' })
  login('A***')
  choose()
  login()
  e.handle({ id: t.id, action: 'speed', provider: 'codex', model: 'coder', value: 'fast' })
  assert.equal(t.preferences?.codex?.identity, 'A***')
  login('B***')
  const view = contextInfo(e.snapshot(), t, t.draft)
  assert(view.invalid)
  assert.deepEqual(view.rows[0].flags, [])
  assert.match(view.rows[0].issue, /账号已切换/)
  assert.throws(
    () =>
      e.handle({ action: 'direct', id: t.id, value: 'pair', recipients: ['codex', 'claude'] }),
    /账号已切换/,
  )
  act('quick')
  const blank = current(e)
  const message = '请修改这个项目，新增记录文件'
  e.handle({ action: 'draft', id: blank.id, value: message })
  assert.throws(
    () =>
      e.handle({
        action: 'send',
        id: blank.id,
        value: message,
        version: hash(e.detail(blank).context),
      }),
    /账号已切换/,
  )
  assert.equal(blank.branch, '')
  assert.deepEqual(calls(), [])
  act('select')
  choose()
  assert.equal(t.fast, false)
  assert.equal(t.preferences?.codex?.identity, 'B***')
  assert.equal(contextInfo(e.snapshot(), t, t.draft).rows[0].issue, '')
})
