import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { testEvidence } from '../src/main/test-evidence'
import { Engine } from '../src/main/engine'

test('框架摘要只认可实际用例，失败优先于混合输出和零退出码', () => {
  for (const log of [
    '# tests 10\n# pass 9\n# fail 0\n# skipped 1',
    'ℹ tests 1\nℹ pass 1\nℹ fail 0',
    'ok  example.com/demo  0.18s',
    'test result: ok. 3 passed; 0 failed; 0 ignored\nrunning 0 tests',
    '==== 3 passed in 0.24s ====',
    'Tests: 4 passed, 4 total',
    '  Tests  8 passed (8)',
    '  2 passing (18ms)',
    'OK (2 tests)',
  ])
    assert.equal(testEvidence(log), 'passed', log)
  for (const log of [
    'ℹ pass 2\nℹ fail 1',
    '# pass 0\nnot ok 1 - failed',
    '==== 1 failed, 2 passed in 0.24s ====',
    'Tests: 1 failed, 2 passed, 3 total',
    '  Tests  1 failed | 2 passed (3)\n# pass 4',
    'test result: FAILED. 2 passed; 1 failed',
    'FAIL\tdemo\nok\tother\t0.001s',
  ])
    assert.equal(testEvidence(log), 'failed', log)
  for (const log of [
    '# tests 0',
    'ℹ pass 0\nℹ skipped 3',
    'running 0 tests',
    '?  demo [no test files]',
    '1 skipped in 0.2s',
    'Tests: 3 skipped, 3 total',
  ])
    assert.equal(testEvidence(log), 'empty', log)
  for (const log of ['', 'v24.14.1', 'ok', '> echo 3 passed', '测试全部成功'])
    assert.equal(testEvidence(log), 'unknown', log)
})

test('空命令不能洗掉失败用例，人工确认仅限原版本，本地合并仍须有证据', async (ctx) => {
  const base = path.resolve('.local-data/checks')
  fs.mkdirSync(base, { recursive: true })
  const dir = fs.mkdtempSync(path.join(base, 'evidence-'))
  const e = new Engine(dir)
  e.handle({ action: 'sample' })
  const t = e.db.tasks[0]
  ctx.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const invoke = (action: string, version = e.detail(t).version) =>
    e.handle({ action, id: t.id, version })
  const finish = async () => {
    for (let n = 0; n < 400 && e.stops.size; n++) await delay(50)
    assert.equal(e.stops.size, 0)
  }
  const run = async (command: string) => {
    fs.writeFileSync(
      path.join(t.dir, 'package.json'),
      JSON.stringify({ scripts: { test: command } }),
    )
    invoke('test')
    await finish()
    return t.test?.state
  }
  fs.writeFileSync(
    path.join(t.dir, 'broken.test.cjs'),
    "require('node:test')('bad',()=>{throw Error('bad')})\n",
  )
  assert.equal(await run('node --test'), '失败')
  assert.equal(await run('node --test || node --version'), '失败')
  assert.equal(await run('node --version'), '仅命令成功')
  assert.throws(() => invoke('deliver'), /测试/)
  const version = e.detail(t).version
  invoke('confirmTest')
  assert.equal(t.test?.state, '人工确认')
  fs.appendFileSync(path.join(t.dir, 'rotation.ts'), '// next\n')
  assert.throws(() => invoke('confirmTest', version), /变化/)
  assert.throws(() => invoke('deliver'), /测试/)
  assert.equal(await run('node --version'), '仅命令成功')
  invoke('confirmTest')
  invoke('deliver')
  assert(t.commit)
  e.handle({ action: 'merge', id: t.id, base: 'main', version: t.commit })
  await finish()
  assert.equal(t.integration?.state, '失败')
  assert.match(t.integration?.message || '', /无法确认/)
})
