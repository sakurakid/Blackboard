import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Run, Task, Provider } from '../src/shared'
import { thread, threadView } from '../src/main/thread'

const providers: Provider[] = ['codex', 'google', 'claude']
function compare(message: string, answers: string[]) {
  return answers.map(
    (answer, index) =>
      ({
        id: 'run-' + index,
        state: '已完成',
        provider: providers[index],
        model: '本地型号',
        account: '仅供本机',
        time: '示例时间',
        prompt: '独立回答的内部指令',
        dispatch: { id: 'group', index, message, direct: { kind: 'compare', providers } },
        answer,
      }) as Run,
  )
}
function view(runs: Run[], stored = thread({ runs }), excluding?: string) {
  return threadView({ runs } as Task, stored, thread({ runs }), excluding)
}

test('长问题和长答复平分余量，短答保全，组合字符与家庭表情不被切断', () => {
  const emoji = '👩🏽‍💻'
  const accent = 'e\u0301'
  const block = '开发' + emoji + accent
  const runs = compare('问题开头' + block.repeat(3000) + '问题末尾', [
    '甲开头' + block.repeat(7000) + '甲判断',
    '乙开头' + block.repeat(10000) + '乙判断',
    '完整短答',
  ])
  const before = structuredClone(runs)
  const { tail, log, comparison } = view(runs)
  assert.equal(comparison?.excerpt, true)
  assert(tail.length <= 16000 && tail.length > 15940)
  for (const text of [
    '问题开头',
    '问题末尾',
    '甲开头',
    '甲判断',
    '乙开头',
    '乙判断',
    '完整短答',
  ])
    assert(tail.includes(text))
  const sections = tail.split('\n\n## ')
  assert.equal(sections.length, 4)
  for (const section of sections.slice(0, 3)) {
    assert(section.length > 5200 && section.length < 5400)
    assert.match(section, /中间内容已省略/)
  }
  assert.doesNotMatch(
    tail
      .replaceAll(emoji, '')
      .replaceAll(accent, '')
      .replaceAll('Codex', '')
      .replaceAll('Google', '')
      .replaceAll('Claude', ''),
    /[e\u0301\u200d\ud800-\udfff]/,
  )
  assert(log.length > 150000)
  assert.deepEqual(runs, before)
  assert.equal(log, thread({ runs }))
  assert.equal(view(runs, thread({ runs }, true)).tail, tail)
  assert.doesNotMatch(tail, /内部指令|仅供本机/)
})

test('前文只占剩余空间，不向后继提供失败、未执行或被排除的内容', () => {
  const [first, second] = compare('上轮问题', ['不可靠的未完成文本', '第二家完整回复'])
  first.state = '已中断'
  const prev = {
    ...first,
    dispatch: undefined,
    state: '已完成' as const,
    answer: '旧记录'.repeat(8000) + '较早结尾',
  }
  const items = [prev, first, second]
  const { tail, log, answers } = view(items)
  assert.equal(answers?.length, 1)
  assert.equal(answers[0].id, second.id)
  assert.equal(answers[0].provider, second.provider)
  assert.match(answers[0].revision, /^[a-f0-9]{64}$/)
  assert.doesNotMatch(JSON.stringify(answers), /未完成文本|完整回复/)
  assert(tail.length <= 16000)
  assert.match(tail, /已省略较早的对话/)
  assert.match(tail, /较早结尾/)
  assert.match(tail, /Codex · 已中断/)
  assert.match(tail, /Google · 已完成\n第二家完整回复/)
  assert.match(tail, /Claude · 未执行/)
  assert.doesNotMatch(tail, /不可靠的未完成文本/)
  const next = [
    ...items,
    {
      ...prev,
      id: 'new',
      answer: '综合步骤',
      dispatch: { ...first.dispatch!, id: 'next', direct: undefined },
    },
  ]
  assert.deepEqual(view(next, thread({ runs: next }), 'next'), { tail, log, answers })
  assert(view(next).tail.endsWith('综合步骤'))
})

test('手改记录保持原文和旧版截尾规则，不按模型重新分配或覆盖', () => {
  const group = compare('初始问题', ['甲', '乙', '丙'])
  assert.equal(view(group).comparison?.excerpt, false)
  const manual = '保留这条手工结论'
  assert.deepEqual(view(group, manual), { tail: manual, log: manual })
  const long = manual.repeat(3000)
  assert.equal(view(group, long).tail, '（仅最近 16000 字）\n' + long.slice(-16000))
  assert.throws(() => view(group, manual, 'group'), /历史内容已变化/)
  group[1].answer = '   '
  assert.equal(view(group).comparison, undefined)
  const ordinary = [{ ...group[0], dispatch: undefined, answer: '普通回复' }]
  assert.equal(view(ordinary).tail, thread({ runs: ordinary }))
})
