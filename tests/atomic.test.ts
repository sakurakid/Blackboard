import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import { atomic } from '../src/main/workspace'

function setup(ctx: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'blackboard-atomic-'))
  ctx.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const file = path.join(root, '本次 保存')
  fs.writeFileSync(file, '原件')
  fs.writeFileSync(file + '.other.tmp', '其他写入')
  return { file, root, before: fs.readdirSync(root) }
}

test('独占创建临时文件，碰到已有文件不覆盖也不代为清理', (ctx) => {
  const { file } = setup(ctx)
  const open = fs.openSync
  let collision = ''
  ctx.mock.method(fs, 'openSync', (target: fs.PathLike, flags: fs.OpenMode, mode?: fs.Mode) => {
    collision = String(target)
    assert(collision.startsWith(file + '.') && collision.endsWith('.tmp'))
    const owned = open(target, 'wx')
    fs.writeSync(owned, '先到的文件')
    fs.closeSync(owned)
    return open(target, flags, mode)
  })
  assert.throws(() => atomic(file, Buffer.from('新资料')), { code: 'EEXIST' })
  ctx.mock.restoreAll()
  assert.equal(fs.readFileSync(collision, 'utf8'), '先到的文件')
  assert.equal(fs.readFileSync(file, 'utf8'), '原件')
})

test('写到一半失败，关闭句柄且只移除自己创建的临时文件', (ctx) => {
  const { file, root, before } = setup(ctx)
  const full = Error('没有空间')
  let descriptor = -1
  ctx.mock.method(fs, 'writeFileSync', (fd: number) => {
    descriptor = fd
    fs.writeSync(fd, '部分内容')
    throw full
  })
  assert.throws(
    () => atomic(file, '未完成'),
    (err) => err === full,
  )
  ctx.mock.restoreAll()
  assert(descriptor >= 0)
  assert.throws(() => fs.fstatSync(descriptor), { code: 'EBADF' })
  assert.deepEqual(fs.readdirSync(root), before)
  assert.equal(fs.readFileSync(file, 'utf8'), '原件')
  assert.equal(fs.readFileSync(file + '.other.tmp', 'utf8'), '其他写入')
  atomic(file, '重新写入')
  assert.equal(fs.readFileSync(file, 'utf8'), '重新写入')
})

test('刷盘失败不发布，即使临时文件无法清理也报告最初的错误', (ctx) => {
  const { file, before, root } = setup(ctx)
  const failure = Error('刷盘出错')
  let tried = ''
  ctx.mock.method(fs, 'fsyncSync', () => {
    throw failure
  })
  ctx.mock.method(fs, 'unlinkSync', (name: fs.PathLike) => {
    tried = String(name)
    throw Error('临时文件已锁定')
  })
  assert.throws(
    () => atomic(file, Buffer.from('完整内容')),
    (err) => err === failure,
  )
  ctx.mock.restoreAll()
  assert(tried.startsWith(file + '.') && tried.endsWith('.tmp'))
  assert.deepEqual(
    fs.readdirSync(root).filter((name) => !before.includes(name)),
    [path.basename(tried)],
  )
  assert.equal(fs.readFileSync(file, 'utf8'), '原件')
  assert.equal(fs.readFileSync(tried, 'utf8'), '完整内容')
  atomic(file, Buffer.from('第二次提交'))
  assert.equal(fs.readFileSync(file, 'utf8'), '第二次提交')
  assert.equal(fs.readFileSync(tried, 'utf8'), '完整内容')
})

test('大段文字含汉字和代理对时逐字节一致，全程只刷盘一次', (ctx) => {
  const { file, root, before } = setup(ctx)
  const fsync = fs.fsyncSync
  const synced = ctx.mock.method(fs, 'fsyncSync', (fd: number) => fsync(fd))
  const edge = 'x'.repeat(256 * 1024 - 1)
  const value = edge + '🧑🏽‍💻' + '中'.repeat(146000) + '文\r\n' + edge + '✨' + '\ud800'
  atomic(file, value)
  assert.equal(synced.mock.callCount(), 1)
  ctx.mock.restoreAll()
  assert(fs.readFileSync(file).equals(Buffer.from(value)))
  assert.deepEqual(fs.readdirSync(root), before)
})

test('关闭句柄报错时不重复关闭，保留原件和错误', (ctx) => {
  const { file, root, before } = setup(ctx)
  const close = fs.closeSync
  const injected = Error('关闭失败')
  const called = ctx.mock.method(fs, 'closeSync', (fd: number) => {
    close(fd)
    throw injected
  })
  assert.throws(
    () => atomic(file, Buffer.from('未发布')),
    (error) => error === injected,
  )
  assert.equal(called.mock.callCount(), 1)
  ctx.mock.restoreAll()
  assert.deepEqual(fs.readdirSync(root), before)
  assert.equal(fs.readFileSync(file, 'utf8'), '原件')
})

test('已编码数据在多字节字符附近遇到短写时仍保存所有字节', (ctx) => {
  const { file } = setup(ctx)
  const write = fs.writeSync
  let pieces = 0
  ctx.mock.method(
    fs,
    'writeSync',
    (fd: number, data: Buffer, offset: number, size: number, position: number | null) => {
      pieces++
      return write(fd, data, offset, Math.min(size, 8191), position)
    },
  )
  for (const delta of [-4, -3, -2, -1, 0, 1]) {
    const input = 'x'.repeat(8191 * 32 + delta) + '✨中文💡🧑🏽‍💻\ud800a\udc00'
    atomic(file, Buffer.from(input))
    assert(fs.readFileSync(file).equals(Buffer.from(input)))
  }
  assert(pieces >= 6 * 32)
})

test('目标正在使用时不重复替换，原件未改并且可在释放后保存', (ctx) => {
  const { file, root, before } = setup(ctx)
  const locked = Object.assign(Error('文件占用'), { code: 'EBUSY' })
  const replace = ctx.mock.method(fs, 'renameSync', () => {
    throw locked
  })
  assert.throws(
    () => atomic(file, '本次回复'),
    (err) => err === locked,
  )
  assert.equal(replace.mock.callCount(), 1)
  ctx.mock.restoreAll()
  assert.deepEqual(fs.readdirSync(root), before)
  assert.equal(fs.readFileSync(file, 'utf8'), '原件')
  atomic(file, '重试成功')
  assert.equal(fs.readFileSync(file, 'utf8'), '重试成功')
})
