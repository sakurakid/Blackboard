import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Snapshot } from '../src/shared'
import { selectRows } from '../src/renderer/task-selection'

const first = { action: 'select', id: 'b' }
const last = { id: 'c', archived: false }
const live = () => true
const snapshot = (current: string) =>
  ({ current, tasks: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] }) as Snapshot

test('同一批点选只跟随最新目标，已到达同一任务时不重复打开', async () => {
  const selected: string[] = []
  const target = { ...last }
  const result = await selectRows(first, target, live, async (command) => {
    assert.equal(command.action, 'select')
    selected.push(command.id!)
    if (command.id === 'c') target.id = 'a'
    return snapshot(command.id!)
  })
  assert.deepEqual(selected, ['b', 'c', 'a'])
  assert.equal(result.received?.current, 'a')
  assert(!result.issue)
  selected.length = 0
  await selectRows(first, { id: 'b', archived: false }, live, async (command) => {
    selected.push(command.id!)
    return snapshot(command.id!)
  })
  assert.deepEqual(selected, ['b'])
})

test('待打开任务缺失或归档状态变化时打断，显式选择已归档任务仍可打开', async () => {
  const missing = snapshot('b')
  missing.tasks.pop()
  const archived = snapshot('b')
  archived.tasks[2].archived = true
  for (const received of [missing, archived]) {
    const result = await selectRows(first, last, live, async (c) => {
      assert.deepEqual(c, first)
      return received
    })
    assert.equal(result.received, received)
    assert.match(result.issue!, /重新选择/)
  }
  const result = await selectRows(first, { ...last, archived: true }, live, async (c) =>
    c.id === 'b' ? archived : { ...archived, current: 'c' },
  )
  assert.equal(result.received?.current, 'c')
})

test('意外回包不能自动重发选择命令', async () => {
  const calls: string[] = []
  const result = await selectRows(first, last, live, async (command) => {
    calls.push(command.id!)
    return snapshot('a')
  })
  assert.deepEqual(calls, ['b'])
  assert.equal(result.received?.current, 'a')
  assert.match(result.issue!, /核对/)
})

test('末次切换失败重新读取，读取也失败则退回已确认的中间任务', async () => {
  const confirmed = snapshot('b')
  const fresh = snapshot('b')
  for (const reload of [true, false]) {
    const actions: string[] = []
    const result = await selectRows(first, last, live, async ({ action, id }) => {
      actions.push(id || action)
      if (id === 'b') return confirmed
      if (action === 'get' && reload) return fresh
      throw Error(id ? '模拟切换失败' : '读取失败')
    })
    assert.deepEqual(actions, ['b', 'c', 'get'])
    assert.equal(result.issue, '模拟切换失败')
    assert.equal(result.received, reload ? fresh : confirmed)
  }
})

test('保存异常或旧会话的延迟回包都不能触发下一次选择', async () => {
  for (const connected of [true, false]) {
    const calls: string[] = []
    await selectRows(
      first,
      last,
      () => connected,
      async (command) => {
        calls.push(command.id!)
        return { ...snapshot('b'), saveIssue: connected ? '保存失败' : undefined }
      },
    )
    assert.deepEqual(calls, ['b'])
  }
})
