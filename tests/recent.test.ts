import { strict as assert } from 'node:assert'
import test from 'node:test'
import { recentTasks, rememberTask, stepIndex } from '../src/renderer/recent'

const projects = new Map([
  ['a', true],
  ['b', true],
])
const rows = ['a0', 'a1', 'a2', 'b1', 'b2', 'a3', 'a4', 'b3', 'c1', 'a5'].map((id) =>
  Object.freeze({ id, pid: id[0], archived: id === 'a0' }),
)
test('最近任务只保留六项，跳过已归档、重复和已失效的选项，当前放最后', () => {
  const list = Object.freeze(['a2', 'a0', 'a4', 'b3', 'a4', 'missing', 'c1', 'a1'])
  const result = recentTasks(rows, projects, 'a2', list)
  assert.deepEqual(
    result.map((x) => x.id),
    ['a4', 'b3', 'a1', 'b1', 'b2', 'a2'],
  )
  assert.equal(result[0], rows[6])
  assert.deepEqual(recentTasks(rows.slice(0, 2), projects, 'a1', []), [rows[1]])
  assert.deepEqual(recentTasks(rows.slice(0, 1), projects, 'a0', []), [])
})
test('再次打开才改变顺序，后台任务的顺序不影响已访问的项目', () => {
  let recent: readonly string[] = []
  for (const row of rows) recent = rememberTask(recent, row.id)
  assert.deepEqual(recent, ['a5', 'c1', 'b3', 'a4', 'a3', 'b2'])
  assert.equal(rememberTask(recent, 'a5'), recent)
  assert.equal(rememberTask(recent, ''), recent)
  recent = rememberTask(recent, 'a4')
  assert.deepEqual(recent, ['a4', 'a5', 'c1', 'b3', 'a3', 'b2'])
  assert.deepEqual(
    recentTasks(rows.slice().reverse(), projects, 'a4', recent)
      .slice(0, 4)
      .map((x) => x.id),
    ['a5', 'b3', 'a3', 'b2'],
  )
})
test('先选上个任务，反向和正向轮换都能回到原位', () => {
  for (let count = 2; count <= 6; count++) {
    let i = count - 1
    assert.equal(stepIndex(i, count, false), 0)
    assert.equal(stepIndex(i, count, true), count - 2)
    for (let j = 0; j < count; j++) i = stepIndex(i, count, false)
    assert.equal(i, count - 1)
    assert.equal(stepIndex(0, count, true), count - 1)
  }
})
