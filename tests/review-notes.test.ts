import { strict as assert } from 'node:assert'
import test from 'node:test'
import {
  groupNotes,
  span,
  lineLabel,
  lastIndex,
  type Line,
  noteLength,
  noteLimit,
  ReviewNotes,
  type Note,
} from '../src/renderer/review-notes'

const make = (task = 'a', file = 'src/hello.ts', version = 'v1'): Note => ({
  task,
  file,
  version,
  line: { number: 11, index: 32, deleted: true },
})

test('编辑文字不触发文件列表刷新，空白不占用位置', () => {
  const book = new ReviewNotes()
  const note = make()
  let changes = 0
  const unsubscribe = book.subscribe(() => changes++)
  assert(book.write(note, '   '))
  assert.equal(changes, 0)
  assert(book.write(note, '一'))
  const initial = book.snapshot()
  for (let x = 0; x < 1000; x++) assert(book.write(note, '第一条意见' + x))
  assert.equal(book.snapshot(), initial)
  assert.equal(changes, 1)
  assert.equal(book.read(note), '第一条意见999')
  assert(book.write(note, '\n\t'))
  assert.equal(book.snapshot().length, 0)
  assert.equal(changes, 2)
  unsubscribe()
  assert(book.write(note, '编辑'))
  assert.equal(changes, 2)
})

test('批注以任务和路径隔离，旧版本不能覆盖当前意见或误删其他行', () => {
  const book = new ReviewNotes()
  const a = make(),
    b = make('b'),
    other = make('a', 'test/hello.ts')
  assert(book.write(a, '原话'))
  assert(book.write(b, '其他任务'))
  assert(book.write(other, '同名文件'))
  assert.equal(book.lastFile('a'), other.file)
  assert.equal(book.lastFile('b'), b.file)
  assert(book.write(a, '原话'))
  assert.equal(book.lastFile('a'), a.file)
  assert.equal(book.latest('a', a.file, a.version), a)
  assert.equal(book.latest('a', other.file, other.version), other)
  assert.equal(book.latest('b', b.file, b.version), b)
  const stale = make('a', a.file, 'v2')
  assert(book.write(stale, '新版本保留独立批注'))
  assert(!book.write({ ...a, line: { ...a.line } }, '不能覆盖'))
  assert.equal(book.latest('a', a.file, a.version), a)
  assert.equal(book.latest('a', a.file, stale.version), stale)
  book.discard(stale)
  assert.equal(book.read(a), '原话')
  book.discard(a)
  assert.equal(book.lastFile('a'), other.file)
  assert(book.write(stale, '新版本'))
  book.discard(a)
  assert.equal(book.read(stale), '新版本')
  assert.equal(book.read(b), '其他任务')
  assert.equal(book.read(other), '同名文件')
})

test('同文件多条按差异位置整理，旧版与新版同号可分别编辑、移入或丢弃', () => {
  const book = new ReviewNotes()
  const a = make(),
    b = make(),
    c = make(),
    old = make('a', a.file, 'v0')
  b.line = { index: 45, number: 11, deleted: false }
  c.line = { index: 78, number: 44, deleted: false }
  assert(book.write(c, '第三条'))
  assert(book.write(b, '第二条'))
  assert(book.write(old, '旧内容'))
  assert(book.write(a, '第一条'))
  const file = { path: a.file, key: a.version, kind: 'M' as const }
  const grouped = groupNotes(book.snapshot(), [file])
  assert.deepEqual(grouped.ready, [a, b, c])
  assert.deepEqual(grouped.old, [old])
  assert.equal(book.latest(a.task, a.file, a.version), a)
  const pending = book.capture('a', grouped.ready)!
  assert.equal(
    pending.instruction,
    '请修改 src/hello.ts:11（旧版已删除行），第一条\n请修改 src/hello.ts:11，第二条\n请修改 src/hello.ts:44，第三条',
  )
  const before = book.snapshot()
  book.write(b, '第二条已改')
  assert.equal(book.snapshot(), before)
  assert(!pending.current())
  assert.equal(book.latest(a.task, a.file, a.version), b)
  book.discard(b)
  assert.equal(book.read(a), '第一条')
  assert.equal(book.read(c), '第三条')
  assert.equal(book.read(old), '旧内容')
  assert.equal(book.latest(a.task, a.file, a.version), a)
  assert.deepEqual(groupNotes(book.snapshot(), [file]).ready, [a, c])
})

test('满额时保留全部已有意见，允许继续编辑或主动释放位置', () => {
  const book = new ReviewNotes()
  const full = '评'.repeat(noteLength)
  const notes = Array.from({ length: noteLimit }, (_, i) => make('任务' + i))
  for (const note of notes) assert(book.write(note, full))
  const another = make('其他')
  assert(!book.write(another, '新批注'))
  assert(!book.write(notes[0], full + 'x'))
  assert(notes.every((note) => book.read(note) === full))
  assert(book.write(notes[0], '续写'))
  book.discard(notes[1])
  assert(book.write(another, '新批注'))
  assert.equal(book.read(notes[0]), '续写')
  assert.equal(book.snapshot().length, noteLimit)
})

test('批注按文件顺序整理，保留删除行和多行内容，改名、改版和不可核对的条目留在原处', () => {
  const book = new ReviewNotes()
  const a = make(),
    b = make('a', 'test/hello.ts')
  b.line = { index: 5, deleted: false, number: 3 }
  const changed = make('a', '更新.md')
  const renamed = make('a', '旧名.md')
  const missing = make('a', '找不到.ts')
  const other = make('b')
  for (const note of [b, changed, a, renamed, missing, other]) assert(book.write(note, '保留'))
  book.write(b, '  第一行\n第二行 ')
  book.write(a, '兼容旧版')
  const files = [a, b, changed, renamed, missing].map((note) => ({
    path: note === renamed ? '新名.md' : note.file,
    key: note === changed ? 'v2' : 'v1',
    kind: note === missing ? ('?' as const) : ('M' as const),
  }))
  const { ready, old } = groupNotes(
    book.snapshot().filter((n) => n.task === 'a'),
    files,
  )
  assert.deepEqual(ready, [a, b])
  assert.deepEqual(old, [changed, renamed, missing])
  const prepared = book.capture('a', ready)!
  assert.equal(
    prepared.instruction,
    '请修改 src/hello.ts:11（旧版已删除行），兼容旧版\n请修改 test/hello.ts:3，第一行\n第二行',
  )
  assert(prepared.current())
  assert.equal(book.capture('a', [a, other]), undefined)
  let updates = 0
  book.subscribe(() => updates++)
  book.discard(...ready)
  assert.equal(updates, 1)
  assert(!prepared.current())
  assert.equal(book.read(other), '保留')
  for (const note of old) assert.equal(book.read(note), '保留')
  assert(!book.capture('a', ready))
})

test('核对批注期间即使编辑后改回原文也需用户再确认，输入不会重绘文件列表', () => {
  const book = new ReviewNotes()
  const a = make(),
    b = make('a', 'test.ts')
  book.write(a, '原文')
  book.write(b, '下一条')
  const snapshot = book.snapshot()
  const saved = book.capture('a', snapshot)!
  book.write(b, '用户正在输入')
  book.write(b, '下一条')
  assert(!saved.current())
  assert.equal(book.snapshot(), snapshot)
  const next = book.capture('a', snapshot)!
  assert(next.current())
  book.discard(a)
  assert(!next.current())
  assert.equal(book.read(b), '下一条')
})

test('选区按当前差异位置归一，普通上下文可与新增行同选，中间不跨删除行和省略段', () => {
  const diff = [
    '@@ -21,3 +21,4 @@',
    ' a',
    '-b',
    '-c',
    '+d',
    '+e',
    ' f',
    '@@ -40 +40 @@',
    ' g',
  ].join('\n')
  const point = (index: number, number: number, deleted = false): Line => ({
    index,
    number,
    deleted,
  })
  const first = point(4, 22)
  const last = point(6, 24)
  const range = { ...first, end: 24 }
  assert.deepEqual(span(diff, first, last), range)
  assert.deepEqual(span(diff, last, first), range)
  assert.equal(lastIndex(range), 6)
  assert.equal(lineLabel(range), '第 22–24 行')
  assert.equal(lineLabel(point(2, 22, true)), '旧版第 22 行（已删除）')
  assert.deepEqual(span(diff, range, first), { ...first, end: undefined })
  assert.deepEqual(span(diff, point(3, 23, true), point(2, 22, true)), {
    ...point(2, 22, true),
    end: 23,
  })
  assert.match(String(span(diff, point(1, 21), first)), /分开批注/)
  assert.match(String(span(diff, point(2, 22, true), last)), /分开批注/)
  assert.match(String(span(diff, point(8, 40), last)), /同一段/)
  assert.match(String(span(diff, first, point(6, 23))), /行号已变化/)
})

test('修改范围不覆盖其他意见，整批核对失效，满额仍可调整和保留正文', () => {
  const book = new ReviewNotes()
  const a = make(),
    b = make()
  b.line = { index: 36, number: 15, deleted: true, end: 17 }
  assert(book.write(a, '第一处'))
  assert(book.write(b, '第二处'))
  assert(
    !book.write({ ...a, line: { index: 37, number: 16, deleted: true } }, '落在第二条中间'),
  )
  assert(
    !book.write(
      { ...a, line: { index: 31, number: 10, deleted: true, end: 12 } },
      '盖住已有范围',
    ),
  )
  const saved = book.capture(a.task, [a, b])!
  const untouched = book.snapshot()
  assert(!book.resize(a, { ...a.line, end: 15 }))
  assert.equal(book.snapshot(), untouched)
  assert(saved.current())
  assert.equal(book.read(a), '第一处')
  assert.equal(book.read(b), '第二处')
  for (let i = 0; i < noteLimit - 2; i++) assert(book.write(make('独立' + i), '临时'))
  const check = book.capture(a.task, [a, b])!
  const enlarged = book.resize(a, { ...a.line, end: 14 })!
  assert(!check.current())
  assert.equal(book.snapshot().length, noteLimit)
  assert.equal(book.read(enlarged), '第一处')
  assert.equal(book.read(a), '')
  assert.equal(
    book.capture(a.task, [enlarged, b])!.instruction,
    '请修改 src/hello.ts:11-14（旧版已删除行），第一处\n请修改 src/hello.ts:15-17（旧版已删除行），第二处',
  )
  const reduced = book.resize(enlarged, a.line)!
  assert.equal(
    book.capture(a.task, [reduced])!.instruction,
    '请修改 src/hello.ts:11（旧版已删除行），第一处',
  )
})
