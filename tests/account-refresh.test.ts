import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { AccountRefresh } from '../src/main/account-refresh'
import { providers, type Provider } from '../src/shared'
import { refreshingFor } from '../src/renderer/quota-info'

function probe(ctx: TestContext) {
  const timers = ctx.mock.timers
  timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 })
  const reads: { provider: Provider; signal: AbortSignal; finish: () => void }[] = []
  const changes: Provider[][] = []
  const manager: AccountRefresh = new AccountRefresh(
    (provider, signal) =>
      new Promise<void>((finish) => reads.push({ provider, signal, finish })),
    () => changes.push(manager.active),
  )
  ctx.after(() => manager.stop())
  const settle = async (...which: number[]) => {
    for (const n of which.length ? which : reads.map((_, i) => i)) reads[n].finish()
    await Promise.resolve()
  }
  const calls = () => reads.map((x) => x.provider)
  return { manager, reads, calls, timers, changes, settle }
}

test('首次展示按工具各查一次，菜单限频和后台恢复各自判断新鲜度', async (ctx) => {
  const { manager: m, timers: t, calls, settle } = probe(ctx)
  m.setVisible(true)
  m.setVisible(true)
  await m.refresh(true)
  assert.deepEqual(calls(), providers)
  await settle()
  t.tick(30_000)
  m.onUsage('codex')()
  t.tick(1_500)
  await settle()
  t.tick(28_500)
  void m.refresh()
  assert.deepEqual(calls().slice(3), ['codex', 'google', 'claude'])
  await settle()
  m.setVisible(false)
  t.tick(271_500)
  assert.equal(calls().length, 6)
  m.setVisible(true)
  assert.deepEqual(m.active, ['codex'])
  await settle()
  t.tick(28_500)
  assert.deepEqual(m.active, ['google', 'claude'])
  await settle()
  assert.deepEqual(calls(), [...providers, ...providers, ...providers])
})

test('连续完成的任务合并额度查询，后续完成不延后首项，主动刷新能提前消费待查项', async (ctx) => {
  const { manager: m, timers: t, settle, calls } = probe(ctx)
  m.setVisible(true)
  await settle()
  const report = [m.onUsage('codex'), m.onUsage('codex'), m.onUsage('codex')]
  report[0]()
  t.tick(420)
  report[1]()
  t.tick(375)
  report[2]()
  t.tick(704)
  assert.deepEqual(calls(), providers)
  t.tick(1)
  assert.deepEqual(m.active, ['codex'])
  await settle()
  t.tick(2_000)
  assert.deepEqual(calls(), [...providers, 'codex'])
  m.onUsage('google')()
  t.tick(150)
  void m.refresh(true)
  assert.deepEqual(m.active, providers)
  await settle()
  t.tick(3_000)
  assert.deepEqual(calls(), [...providers, 'codex', ...providers])
})

test('同一账户的密集完成只读一次，刷新期间只补一次，互不等待', async (ctx) => {
  const { manager: m, timers: t, settle, calls, changes } = probe(ctx)
  m.setVisible(true)
  const done = m.onUsage('google')
  for (let i = 0; i < 20; i++) done()
  m.onUsage('codex')()
  t.tick(1_499)
  await settle(0, 2)
  assert.deepEqual(m.active, ['google'])
  assert.deepEqual(calls(), providers)
  t.tick(1)
  assert.deepEqual(calls().slice(3), ['codex'])
  await settle(1)
  t.tick(0)
  assert.deepEqual(m.active, ['codex', 'google'])
  for (let i = 0; i < 20; i++) done()
  t.tick(1_500)
  assert.equal(calls().length, 5)
  await settle()
  t.tick(0)
  assert.deepEqual(m.active, ['google'])
  await settle()
  t.tick(60_000)
  assert.deepEqual(calls().slice(3), ['codex', 'google', 'google'])
  assert.deepEqual(changes.at(-1), [])
})

test('切换账户只取消对应的查询，往返切换也不能被旧结果或旧任务触发', async (ctx) => {
  const { manager: m, timers: t, reads, calls, changes, settle } = probe(ctx)
  m.setVisible(true)
  const old = m.onUsage('codex')
  old()
  m.invalidate('codex')
  const half = m.onUsage('codex')
  m.invalidate('codex')
  assert.deepEqual(
    reads.map((r) => r.signal.aborted),
    [true, false, false, true, false],
  )
  const n = changes.length
  await settle(0, 3)
  old()
  half()
  t.tick(1_500)
  assert.equal(changes.length, n)
  assert.deepEqual(m.active, providers)
  await settle()
  t.tick(500)
  assert.deepEqual(calls().slice(3), ['codex', 'codex'])
  assert.deepEqual(m.active, [])
})

test('隐藏不取消当前读取，可手动刷新，恢复仍补读，停止后不会再唤醒', async (ctx) => {
  const { manager: m, timers: t, reads, calls, changes, settle } = probe(ctx)
  m.setVisible(true)
  m.setVisible(false)
  assert(reads.every((r) => !r.signal.aborted))
  await settle()
  t.tick(1_000_000)
  assert.deepEqual(calls(), providers)
  void m.refresh(true)
  m.onUsage('codex')()
  await settle()
  t.tick(5_000)
  assert.equal(calls().length, 6)
  m.setVisible(true)
  assert.deepEqual(m.active, ['codex'])
  const count = changes.length
  m.onUsage('google')()
  m.stop()
  assert(reads.at(-1)?.signal.aborted)
  assert.deepEqual(m.active, [])
  m.setVisible(true)
  m.invalidate('google')
  await m.refresh(true)
  await settle()
  t.tick(400_000)
  assert.equal(changes.length, count)
  assert.equal(calls().length, 7)
})

test('回拨系统时间后恢复窗口，不能等未来的时间戳再更新', async (ctx) => {
  const { manager: m, timers: t, settle } = probe(ctx)
  m.setVisible(true)
  await settle()
  m.setVisible(false)
  t.setTime(100)
  m.setVisible(true)
  assert.deepEqual(m.active, providers)
})

test('只给正在读取的工具显示进度，反重力两个额度组同进同退', () => {
  const db = { refreshing: true, refreshingProviders: ['google'] as Provider[] }
  assert(!refreshingFor(db, 'codex'))
  assert(!refreshingFor(db, 'claude'))
  assert(refreshingFor(db, 'google'))
  assert(refreshingFor(db, 'partner'))
  assert(refreshingFor({ refreshing: true }, 'codex'))
})
