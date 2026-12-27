import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const { withSuite } = require('./windows-suite.cjs') as {
  withSuite: (run: (dir: string) => unknown) => Promise<void>
}
const windows = { skip: process.platform !== 'win32' }
const invoke = (args: string[], env: NodeJS.ProcessEnv = {}) => {
  const script = path.join(__dirname, 'windows-desktop.cjs')
  const result = spawnSync(process.execPath, [script, ...args], {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 45000,
    env: { ...process.env, ...env },
  })
  if (result.error) throw result.error
  return { code: result.status, text: result.stdout + result.stderr }
}

test('Windows 测试入口拒绝将外部脚本当成场景执行', () => {
  const result = invoke(['../scripts/portable.cjs'])
  assert.equal(result.code, 1)
  assert.match(result.text, /Unknown desktop test/)
})

test('子进程在错误桌面时，先拒绝运行，再退出', windows, async () => {
  await withSuite((dir) => {
    const output = path.join(dir, '探针 日志.txt')
    const result = invoke(['--child'], {
      BB_TEST_DESKTOP: 'BlackboardTest-' + randomUUID(),
      BB_TEST_REQUEST: JSON.stringify({ args: ['suite', '--only', 'unknown'], output }),
    })
    assert.equal(result.code, 1)
    const log = fs.readFileSync(output, 'utf8')
    assert.match(log, /not on the private desktop/)
    assert.doesNotMatch(log, /Usage:|Starting Windows UI|Windows suite/)
  })
})

test('在独立桌面拒绝未知场景，保留失败退出码，回收中文路径下的日志', windows, async () => {
  await withSuite((dir) => {
    const tmp = path.join(dir, '中文 空格')
    fs.mkdirSync(tmp)
    const result = invoke(['suite', '--only', '../tests/smoke'], { TEMP: tmp, TMP: tmp })
    assert.equal(result.code, 1)
    assert.match(result.text, /Verified private non-input Windows desktop/)
    assert.match(result.text, /Usage: npm run smoke:win/)
    assert.doesNotMatch(result.text, /Windows suite |UI captures/)
    assert.deepEqual(
      fs.readdirSync(tmp).filter((x) => x.startsWith('blackboard-desktop-')),
      [],
    )
  })
})

test('源码验收只允许运行本地模拟场景，不接受脚本路径、外部构建或实机参数', () => {
  const { cases } = require('./windows-dev.cjs') as { cases: (args: string[]) => string[][] }
  assert.deepEqual(cases([]), [
    ['smoke'],
    ['quick-review-win'],
    ['review-win', '--smoke', '--files'],
  ])
  const review = ['review-win', '--smoke', '--files', '--125']
  assert.deepEqual(cases(['--only', ...review]), [review])
  for (const args of [
    ['../scripts/portable'],
    ['review-win', '--prior'],
    ['review-win', '--150', '--200'],
    ['account-refresh-win', '--live'],
    ['quick-review-win', '--dual', '--focus'],
  ])
    assert.throws(() => cases(['--only', ...args]), /smoke:dev/)
})
