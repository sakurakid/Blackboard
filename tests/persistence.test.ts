import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { thread } from '../src/main/thread'
import { Engine } from '../src/main/engine'
import { hash } from '../src/main/workspace'
import { file, plan, scenario, step, until } from './team-fixture'

function block(ctx: TestContext, file: string, afterRename = false, when = () => true) {
  const rename = fs.renameSync
  const stub = ctx.mock.method(fs, 'renameSync', (src: fs.PathLike, dest: fs.PathLike) => {
    if (dest !== file || !when()) return rename(src, dest)
    if (afterRename) rename(src, dest)
    throw Object.assign(Error('simulated file lock'), { code: 'EBUSY' })
  })
  return () => stub.mock.restore()
}

function watch(e: Engine) {
  const notes: string[] = []
  e.onResult = (_, label) => notes.push(label)
  return notes
}

test('回复后索引被锁，答复和新草稿可复制，补存不重发，通知只在成功后发一次', async (ctx) => {
  const { e, t, root, act, done, send, called, calls, release } = scenario(ctx, {
    codex: [{ answer: '仅本轮答复', gate: 'go' }],
  })
  const notices = watch(e)
  act('access', 'read')
  const original = t.title
  send('检查独立任务')
  await until(() => called('codex-0'), '没有首次调用')
  const unlock = block(ctx, e.file)
  release('go')
  await done()
  assert.equal(e.snapshot().saveIssue, '文件正被占用')
  assert.equal(t.runs[0].answer, '仅本轮答复')
  assert.deepEqual(notices, [])
  await e.request({ action: 'draft', id: t.id, value: '下一条草稿' })
  assert.throws(() => act('send', '下一条草稿', hash(e.detail(t).context)), /先重试保存/)
  for (const action of ['retry', 'merge', 'test', 'add', 'deliver'])
    assert.throws(() => act(action), /先重试保存/)
  const text = await e.request({ action: 'pendingText' })
  assert.equal(text, '检查独立任务\n\nCodex\n仅本轮答复\n\n草稿\n下一条草稿')
  assert(!text.includes(original))
  assert.throws(() => e.flushDrafts(), /未保存/)
  assert(e.saveIssue)
  unlock()
  act('retrySave')
  act('retrySave')
  assert.equal(e.saveIssue, undefined)
  assert.equal(await e.request({ action: 'pendingText' }), '')
  assert.deepEqual(notices, ['本轮完成'])
  assert.deepEqual(calls(), ['codex-0.txt'])
  const again = new Engine(root)
  assert.equal(again.db.tasks[0].runs[0].answer, '仅本轮答复')
  assert.equal(again.db.tasks[0].draft, '下一条草稿')
  assert.match(again.detail(again.db.tasks[0]).log, /仅本轮答复/)
})

test('补存发现索引外改时保留外部版本，未保存任务允许切回查看', async (ctx) => {
  const { e, t, root, send, called, calls, release, done } = scenario(ctx, {
    codex: [{ answer: '先前任务的答复', gate: 'go' }],
  })
  const notes = watch(e)
  send('先前任务的问题')
  await until(() => called('codex-0'), '未执行')
  e.handle({ action: 'quick', id: t.id })
  const other = e.db.current
  assert.notEqual(other, t.id)
  const old = fs.readFileSync(e.file)
  const unlock = block(ctx, e.file)
  release('go')
  await done()
  unlock()
  assert(e.saveIssue)
  e.handle({ action: 'select', id: t.id })
  assert.equal(e.snapshot().tasks.find((x) => x.id === t.id)?.runs[0].answer, '先前任务的答复')
  const external = Buffer.concat([old, Buffer.from(' \n')])
  fs.writeFileSync(e.file, external)
  e.handle({ action: 'retrySave' })
  assert.match(e.saveIssue!, /外部修改/)
  assert(fs.readFileSync(e.file).equals(external))
  assert.deepEqual(notes, [])
  fs.writeFileSync(e.file, old)
  e.flushDrafts()
  assert.equal(e.saveIssue, undefined)
  assert.equal(notes.length, 1)
  assert.deepEqual(calls(), ['codex-0.txt'])
  const reopened = new Engine(root)
  assert.equal(reopened.db.current, t.id)
  assert.equal(reopened.db.tasks.find((x) => x.id === t.id)!.runs[0].answer, '先前任务的答复')
  assert(reopened.db.tasks.some((x) => x.id === other))
})

test('索引已成功替换才报错，重试接受相同内容且不重复模型请求或通知', async (ctx) => {
  const { e, t, send, called, calls, release, done, act } = scenario(ctx, {
    codex: [{ answer: '一次结果', gate: 'go' }],
  })
  const notes = watch(e)
  send('核对结果')
  await until(() => called('codex-0'), '未执行')
  const unlock = block(ctx, e.file, true)
  release('go')
  await done()
  assert(e.saveIssue)
  assert.equal(JSON.parse(fs.readFileSync(e.file, 'utf8')).tasks[0].history.runs, 1)
  unlock()
  act('retrySave')
  act('retrySave')
  assert.equal(e.saveIssue, undefined)
  assert.deepEqual(notes, ['本轮完成'])
  assert.equal(t.runs.length, 1)
  assert.deepEqual(calls(), ['codex-0.txt'])
})

test('回复保存但摘要写入失败时，补存保留手改文件且不丢对话内容', async (ctx) => {
  const { e, t, root, send, called, calls, release, done, act } = scenario(ctx, {
    codex: [{ answer: '重要结论', gate: 'go' }],
  })
  const notes = watch(e)
  const log = path.join(e.board(t), 'thread-log.md')
  send('回顾这件事情')
  await until(() => called('codex-0'), '未执行')
  const unlock = block(ctx, log)
  release('go')
  await done()
  assert(e.saveIssue)
  assert.deepEqual(notes, [])
  assert.equal(t.runs[0].answer, '重要结论')
  unlock()
  fs.writeFileSync(log, '外部编辑后保留的上下文')
  act('retrySave')
  assert.equal(e.saveIssue, undefined)
  assert.equal(fs.readFileSync(log, 'utf8'), '外部编辑后保留的上下文')
  assert.equal(e.snapshot().detail?.customLog, true)
  assert.deepEqual(notes, ['本轮完成'])
  assert.deepEqual(calls(), ['codex-0.txt'])
  assert.equal(new Engine(root).db.tasks[0].runs[0].answer, '重要结论')
})

for (const legacy of [true, false]) {
  test(
    legacy
      ? '旧格式记录不误判为外部编辑，补存后新旧两轮都在'
      : '已手改的记录补存和重启都原样保留，新回复另存入历史',
    async (ctx) => {
      const { e, t, root, send, done, release, called, act, calls } = scenario(ctx, {
        codex: [{ answer: '上轮结果' }, { answer: '这轮新内容', gate: 'release' }],
      })
      act('access', 'read')
      send('第一轮')
      await done()
      const file = path.join(e.board(t), 'thread-log.md')
      const stored = legacy ? thread(t, true) : '手工选取的资料\n'
      assert.notEqual(stored, thread(t))
      fs.writeFileSync(file, stored)
      send('第二轮')
      await until(() => called('codex-1'), '没有第二次调用')
      const unlock = block(ctx, e.file)
      release('release')
      await done()
      assert(e.saveIssue)
      unlock()
      act('retrySave')
      assert.equal(e.saveIssue, undefined)
      const expected = legacy ? thread(t) : stored
      assert.equal(fs.readFileSync(file, 'utf8'), expected)
      const after = new Engine(root)
      const view = after.snapshot()
      assert.equal(view.detail?.log, expected)
      assert.equal(!!view.detail?.customLog, !legacy)
      assert.equal(view.tasks[0].runs[1].answer, '这轮新内容')
      assert.deepEqual(calls(), ['codex-0.txt', 'codex-1.txt'])
    },
  )
}

test('规划完成时首批子步骤未保存就不启动，补存与手动继续各做一件事', async (ctx) => {
  const { e, t, send, called, calls, release, done, act } = scenario(ctx, {
    codex: [{ ...plan(step('idea', 'claude'), step('review', 'google', 'idea')), gate: 'go' }],
    claude: [{ answer: '第一项完成' }],
    google: [{ answer: '第二项完成' }],
  })
  act('access', 'read')
  send('先分析，再复核这个方案')
  await until(() => called('codex-0'), '未开始规划')
  const unlock = block(ctx, e.file)
  release('go')
  await done()
  assert(e.saveIssue)
  assert.deepEqual(calls(), ['codex-0.txt'])
  const first = t.runs[0]
  assert.equal(first.state, '失败')
  assert.match(first.error!, /未发送/)
  const group = first.dispatch!.id
  unlock()
  act('retrySave')
  assert.deepEqual(calls(), ['codex-0.txt'])
  assert.equal(e.saveIssue, undefined)
  act('retry', group, hash(e.detail(t).context))
  await done()
  assert.deepEqual(calls(), ['claude-0.txt', 'codex-0.txt', 'google-0.txt'])
  assert.equal(t.runs.length, 2)
  assert(t.runs.every((r) => r.state === '已完成' && r.dispatch?.id === group))
})

test('派生事件追加失败只提示记录不全，已返回的内容仍会保存', async (ctx) => {
  const { e, t, root, send, called, calls, release, done } = scenario(ctx, {
    codex: [{ answer: '保留答复', gate: 'go' }],
  })
  send('轻量讨论')
  await until(() => called('codex-0'), '未执行')
  const write = fs.appendFileSync
  const stub = ctx.mock.method(fs, 'appendFileSync', (...args: Parameters<typeof write>) => {
    if (String(args[0]).endsWith('events.jsonl')) throw Error('事件被占用')
    return write(...args)
  })
  release('go')
  await done()
  stub.mock.restore()
  assert.equal(e.saveIssue, undefined)
  assert(t.events.some((item) => item.includes('步骤日志写入失败')))
  assert.deepEqual(calls(), ['codex-0.txt'])
  assert.equal(new Engine(root).db.tasks[0].runs[0].answer, '保留答复')
})

test('草稿延迟保存失败，复制只含待存文字，退出时可以再次保存', async (ctx) => {
  const { e, t, root, calls } = scenario(ctx, {})
  const unlock = block(ctx, e.file)
  const text = '退出前的一行'
  await e.request({ action: 'draft', id: t.id, value: text })
  await until(() => !!e.saveIssue, '没有显示保存问题')
  assert.equal(await e.request({ action: 'pendingText' }), '草稿\n' + text)
  assert.throws(() => e.flushDrafts(), /尚未保存/)
  unlock()
  e.flushDrafts()
  assert.equal(new Engine(root).db.tasks[0].draft, text)
  assert.deepEqual(calls(), [])
})

function trackProjectTest(root: string, dir: string) {
  const marker = path.join(root, 'test.marker')
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ scripts: { test: 'node verify.cjs' } }),
  )
  fs.writeFileSync(
    path.join(dir, 'verify.cjs'),
    "require('fs').appendFileSync(" + JSON.stringify(marker) + ",'x')",
  )
  return marker
}

test('项目测试首次保存失败，保留上次结果、未读、草稿和事件，重试只运行一次', async (ctx) => {
  const { e, t, act, done, root } = scenario(ctx, {})
  const marker = trackProjectTest(root, t.dir)
  const notes = watch(e)
  const version = e.detail(t).version
  act('test', '', version)
  await done()
  assert.equal(fs.readFileSync(marker, 'utf8'), 'x')
  const { test: prior, unread, events } = t
  assert(prior && unread)
  act('draft', '继续检查边界')
  e.flushDrafts()
  const disk = fs.readFileSync(e.file)
  const before = events.slice()
  const unlock = block(ctx, e.file)
  let error: unknown
  try {
    act('test', '', version)
  } catch (err) {
    error = err
  } finally {
    unlock()
  }
  await done()
  assert.equal(fs.readFileSync(marker, 'utf8'), 'x')
  assert.match(String(error), /未开始测试.*占用/)
  assert.equal(t.test, prior)
  assert.equal(t.unread, unread)
  assert.equal(t.draft, '继续检查边界')
  assert.deepEqual(t.events, before)
  assert.deepEqual(fs.readFileSync(e.file), disk)
  assert.equal(e.saveIssue, undefined)
  assert.equal(notes.length, 1)
  act('test', '', version)
  assert.throws(() => act('test', '', version), /正在执行/)
  await done()
  assert.equal(fs.readFileSync(marker, 'utf8'), 'xx')
  assert.equal(notes.length, 2)
  assert.equal(t.draft, '继续检查边界')
})

for (const target of ['索引', '摘要'])
  test(
    '自动项目测试首次保存失败（' + target + '），保留已完成的模型回复，补存不启动命令',
    async (ctx) => {
      const { e, t, act, send, done, calls, root } = scenario(ctx, {
        codex: [file('new.js', 'export const flag = true\n')],
      })
      const marker = trackProjectTest(root, t.dir)
      const notes = watch(e)
      const dest = target === '索引' ? e.file : path.join(e.board(t), 'thread-log.md')
      const unlock = block(ctx, dest, false, () => t.test?.state === '测试中')
      try {
        send('创建 new.js 并修改代码')
        await done()
      } finally {
        unlock()
      }
      assert(e.saveIssue)
      assert.deepEqual(notes, [])
      act('retrySave')
      act('retrySave')
      assert.equal(fs.existsSync(marker), false)
      assert.equal(t.test, undefined)
      assert.deepEqual(notes, ['有改动，测试未运行'])
      assert(!t.events.some((line) => line.includes('开始测试 · ')))
      assert(
        t.events.some((line) => line.includes('未能启动测试') && line.includes('手动运行测试')),
      )
      const copy = new Engine(root).db.tasks[0]
      assert.equal(copy.test, undefined)
      assert.equal(copy.runs.at(-1)?.answer, '已处理 new.js')
      assert.deepEqual(calls(), ['codex-0.txt'])
      act('test', '', e.detail(t).version)
      await done()
      assert.equal(fs.readFileSync(marker, 'utf8'), 'x')
      assert.deepEqual(calls(), ['codex-0.txt'])
    },
  )

test(
  'Windows 测试命令启动前消失，记录失败、解除运行状态且不自动重跑',
  { skip: process.platform !== 'win32' },
  async (ctx) => {
    const { e, t, act, done, root } = scenario(ctx, {})
    const marker = trackProjectTest(root, t.dir)
    const version = e.detail(t).version
    const notes = watch(e)
    const access = fs.accessSync
    const missing = ctx.mock.method(fs, 'accessSync', (file: fs.PathLike, mode?: number) => {
      if (/^npm\.(exe|cmd|bat)$/i.test(path.basename(String(file)))) throw Error('fixture')
      return access(file, mode)
    })
    try {
      act('test', '', version)
      await done()
    } finally {
      missing.mock.restore()
    }
    assert.equal(t.test?.state, '失败')
    assert.match(t.test!.output, /本机未找到 npm/)
    const restored = new Engine(root).db.tasks[0].test!
    assert.equal(restored.state, '失败')
    assert.equal(restored.unavailable, true)
    assert.equal(restored.exitCode, undefined)
    assert.equal(restored.evidence, undefined)
    assert.deepEqual(notes, ['测试未运行'])
    assert.equal(fs.existsSync(marker), false)
    act('test', '', version)
    await done()
    assert.equal(fs.readFileSync(marker, 'utf8'), 'x')
  },
)

test('测试开始记录落盘时收到停止，命令没有执行且重启后不再运行', async (ctx) => {
  const { e, t, act, done, root } = scenario(ctx, {})
  const marker = trackProjectTest(root, t.dir)
  const notes = watch(e)
  const version = e.detail(t).version
  const rename = fs.renameSync
  const interrupt = ctx.mock.method(fs, 'renameSync', (src: fs.PathLike, dest: fs.PathLike) => {
    rename(src, dest)
    if (dest === e.file && t.test?.state === '测试中') e.stops.get(t.id)?.()
  })
  try {
    act('test', '', version)
    await done()
  } finally {
    interrupt.mock.restore()
  }
  assert.equal(t.test?.state, '已停止')
  assert.equal(new Engine(root).db.tasks[0].test?.state, '已停止')
  assert.deepEqual(notes, [])
  assert.equal(fs.existsSync(marker), false)
})

for (const automatic of [false, true])
  test(
    (automatic ? '自动' : '手动') + '项目测试结束时阻止索引替换，不重复测试或通知',
    async (ctx) => {
      const { e, t, act, send, done, calls, root } = scenario(ctx, {
        codex: [file('new.js', 'export const flag = true\n')],
      })
      const marker = trackProjectTest(root, t.dir)
      const notes = watch(e)
      const unlock = block(
        ctx,
        e.file,
        false,
        () => !!t.test && t.test.state !== '测试中' && !e.stops.has(t.id),
      )
      if (automatic) send('创建 new.js 并修改代码')
      else act('test', '', e.detail(t).version)
      await done()
      unlock()
      assert(e.saveIssue)
      assert.deepEqual(notes, [])
      assert.equal(fs.readFileSync(marker, 'utf8'), 'x')
      act('retrySave')
      act('retrySave')
      assert.equal(e.saveIssue, undefined)
      assert.equal(notes.length, 1)
      assert.equal(fs.readFileSync(marker, 'utf8'), 'x')
      assert.equal(calls().length, automatic ? 1 : 0)
      assert.equal(new Engine(root).db.tasks[0].test?.state, t.test?.state)
    },
  )

test('部分写入后损坏后台分片，仍能复制原回复，修复补存后才释放内存', async (ctx) => {
  const { e, t, root, send, called, release, done, calls } = scenario(ctx, {
    codex: [{ answer: '后台收到的内容', gate: 'go' }],
  })
  const notes = watch(e)
  const log = path.join(e.board(t), 'thread-log.md')
  send('仅在后台处理')
  await until(() => called('codex-0'), '未开始')
  e.handle({ action: 'quick', id: t.id })
  const unlock = block(ctx, log)
  release('go')
  await done()
  unlock()
  assert(e.saveIssue)
  const index = JSON.parse(fs.readFileSync(e.file, 'utf8'))
  const digest = index.tasks.find((x: { id: string }) => x.id === t.id).history.digest
  const location = path.join(root, 'tasks', t.id, 'runs-' + digest + '.json')
  const saved = fs.readFileSync(location)
  fs.writeFileSync(location, '[]')
  e.handle({ action: 'retrySave' })
  assert.match(e.saveIssue!, /历史已被外部修改/)
  assert.deepEqual(notes, [])
  assert.equal(fs.readFileSync(location, 'utf8'), '[]')
  assert.match(String(await e.request({ action: 'pendingText' })), /后台收到的内容/)
  assert.equal(t.runs[0].answer, '后台收到的内容')
  fs.writeFileSync(location, saved)
  e.handle({ action: 'retrySave' })
  assert.equal(e.saveIssue, undefined)
  assert(Object.getOwnPropertyDescriptor(t, 'runs')?.get)
  assert.match(fs.readFileSync(log, 'utf8'), /后台收到的内容/)
  assert.deepEqual(calls(), ['codex-0.txt'])
  assert.deepEqual(notes, ['本轮完成'])
})

test('两条后台回复先后遇到保存失败，保留独立文字与草稿，一次补存各通知一次', async (ctx) => {
  const { e, t, root, send, called, release, done, calls } = scenario(ctx, {
    codex: [
      { answer: '任务甲的回复', gate: 'one' },
      { answer: '任务乙的回复', gate: 'two' },
    ],
  })
  const notes: string[] = []
  e.onResult = (id) => notes.push(id)
  send('讨论第一份资料')
  await until(() => called('codex-0'), '未开始甲')
  e.handle({ action: 'talk', id: t.id })
  const chat = e.db.tasks[0]
  const id = chat.id
  e.handle({ id, action: 'draft', value: '讨论第二份资料' })
  e.handle({
    id,
    action: 'send',
    value: '讨论第二份资料',
    version: hash(e.detail(chat).context),
  })
  await until(() => called('codex-1'), '未开始乙')
  const unlock = block(ctx, e.file)
  release('one')
  await done()
  assert(e.saveIssue)
  release('two')
  await until(() => !e.stops.size, '第二个任务未完成')
  unlock()
  await e.request({ action: 'draft', id, value: '乙的下一次提问' })
  const copy = String(await e.request({ action: 'pendingText' }))
  for (const text of ['任务甲的回复', '任务乙的回复', '乙的下一次提问'])
    assert.equal(copy.split(text).length, 2)
  assert.deepEqual(notes, [])
  await Promise.all([e.request({ action: 'retrySave' }), e.request({ action: 'retrySave' })])
  assert.deepEqual(notes, [t.id, id])
  assert.deepEqual(calls(), ['codex-0.txt', 'codex-1.txt'])
  const restored = new Engine(root)
  assert.equal(restored.db.tasks.find((x) => x.id === id)?.draft, '乙的下一次提问')
  assert.equal(restored.db.tasks.find((x) => x.id === id)?.runs[0].answer, '任务乙的回复')
  assert.equal(restored.db.tasks.find((x) => x.id === t.id)?.runs[0].answer, '任务甲的回复')
})
