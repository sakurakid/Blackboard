import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import { recoveryText } from '../src/renderer/recovery'
import { savedRuns, restoreRuns } from '../src/renderer/refresh'
import { desktopSnapshot } from '../src/main/history'
import { Engine } from '../src/main/engine'
import { hash } from '../src/main/workspace'
import { selectedTask, status, type Run, type Task } from '../src/shared'

function setup(ctx: TestContext) {
  const top = path.resolve('.local-data/checks')
  fs.mkdirSync(top, { recursive: true })
  const root = fs.mkdtempSync(path.join(top, 'history-'))
  ctx.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const e = new Engine(root)
  e.handle({ action: 'sample' })
  const t = e.db.tasks[0]
  const index = () => JSON.parse(fs.readFileSync(e.file, 'utf8'))
  const revision = (id: string) => {
    const task = index().tasks.find((x: Task) => x.id === id)
    return path.join(root, 'tasks', id, 'runs-' + task.history.digest + '.json')
  }
  const legacy = () => {
    const raw = JSON.stringify(e.db)
    fs.writeFileSync(e.file, raw)
    return raw
  }
  return { e, t, root, index, revision, legacy }
}

// Persisted records only. No CLI invocation is used to populate the history.
function entry(fields: Partial<Run> = {}): Run {
  return {
    id: randomUUID(),
    state: '已完成',
    mode: '讨论',
    provider: 'claude',
    model: 'm',
    context: 'private material',
    prompt: '上一轮的问题',
    answer: '上轮答复',
    account: 'local',
    time: '2026-12-25',
    ...fields,
  }
}
const lazy = (t: Task) => !!Object.getOwnPropertyDescriptor(t, 'runs')?.get

test('重新载入不能用空工作区替代丢失的索引，合并中断不能显示成已合并或已停止', async (ctx) => {
  const { e, t, root } = setup(ctx)
  t.commit = 'before'
  t.integration = { source: 'before', target: 'main', state: '准备中' }
  e.save()
  const opened = new Engine(root)
  const task = opened.db.tasks[0]
  assert.equal(status(task), '已中断')
  assert.equal(task.integration?.state, '已中断')
  assert.match(task.integration!.message!, /核对本地分支/)
  assert.equal(task.commit, 'before')
  assert.equal(status(new Engine(root).db.tasks[0]), '已中断')
  const missing = path.join(root, 'missing')
  await assert.rejects(
    Engine.open(missing, () => {}, false, true),
    /没有找到已保存/,
  )
  assert(!fs.existsSync(missing))
})

test('断开副本只包含本轮可见问题、草稿与回复，不带上文、工具参数或隐藏资料', () => {
  const first = entry()
  const second = entry({
    prompt: '内部步骤一',
    answer: '先核对要求',
    actions: ['内部参数'],
    attachments: [{ name: '本地附件', src: '路径' }],
    dispatch: { id: 'turn', index: 0, message: '整理行程', steps: [] },
  })
  const third = entry({
    prompt: '内部步骤二',
    preview: '明天上午',
    state: '执行中',
    answer: '',
    dispatch: { id: 'turn', index: 1, message: '整理行程', steps: [] },
  })
  const shown = { id: 'A', runs: [first, second, third], draft: '已保存字样' }
  const text = recoveryText(shown, '刚打的字')
  assert.match(text, /刚打的字[\s\S]*整理行程[\s\S]*先核对要求[\s\S]*回复片段\n明天上午/)
  assert.doesNotMatch(text, /private|local|上轮|上一轮|内部|附件|路径|已保存字样/)
  assert.equal(text.match(/整理行程/g)?.length, 1)
  assert.equal(recoveryText(undefined, '草稿'), '草稿\n草稿')
  assert.equal(recoveryText(undefined, '  '), '')
  assert.equal(recoveryText(undefined, shown.draft, shown), '')
  assert.equal(recoveryText(shown, '刚打的字', { ...shown, id: 'B' }), text)
  const saved = { ...shown, runs: [first, second, { ...third, preview: undefined }] }
  const extra = recoveryText(shown, '已保存字样', saved)
  assert.match(extra, /明天上午/)
  assert.doesNotMatch(extra, /刚打|已保存字样|整理行程|先核对/)
  assert.equal(recoveryText(saved, saved.draft, saved), '')
  assert.equal(recoveryText(saved, '新文字', saved), '草稿\n新文字')
})

test('后台只提供侧栏字段，切换与保存时仍保留完整任务、附加字段和冷历史', (ctx) => {
  const { e, t, root, index } = setup(ctx)
  t.runs.push(entry())
  t.draft = '后台草稿'
  t.ref = 'private-ref.md'
  t.refs = [t.ref]
  t.attachments = [{ name: 'private-image.png', src: 'preview-path' }]
  t.test = {
    state: '失败',
    command: 'private-command',
    output: 'private-history',
    version: 'base',
  }
  t.direct = { kind: 'compare', providers: ['claude', 'google'], revision: 'private-revision' }
  t.unread = 'saved-result'
  Object.defineProperty(t, 'futureOption', {
    value: { text: 'private-future' },
    enumerable: true,
  })
  Object.defineProperty(t, '__proto__', { value: { archived: true }, enumerable: true })
  const active = e.newTask(t.pid, '另一件事', '', '')
  e.save()
  const opened = new Engine(root)
  const idle = opened.db.tasks.find((row) => row.id === t.id)!
  const rows = opened.snapshot().tasks
  const row = rows.find((item) => item.id === t.id)!
  assert(lazy(idle))
  assert.equal(row.archived, undefined)
  assert.equal(row.title, t.title)
  assert(!('dir' in row))
  assert(!('test' in row))
  assert(!('attachments' in row))
  assert.equal(row.unread, t.unread)
  assert.equal(row.summary?.hasDraft, true)
  assert.equal(row.summary?.runs, 1)
  assert.equal(status(row), '测试失败')
  assert.deepEqual(row.direct, { kind: 'compare', providers: ['claude', 'google'] })
  assert.doesNotMatch(JSON.stringify(row), /private-|后台草稿|preview-path|上轮答复/)
  opened.handle({ action: 'select', id: active.id })
  assert(lazy(idle))
  const stored = index().tasks.find((item: Task) => item.id === t.id)
  assert.deepEqual(stored.test, t.test)
  assert.deepEqual(stored.futureOption, { text: 'private-future' })
  assert(Object.hasOwn(stored, '__proto__'))
  assert.deepEqual(stored.__proto__, { archived: true })
  assert.equal(stored.archived, undefined)
  opened.handle({ action: 'select', id: t.id })
  const full = selectedTask(opened.snapshot())!
  assert.equal(full.id, t.id)
  assert.equal(full.draft, t.draft)
  assert.deepEqual(full.attachments, t.attachments)
  assert.deepEqual(full.refs, t.refs)
  assert.deepEqual(full.direct, t.direct)
  // On selection the saved command is checked against the actual project's test plan.
  assert.deepEqual(full.test, { ...t.test, state: '已过期' })
  assert.deepEqual(full.runs, t.runs)
})

test('旧索引保留逐字备份，按任务懒读，草稿和切换不触碰已有历史文件', async (ctx) => {
  const { e, t, root, index, revision, legacy } = setup(ctx)
  t.runs.push(entry({ state: '失败', error: '上次失败' }))
  t.unread = 'test'
  t.draft = '不应传输的后台草稿'
  t.archived = true
  e.sync(t)
  const other = e.newTask(t.pid, '另一项', '', '')
  other.runs.push(entry({ provider: 'google', context: '当前上下文' }))
  e.sync(other)
  const old = legacy()
  const migrated = await Engine.open(root, () => {}, false)
  assert.equal(
    fs.readFileSync(path.join(root, 'state-before-history-' + hash(old) + '.json'), 'utf8'),
    old,
  )
  assert.equal(index().historyVersion, 1)
  assert(index().tasks.every((task: Task) => !('runs' in task)))
  assert.deepEqual(
    migrated.db.tasks.map((item) => item.runs),
    e.db.tasks.map((item) => item.runs),
  )
  const files = e.db.tasks.map((item) => revision(item.id))
  const fingerprint = () =>
    files.map((file) => {
      const stat = fs.statSync(file)
      return [stat.ino, stat.mtimeMs, stat.size]
    })
  const before = fingerprint()
  const opened = new Engine(root)
  const older = opened.db.tasks[1]
  assert(lazy(older))
  const snapshot = structuredClone(opened.snapshot())
  const sidebar = snapshot.tasks[1]
  assert(!JSON.stringify(snapshot).includes('private material'))
  assert.deepEqual(sidebar.runs, [])
  assert.equal(sidebar.unread, t.unread)
  assert.equal(sidebar.summary?.hasDraft, true)
  assert(!JSON.stringify(sidebar).includes('不应传输的后台草稿'))
  assert(lazy(older))
  assert(sidebar.archived)
  assert.equal(status(sidebar), '失败')
  assert.equal(sidebar.summary?.provider, 'claude')
  assert.deepEqual(snapshot.tasks[0].runs, other.runs)
  assert.equal(opened.inspect(other.runs[0].id).runs[0].answer, other.runs[0].answer)
  assert(lazy(older))
  await opened.request({ id: other.id, action: 'draft', value: '下一轮' })
  opened.flushDrafts()
  assert(lazy(older))
  assert.equal(index().tasks[0].draft, '下一轮')
  opened.handle({ action: 'select', id: t.id })
  assert.deepEqual(opened.snapshot().tasks[1].runs, t.runs)
  assert.deepEqual(fingerprint(), before)
})

test('异常重启仅恢复执行中的任务与未完成测试，不覆盖草稿；旧版分片替换后不累积', (ctx) => {
  const { e, t, root, revision } = setup(ctx)
  const r = entry({ state: '执行中', preview: '未完成', planning: true })
  t.runs.push(r)
  t.draft = '用户的新草稿'
  const other = e.newTask(t.pid, '测试中', '', '')
  other.test = { state: '测试中', output: '', command: 'npm test', version: 'v' }
  other.runs.push(entry())
  e.save()
  const active = revision(t.id)
  const engine = new Engine(root)
  const task = engine.db.tasks[1]
  assert.equal(task.draft, t.draft)
  assert.equal(task.runs[0].state, '已中断')
  assert(!task.runs[0].planning && !task.runs[0].preview)
  assert.equal(engine.db.tasks[0].test?.state, '已中断')
  assert.equal(status(engine.db.tasks[0]), '已中断')
  assert.match(engine.db.tasks[0].test!.output, /结果未确认/)
  assert(!fs.existsSync(active))
  for (let i = 0; i < 4; i++) {
    task.runs[0].answer = 'revision ' + i
    engine.record(task, task.runs[0])
    engine.save()
  }
  assert.equal(
    fs.readdirSync(path.dirname(active)).filter((f) => /^runs-.*\.json$/.test(f)).length,
    1,
  )
  assert.equal(new Engine(root).db.tasks[1].runs[0].answer, 'revision 3')
})

test('迁移途中遇同名文件保留旧索引、已有内容及先写好的分片，再次迁移完整恢复', (ctx) => {
  const { e, t, root, legacy } = setup(ctx)
  t.runs.push(entry())
  const other = e.newTask(t.pid, '先保存', '', '')
  other.runs.push(entry())
  const old = legacy()
  const filename = path.join(
    root,
    'tasks',
    t.id,
    'runs-' + hash(JSON.stringify({ task: t.id, runs: t.runs })) + '.json',
  )
  fs.mkdirSync(path.dirname(filename), { recursive: true })
  fs.writeFileSync(filename, '预先存在的内容')
  assert.throws(() => new Engine(root), /同名/)
  assert.equal(fs.readFileSync(e.file, 'utf8'), old)
  assert.equal(fs.readFileSync(filename, 'utf8'), '预先存在的内容')
  fs.unlinkSync(filename)
  assert.deepEqual(
    new Engine(root).db.tasks.map((x) => x.runs),
    e.db.tasks.map((x) => x.runs),
  )
})

// A real replacement character and one substituted during decoding are
// visually indistinguishable. Keep the prior bytes authoritative.
function corruptReplacement(raw: Buffer) {
  const marker = Buffer.from('�')
  const offset = raw.indexOf(marker)
  assert(offset >= 0)
  return Buffer.concat([
    raw.subarray(0, offset),
    Buffer.from([0xff]),
    raw.subarray(offset + marker.length),
  ])
}

test('中文、表情和替换字符逐字保存，原件字节损坏时拒绝覆盖，修复后可补存', (ctx) => {
  const { e, t, root, revision } = setup(ctx)
  t.runs.push(entry({ context: '一行\r\n第二行✨', answer: '保留 � 与 🧑🏽‍💻' }))
  e.save()
  const file = revision(t.id)
  const raw = fs.readFileSync(file)
  const before = fs.readFileSync(e.file)
  assert(raw.equals(Buffer.from(JSON.stringify({ task: t.id, runs: t.runs }))))
  assert.equal(path.basename(file), 'runs-' + hash(raw) + '.json')
  const broken = corruptReplacement(raw)
  assert.equal(broken.toString('utf8'), raw.toString('utf8'))
  fs.writeFileSync(file, broken)
  t.runs.push(entry({ answer: '第二轮回复 🧭' }))
  assert.throws(() => e.save(), /历史已变化.*停止保存/)
  assert(fs.readFileSync(file).equals(broken))
  assert(fs.readFileSync(e.file).equals(before))
  assert.equal(t.runs[1].answer, '第二轮回复 🧭')
  fs.writeFileSync(file, raw)
  e.save()
  assert.deepEqual(new Engine(root).db.tasks[0].runs, t.runs)
})

test('非法 UTF-8 索引不静默修复、不迁移，保留原始字节', (ctx) => {
  const { e, t, root, legacy } = setup(ctx)
  t.draft = '草稿�'
  const broken = corruptReplacement(Buffer.from(legacy()))
  fs.writeFileSync(e.file, broken)
  const listing = fs.readdirSync(root)
  assert.throws(() => new Engine(root), /编码.*停止保存/)
  assert(fs.readFileSync(e.file).equals(broken))
  assert.deepEqual(fs.readdirSync(root), listing)
})

test('即使摘要对应坏字节也不接受非法 UTF-8 分片，其他任务仍可操作', (ctx) => {
  const { e, t, root, revision, index } = setup(ctx)
  t.runs.push(entry({ answer: '文本�' }))
  const other = e.newTask(t.pid, '独立草稿', '', '')
  e.save()
  const file = revision(t.id)
  const broken = corruptReplacement(fs.readFileSync(file))
  const state = index()
  const digest = hash(broken)
  const name = path.join(path.dirname(file), 'runs-' + digest + '.json')
  fs.writeFileSync(name, broken)
  state.tasks.find((item: Task) => item.id === t.id).history.digest = digest
  fs.writeFileSync(e.file, JSON.stringify(state))
  const opened = new Engine(root)
  const target = opened.db.tasks[1]
  assert(lazy(target))
  assert.throws(() => target.runs, /无法读取/)
  opened.handle({ action: 'draft', id: other.id, value: '可继续写作' })
  assert(fs.readFileSync(name).equals(broken))
  assert.equal(revision(t.id), name)
})

test('按字节比较已有同名文件，迁移时不能把非法编码当成原文中的替换字符', (ctx) => {
  const { e, t, root, legacy } = setup(ctx)
  t.runs.push(entry({ answer: '原文包含 �' }))
  const original = legacy()
  const raw = Buffer.from(JSON.stringify({ task: t.id, runs: t.runs }))
  const collision = path.join(root, 'tasks', t.id, 'runs-' + hash(raw) + '.json')
  fs.mkdirSync(path.dirname(collision), { recursive: true })
  const broken = corruptReplacement(raw)
  fs.writeFileSync(collision, broken)
  assert.throws(() => new Engine(root), /同名/)
  assert(fs.readFileSync(collision).equals(broken))
  assert.equal(fs.readFileSync(e.file, 'utf8'), original)
  fs.writeFileSync(collision, raw)
  assert.deepEqual(new Engine(root).db.tasks[0].runs, t.runs)
})

test('索引不从硬链接读取，换版前发现旧历史有多个链接也不覆盖', (ctx) => {
  const { e, t, root, revision } = setup(ctx)
  t.runs.push(entry())
  e.save()
  const file = revision(t.id)
  const original = fs.readFileSync(file)
  const link = path.join(root, '共享文件')
  fs.linkSync(e.file, link)
  assert.throws(() => new Engine(root), /历史文件异常/)
  fs.unlinkSync(link)
  fs.linkSync(file, link)
  t.runs.push(entry({ answer: '新增对话' }))
  assert.throws(() => e.save(), /历史文件异常/)
  assert.equal(revision(t.id), file)
  assert.equal(fs.statSync(file).nlink, 2)
  assert(fs.readFileSync(link).equals(original))
  fs.unlinkSync(link)
  e.save()
  assert.deepEqual(new Engine(root).db.tasks[0].runs, t.runs)
})

test('损坏历史不能被空数组覆盖，非选中任务仍能正常显示和保存', (ctx) => {
  const { e, t, root, revision } = setup(ctx)
  t.runs.push(entry())
  const other = e.newTask(t.pid, '独立任务', '', '')
  e.save()
  const file = revision(t.id)
  fs.writeFileSync(file, '{}')
  const engine = new Engine(root)
  const target = engine.db.tasks[1]
  assert.equal(engine.snapshot().current, other.id)
  assert.throws(() => target.runs, /无法读取/)
  engine.handle({ action: 'draft', id: other.id, value: '正常输入' })
  assert(lazy(target))
  assert.equal(revision(t.id), file)
  assert.equal(fs.readFileSync(file, 'utf8'), '{}')
})

test('50 个任务、约 20 MB 历史的索引与 IPC 体积不随非当前任务的正文增长', (ctx) => {
  const { e, root, t } = setup(ctx)
  const n = 50
  for (let i = 0; i < n; i++) {
    const task = i === 0 ? t : e.newTask(t.pid, '任务 ' + i, '', '')
    for (let j = 0; j < 4; j++)
      task.runs.push(entry({ context: 'a'.repeat(70000), answer: 'b'.repeat(30000) }))
  }
  const inline = Buffer.byteLength(JSON.stringify(e.db))
  e.save()
  const size = fs.statSync(e.file).size
  const reopened = new Engine(root)
  const ipc = Buffer.byteLength(JSON.stringify(reopened.snapshot()))
  const lazyCount = reopened.db.tasks.filter(lazy).length
  assert(inline > 20_000_000)
  assert(size < inline / 50)
  assert(ipc < inline / 20)
  assert.equal(lazyCount, n - 1)
  ctx.diagnostic(JSON.stringify({ inline, index: size, ipc, lazyCount }))
})

test('最后选中的历史损坏，保留原索引和草稿，仍能打开其他任务', (ctx) => {
  const { e, t, root, revision } = setup(ctx)
  const other = e.newTask(t.pid, '无法读取', '', '')
  other.runs.push(entry())
  other.draft = '保留'
  e.save()
  const file = revision(other.id)
  fs.writeFileSync(file, '[]')
  const opened = new Engine(root)
  const view = structuredClone(opened.snapshot())
  assert(view.detail?.warning.includes('无法读取'))
  assert.equal(view.tasks[0].draft, '保留')
  assert.throws(() => opened.db.tasks[0].runs, /无法读取/)
  opened.handle({ action: 'select', id: t.id })
  assert.equal(opened.snapshot().current, t.id)
  assert.throws(() => opened.handle({ action: 'select', id: other.id }), /无法读取/)
  assert.equal(opened.snapshot().current, t.id)
  assert.equal(revision(other.id), file)
  assert.equal(fs.readFileSync(file, 'utf8'), '[]')
})

test('任务切换时保留后台活动步骤的对象引用，完成后释放，重新选择时加载最终答复', (ctx) => {
  const { e, t } = setup(ctx)
  const step = entry({ state: '执行中', answer: '' })
  t.runs.push(step)
  e.stops.set(t.id, () => {})
  e.save()
  const other = e.newTask(t.pid, '新的任务', '', '')
  e.save()
  assert.equal(e.snapshot().current, other.id)
  assert.equal(e.snapshot().tasks[1].summary?.status, '执行中')
  assert.equal(t.runs[0], step)
  step.state = '已完成'
  step.answer = '后台执行完成'
  e.record(t, step)
  e.stops.delete(t.id)
  e.save()
  assert(lazy(t))
  e.handle({ action: 'select', id: t.id })
  assert.equal(e.snapshot().tasks[1].runs[0].answer, '后台执行完成')
})

test('历史已写入但索引发布失败时，旧索引与分片仍配对，重新保存可恢复', (ctx) => {
  const { e, t, revision } = setup(ctx)
  t.runs.push(entry())
  e.save()
  const file = revision(t.id)
  const original = fs.readFileSync(file, 'utf8')
  const prior = e.file + '.old'
  fs.renameSync(e.file, prior)
  fs.mkdirSync(e.file)
  t.runs.push(entry({ answer: '第二轮' }))
  try {
    assert.throws(() => e.save())
    assert.equal(fs.readFileSync(file, 'utf8'), original)
    assert.deepEqual(
      fs.readdirSync(path.dirname(e.file)).filter((name) => name.endsWith('.tmp')),
      [],
    )
  } finally {
    fs.rmdirSync(e.file)
    fs.renameSync(prior, e.file)
  }
  assert.equal(revision(t.id), file)
  e.save()
  assert(!fs.existsSync(file))
  assert.deepEqual(JSON.parse(fs.readFileSync(revision(t.id), 'utf8')).runs, t.runs)
})

test('步骤日志早于索引或随后丢失，不据此启动模型，仍按已提交的历史恢复', (ctx) => {
  const { e, t, root } = setup(ctx)
  const draft = '下一轮的指令'
  t.draft = draft
  e.save()
  const attempt = entry({ state: '执行中', answer: '', prompt: draft })
  t.runs.push(attempt)
  t.draft = ''
  const created: string[] = []
  const sync = ctx.mock.method(fs, 'fsyncSync')
  e.record(t, attempt, created)
  assert.equal(sync.mock.callCount(), 0)
  sync.mock.restore()
  const copy = path.join(created[0], 'events.jsonl')
  assert.equal(JSON.parse(fs.readFileSync(copy, 'utf8')).id, attempt.id)
  // The event has been written but there is no matching checkpoint yet.
  const prior = new Engine(root)
  assert.equal(prior.db.tasks[0].draft, draft)
  assert.equal(prior.db.tasks[0].runs.length, 0)
  assert.equal(prior.stops.size, 0)
  const flush = ctx.mock.method(fs, 'fsyncSync')
  e.save()
  assert.equal(flush.mock.callCount(), 2)
  flush.mock.restore()
  // Conversely, losing the diagnostic copy must not hide a committed run.
  fs.unlinkSync(copy)
  const later = new Engine(root)
  assert.equal(later.db.tasks[0].runs[0].state, '已中断')
  assert.equal(later.db.tasks[0].draft, draft)
  assert.equal(later.stops.size, 0)
})

test('异常退出时一项执行记录损坏，其他任务仍可启动且不会将异常项显示为运行中', (ctx) => {
  const { e, t, root, revision } = setup(ctx)
  t.runs.push(entry({ state: '执行中' }))
  const active = e.newTask(t.pid, '可继续工作', '', '')
  active.runs.push(entry())
  e.save()
  const file = revision(t.id)
  const raw = fs.readFileSync(file)
  fs.writeFileSync(file, '[]')
  const reopened = new Engine(root)
  assert.equal(reopened.snapshot().tasks[0].runs.length, 1)
  assert.equal(status(reopened.snapshot().tasks[1]), '待核对')
  assert.equal(fs.readFileSync(file, 'utf8'), '[]')
  fs.writeFileSync(file, raw)
  const restored = new Engine(root)
  assert.equal(status(restored.snapshot().tasks[1]), '已中断')
})

test('切换任务后再刷新步骤窗口，不读取其他任务历史', (ctx) => {
  const { e, t, root, revision } = setup(ctx)
  const first = entry()
  t.runs.push(first)
  const bad = e.newTask(t.pid, '其他任务', '', '')
  bad.runs.push(entry())
  e.db.current = t.id
  e.save()
  fs.writeFileSync(revision(bad.id), '[]')
  const reopened = new Engine(root)
  reopened.snapshot()
  assert.equal(reopened.inspect(first.id).runs[0].answer, first.answer)
  reopened.handle({ action: 'quick', id: t.id })
  assert.equal(reopened.inspect(first.id).runs[0].answer, first.answer)
  assert.deepEqual(
    reopened.panelState(first.id).tasks.map((x) => x.id),
    [t.id],
  )
  assert(lazy(reopened.db.tasks.find((x) => x.id === bad.id)!))
})

test('只取当前任务当时记录的一份文件，工作树覆盖、重开和旧记录互不混淆', (ctx) => {
  const { e, t, root } = setup(ctx)
  const run = entry({ native: true, mode: '修改', files: ['安装.md', 'another.ts'] })
  t.runs.push(run)
  e.record(t, run)
  e.saveDiffs(t, run, [
    { path: '安装.md', diff: 'diff --git a/安装.md b/安装.md\n@@ -1 +1 @@\n-旧\n+当时正文' },
    { path: 'another.ts', diff: '另一份记录'.repeat(8000) },
  ])
  e.save()
  const record = path.join(root, 'tasks', t.id, 'runs', run.id, 'diffs.json')
  const bytes = fs.readFileSync(record, 'utf8')
  const get = (engine: Engine, file = '安装.md') => engine.stepDiff(t.id, run.id, file)
  fs.writeFileSync(path.join(t.dir, '安装.md'), '后来的工作树')
  const first = get(e)
  assert.equal(first.text, '@@ -1 +1 @@\n-旧\n+当时正文')
  assert(!first.notice && !first.clipped)
  assert(!JSON.stringify(first).includes('另一份记录'))
  assert(!JSON.stringify(desktopSnapshot(e.snapshot())).includes('当时正文'))
  assert.throws(() => get(e, '../安装.md'), /不在本步/)
  assert.throws(() => get(e, 'another.TS'), /不在本步/)
  assert.throws(() => e.stepDiff(t.id, '../x', '安装.md'), /已变化/)
  const reopened = new Engine(root)
  assert.deepEqual(get(reopened), first)
  assert(get(reopened, 'another.ts').clipped)
  assert.equal(get(reopened, 'another.ts').text.length, 32000)
  fs.writeFileSync(record, bytes.replace('另一份记录', '替换的内容'))
  const corrupt = get(reopened)
  assert(!corrupt.text)
  assert.match(corrupt.notice || '', /损坏/)
  fs.writeFileSync(record, bytes)
  delete run.diffKey
  const legacy = get(e)
  assert.equal(legacy.text, first.text)
  assert.match(legacy.notice || '', /未核验/)
  fs.unlinkSync(record)
  assert.match(get(e).notice || '', /缺失/)
  e.handle({ action: 'quick', id: t.id })
  assert.throws(() => get(e), /任务或步骤/)
  assert.throws(() => e.stepDiff(e.db.current, run.id, '安装.md'), /任务或步骤/)
  assert.equal(fs.readFileSync(path.join(t.dir, '安装.md'), 'utf8'), '后来的工作树')
})

test('预览只显示有限行数和长度，执行中与非原生记录不能出现在历史预览中', (ctx) => {
  const { e, t } = setup(ctx)
  const run = entry({
    native: true,
    mode: '修改',
    files: ['one.txt', 'two.txt'],
    isolated: true,
    state: '失败',
  })
  t.runs.push(run)
  e.saveDiffs(t, run, [
    { path: 'one.txt', diff: '一行\n'.repeat(480) + '末尾' },
    { path: 'two.txt', diff: 'a'.repeat(31999) + '🙂end' },
  ])
  const read = (file = 'one.txt') => e.stepDiff(t.id, run.id, file)
  assert.equal(read().text.split('\n').length, 240)
  assert(read().clipped)
  assert.equal(read('two.txt').text, 'a'.repeat(31999))
  assert(read('two.txt').clipped)
  run.state = '执行中'
  assert.throws(() => read(), /不在本步/)
  run.state = '已完成'
  run.native = false
  assert.throws(() => read(), /不在本步/)
})

test('普通桌面快照不重复发送历史资料，按当前任务精确回看，重启保真且拒绝过期步骤', async (ctx) => {
  const { e, t, root } = setup(ctx)
  const first = entry({ context: '原始材料 ①\\n第 1 行\n' + '仅供历史回看。'.repeat(12000) })
  const last = entry({ context: '末步的独立资料', diffKey: 'a'.repeat(64) })
  t.runs.push(first, last)
  e.record(t, first)
  e.record(t, last)
  e.save()
  const original = e.snapshot()
  const result = desktopSnapshot(original)
  assert.equal(result.detail?.context, original.detail?.context)
  assert(result.tasks[0].runs.every((r) => r.context === ''))
  assert(!JSON.stringify(result).includes('仅供历史回看'))
  assert.equal(result.tasks[0].runs[1].diffKey, undefined)
  assert.equal(original.tasks[0].runs[1].diffKey, 'a'.repeat(64))
  assert.equal(original.tasks[0].runs[0].context, first.context)
  const get = (engine: Engine, id = t.id, step = first.id) =>
    engine.request({ action: 'runContext', id, step })
  assert.equal(await get(e), first.context)
  assert.equal(await get(e, t.id, last.id), last.context)
  e.handle({ id: t.id, action: 'quick' })
  const newId = e.db.current
  await assert.rejects(get(e), /已变化/)
  await assert.rejects(get(e, newId), /已变化/)
  const restarted = new Engine(root)
  assert.equal(restarted.inspect(first.id).runs[0].context, first.context)
  await assert.rejects(get(restarted), /已变化/)
  restarted.handle({ id: t.id, action: 'select' })
  assert.equal(await get(restarted), first.context)
  const task = restarted.db.tasks.find((item) => item.id === t.id)!
  task.runs[0] = entry({ context: '替换后' })
  await assert.rejects(get(restarted), /已变化/)
  assert.equal(await get(restarted, t.id, task.runs[0].id), '替换后')
})

test('版本命中仅省去历史和自动日志，其他字段仍更新，恢复后与完整读取一致', (ctx) => {
  const { e, t } = setup(ctx)
  const first = entry({ answer: '操作流程'.repeat(12000) })
  t.runs.push(first, entry())
  e.sync(t)
  e.save()
  const initial = structuredClone(desktopSnapshot(e.snapshot()))
  const known = savedRuns(initial)!
  assert.equal(known.task, t.id)
  assert.equal(known.runs[0].context, '')
  assert(known.log.includes(first.answer))
  t.draft = '保留我刚写的文字'
  t.unread = '后台结果'
  t.single = true
  t.board = '按最新要求'
  e.sync(t)
  e.save()
  const full = structuredClone(desktopSnapshot(e.snapshot()))
  const packet = structuredClone(desktopSnapshot(e.snapshot(), known.revision))
  assert(packet.reuseRuns)
  assert.equal(packet.tasks[0].runs.length, 0)
  assert.equal(packet.detail?.log, '')
  assert.equal(selectedTask(packet)?.single, true)
  assert.equal(packet.tasks[0].draft, t.draft)
  assert.equal(packet.tasks[0].unread, t.unread)
  assert(packet.detail?.context.includes(t.board))
  assert(JSON.stringify(packet).length < JSON.stringify(full).length / 2)
  const rebuilt = restoreRuns(packet, known)!
  assert.deepEqual(rebuilt, full)
  assert.equal(rebuilt.tasks[0].runs, known.runs)
  assert.equal(packet.tasks[0].runs.length, 0)
  assert.equal(t.runs[0].context, first.context)
  assert.equal(savedRuns(packet), undefined)
  assert.equal(restoreRuns(packet), undefined)
  assert.equal(restoreRuns(packet, { ...known, task: randomUUID() }), undefined)
  assert.equal(restoreRuns(packet, { ...known, revision: 'stale' }), undefined)
  assert.equal(restoreRuns({ ...packet, tasks: [] }, known), undefined)
  assert.equal(restoreRuns(full, known), full)
})
test('改写同一步、未保存结果、执行中和手改原始记录都不复用旧内容', (ctx) => {
  const { e, t } = setup(ctx)
  const r = entry()
  t.runs.push(r)
  e.sync(t)
  e.save()
  const known = savedRuns(desktopSnapshot(e.snapshot()))!
  const fresh = () => {
    const view = desktopSnapshot(e.snapshot(), known.revision)
    assert.equal(view.reuseRuns, undefined)
    assert.equal(view.tasks[0].runs[0].answer, r.answer)
    return view
  }
  e.stops.set(t.id, () => {})
  assert.equal(fresh().runRevision, undefined)
  e.stops.delete(t.id)
  const custom = '外部保留的手动记录'
  fs.writeFileSync(path.join(e.board(t), 'thread-log.md'), custom)
  const edited = fresh()
  assert.equal(edited.detail?.log, custom)
  assert.equal(edited.runRevision, undefined)
  assert.equal(savedRuns(edited), undefined)
  assert.equal(restoreRuns({ ...edited, reuseRuns: true }, known), undefined)
  r.answer = '同长度新答'
  e.record(t, r)
  e.sync(t)
  assert.equal(fresh().runRevision, undefined)
  e.save()
  const revised = fresh()
  assert(revised.runRevision && revised.runRevision !== known.revision)
  assert.equal(revised.detail?.log.includes(r.answer), true)
  r.state = '执行中'
  r.preview = '临时内容'
  e.record(t, r)
  e.sync(t)
  e.save()
  const frame = fresh()
  assert.equal(frame.runRevision, undefined)
  assert.equal(frame.tasks[0].runs[0].preview, r.preview)
})
test('旧任务确认值不能隐藏另一任务的同名回答、读取故障或空白页', (ctx) => {
  const { e, t } = setup(ctx)
  t.runs.push(entry())
  e.sync(t)
  e.save()
  const old = savedRuns(desktopSnapshot(e.snapshot()))!
  const other = e.newTask(t.pid, '任务二', '', '')
  assert.equal(e.db.current, other.id)
  const empty = desktopSnapshot(e.snapshot(), old.revision)
  assert.equal(empty.reuseRuns, undefined)
  assert.equal(savedRuns(empty), undefined)
  other.runs.push({ ...t.runs[0] })
  e.sync(other)
  e.save()
  const view = desktopSnapshot(e.snapshot(), old.revision)
  assert.notEqual(view.runRevision, old.revision)
  assert.equal(view.reuseRuns, undefined)
  const matching = savedRuns(view)!
  assert.equal(matching.task, other.id)
  assert.equal(matching.runs[0].answer, old.runs[0].answer)
  const oldDir = other.dir
  other.dir = path.join(oldDir, '该目录不存在')
  const error = desktopSnapshot(e.snapshot(), matching.revision)
  assert.match(error.detail?.warning ?? '', /目录不存在/)
  assert.equal(error.reuseRuns, undefined)
  assert.equal(error.runRevision, undefined)
  other.dir = oldDir
  fs.writeFileSync(path.join(e.board(other), 'thread-log.md'), '手动更新')
  const changed = desktopSnapshot(e.snapshot(), matching.revision)
  assert.equal(changed.reuseRuns, undefined)
  assert.equal(changed.detail?.log, '手动更新')
})

test('并行步骤写入历史和事件时跳过临时正文，运行中的窗口仍能看到', (ctx) => {
  const { e, t, root, revision } = setup(ctx)
  const live = entry({
    state: '执行中',
    answer: '',
    preview: '屏幕临时正文',
    previewSequence: 9,
  })
  t.runs.push(live, entry())
  e.record(t, live)
  e.save()
  const events = path.join(root, 'tasks', t.id, 'runs', live.id, 'events.jsonl')
  for (const f of [revision(t.id), e.file, events])
    assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /屏幕临时正文|"previewSequence"/)
  assert.equal(e.inspect(live.id).runs[0].preview, '屏幕临时正文')
  assert.equal(live.previewSequence, 9)
})
