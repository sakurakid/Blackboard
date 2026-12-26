import { strict as assert } from 'node:assert'
import test from 'node:test'
import { noteLength, noteLimit, ReviewNotes, type Note } from '../src/renderer/review-notes'

const make = (task = 'a', file = 'src/hello.ts', version = 'v1'): Note => ({
  task,
  file,
  version,
  line: { number: 11, index: 32, label: '旧版第 11 行（已删除）' },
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
  assert.equal(book.find('a', a.file), a)
  assert.equal(book.find('a', other.file), other)
  assert.equal(book.find('b', b.file), b)
  const stale = make('a', a.file, 'v2')
  assert(!book.write(stale, '不能覆盖'))
  assert(!book.write({ ...a, line: { ...a.line, index: 52 } }, '不能挤掉原批注'))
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
