import { test } from 'node:test'
import assert from 'node:assert/strict'
import { needsAttention, taskFlags } from '../src/shared'
import { attentionSummary, nextAttention, refreshPass, visit } from '../src/renderer/attention'

test('待查看按状态识别，未读不掩盖失败，执行中和归档不入列', () => {
  for (const state of ['失败', '测试失败', '待核对', '待写入', '已中断']) {
    const flags = taskFlags(state)
    assert(needsAttention({}, flags))
    assert(needsAttention({ unread: '1' }, flags))
    assert(!needsAttention({ unread: '1', archived: true }, flags))
  }
  for (const state of ['测试中', '执行中'])
    assert(!needsAttention({ unread: '1' }, taskFlags(state)))
  for (const state of ['已回复', '待开始', '已合并', '已提交', '有改动', '测试通过']) {
    assert(!needsAttention({}, taskFlags(state)))
    assert(needsAttention({ unread: 'later' }, taskFlags(state)))
  }
})

test('待查看区分待处理和仅未读，大数保留精确读数', () => {
  assert.deepEqual(attentionSummary(0, 0), {
    total: 0,
    exact: '暂无待查看任务',
    text: '暂无待查看任务',
  })
  assert.equal(attentionSummary(0, 4).text, '未读 4')
  assert.equal(attentionSummary(2, 0).text, '待处理 2')
  assert.equal(attentionSummary(1, 1).text, '待处理 1 · 仅未读 1')
  assert.deepEqual(attentionSummary(101, 145), {
    total: 246,
    exact: '待处理 101 · 仅未读 145',
    text: '待处理 99+ · 仅未读 99+',
  })
})

test('待查看固定本轮顺序，跳过消失的任务，迟到的任务接在末尾，拒绝切换不消费目标', () => {
  const ids = ['issue', 'first', 'remove', 'last']
  const initial = nextAttention(undefined, ids, 'start')
  assert.equal(initial.next, 'issue')
  assert.equal(nextAttention(initial.round, ids, 'start').next, 'issue')
  const a = visit(initial.round, 'issue', 'start')
  const b = refreshPass(a, ['new', 'last', 'issue', 'first'])
  assert.deepEqual(b.pending, ['first', 'last', 'new'])
  assert.equal(refreshPass(b, ['issue', 'new', 'last', 'first']), b)
  const c = visit(b, 'last', 'issue')
  assert.deepEqual(c.pending, ['first', 'new'])
  const d = visit(c, 'first', 'last')
  assert.equal(nextAttention(d, ['issue', 'new', 'last'], 'first').next, 'new')
  assert.deepEqual(initial.round.pending, ids)
  assert.equal(initial.round.visited.size, 0)
})

test('末尾给出重看选择，窗口之间不共享进度，新未读由下轮访问', () => {
  const ids = ['a', 'b', 'c']
  const first = visit(refreshPass(undefined, ids), 'b', 'a')
  const second = visit(first, 'c', 'b')
  const last = nextAttention(second, ['a', 'b', 'c'], 'c')
  assert.equal(last.restart, true)
  assert.equal(last.remaining, 0)
  assert.equal(last.next, 'a')
  const clean = nextAttention(undefined, ids, 'b')
  assert.equal(clean.restart, false)
  assert.equal(clean.remaining, 2)
  const late = nextAttention(second, ['a', 'd', 'b', 'c'], 'c')
  assert.equal(late.restart, false)
  assert.equal(late.next, 'd')
  assert.equal(nextAttention(second, ['c'], 'c').next, undefined)
  assert.equal(nextAttention(second, [], 'c').next, undefined)
  assert.equal(nextAttention(second, [], 'c').restart, false)
})
