import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { hash } from '../src/main/workspace'
import { Engine } from '../src/main/engine'
import { savedText } from '../src/main/history'
import { draftKey, sameQuestion, unanswered } from '../src/recall'
import { closeVersion, type Task } from '../src/shared'
import { file, scenario, until } from './team-fixture'

const image =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const note = '另一件事，整理下次会议的议程。'
const ask = '请解读这张图片'
const fail = { answer: '', fail: true, gate: 'finish' }

function swap(t: Task, discardChanges = false) {
  return {
    action: t.heldDraft ? 'returnDraft' : 'recall',
    id: t.id,
    value: t.draft,
    step: t.runs.at(-1)!.id,
    version: draftKey(t),
    discardChanges,
  }
}

function sendReady(e: Engine, t: Task) {
  const snap = e.snapshot()
  return {
    action: 'send',
    id: t.id,
    value: t.draft,
    version: hash(snap.detail!.context),
    directKey: snap.quoteKey || snap.recallKey,
  }
}

test('取回带图的失败提问只切换草稿，换模型后只发原问题，新草稿与图片原样归位', async (ctx) => {
  const { e, t, send, act, done, called, calls, release, stdin, disk, root } = scenario(ctx, {
    codex: [fail],
    claude: [{ answer: '这里是说明。' }],
  })
  act('access', 'read')
  act('attach', image)
  const first = t.attachments![0]
  send(ask)
  await until(() => called('codex-0'), '首次处理未开始')
  act('draft', note)
  act('attach', image)
  const next = t.attachments![0]
  assert.notEqual(next.src, first.src)
  release('finish')
  await done()
  const run = unanswered(t)!
  assert.equal(run.state, '失败')
  assert.equal(t.draft, note)
  assert(!sameQuestion(t, note, run))
  const recall = swap(t)
  e.handle(recall)
  assert.throws(() => e.handle(recall), /已变化/)
  assert.equal(t.draft, ask)
  assert.deepEqual(t.attachments, [first])
  assert.deepEqual(t.heldDraft?.attachments, [next])
  assert.equal(t.access, 'read')
  assert.equal(t.single, true)
  assert.throws(() => act('single', 'no'), /返回草稿/)
  assert.throws(() => act('access', 'write'), /只读/)
  assert.throws(() => act('direct', 'partner'), /返回草稿/)
  await assert.rejects(
    e.request({ action: 'close', id: t.id, version: closeVersion(t) }),
    /返回草稿/,
  )
  assert.equal(e.snapshot().reviewKey, undefined)
  const durable = savedText(e.file, 'offline')
  assert(durable.text.includes(note) && durable.text.includes(ask))
  const resumed = new Engine(root)
  const restored = resumed.db.tasks.find((x) => x.id === t.id)!
  assert.equal(restored.heldDraft?.draft, note)
  assert.equal(restored.draft, ask)
  assert.equal(calls().length, 1)
  const stale = sendReady(resumed, restored)
  resumed.handle({
    action: 'model',
    id: t.id,
    provider: 'claude',
    model: resumed.catalog('claude')[0].label,
  })
  assert.throws(() => resumed.handle(stale), /变化/)
  const choice = sendReady(resumed, restored)
  assert(choice.directKey)
  const active = resumed.handle(choice)
  assert.equal(restored.draft, note)
  assert.deepEqual(restored.attachments, [next])
  assert(!restored.heldDraft)
  assert(!restored.single)
  assert.equal(restored.access, 'read')
  assert.equal(typeof active, 'object')
  await until(() => !resumed.stops.size, '重发未结束')
  assert.equal(restored.runs.at(-1)?.state, '已完成')
  assert.deepEqual(restored.runs.at(-1)?.attachments, [first])
  assert(!disk('claude-0').args.includes('acceptEdits'))
  assert(stdin('claude-0').includes(ask))
  assert(!stdin('claude-0').includes(note))
  assert.deepEqual(calls(), ['claude-0.txt', 'codex-0.txt'])
})

test('改过正文或附件才需要确认，过时的确认不丢稿，切换任务不泄露暂存内容', async (ctx) => {
  const { e, t, send, act, done, called, calls, release, root } = scenario(ctx, {
    codex: [fail],
  })
  send('帮我想几个标题')
  await until(() => called('codex-0'), '首次处理未开始')
  act('draft', note)
  release('finish')
  await done()
  const prior = swap(t)
  act('attach', image)
  assert.throws(() => e.handle(prior), /已变化/)
  const picture = t.attachments![0]
  e.handle(swap(t))
  assert(!t.attachments?.length)
  e.handle(swap(t))
  assert.equal(t.draft, note)
  assert.deepEqual(t.attachments, [picture])
  e.handle(swap(t))
  act('draft', '重新写的版本')
  assert.throws(() => e.handle(swap(t)), /有修改/)
  const confirmed = swap(t, true)
  act('attach', image)
  const extra = path.join(root, 'images', t.attachments![0].src)
  assert.throws(() => e.handle(confirmed), /已变化/)
  act('quick')
  const row = e.snapshot().tasks.find((x) => x.id === t.id)!
  assert(!JSON.stringify(row).includes(note))
  assert(!('heldDraft' in row))
  assert.throws(() => e.handle(swap(t, true)), /已变化/)
  act('select')
  assert.throws(() => e.handle(swap(t)), /有修改/)
  const save = e.save
  e.save = () => {
    throw Error('模拟写入失败')
  }
  assert.throws(() => act('detach', path.basename(extra)), /未切换草稿/)
  assert.throws(() => e.handle(swap(t, true)), /未切换草稿/)
  assert(fs.existsSync(extra))
  assert.equal(t.attachments![0].src, path.basename(extra))
  e.save = save
  e.handle(swap(t, true))
  assert(!fs.existsSync(extra))
  assert(fs.existsSync(path.join(root, 'images', picture.src)))
  assert.equal(t.draft, note)
  assert.deepEqual(t.attachments, [picture])
  assert.equal(calls().length, 1)
})

test('已修改文件的失败不自动撤回，不续期一次性写权限，切换或发送保存失败均可重试', async (ctx) => {
  const { e, t, act, send, done, calls, release, root } = scenario(ctx, {
    codex: [{ ...file('notes.md', '保留我的文件'), ...fail }],
  })
  act('access', 'write')
  send('请处理这个')
  act('draft', note)
  release('finish')
  await done()
  const filename = path.join(t.dir, 'notes.md')
  assert.equal(fs.readFileSync(filename, 'utf8'), '保留我的文件')
  const save = e.save
  const blocked = () => {
    throw Error('模拟写入失败')
  }
  e.save = blocked
  assert.throws(() => e.handle(swap(t)), /未切换草稿/)
  e.save = save
  assert.equal(t.draft, note)
  assert(!t.heldDraft)
  e.handle(swap(t))
  assert(!t.access)
  const prompt = t.draft
  const sendAgain = sendReady(e, t)
  e.save = blocked
  assert.throws(() => e.handle(swap(t)), /未切换草稿/)
  assert.throws(() => e.handle(sendAgain), /未发送/)
  e.save = save
  assert.equal(t.draft, prompt)
  assert.equal(new Engine(root).db.tasks[0].heldDraft?.draft, note)
  e.handle(swap(t))
  assert.equal(t.draft, note)
  assert.equal(fs.readFileSync(filename, 'utf8'), '保留我的文件')
  assert.equal(calls().length, 1)
})

test('取回提问不把暂存草稿新选的文档交给另一个模型', async (ctx) => {
  const { e, root, release, stdin, calls } = scenario(ctx, {
    codex: [fail],
    claude: [{ answer: '收到原始说明' }],
  })
  const dir = path.join(root, '两份资料')
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir, 'public.md'), '原始说明-MAPLE')
  fs.writeFileSync(path.join(dir, 'private.md'), '另一件事-ORANGE')
  e.handle({ action: 'add', value: dir })
  const project = e.db.projects.find((p) => p.path === dir)!
  e.handle({ action: 'new', id: project.id, value: '整理原始说明' })
  const t = e.db.tasks[0]
  const id = t.id
  const model = (provider: 'codex' | 'claude') =>
    e.handle({ action: 'model', id, provider, model: e.catalog(provider)[0].label })
  model('codex')
  e.handle({ action: 'ref', id, value: 'public.md' })
  e.handle({ action: 'draft', id, value: '请整理文档' })
  e.handle(sendReady(e, t))
  e.handle({ action: 'draft', id, value: note })
  release('finish')
  await until(() => !e.stops.size, '初次处理超时')
  assert.match(stdin('codex-0'), /原始说明-MAPLE/)
  e.handle({ action: 'addRefs', id, value: JSON.stringify(['private.md']) })
  e.handle(swap(t))
  model('claude')
  e.handle(sendReady(e, t))
  await until(() => !e.stops.size, '重试超时')
  assert.match(stdin('claude-0'), /原始说明-MAPLE/)
  assert.doesNotMatch(stdin('claude-0'), /private\.md|另一件事-ORANGE|会议的议程/)
  assert.equal(t.draft, note)
  assert.deepEqual(t.refs, ['public.md', 'private.md'])
  assert.deepEqual(calls(), ['claude-0.txt', 'codex-0.txt'])
})

test('用户手动中止后可以只取回提问，往返和重新启动都不自动重发', async (ctx) => {
  const { e, t, act, send, done, called, calls, root } = scenario(ctx, { codex: [fail] })
  act('single', 'yes')
  send(ask)
  await until(() => called('codex-0'), '首次处理未开始')
  act('draft', note)
  act('stop')
  await done()
  assert.equal(unanswered(t)?.state, '已中断')
  e.handle(swap(t))
  assert.equal(t.draft, ask)
  const next = new Engine(root)
  const restored = next.db.tasks.find((x) => x.id === t.id)!
  assert.equal(restored.heldDraft?.draft, note)
  next.handle(swap(restored))
  assert(!restored.heldDraft)
  assert.equal(restored.draft, note)
  assert.equal(restored.single, true)
  assert.deepEqual(calls(), ['codex-0.txt'])
})

test('原图丢失或在取回前后被替换时不派发，删掉改动的图片后能继续', async (ctx) => {
  const { e, t, act, send, done, calls, release, root } = scenario(ctx, {
    codex: [fail, { answer: '已完成' }],
  })
  act('attach', image)
  const src = t.attachments![0].src
  send(ask)
  act('draft', note)
  release('finish')
  await done()
  const filename = path.join(root, 'images', src)
  const original = fs.readFileSync(filename, 'ascii')
  fs.unlinkSync(filename)
  assert.throws(() => e.handle(swap(t)), /原图|图片/)
  fs.writeFileSync(filename, original + 'AA')
  assert.throws(() => e.handle(swap(t)), /原图/)
  assert.equal(t.draft, note)
  assert(!e.db.tasks[0].heldDraft)
  fs.writeFileSync(filename, original)
  e.handle(swap(t))
  const request = sendReady(e, t)
  fs.writeFileSync(filename, original + 'AA')
  assert.throws(() => e.handle(request), /原图/)
  assert.equal(t.draft, ask)
  assert.equal(t.heldDraft?.draft, note)
  assert.equal(calls().length, 1)
  act('detach', src)
  assert(fs.existsSync(filename))
  e.handle(sendReady(e, t))
  await done()
  assert.equal(t.runs.at(-1)?.state, '已完成')
  assert.equal(t.draft, note)
  assert.equal(calls().length, 2)
})

test('任务里连续两次失败，旧轮次不能覆盖新稿，已看见回填后修改保留原图', async (ctx) => {
  const { t, e, act, send, release, done, calls } = scenario(ctx, { codex: [fail, fail] })
  const id = t.id
  act('attach', image)
  const src = t.attachments![0].src
  send(ask)
  const a = e.snapshot().inputTurn
  assert(a)
  release('finish')
  await done()
  assert.equal(t.draft, ask)
  assert.equal(t.attachments?.[0].src, src)
  act('draft', '补充说明')
  assert.equal(t.attachments?.[0].src, src)
  assert.throws(
    () => e.handle({ action: 'draft', id, value: '旧输入', inputTurn: a }),
    /已变化/,
  )
  assert.throws(() => e.handle({ ...sendReady(e, t), inputTurn: a }), /已变化/)
  assert.equal(t.draft, '补充说明')
  assert.equal(calls().length, 1)
  send('再解读这张图')
  const b = e.snapshot().inputTurn
  assert(b && a !== b)
  await done()
  assert.throws(() => e.handle({ action: 'attach', id, value: image, inputTurn: a }), /已变化/)
  assert.equal(t.attachments?.length, 1)
  assert.equal(t.attachments?.[0].src, src)
  e.handle({ action: 'draft', id, value: note, inputTurn: b })
  assert.equal(t.draft, note)
  assert.equal(t.attachments?.length, 0)
  e.handle({ action: 'attach', id, value: image, inputTurn: b })
  const current = t.attachments![0].src
  assert.notEqual(current, src)
  e.handle({ action: 'draft', id, value: note + ' 新', inputTurn: b })
  assert.equal(t.attachments?.[0].src, current)
  e.handle(swap(t))
  assert.equal(t.attachments?.[0].src, src)
  assert.equal(t.heldDraft?.attachments?.[0].src, current)
  assert.equal(calls().length, 2)
})

test('执行中开始粘贴，失败回填后才编码完，只加入新图；无效图片不破坏原稿', async (ctx) => {
  const { t, e, act, send, release, done } = scenario(ctx, { codex: [fail] })
  for (let i = 0; i < 4; i++) act('attach', image)
  const original = t.attachments!.slice()
  send(ask)
  const inputTurn = e.snapshot().inputTurn
  assert(inputTurn)
  release('finish')
  await done()
  const attach = (value: string) => e.handle({ action: 'attach', id: t.id, value, inputTurn })
  assert.throws(() => attach('不是图片'), /图片/)
  assert.equal(t.draft, ask)
  assert.deepEqual(t.attachments, original)
  attach(image)
  assert.equal(t.draft, '')
  assert.equal(t.attachments?.length, 1)
  assert(!original.some((x) => x.src === t.attachments?.[0].src))
  assert.deepEqual(t.runs.at(-1)?.attachments, original)
})

test('指定多位回答时失败，延迟到达的输入不会继承旧列表，原任务仍可接续', async (ctx) => {
  const { e, t, act, send, done, release, calls } = scenario(ctx, {
    codex: [fail],
    claude: [{ answer: '独立意见' }],
  })
  act('access', 'read')
  e.handle({ action: 'direct', id: t.id, value: 'compare', recipients: ['codex', 'claude'] })
  const recipients = t.direct
  send('比较几种可行的时间安排')
  const inputTurn = e.snapshot().inputTurn
  assert(inputTurn)
  release('finish')
  await done()
  assert.deepEqual(t.direct, recipients)
  e.handle({ action: 'draft', id: t.id, value: note, inputTurn })
  assert(!t.direct)
  assert.equal(t.draft, note)
  assert.equal(calls().length, 2)
  assert(t.runs.some((r) => r.dispatch && r.state === '失败'))
})

test('暂存草稿只剩文件时，取回后再次失败不能替新文件填入旧问题', async (ctx) => {
  const { e, t, act, send, done, release, stdin, root } = scenario(ctx, {
    codex: [fail, { ...fail, gate: 'again' }],
  })
  act('ref', '')
  send('先讨论我上次的问题')
  release('finish')
  await done()
  assert.equal(t.draft, '先讨论我上次的问题')
  act('draft', '')
  act('ref', 'rotation.ts')
  e.handle(swap(t))
  assert.equal(t.heldDraft?.ref, 'rotation.ts')
  assert.equal(t.ref, '')
  e.handle(sendReady(e, t))
  const restart = path.join(root, 'restart')
  fs.mkdirSync(restart)
  fs.copyFileSync(e.file, path.join(restart, 'state.json'))
  fs.cpSync(path.join(root, 'tasks'), path.join(restart, 'tasks'), { recursive: true })
  const replay = new Engine(restart).db.tasks[0]
  assert.equal(replay.runs.at(-1)?.state, '已中断')
  assert.equal(replay.draft, '')
  assert.equal(replay.ref, 'rotation.ts')
  release('again')
  await done()
  assert.equal(t.runs.at(-1)?.state, '失败')
  assert.doesNotMatch(stdin('codex-1'), /引用文件 rotation\.ts/)
  assert.equal(t.ref, 'rotation.ts')
  assert.equal(t.draft, '')
  assert(unanswered(t))
})
