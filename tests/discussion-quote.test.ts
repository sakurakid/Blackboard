import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { directKey, reviewSnapshot } from '../src/direct'
import { Engine } from '../src/main/engine'
import { hash } from '../src/main/workspace'
import { type Provider, quoteLimit } from '../src/shared'
import { contextInfo } from '../src/renderer/context-info'
import { type Reply, scenario, until } from './team-fixture'

const image =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const hidden = '旧问题-SHOULD-NOT-LEAK'
const extra = '另外不要忘记买车票。'
const idea = '先安排半小时，按兴趣选篇目。'
const reply = {
  answer: '先安排**半小时**，按兴趣选[篇目](https://example.invalid/private)。\n\n' + extra,
}
const question = '这个提议的缺点是什么？'

function chat(ctx: TestContext, replies: Partial<Record<Provider, Reply[]>>) {
  const fixture = scenario(ctx, replies)
  const { e } = fixture
  e.handle({ action: 'talk' })
  const t = e.db.tasks[0]
  const id = t.id
  const act = (action: string, value = '', version?: string) =>
    e.handle({ action, id, value, version })
  const model = (provider: Provider) =>
    e.handle({ action: 'model', id, provider, model: e.catalog(provider)[0].label })
  const select = (value: string, step = t.runs[0].id) => ({
    action: 'quote',
    id,
    value,
    step,
    version: reviewSnapshot(t, e.detail(t)),
    directKey: t.quote?.revision,
  })
  const send = () => {
    const snap = e.snapshot()
    return {
      action: 'send',
      id,
      value: t.draft,
      version: hash(snap.detail!.context),
      directKey: snap.quoteKey ?? directKey(t.direct),
    }
  }
  const ask = async (text: string) => {
    act('draft', text)
    e.handle(send())
    await until(() => !e.stops.has(id), '讨论未完成')
  }
  return { ...fixture, act, ask, t, select, send, model }
}

test('讨论只发送选段、黑板和本轮正文给换入的模型，标题、隐形链接、旧回答与旧图留在本机', async (ctx) => {
  const { e, t, act, ask, model, send, select, calls, disk, stdin } = chat(ctx, {
    codex: [reply],
    google: [{ answer: '需要确认可用时间。' }],
  })
  act('attach', image)
  await ask(hidden)
  assert.equal(t.title, hidden)
  assert(disk('codex-0').args.includes('--image'))
  const note = '偏好短篇。'
  act('board', note)
  act('draft', question)
  e.handle(select(idea))
  assert.equal(t.quote?.text, idea)
  assert.equal(t.quote?.label, 'Codex')
  assert(t.quote?.discussion)
  assert.equal(t.draft, question)
  assert.deepEqual(calls(), ['codex-0.txt'])
  const obsolete = send()
  model('google')
  assert.throws(() => e.handle(obsolete), /变化/)
  const snap = e.snapshot()
  assert(!snap.detail?.hasThread && !snap.detail?.reviewBasis)
  assert(!snap.reviewKey)
  assert.deepEqual(contextInfo(snap, t, question).sources, ['黑板', '引用选段'])
  const before = send()
  act('board', note + ' 用中文。')
  assert.throws(() => e.handle(before), /变化/)
  await ask(question)
  assert.deepEqual(calls(), ['codex-0.txt', 'google-0.txt'])
  assert.equal(t.runs.at(-1)?.quote?.text, idea)
  assert.equal(t.runs.at(-1)?.mode, '讨论')
  assert.equal(t.runs.at(-1)?.reviewedVersion, undefined)
  assert(t.runs.at(-1)?.solo && !t.quote && !t.single)
  const actual = stdin('google-0')
  assert(
    actual.includes(idea) && actual.includes(question) && actual.includes(note + ' 用中文。'),
  )
  assert.doesNotMatch(
    actual,
    /SHOULD-NOT-LEAK|Codex|车票|example\.invalid|thread-log|历史回答|项目测试|只读审查/,
  )
  assert.equal(t.runs.at(-1)?.attachments?.length || 0, 0)
})

test('同一条里的改选不丢草稿，过期的移除、替换与发送不能作用于新选段，重启可继续', async (ctx) => {
  const { e, t, act, ask, send, select, calls, root } = chat(ctx, { codex: [reply] })
  await ask(hidden)
  act('draft', question)
  e.handle(select(idea))
  const first = t.quote!.revision
  const oldSend = send()
  const replace = select(extra)
  e.handle(replace)
  assert.throws(() => e.handle(replace), /变化/)
  assert.throws(() => act('quote', '', first), /变化/)
  assert.throws(() => e.handle(oldSend), /变化/)
  assert.equal(t.quote?.text, extra)
  assert.equal(t.draft, question)
  const restored = new Engine(root)
  const current = restored.db.tasks.find((x) => x.id === t.id)!
  assert.deepEqual(current.quote, t.quote)
  assert.equal(current.draft, question)
  assert.equal(restored.detail(current).quoteStatus, 'current')
  act('quote', '', t.quote!.revision)
  assert.equal(t.quote, undefined)
  assert.equal(t.draft, question)
  assert(e.detail(t).context.includes(hidden))
  assert.deepEqual(calls(), ['codex-0.txt'])
})

test('编辑历史、来源失效、空正文和伪造选段不触发调用，可以移除引用', async (ctx) => {
  const { e, t, act, ask, send, select, calls } = chat(ctx, { codex: [reply] })
  await ask(hidden)
  assert.throws(() => e.handle(select('未出现的结论')), /重新选择/)
  assert.throws(() => e.handle(select('字'.repeat(quoteLimit + 1))), /较长/)
  assert.throws(() => e.handle(select(idea, t.id)), /来源/)
  e.handle(select(idea))
  assert.throws(() => e.handle(send()), /要求|输入/)
  act('draft', question)
  const ready = send()
  fs.appendFileSync(path.join(e.board(t), 'thread-log.md'), '\n改过的历史')
  assert.equal(e.detail(t).quoteStatus, 'unknown')
  assert(!e.snapshot().quoteKey)
  assert.throws(() => e.handle(ready), /变化/)
  assert.equal(t.draft, question)
  assert.equal(t.quote?.text, idea)
  act('quote', '', t.quote!.revision)
  assert.throws(() => e.handle(select(idea)), /来源/)
  assert.deepEqual(calls(), ['codex-0.txt'])
})

test('分别回答中仅引用其中一句，不夹带另一家或原问题，新的图片照常随本轮发出', async (ctx) => {
  const { e, t, act, ask, model, select, calls, stdin, disk } = chat(ctx, {
    claude: [reply],
    google: [{ answer: '另一个模型的长答案' }],
    codex: [{ answer: '仅根据引文回答。' }],
  })
  e.handle({ action: 'direct', id: t.id, value: 'compare', recipients: ['claude', 'google'] })
  await ask(hidden)
  assert.equal(t.runs.length, 2)
  const first = t.runs.find((x) => x.provider === 'claude')!
  e.handle(select(idea, first.id))
  model('codex')
  act('attach', image)
  await ask(question)
  assert.deepEqual(calls(), ['claude-0.txt', 'codex-0.txt', 'google-0.txt'])
  assert(disk('codex-0').args.includes('--image'))
  assert(stdin('codex-0').includes(idea))
  assert.doesNotMatch(
    stdin('codex-0'),
    /SHOULD-NOT-LEAK|另一个模型|车票|example\.invalid|Claude|Gemini/,
  )
})
