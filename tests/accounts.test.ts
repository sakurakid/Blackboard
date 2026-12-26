import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import { codexWindows, googleWindows, ensureNative, masked } from '../src/main/accounts'
import { providerEnv } from '../src/main/providers'
import type { Tool } from '../src/shared'

const root = path.resolve('.local-data/checks')
fs.mkdirSync(root, { recursive: true })
const dir = fs.mkdtempSync(path.join(root, 'accounts-'))
test('Codex 仅显示有效窗口，额度用完保留 0%', () => {
  const primary = { windowDurationMins: 10080, usedPercent: 3, resetsAt: Date.now() / 1000 + 9000 }
  assert.deepEqual(
    codexWindows({ rateLimits: { primary, secondary: null } }).map((w) => [w.label, w.remaining]),
    [['7 天', 97]],
  )
  assert.equal(
    codexWindows({ rateLimitsByLimitId: { codex: { primary: { ...primary, usedPercent: 100 } } } })[0]
      .remaining,
    0,
  )
  assert.equal(codexWindows({ rateLimits: { primary: { ...primary, resetsAt: 1 } } }).length, 0)
})
test('Antigravity 排除第三方共享池，缺少重置时间仍可显示 Gemini 满额', () => {
  const buckets = [
    { window: 'weekly', remaining_fraction: 1 },
    { window: '5h', remaining_fraction: 0.5493 },
    { window: '5h', remaining_fraction: 0, reset_time: '2020-01-01T00:00:00Z' },
  ]
  const result = googleWindows({
    command: {
      data: {
        groups: [
          { name: 'Claude and GPT models', buckets: [{ window: '5h', remaining_fraction: 0 }] },
          { name: 'Gemini Models', buckets },
        ],
      },
    },
  })
  assert.deepEqual(
    result.map((x) => [x.label, x.remaining]),
    [
      ['5 小时', 55],
      ['7 天', 100],
    ],
  )
  assert.deepEqual(googleWindows({}), [])
})
test('只迁移空默认配置，不覆盖已使用的独立账号和手填额度', () => {
  const tool: Tool = {
    paths: [],
    path: '',
    version: '',
    account: '默认',
    profiles: [{ name: '默认', windows: [] }],
  }
  const other = structuredClone(tool),
    manual = structuredClone(tool)
  manual.profiles[0].manual = true
  ensureNative(tool, dir)
  assert.equal(tool.profiles[0].native, true)
  ensureNative(manual, dir)
  assert.equal(manual.profiles.length, 2)
  fs.mkdirSync(path.join(dir, '默认'))
  fs.writeFileSync(path.join(dir, '默认', 'example'), 'local')
  ensureNative(other, dir)
  ensureNative(other, dir)
  assert.equal(other.profiles.length, 2)
  assert.equal(other.account, '默认')
  assert.equal(other.profiles.find((p) => p.name === other.account)?.native, undefined)
})
test('本机中转继承环境，私有配置和 Codex 不继承中转凭据', () => {
  const key = 'ANTHROPIC_AUTH_TOKEN',
    previous = process.env[key]
  try {
    process.env[key] = 'synthetic-fixture'
    const c = { provider: 'claude', account: '示例' } as const
    assert.equal(providerEnv(dir, c, true)[key], 'synthetic-fixture')
    assert.equal(providerEnv(dir, c, false)[key], undefined)
    assert.equal(providerEnv(dir, { ...c, provider: 'codex' }, true)[key], undefined)
    assert.equal(providerEnv(dir, { ...c, provider: 'codex' }, true).CODEX_HOME, process.env.CODEX_HOME)
    assert.equal(
      providerEnv(dir, { ...c, provider: 'codex' }, false).CODEX_HOME,
      path.join(dir, 'profiles', 'codex', '示例'),
    )
  } finally {
    if (previous === undefined) delete process.env[key]
    else process.env[key] = previous
  }
})
test('登录输出只取掩码邮箱', () => {
  assert.equal(masked('Signed in as abcdef@example.com (Google OAuth).'), 'ab•••ef@example.com')
  assert.equal(masked('Login failed: diagnostic'), '')
})
