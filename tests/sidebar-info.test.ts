import assert from 'node:assert/strict'
import test from 'node:test'
import type { Task, Profile, Run } from '../src/shared'
import { freshQuota, quotaTarget, taskAgent, taskHints } from '../src/renderer/sidebar-info'

const task = (id: string, fields: Partial<Task> = {}): Task =>
  ({
    id,
    pid: 'p',
    title: '数据导入',
    branch: '',
    provider: 'codex',
    runs: [],
    ...fields,
  }) as Task

test('左栏为同项目重名任务补充分支或模型，不同项目和归档互不干扰', () => {
  const items = [
    task('one', { branch: 'fix/csv' }),
    task('two', { branch: 'fix/xlsx' }),
    task('else', { pid: 'b' }),
    task('old', { archived: true }),
    task('main', { title: '另一项' }),
    task('talk-1', { provider: 'google' }),
    task('d2fa'),
    task('40af'),
  ]
  assert.deepEqual(Object.fromEntries(taskHints(items)), {
    one: 'fix/csv',
    two: 'fix/xlsx',
    'talk-1': 'Google',
    d2fa: 'Codex · d2fa',
    '40af': 'Codex · 40af',
  })
})
test('历史中的多人标记与下一轮额度分开，明确点名后两处都跟随新选择', () => {
  const t = task('a', {
    summary: { status: '已回复', runs: 3, provider: 'google', compared: true },
  })
  assert(taskAgent(t).compared)
  assert.deepEqual(quotaTarget(t).providers, ['codex'])
  t.direct = { kind: 'compare', providers: ['google', 'claude'] }
  assert.deepEqual(quotaTarget(t).providers, ['google', 'claude'])
  t.direct = { kind: 'synthesis', providers: ['claude'] }
  assert.deepEqual(taskAgent(t), { provider: 'claude', compared: false })
  assert.deepEqual(quotaTarget(t).providers, ['claude'])
})
test('发送清除草稿后依然以整组参与者为准，计划可包含同一家多步和额外规划者', () => {
  const running = {
    provider: 'google',
    account: '个人',
    state: '执行中',
    dispatch: {
      steps: [{ provider: 'google' }, { provider: 'google' }],
      planner: { provider: 'codex' },
    },
  } as Run
  const t = task('ongoing', { runs: [running] })
  assert.deepEqual(quotaTarget(t), { providers: ['google', 'codex'], account: '个人' })
  running.dispatch!.direct = { kind: 'compare', providers: ['claude', 'google'] }
  assert.deepEqual(quotaTarget(t).providers, ['claude', 'google'])
  delete running.dispatch
  assert.deepEqual(quotaTarget(t), { providers: ['google'], account: '个人' })
  running.state = '已完成'
  assert.deepEqual(quotaTarget(t), { providers: ['codex'] })
  assert.deepEqual(quotaTarget().providers, [])
})
test('额度环只取五分钟内的最低有效值，0% 可见，过期、异常和缓存都不能当作实时数据', () => {
  const now = Date.UTC(2026, 11, 25)
  const row = (remaining: number, age = 0) => ({
    label: '5 小时',
    remaining,
    reset: new Date(now + 3600000 - age).toISOString(),
  })
  const a: Profile = {
    name: '工作',
    updated: now,
    windows: [row(63), row(25), row(0, 3600000)],
  }
  assert.equal(freshQuota(a, now), 25)
  assert.equal(freshQuota(a, now + 299999), 25)
  assert.equal(freshQuota(a, now + 300000), undefined)
  assert.equal(freshQuota({ ...a, windows: [row(0)] }, now), 0)
  assert.equal(freshQuota({ ...a, windows: [row(100)] }, now), 100)
  assert.equal(freshQuota({ ...a, windows: [] }, now), undefined)
  assert.equal(freshQuota({ ...a, updated: now + 1 }, now), undefined)
  assert.equal(freshQuota({ ...a, native: true }, now), undefined)
  for (const remaining of [-1, 101, NaN, Infinity]) {
    assert.equal(freshQuota({ ...a, windows: [row(remaining)] }, now), undefined)
  }
  for (const flag of [{ cached: true }, { relay: true }, { signedOut: true }]) {
    const info = { ...flag, windows: a.windows, note: '读取失败', updated: now }
    assert.equal(freshQuota({ ...a, info }, now), undefined)
  }
})
