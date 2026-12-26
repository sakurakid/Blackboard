import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const { withSuite } = require('./windows-suite.cjs') as {
  withSuite: (
    run: (dir: string) => unknown,
    log: Pick<Console, 'log' | 'error'>,
  ) => Promise<void>
}
const quiet = { log: () => {}, error: () => {} }

test('Windows suite uses the canonical system temporary path by default', async () => {
  const previous = process.env.BLACKBOARD_TEST_TMP
  delete process.env.BLACKBOARD_TEST_TMP
  try {
    let actual = ''
    await withSuite((dir) => {
      actual = path.dirname(dir)
    }, quiet)
    assert.equal(actual, fs.realpathSync.native(os.tmpdir()))
  } finally {
    if (previous !== undefined) process.env.BLACKBOARD_TEST_TMP = previous
  }
})

test('Windows 套件只在指定绝对目录创建自己的副本，拒绝相对目录和链接', async () => {
  const previous = process.env.BLACKBOARD_TEST_TMP
  await withSuite(async (outer) => {
    const target = path.join(outer, '空格 场景')
    const link = path.join(outer, 'redirect')
    fs.mkdirSync(target)
    fs.symlinkSync(target, link, 'junction')
    try {
      process.env.BLACKBOARD_TEST_TMP = target
      await withSuite((dir) => {
        assert.equal(path.dirname(dir), target)
        assert.notEqual(dir, outer)
      }, quiet)
      assert.deepEqual(fs.readdirSync(target), [])
      for (const invalid of ['relative', link]) {
        process.env.BLACKBOARD_TEST_TMP = invalid
        await assert.rejects(
          withSuite(() => assert.fail('不应启动'), quiet),
          /绝对路径|链接/,
        )
      }
      assert.deepEqual(fs.readdirSync(target), [])
    } finally {
      if (previous === undefined) delete process.env.BLACKBOARD_TEST_TMP
      else process.env.BLACKBOARD_TEST_TMP = previous
      fs.unlinkSync(link)
    }
  }, quiet)
})

test('Windows suite removes only its own passing run, even with another suite open', async () => {
  await withSuite(async (outer) => {
    const keep = path.join(outer, 'existing')
    fs.writeFileSync(keep, 'untouched')
    let finished = ''
    await withSuite((dir) => {
      finished = dir
      assert.notEqual(dir, outer)
      assert.equal(path.dirname(dir), path.dirname(outer))
      const project = path.join(dir, '临时 目录')
      fs.mkdirSync(project)
      fs.writeFileSync(path.join(project, 'test.txt'), 'ok')
    }, quiet)
    assert.ok(finished)
    assert.equal(fs.existsSync(finished), false)
    assert.equal(fs.readFileSync(keep, 'utf8'), 'untouched')
  }, quiet)
})

for (const [cause, message] of [
  ['error', /expected failure/],
  ['marker', /标记不匹配/],
  ['link', /链接或特殊文件/],
] as const) {
  test('Windows suite keeps failure evidence for ' + cause, async () => {
    let retained = ''
    await assert.rejects(
      withSuite(async (dir) => {
        retained = dir
        const output = path.join(dir, 'evidence')
        fs.writeFileSync(output, 'fixture')
        if (cause === 'error') throw Error('expected failure')
        if (cause === 'marker') fs.writeFileSync(path.join(dir, '.suite-owner'), 'wrong')
        if (cause === 'link') fs.linkSync(output, path.join(dir, 'link'))
      }, quiet),
      message,
    )
    assert.ok(retained)
    assert.equal(fs.realpathSync(retained), retained)
    assert.match(path.basename(retained), /^win-suite-[a-zA-Z0-9]{6}$/)
    assert.equal(fs.readFileSync(path.join(retained, 'evidence'), 'utf8'), 'fixture')
    // Only this negative test's known, synthetic files. Never sweep other runs.
    if (cause === 'link') fs.unlinkSync(path.join(retained, 'link'))
    fs.unlinkSync(path.join(retained, 'evidence'))
    fs.unlinkSync(path.join(retained, '.suite-owner'))
    fs.rmdirSync(retained)
  })
}
