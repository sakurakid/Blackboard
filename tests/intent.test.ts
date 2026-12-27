import assert from 'node:assert/strict'
import test from 'node:test'
import { canWrite, editPermission, questionOnly } from '../src/intent'
import { scenario } from './team-fixture'

test('疑问和后果评估不因句首是修改动词而自动取得写入权限', () => {
  for (const question of [
    '更新 README 吗？',
    '更新 README吗',
    '删除缓存会影响用户吗',
    '打包 Windows 了么',
    '安装器呢？',
    '打包还要多久？',
    '执行测试还有多久',
    '打包何时完成',
    'Fix the tests?',
    '更新 README？我还没决定',
    '更新 README 吗，等我想想',
    '修复？然后修改',
    '帮我看看，修改 README 好吗？',
    '更新 README，顺便看看会不会影响用户吗？',
    'Can you fix it, or explain why it fails?',
    '修复项目，真的需要这么做吗？',
    '帮我修改 app.ts 会让测试失败吗？',
    '请帮我修改，会破坏配置吗',
    '能否修一下 xx ？',
    'Can you explain, update README?',
    'Can you update README without impacting startup?',
    'Would you fix it before we agree?',
    'Could you update README? I still need to decide.',
    '帮我修改 app.ts 还是先不动好吗？',
    '修改 README，顺便看要不要改？',
    '修复 app.ts？真的要这样吗？',
    '按此方案更新 README.md，写明版本号可以吗？',
  ]) {
    assert.deepEqual(
      editPermission(question),
      { automatic: false, allowed: false, restricted: false },
      question,
    )
    assert(!canWrite(question, 'read'), question)
    assert(canWrite(question, 'write'), question)
  }
  for (const request of [
    '帮我修改 app.ts，可以吗？',
    '帮我调整样式好吗？',
    'Can you add a test?',
    'Could you fix app.ts?',
    '请修改 app.ts，可以吗',
    '修改 README，顺手核对版本号对吗？',
    '更新 README，顺便看版本对吗？',
    '更新 README，别改 LICENSE',
    '解释方案，然后修改实现',
    '更新 README.md。还有哪些风险？',
  ]) {
    assert(!questionOnly(request), request)
    assert(!canWrite(request, 'read'), request)
  }
  assert(!canWrite('只读，更新 README 吗？', 'write'))
})

test('同一任务提问只读，显式授权仅一轮，礼貌请求仍能直接执行', async (ctx) => {
  const { act, send, done, disk } = scenario(ctx, {
    codex: Array.from({ length: 4 }, () => ({ answer: '已回答' })),
  })
  act('single', 'yes')
  const question = '更新 README 吗？'
  for (const [i, message, access] of [
    [0, question, 'read-only'],
    [1, question, 'workspace-write'],
    [2, '删除缓存会影响用户吗', 'read-only'],
    [3, '帮我修改 README，可以吗？', 'workspace-write'],
  ] as const) {
    if (i === 1) act('access', 'write')
    send(message)
    await done()
    assert(disk('codex-' + i).args.includes(access))
  }
})

test('明确等用户确认或先别动手，手动可写也不能绕过', () => {
  const gate = { automatic: false, allowed: false, restricted: true }
  for (const draft of [
    '更新 README，先别动手',
    '请你先别动手，写入清单.md',
    '修改 app.ts 前先等我确认',
    '更新 README，等我确认再执行。',
    '等我的确认再写入清单.md',
    '打包 Windows，等我确认后再开始',
    '修改之前先问我',
    '更新 README 之前先向我确认',
    '等我同意后再修改 README',
    '我确认之前不要动手，修复脚本',
    '请等待我确认，先分析后修改',
    'Claude 实现，Google 只读评审。先别动手',
    'Claude 实现，Google 只读评审\n先别动手',
    'Claude 实现，Google 只读评审，等我确认再执行',
  ]) {
    assert.deepEqual(editPermission(draft), gate, draft)
    assert.deepEqual(editPermission(draft, 'write'), gate, draft)
  }
  for (const draft of [
    '更新 README，别改 LICENSE',
    '先确认版本号，再更新 README',
    '修改之前先确认版本号',
    '更新 README，等我确认后再发布',
    '实现“等我确认再执行”的提示',
    '修改“先别动手”这行说明',
    'Claude 实现，Google 只读评审，别动手',
    'Claude 实现，Google 只读别动手',
    'Claude 实现，Google 等我确认再评审',
  ]) {
    assert.deepEqual(
      editPermission(draft),
      { automatic: true, allowed: true, restricted: false },
      draft,
    )
  }
  assert(questionOnly('修改 README 前先确认'))
})

test('等本人确认时不让执行人启动，草稿与分工保留', async (ctx) => {
  const { t, e, act, send, calls, done, disk } = scenario(ctx, {
    codex: [{ answer: '等你确认' }],
  })
  const message = '更新清单.md，等我确认再动手'
  act('access', 'write')
  e.handle({ action: 'direct', id: t.id, value: 'pair', recipients: ['codex', 'claude'] })
  assert.throws(() => send(message), /只读/)
  assert.equal(t.draft, message)
  assert.equal(t.direct?.kind, 'pair')
  assert(!calls().length)
  act('direct')
  send(message)
  await done()
  assert(disk('codex-0').args.includes('read-only'))
  assert.equal(calls().length, 1)
})
