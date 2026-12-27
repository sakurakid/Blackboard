import { strict as assert } from 'node:assert'
import test from 'node:test'
import { patchLayout } from '../src/renderer/patch-lines'
import { span } from '../src/renderer/review-notes'

test('行号随区段跳转，批注仍锚定原始补丁，不把文件头当作删改', () => {
  const content = [
    'diff --git a/a b/a',
    'index 123..456',
    '--- a/a',
    '+++ b/a',
    '@@ -97,2 +97,3 @@ function foo()',
    ' shared',
    '-old',
    '+new',
    '+follow up',
    '@@ -102 +103 @@',
    '--- a/line',
    '+++ b/line',
    '\\ No newline at end of file',
    '',
  ].join('\n')
  const { rows, digits } = patchLayout(content)
  assert.equal(digits, 3)
  assert.deepEqual(
    rows.map((r) => [r.index, r.before, r.after]),
    [
      [4, undefined, undefined],
      [5, 97, 97],
      [6, 98, undefined],
      [7, undefined, 98],
      [8, undefined, 99],
      [9, undefined, undefined],
      [10, 102, undefined],
      [11, undefined, 103],
      [12, undefined, undefined],
    ],
  )
  assert.equal(rows[0].hunk, '旧 97–98    新 97–99    function foo()')
  assert.equal(rows[5].hunk, '旧 102    新 103')
  const line = (row: number) => ({
    index: rows[row].index,
    number: rows[row].after!,
    deleted: false,
  })
  assert.deepEqual(span(content, line(3), line(4)), { ...line(3), end: 99 })
  assert.equal(typeof span(content, line(4), line(7)), 'string')
})
test('新增、删除、二进制和文件属性变更保留有效信息', () => {
  const fresh = patchLayout('@@ -0,0 +1,2 @@\n+\n+str\n').rows
  assert.equal(fresh[0].hunk, '新 1–2')
  assert.equal(fresh[1].after, 1)
  assert.equal(fresh[2].after, 2)
  const gone = patchLayout('@@ -1 +0,0 @@\n-code').rows
  assert.equal(gone[0].hunk, '旧 1')
  assert.equal(gone[1].before, 1)
  for (const text of ['old mode 100644', 'Binary files a/a and b/a differ', '无内容变化'])
    assert.deepEqual(patchLayout(text).rows, [{ index: 0, text }])
})
function marks(lines: string[]) {
  return patchLayout(['@@ -1 +1 @@', ...lines].join('\n')).rows.flatMap((row) =>
    row.highlight ? [row.text.slice(1).slice(...row.highlight)] : [],
  )
}
test('只强调等长替换中有把握的变化，保留字素边界和空白', () => {
  assert.deepEqual(marks(['-已交付 10 项', '+已交付 12 项']), ['0', '2'])
  assert.deepEqual(marks(['-const answer = 27', '+const answer = 270']), ['0'])
  assert.deepEqual(marks(['-read( value )', '+read(value )']), [' '])
  assert.deepEqual(marks(['-任务 👩🏿‍💻 完成', '+任务 👩🏻‍💻 完成']), ['👩🏿‍💻', '👩🏻‍💻'])
  assert.deepEqual(marks(['-cafe\u0301!', '+cafe\u0300!']), ['e\u0301', 'e\u0300'])
  assert.deepEqual(marks(['-开头 xyz', '-next row 1', '+开头 xaz', '+next row 2']), [
    'y',
    '1',
    'a',
    '2',
  ])
  assert.deepEqual(
    marks([
      '-same',
      '+same',
      ' context',
      '-one',
      '+two',
      ' context',
      '-change 1',
      '+change 2',
      '+change 3',
    ]),
    [],
  )
})
test('生成文件的长行、大段和大量小修改有明确上限', () => {
  const repeated = 'a'.repeat(512)
  assert.deepEqual(marks(['-' + repeated + 'x', '+' + repeated + 'y']), [])
  assert.deepEqual(marks([...Array(768).fill('-row 0'), ...Array(768).fill('+row 1')]), [])
  assert.equal(
    marks(Array.from({ length: 1000 }, () => ['-row 0', '+row 1', ' same']).flat()).length,
    512,
  )
})
