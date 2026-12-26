import assert from 'node:assert/strict'
import test from 'node:test'
import type { Task } from '../src/shared'
import { taskAgent, taskHints, titleOffsets, titleCut } from '../src/renderer/sidebar-info'

const titleSplits = (tasks: Task[], terms: string[]) => {
  const offsets = titleOffsets(tasks, terms)
  const cuts = new Map<string, number>()
  for (const { id, title } of tasks) {
    const cut = titleCut(title, offsets.get(id))
    if (cut) cuts.set(id, cut)
  }
  return cuts
}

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

test('很长的相似标题保留各自有区别的字，跨项目与归档的任务不参与', () => {
  const prefix = '整理订单提交流程和回归清单'
  const items = [
    task('web', { title: prefix + ' · 网页端' }),
    task('app', { title: prefix + ' · 安卓端' }),
    task('long', { title: prefix + ' · 网页端错误恢复后重新进入订单详情' }),
    task('dup', { title: prefix + ' · 网页端' }),
    task('archive', { title: prefix + ' · 客户端', archived: true }),
    task('other', { title: prefix + ' · 服务端', pid: 'q' }),
    task('short', { title: '短标题' }),
  ]
  const cuts = titleSplits(items, [])
  const tail = (i: number) => items[i].title.slice(cuts.get(items[i].id))
  assert.equal(tail(0), '网页端')
  assert.equal(tail(1), '安卓端')
  assert.match(tail(2), /^错误恢复/)
  assert.equal(tail(3), '网页端')
  for (const id of ['archive', 'other', 'short']) assert(!cuts.has(id))
  assert.deepEqual(titleSplits([...items].reverse(), []), cuts)
})
test('在末尾命中的搜索优先，短标题和完全相同的标题维持原样', () => {
  const title = '排查 DEV 付款步骤 Checkout 超时逻辑是否影响 Retry 次数'
  const items = [task('p', { title }), task('q', { title }), task('r', { title: '短标题' })]
  assert.equal(titleSplits(items, []).size, 0)
  const cuts = titleSplits(items, ['dev', 'retry'])
  assert.equal(title.slice(cuts.get('p')), 'Retry 次数')
  assert.equal(title.slice(cuts.get('q')), 'Retry 次数')
  assert(!cuts.has('r'))
})
test('复合表情和组合字符只能从字素边界断开', () => {
  const prefix = '整理批处理导入日志和显示 '
  const first = task('emoji1', { title: prefix + '👩🏽‍💻日志回放' })
  const second = task('emoji2', { title: prefix + '👩🏽‍🚀日志回放' })
  const cuts = titleSplits([first, second], [])
  assert.equal(cuts.get('emoji1'), prefix.length)
  assert.equal(cuts.get('emoji2'), prefix.length)
  const accents = [
    task('a', { title: prefix + 'e\u0301事件' }),
    task('b', { title: prefix + 'e\u0308事件' }),
  ]
  assert.equal(titleSplits(accents, []).get('a'), prefix.length)
})

test('大小写转换改变长度时，搜索仍按原文定位', () => {
  const title = '检查 İSTANBUL 相关页面 Retry 请求参数'
  const cuts = titleSplits([task('p', { title })], ['retry'])
  assert.equal(title.slice(cuts.get('p')), 'Retry 请求参数')
})
