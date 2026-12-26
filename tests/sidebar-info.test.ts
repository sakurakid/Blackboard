import assert from 'node:assert/strict'
import test from 'node:test'
import type { Task } from '../src/shared'
import { taskAgent, taskHints } from '../src/renderer/sidebar-info'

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
test('历史中的多人标记以新选择为准', () => {
  const t = task('a', {
    summary: { status: '已回复', runs: 3, provider: 'google', compared: true },
  })
  assert(taskAgent(t).compared)
  t.direct = { kind: 'compare', providers: ['google', 'claude'] }
  assert.deepEqual(taskAgent(t), { provider: 'google', compared: true })
  t.direct = { kind: 'synthesis', providers: ['claude'] }
  assert.deepEqual(taskAgent(t), { provider: 'claude', compared: false })
})
