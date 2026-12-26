import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { Engine } from '../src/main/engine'
import { status, taskListVersion } from '../src/shared'

test('后台测试完成只提醒一次，迟到的已读不能清除新提醒，归档保留工作树和草稿', async (ctx) => {
  const root = path.resolve('.local-data/checks')
  fs.mkdirSync(root, { recursive: true })
  const dir = fs.mkdtempSync(path.join(root, 'attention-'))
  ctx.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const e = new Engine(dir)
  e.handle({ action: 'sample' })
  const task = e.db.tasks[0]
  const notes: string[] = []
  e.onResult = (id, label) => {
    assert.equal(id, task.id)
    notes.push(label)
  }
  const call = (action: string, value = '', version?: string) =>
    e.handle({ action, id: task.id, value, version })
  const go = async (code: number) => {
    fs.writeFileSync(
      path.join(task.dir, 'package.json'),
      JSON.stringify({ scripts: { test: 'node -e "process.exit(' + code + ')"' } }),
    )
    call('test', '', e.detail(task).version)
    assert.throws(() => call('archive', 'yes'), /正在执行/)
    if (e.db.current === task.id) call('quick')
    for (let i = 0; i < 200 && e.stops.size; i++) await delay(50)
    assert.equal(e.stops.size, 0)
    assert(task.unread)
    return task.unread
  }
  const failed = await go(1)
  const side = e.snapshot().tasks.find((t) => t.id === task.id)!
  assert.equal(status(side), '测试失败')
  call('read', '', failed)
  assert.equal(task.unread, failed)
  const passed = await go(0)
  assert.deepEqual(notes, ['测试失败', '仅命令成功'])
  assert.notEqual(failed, passed)
  call('select')
  call('read', '', failed)
  assert.equal(task.unread, passed)
  call('read', '', passed)
  assert(!task.unread)
  call('draft', '下一条')
  call('archive', 'yes')
  const reopened = new Engine(dir)
  const saved = reopened.db.tasks.find((t) => t.id === task.id)!
  assert(saved.archived && !saved.unread)
  assert.equal(saved.draft, '下一条')
  assert(fs.existsSync(path.join(saved.dir, 'rotation.ts')))
  reopened.handle({ action: 'archive', value: 'no', id: task.id })
  assert(!saved.archived)
})

test('后台改名和归档保留未读、草稿与未加载的历史，另一窗口的过期操作不能覆盖新名称', (ctx) => {
  const root = path.resolve('.local-data/checks')
  fs.mkdirSync(root, { recursive: true })
  const dir = fs.mkdtempSync(path.join(root, 'row-menu-'))
  ctx.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const first = new Engine(dir)
  first.handle({ action: 'talk' })
  const earlier = first.db.tasks[0]
  earlier.draft = '要保留的追问'
  earlier.unread = 'unread-token'
  earlier.runs.push({
    id: 'reply',
    state: '已完成',
    mode: '讨论',
    provider: 'google',
    model: 'test',
    account: '默认',
    prompt: '问题',
    answer: '保留原答复',
    context: '保留资料',
    time: '2026-12-26',
  })
  first.save()
  first.handle({ action: 'talk' })
  const current = first.db.tasks[0]
  current.draft = '尚未发出的新消息'
  first.save()

  const e = new Engine(dir)
  const target = e.db.tasks.find((t) => t.id === earlier.id)!
  const version = taskListVersion(target)
  const rename = { id: target.id, action: 'rename', value: '保留新名称', version }
  const archive = { id: target.id, action: 'archive', value: 'yes', version }
  const untouched = () => {
    assert.equal(e.db.current, current.id)
    assert.equal(e.db.tasks[0].draft, current.draft)
    assert.equal(target.draft, earlier.draft)
    assert.equal(target.unread, earlier.unread)
    assert(Object.getOwnPropertyDescriptor(target, 'runs')?.get)
  }
  untouched()
  e.handle(rename)
  assert.throws(() => e.handle({ ...rename, value: '旧窗口的名称' }), /状态已变化/)
  assert.throws(() => e.handle(archive), /状态已变化/)
  assert.equal(target.title, '保留新名称')
  assert(!target.archived)
  untouched()
  const changed = taskListVersion(target)
  e.handle({ ...archive, version: changed })
  assert(target.archived)
  assert.throws(() => e.handle({ ...rename, version: changed }), /状态已变化/)
  assert.throws(
    () => e.handle({ ...archive, id: current.id, version: taskListVersion(target) }),
    /状态已变化/,
  )
  assert(!e.db.tasks[0].archived)
  untouched()
  const opened = new Engine(dir)
  const restored = opened.db.tasks.find((t) => t.id === target.id)!
  assert(restored.archived)
  assert.equal(restored.title, target.title)
  assert.equal(restored.unread, earlier.unread)
  assert.equal(restored.draft, earlier.draft)
  assert.deepEqual(restored.runs, earlier.runs)
})

test('前往待处理前复核归档、运行和已读。保存失败不切任务也不清未读', (ctx) => {
  const base = path.resolve('.local-data/checks')
  fs.mkdirSync(base, { recursive: true })
  const dir = fs.mkdtempSync(path.join(base, 'attention-select-'))
  ctx.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const e = new Engine(dir)
  e.handle({ action: 'talk' })
  const other = e.db.tasks[0]
  other.draft = '另一份草稿'
  other.unread = 'v1'
  e.handle({ action: 'talk' })
  const current = e.db.tasks[0]
  current.draft = '现有草稿'
  e.save()
  const select = () => e.handle({ action: 'select', id: other.id, value: 'attention' })
  other.archived = true
  assert.throws(select, /待查看任务已变化/)
  delete other.archived
  e.stops.set(other.id, () => {})
  assert.throws(select, /待查看任务已变化/)
  e.stops.delete(other.id)
  delete other.unread
  assert.throws(select, /待查看任务已变化/)
  other.unread = 'v2'
  const lock = () => {
    const rename = fs.renameSync
    return ctx.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
      if (to === e.file) throw Object.assign(Error('fixture'), { code: 'EBUSY' })
      return rename(from, to)
    })
  }
  const firstLock = lock()
  assert.throws(select, /未切换任务.*占用/)
  firstLock.mock.restore()
  assert.equal(e.db.current, current.id)
  assert.equal(e.snapshot().current, current.id)
  assert.equal(new Engine(dir).db.current, current.id)
  assert.equal(current.draft, '现有草稿')
  assert.equal(other.unread, 'v2')
  select()
  assert.equal(e.db.current, other.id)
  const secondLock = lock()
  assert.throws(() => e.handle({ action: 'read', id: other.id, version: 'v2' }), /fixture/)
  secondLock.mock.restore()
  assert.equal(other.unread, 'v2')
  assert.equal(new Engine(dir).db.tasks.find((t) => t.id === other.id)?.unread, 'v2')
  e.handle({ action: 'read', id: other.id, version: 'v2' })
  assert.equal(other.unread, undefined)
})
