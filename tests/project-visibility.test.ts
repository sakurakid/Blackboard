import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { Engine } from '../src/main/engine'
import { projectVisibilityKey, type Project, type Task } from '../src/shared'
import { git } from '../src/main/workspace'
import { scenario } from './team-fixture'

const visibility = (project: Project, value = project.hiddenFromSidebar ? 'show' : 'hide') => ({
  action: 'projectVisibility',
  id: project.id,
  version: projectVisibilityKey(project),
  value,
})

test('隐藏当前项目只改变显示标记，可重启撤销，不改工作树、任务或草稿', (ctx) => {
  const { e, t, root } = scenario(ctx, {})
  const target = () => e.db.projects.find((p) => p.id === t.pid)!
  const project = target()
  const before = visibility(project)
  const hiddenTree = () => git(t.dir, 'status', '--porcelain', '-z') + git(t.dir, 'diff')
  const diff = hiddenTree()
  const id = t.id
  const other = e.newTask(t.pid, '旧任务', '', '')
  other.archived = true
  e.handle({ action: 'select', id })
  t.unread = randomUUID()
  t.draft = '写了一半的说明'
  e.save()
  const index = () => JSON.parse(fs.readFileSync(e.file, 'utf8'))
  const previous = index()
  e.handle(before)
  assert.equal(e.db.current, id)
  assert(target().hiddenFromSidebar)
  assert.equal(project.hiddenFromSidebar, undefined)
  assert.equal(t.draft, '写了一半的说明')
  assert.deepEqual(previous.tasks, index().tasks)
  assert.equal(hiddenTree(), diff)
  assert.throws(() => e.handle(before), /状态已变化/)
  assert.throws(() => e.handle({ ...visibility(target()), value: 'hide' }), /状态已变化/)
  const after = visibility(target())
  const opened = new Engine(root)
  const reopened = () => opened.db.projects.find((p) => p.id === project.id)!
  assert.equal(reopened().hiddenFromSidebar, target().hiddenFromSidebar)
  assert.equal(opened.db.current, id)
  assert.equal(opened.db.tasks.find((x) => x.id === id)?.draft, t.draft)
  opened.handle(after)
  assert(!reopened().hiddenFromSidebar)
  assert.deepEqual(index().tasks, previous.tasks)
  opened.handle(visibility(reopened()))
  assert.throws(() => opened.handle(after), /状态已变化/, '旧的撤销不能覆盖后一次隐藏')
  opened.handle(visibility(reopened()))
  assert.deepEqual(index(), previous)
})

test('同名项目按身份区分，待查看和自由讨论不改显隐，重开原路径不复制任务', (ctx) => {
  const { e, t, root } = scenario(ctx, {})
  const project = () => e.db.projects.find((p) => p.id === t.pid)!
  const other = path.join(root, 'other', project().name)
  fs.mkdirSync(other, { recursive: true })
  e.handle({ action: 'add', value: other })
  const sibling = e.db.projects.at(-1)!
  const first = project()
  assert.notEqual(first.id, sibling.id)
  assert.equal(first.name, sibling.name)
  assert.throws(() => e.handle({ ...visibility(first), id: sibling.id }), /状态已变化/)
  e.handle(visibility(first))
  e.handle({ action: 'talk' })
  const discussion = e.db.projects.find((p) => p.discussion)!
  assert.throws(() => e.handle(visibility(discussion)), /本地项目/)
  const count = e.db.tasks.length
  t.unread = randomUUID()
  e.handle({ action: 'select', id: t.id, value: 'attention' })
  assert(project().hiddenFromSidebar)
  assert(!sibling.hiddenFromSidebar)
  assert(t.unread)
  e.handle({ action: 'add', value: first.path })
  assert(!project().hiddenFromSidebar)
  assert.equal(project().id, t.pid)
  assert.equal(e.db.projects.length, 3)
  assert.equal(e.db.tasks.length, count)
  e.handle(visibility(sibling))
  assert(!e.db.tasks.some((item) => item.pid === sibling.id))
  e.handle({ action: 'new', id: sibling.id, value: '空项目首条任务' })
  assert(!e.db.projects.find((p) => p.id === sibling.id)!.hiddenFromSidebar)
  assert.equal(e.db.tasks[0].pid, sibling.id)
})

test('运行前恢复项目，拒绝隐藏后台作业，查看结果和选模型不改变显示状态', async (ctx) => {
  const { e, t, send, act, release, done } = scenario(ctx, {
    codex: [{ answer: '已核对', gate: 'finish' }],
  })
  const project = () => e.db.projects.find((p) => p.id === t.pid)!
  e.handle(visibility(project()))
  act('single', 'yes')
  assert(project().hiddenFromSidebar)
  send('只读检查，不改文件')
  assert(!project().hiddenFromSidebar)
  e.handle({ action: 'talk' })
  assert.throws(() => e.handle(visibility(project())), /进行中/)
  release('finish')
  await done()
  e.handle(visibility(project()))
  act('select')
  assert(project().hiddenFromSidebar)
  act('quick')
  assert(!project().hiddenFromSidebar)
  assert.equal(e.db.tasks.find((x) => x.id === e.db.current)?.pid, t.pid)
})

test('隐藏或恢复时索引写入失败，内存与磁盘保持一致，也不唤醒其他项目历史', async (ctx) => {
  const { e, t, root, send, done } = scenario(ctx, { codex: [{ answer: '历史结果' }] })
  send('只读核对')
  await done()
  e.handle({ action: 'talk' })
  const cold = new Engine(root)
  const first = cold.db.tasks.find((item) => item.id === t.id)!
  const project = () => cold.db.projects.find((item) => item.id === first.pid)!
  const read = () => fs.readFileSync(cold.file, 'utf8')
  const fail = (request: ReturnType<typeof visibility>) => {
    const list = cold.db.projects
    const index = read()
    const blocked = ctx.mock.method(cold, 'save', () => {
      throw Object.assign(Error('busy'), { code: 'EBUSY' })
    })
    try {
      assert.throws(() => cold.handle(request), /未更改项目显示，文件正被占用/)
    } finally {
      blocked.mock.restore()
    }
    assert.equal(cold.db.projects, list)
    assert.equal(read(), index)
  }
  const getter = Object.getOwnPropertyDescriptor(first, 'runs')?.get
  assert(getter)
  const draft = first.draft
  fail(visibility(project()))
  cold.handle(visibility(project()))
  fail(visibility(project()))
  assert(project().hiddenFromSidebar)
  assert.equal(first.draft, draft)
  assert.equal(Object.getOwnPropertyDescriptor(first, 'runs')?.get, getter)
  const disk = JSON.parse(read())
  assert(disk.tasks.some((x: Task) => x.id === t.id))
})

test('隐藏后未能保存的测试不启动也不改变项目显示，成功启动时和状态一起落盘', (ctx) => {
  const { e, t } = scenario(ctx, {})
  const project = () => e.db.projects.find((p) => p.id === t.pid)!
  const run = () =>
    e.beginJob(
      t,
      { test: { command: 'node --test', state: '测试中', version: 'test', output: '' } },
      () => {},
    )
  e.handle(visibility(project()))
  const hidden = project().hiddenFromSidebar
  assert(hidden)
  const blocked = ctx.mock.method(e, 'save', () => {
    throw Object.assign(Error('disk full'), { code: 'ENOSPC' })
  })
  assert.throws(run, /未开始测试，磁盘空间不足/)
  blocked.mock.restore()
  assert.equal(project().hiddenFromSidebar, hidden)
  assert.equal(e.stops.size, 0)
  assert(!t.test)
  try {
    const result = run()
    assert(typeof result !== 'string')
    assert(!result.projects.find((p) => p.id === t.pid)!.hiddenFromSidebar)
    assert.throws(() => e.handle(visibility(project())), /工作进行中/)
    const index = JSON.parse(fs.readFileSync(e.file, 'utf8'))
    assert.equal(index.projects[0].hiddenFromSidebar, undefined)
    assert.equal(index.tasks[0].test.state, '测试中')
  } finally {
    e.stops.delete(t.id)
  }
})
