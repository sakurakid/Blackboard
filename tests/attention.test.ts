import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { Engine } from '../src/main/engine'
import { status } from '../src/shared'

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
