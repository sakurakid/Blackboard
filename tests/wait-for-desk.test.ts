import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'

const { waitForDesk } = require('./wait-for-desk.cjs')

test('桌面状态确认会等待异步条件真正成立，读取不重叠', async () => {
  let reads = 0
  let reading = false
  const page = {
    async evaluate() {
      assert(!reading)
      reading = true
      await setImmediate()
      reading = false
      return { value: ++reads }
    },
  }
  const db = await waitForDesk(
    page,
    '第三次读取',
    async ({ value }: { value: number }) => value === 3,
  )
  assert.equal(db.value, 3)
  assert.equal(reads, 3)
})

test('读取错误直接传递，未完成的读取或判断也有截止时间', async () => {
  const error = Error('worker unavailable')
  const fail = {
    evaluate: async () => {
      throw error
    },
  }
  await assert.rejects(
    waitForDesk(fail, '失败', () => true),
    error,
  )
  const never = () => new Promise(() => {})
  await assert.rejects(
    waitForDesk({ evaluate: never }, '读取', () => false, 30),
    /读取 · 无响应/,
  )
  const page = {
    evaluate: async () => ({
      current: 'a',
      tasks: [{ id: 'a', draft: 'private', runs: [{ state: '执行中' }] }],
    }),
  }
  await assert.rejects(
    waitForDesk(page, '确认', never, 30),
    /^Error: 等待超时 · 确认 · 执行中$/,
  )
})
