import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import { Engine } from '../src/main/engine'
import { savedText } from '../src/main/history'
import { hash } from '../src/main/workspace'
import type { Tool } from '../src/shared'

function start(ctx: TestContext) {
  const base = path.resolve('.local-data/checks')
  fs.mkdirSync(base, { recursive: true })
  const root = fs.mkdtempSync(path.join(base, 'start-'))
  ctx.after(() => fs.rmSync(root, { force: true, recursive: true }))
  // All entries are inert fixtures. Tests below must stop before a model call.
  const tool = (): Tool => ({
    path: process.execPath,
    paths: [process.execPath],
    version: 'fixture',
    account: '本地',
    profiles: [{ name: '本地', windows: [] }],
  })
  const e = new Engine(root, undefined, false, {
    codex: tool(),
    google: tool(),
    claude: tool(),
  })
  return { e, root, restore: () => new Engine(root) }
}

const value = '  周一复盘怎么开？\n请留时间听反对意见。📝  '
const draft = { action: 'startDraft', value }

test('首页输入不建目录或任务，退出保存原文，重开可继续，清空不残留', async (ctx) => {
  const { e, root, restore } = start(ctx)
  const before = fs.readFileSync(e.file)
  assert.equal(await e.request(draft), 'saved')
  assert.deepEqual(fs.readFileSync(e.file), before)
  assert.equal(e.db.current, '')
  assert.equal(e.db.tasks.length, 0)
  assert.equal(e.db.projects.length, 0)
  assert(!fs.existsSync(path.join(root, 'discussions')))
  e.flushDrafts()
  assert.equal(savedText(e.file, '离线').text, '已保存的草稿\n' + value)
  const again = restore()
  assert.equal(again.snapshot().startDraft, value)
  assert.throws(() => again.handle({ ...draft, value: '1'.repeat(40001) }), /内容过长/)
  assert.equal(again.snapshot().startDraft, value)
  await again.request({ ...draft, value: ' \n ' })
  again.flushDrafts()
  assert.equal(restore().db.startDraft, undefined)
  assert.equal(savedText(e.file, '离线').text, '')
})

test('首发前后两次锁定草稿、模型与账号，迟到的首页事件不能改写讨论', async (ctx) => {
  const { e, restore } = start(ctx)
  await e.request(draft)
  const choice = e.snapshot().firstChoice!
  const talk = { action: 'talk', value, firstKey: choice.key }
  assert.throws(() => e.handle({ ...talk, value: '其他要求' }), /已变化/)
  const tool = e.db.tools[choice.provider]
  tool.account = '另一账号'
  assert.throws(() => e.handle(talk), /已变化/)
  tool.account = '本地'
  tool.catalog = [{ id: 'other', label: '另一个型号' }]
  assert.throws(() => e.handle(talk), /已变化/)
  delete tool.catalog
  assert.equal(e.db.tasks.length, 0)
  assert.equal(e.db.startDraft, value)
  await e.request(talk)
  assert.equal(e.snapshot().firstChoice, undefined)
  assert.equal(e.db.startDraft, undefined)
  const [t] = e.db.tasks
  assert.equal(t.draft, value)
  assert.equal(t.provider, choice.provider)
  assert.equal(t.modelId, choice.modelId)
  assert.equal(restore().db.tasks[0].draft, value)
  assert.equal(restore().db.startDraft, undefined)
  assert.throws(() => e.handle({ ...draft, value: '旧窗口' }), /离开首页/)
  assert.throws(() => e.handle(talk), /已变化/)
  const send = {
    action: 'send',
    id: t.id,
    version: hash(e.detail(t).context),
    value,
    firstKey: choice.key,
  }
  assert.throws(() => e.handle({ ...send, value: '过期草稿' }, true), /草稿有变化/)
  tool.account = '另一账号'
  assert.throws(() => e.handle(send, true), /已变化/)
  tool.account = '本地'
  t.modelId = 'drift'
  assert.throws(() => e.handle(send, true), /已变化/)
  t.modelId = choice.modelId
  t.single = true
  assert.throws(() => e.handle(send, true), /已变化/)
  assert.equal(t.draft, value)
  assert.equal(t.runs.length, 0)
  assert.equal(e.db.tasks.length, 1)
})

test('打开项目或示例时将首页文字留在独立讨论，取消选目录不建任务', async (ctx) => {
  for (const action of ['sample', 'new']) {
    const { e, root, restore } = start(ctx)
    await e.request(draft)
    if (action === 'new') {
      const folder = path.join(root, '项目')
      fs.mkdirSync(folder)
      e.handle({ action: 'add', value: folder })
      assert.equal(e.snapshot().startDraft, value)
      assert.equal(e.db.tasks.length, 0)
      assert(e.snapshot().firstChoice)
    }
    e.handle({ action, id: e.db.projects[0]?.id, value: '独立工作' })
    const { db } = restore()
    assert.equal(db.tasks.length, 2)
    const project = db.tasks.find((t) => t.id === db.current)!
    const saved = db.tasks.find((t) => t.id !== db.current)!
    assert.equal(saved.draft, value)
    assert.equal(saved.runs.length, 0)
    assert.equal(db.projects.find((p) => p.id === saved.pid)?.discussion, true)
    assert.notEqual(project.pid, saved.pid)
    assert(!project.draft.includes('复盘'))
    assert.equal(db.startDraft, undefined)
  }
})

test('首页保存被占用时可复制、修改、补存，移动失败期间不能投递', async (ctx) => {
  const { e, restore } = start(ctx)
  const rename = fs.renameSync
  let locked = true
  ctx.mock.method(fs, 'renameSync', (src: fs.PathLike, dest: fs.PathLike) => {
    if (dest === e.file && locked) throw Object.assign(Error('locked'), { code: 'EBUSY' })
    return rename(src, dest)
  })
  await e.request(draft)
  assert.throws(() => e.flushDrafts(), /未保存/)
  assert.throws(() => e.handle({ action: 'talk' }), /先重试保存/)
  await e.request({ ...draft, value: '新文字' })
  assert.equal(await e.request({ action: 'pendingText' }), '首页草稿\n新文字')
  locked = false
  e.handle({ action: 'retrySave' })
  assert.equal(e.saveIssue, undefined)
  assert.equal(await e.request({ action: 'pendingText' }), '')
  assert.equal(restore().db.startDraft, '新文字')
  const firstKey = e.snapshot().firstChoice!.key
  locked = true
  await e.request({ action: 'talk', value: '新文字', firstKey })
  assert.equal(e.saveIssue, '文件正被占用')
  const [t] = e.db.tasks
  assert.equal(t.draft, '新文字')
  assert.equal(await e.request({ action: 'pendingText' }), '草稿\n新文字')
  await assert.rejects(
    e.request({ action: 'send', id: t.id, value: '新文字', firstKey }),
    /先重试保存/,
  )
  locked = false
  e.handle({ action: 'retrySave' })
  const recovered = restore()
  assert.equal(recovered.db.startDraft, undefined)
  assert.equal(recovered.db.tasks[0].draft, '新文字')
  assert.equal(recovered.db.tasks[0].runs.length, 0)
  assert.equal(recovered.db.tasks.length, 1)
})
