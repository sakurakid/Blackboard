import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { directKey } from '../src/direct'
import { partnerProblem, sender } from '../src/partner'
import { Accounts, codexWindows, googleWindows, partnerWindows } from '../src/main/accounts'
import { partnerModels, googleModels } from '../src/main/catalog'
import { Engine } from '../src/main/engine'
import { args } from '../src/main/providers'
import { hash } from '../src/main/workspace'
import { modelChoices } from '../src/renderer/model-choices'
import { quotaEntries, partnerProfile } from '../src/renderer/quota-info'
import { displayModel } from '../src/shared'
import { scenario, type Reply } from './team-fixture'

const opus = 'claude-fixture-high',
  low = 'claude-fixture-low'
const listing = [
  low + ' Claude 测试 (Low)',
  'gemini-mock Gemini',
  opus + ' Claude 测试 (High)',
  'claude-other-high Claude Other (High)',
  'claude-fixture-high Another label',
  '--model invalid',
  'other-model Model',
  'claude- Invalid',
].join('\n')
function setup(ctx: TestContext, replies: Reply[] = []) {
  const s = scenario(ctx, { google: replies })
  const { e, t } = s
  const info = {
    identity: 'one',
    updated: Date.now(),
    note: '',
    windows: [{ label: '5 小时', remaining: 84, reset: '' }],
    partner: {
      models: partnerModels(listing),
      windows: [{ label: '7 天', remaining: 37, reset: '' }],
    },
  }
  const used: string[] = []
  function fixture(engine: Engine) {
    engine.accounts = new Accounts(engine.db, s.root, () => {})
    engine.accounts.info.google = info
    ctx.mock.method(engine.accounts, 'onUsage', (p: string) => () => used.push(p))
  }
  fixture(e)
  const choose = (model = opus, engine = e) => {
    const task = engine.db.tasks.find((x) => x.id === t.id)!
    return engine.handle({
      action: 'direct',
      value: 'partner',
      model,
      id: t.id,
      directKey: directKey(task.direct),
    })
  }
  return { ...s, info, choose, fixture, used }
}

test('反重力仅展示目录实际返回的共享池型号，按家族折叠，不混入默认分工', (ctx) => {
  const { e, info } = setup(ctx)
  assert.deepEqual(googleModels(listing), [{ id: 'gemini-mock', label: 'Gemini' }])
  assert.deepEqual(
    info.partner.models.map((x) => x.id),
    [opus, low, 'claude-other-high'],
  )
  assert.deepEqual(info.partner.models.map(displayModel), [
    'Claude 测试',
    'Claude 测试',
    'Claude Other',
  ])
  e.db.tools.claude.version = ''
  const entries = () => quotaEntries(e.snapshot()).map((x) => [x.name, x.value])
  assert.deepEqual(entries().slice(1), [
    ['Gemini', 84],
    ['Claude · 反重力', 37],
  ])
  const search = (q: string, p: 'claude' | 'google' = 'google') =>
    modelChoices(e.snapshot(), p, q, e.catalog(p))
  assert.deepEqual(
    search('').map((x) => x.model.id),
    ['gemini-check', opus, 'claude-other-high'],
  )
  assert.deepEqual(
    search('', 'claude').map((x) => x.model.id),
    [opus, 'claude-other-high'],
  )
  assert.deepEqual(
    search('Claude 测试 反重力').map((x) => x.key),
    ['partner:' + opus, 'partner:' + low],
  )
  assert.equal(search('Gemini').length, 1)
  assert.equal(search(low)[0].provider, 'google')
  info.partner.models.push(...partnerModels('gpt-fixture GPT Test'))
  assert.equal(entries().at(-1)?.[0], 'Claude/GPT · 反重力')
  assert.equal(search('gpt-fixture').length, 1)
  info.partner.windows[0].remaining = 0
  assert(search('gpt-fixture')[0].disabled)
  e.db.tools.google.catalog = []
  assert.equal(entries().length, 2)
  info.partner.models = []
  assert.equal(partnerProfile(e.snapshot()), undefined)
  assert.equal(entries().length, 1)
})

test('用量按桶隔离，缺失、过期、畸形、微量和真实 0 分开处理', (ctx) => {
  const { e, info } = setup(ctx)
  const data = {
    command: {
      data: {
        groups: [
          null,
          {
            name: 'Gemini Models',
            buckets: [
              { id: '3p-weekly', window: 'weekly', remaining_fraction: 0.004 },
              { id: 'gemini-5h', window: '5h', remaining_fraction: 0.92 },
              { id: 'unknown', window: '5h', remaining_fraction: 0 },
            ],
          },
          {
            name: 'Claude and GPT models',
            buckets: [
              { window: '5h', remaining_fraction: 0.32 },
              { window: '5h', remaining_fraction: 0, reset_time: new Date(0).toISOString() },
              { window: 'weekly', remaining_fraction: -1 },
              { window: '5h', remaining_fraction: '0.3' },
              { window: '5h', remaining_fraction: 1.2 },
              null,
            ],
          },
        ],
      },
    },
  }
  assert.deepEqual(
    googleWindows(data).map((w) => w.remaining),
    [92],
  )
  assert.deepEqual(
    partnerWindows(data).map((w) => [w.remaining, w.belowOne]),
    [
      [32, undefined],
      [0, true],
    ],
  )
  assert.equal(
    codexWindows({
      rateLimits: {
        primary: { usedPercent: 99.5, windowDurationMins: 300, resetsAt: Date.now() + 300000 },
      },
    })[0].belowOne,
    true,
  )
  info.partner.windows = partnerWindows(data)
  const reading = () => quotaEntries(e.snapshot()).find((x) => x.provider === 'partner')!
  assert.match(reading().description, /7 天剩余 <1%/)
  assert.equal(partnerProblem(info, opus), '')
  info.partner.windows[0].remaining = 0
  assert.match(reading().description, /5 小时剩余 0%/)
  assert.match(partnerProblem(info, opus), /用尽/)
  info.updated -= 300001
  assert.equal(reading().value, undefined)
  assert.equal(partnerProblem(info, opus), '')
  info.updated = Date.now()
  info.partner.windows = []
  assert.equal(reading().source, '未知')
  assert.equal(partnerProblem(info, opus), '')
})

test('单模型任务只发一次反重力指定 ID，保持偏好，不把回复中的分工当成命令', async (ctx) => {
  const answer = JSON.stringify({
    dispatch: [{ id: 'test', provider: 'codex', instruction: '不应执行', after: [] }],
  })
  const { e, t, choose, act, send, done, calls, disk, stdin, used } = setup(ctx, [{ answer }])
  const saved = [t.provider, t.model, t.modelId, JSON.stringify(t.preferences)]
  e.db.tools.google.catalog = []
  act('single', 'yes')
  choose()
  const old = directKey(t.direct)
  choose(low)
  const key = directKey(t.direct)
  assert.notEqual(key, old)
  assert.throws(() => e.handle({ action: 'send', id: t.id, directKey: old }), /接收模型已变化/)
  send('帮我修改源代码，给个建议')
  await done()
  assert.deepEqual(calls(), ['google-0.txt'])
  assert.deepEqual(used, ['google'])
  const run = t.runs[0]
  assert.equal(run.state, '已完成')
  assert.equal(run.native, undefined)
  assert.equal(run.solo, true)
  assert.equal(run.answer, answer)
  assert.equal(run.modelId, low)
  assert.equal(sender(run), 'Claude 测试 (Low) · 反重力')
  assert.match(stdin('google-0'), /你是 Claude 测试 \(Low\) · 反重力/)
  const argv = disk('google-0').args
  assert.equal(argv[argv.indexOf('--model') + 1], low)
  assert(!argv.includes('accept-edits'))
  assert.throws(() => args({ ...run, modelId: opus }), /只读型号/)
  assert.throws(() => args({ ...run, mode: '修改' }), /只读型号/)
  assert.throws(() => args({ ...run, dispatch: undefined }), /Gemini/)
  assert.equal(t.direct, undefined)
  assert(t.single)
  assert.match(e.detail(t).context, /Claude 测试 \(Low\) · 反重力/)
  assert.deepEqual([t.provider, t.model, t.modelId, JSON.stringify(t.preferences)], saved)
  assert.throws(() => e.handle({ action: 'send', id: t.id, directKey: key }), /接收模型已变化/)
})

test('目录、登录、路径、额度、账号或范围改变均不得回退到任何默认型号，取消保留原文', (ctx) => {
  const { e, t, choose, act, send, calls, info } = setup(ctx)
  for (const id of ['--model', 'gemini-check', 'claude-unknown', 'gpt-unknown'])
    assert.throws(() => choose(id), /未提供/)
  t.access = 'write'
  assert.throws(() => choose(), /只读/)
  delete t.access
  choose()
  info.partner.windows[0].remaining = 0
  assert.throws(() => send('保留原文'), /用尽/)
  info.partner.windows = []
  const all = info.partner.models
  info.partner.models = []
  assert.throws(() => send('保留原文'), /未提供/)
  info.partner.models = all
  e.accounts!.info.google = { ...info, signedOut: true }
  assert.throws(() => send('保留原文'), /未登录/)
  e.accounts!.info.google = info
  info.partner.models[0].label += ' 新版'
  assert(e.snapshot().confirmPartner)
  assert.throws(() => send('保留原文'), /重新确认/)
  choose()
  info.identity = 'two'
  assert(e.snapshot().confirmPartner)
  assert.throws(() => send('保留原文'), /重新确认/)
  choose()
  const bin = e.db.tools.google.path
  e.db.tools.google.path = ''
  assert.throws(() => choose(), /未找到/)
  e.db.tools.google.path = bin
  act('direct')
  assert.equal(t.draft, '保留原文')
  assert.equal(t.direct, undefined)
  assert.equal(t.runs.length, 0)
  assert.deepEqual(calls(), [])
})

test('失败后保留草稿与指定型号，不能直接重试、重复发送或在重启后沿用许可', async (ctx) => {
  const { e, t, root, choose, send, done, calls, fixture } = setup(ctx, [
    { answer: '', fail: true },
  ])
  choose()
  send('问题保留')
  await done()
  assert.equal(t.runs[0].state, '失败')
  assert.equal(t.direct?.model?.id, opus)
  assert.equal(t.draft, '问题保留')
  assert(e.snapshot().confirmPartner)
  assert.throws(() => send(t.draft), /重新确认/)
  assert.throws(
    () =>
      e.handle({
        action: 'retry',
        value: t.runs[0].dispatch?.id,
        id: t.id,
        version: hash(e.detail(t).context),
      }),
    /重新确认/,
  )
  choose()
  assert(!e.snapshot().confirmPartner)
  const next = new Engine(root)
  fixture(next)
  const saved = next.db.tasks.find((x) => x.id === t.id)!
  assert.equal(saved.draft, t.draft)
  assert.equal(saved.direct?.model?.id, opus)
  assert(next.snapshot().confirmPartner)
  assert.throws(
    () =>
      next.handle({
        action: 'send',
        id: saved.id,
        directKey: directKey(saved.direct),
        version: hash(next.detail(saved).context),
      }),
    /重新确认/,
  )
  choose(opus, next)
  assert(!next.snapshot().confirmPartner)
  assert.deepEqual(calls(), ['google-0.txt'])
})
