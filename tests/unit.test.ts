import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const { plan } = require('./unit.cjs') as {
  plan: (args: string[]) => { args: string[]; config: string }
}

test('默认只运行同目录的单元测试，工作目录变化后仍能找到引导和配置', () => {
  const { args, config } = plan([])
  const tests = args.filter((arg) => arg.endsWith('.test.ts'))
  const expected = fs
    .readdirSync(__dirname, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.test.ts'))
    .map((entry) => path.join(__dirname, entry.name))
  assert.deepEqual(tests.sort(), expected.sort())
  assert(!args.some((arg) => arg.endsWith('pair-timeout.ts')))
  assert.deepEqual(plan(['tests/*.test.ts']).args, args)
  assert.equal(args[args.indexOf('--require') + 1], path.join(__dirname, 'test-setup.cjs'))
  assert.equal(config, path.join(__dirname, '..', 'tsconfig.json'))
  assert(args.some((flag) => /^--test-concurrency=[1-4]$/.test(flag)))
})

test('可单路复现指定用例，不误加五分钟超时测试或其他套件', () => {
  const target = path.join(__dirname, 'continuation.test.ts')
  const flags = ['--test-concurrency=1', '--test-name-pattern=仅展示内嵌图片']
  const { args } = plan(['tests/continuation.test.ts', ...flags, target])
  assert.deepEqual(args.slice(args.indexOf('--test') + 1), [...flags, target])
  assert.equal(
    plan(['tests/pair-timeout.ts']).args.at(-1),
    path.join(__dirname, 'pair-timeout.ts'),
  )
  for (const file of ['tests/fake.test.ts', 'src/shared.ts', 'tests/team-fixture.ts']) {
    assert.throws(() => plan([file]), /未找到本地测试/)
  }
})
