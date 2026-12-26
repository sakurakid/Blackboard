import assert from 'node:assert/strict'
import test from 'node:test'
import { quotaEntries, quotaModels, quotaReading } from '../src/renderer/quota-info'
import type { Profile, Tool } from '../src/shared'

const now = Date.UTC(2026, 11, 26)
const windowOf = (remaining: number, label = '5 小时', age = 0) => ({
  label,
  remaining,
  reset: new Date(now + 3600000 - age).toISOString(),
})
const profile = (name: string, remaining: number): Profile => ({
  name,
  updated: now,
  windows: [windowOf(remaining)],
})
const tool = (remaining: number): Tool => ({
  path: 'cli',
  paths: [],
  version: 'test',
  catalog: [{ id: 'm', label: '型号' }],
  account: '常用',
  profiles: [profile('备用', 1), profile('常用', remaining)],
})

test('底栏始终展示可选的全部执行端，只取各自当前账号，切换后不沿用旧额度', () => {
  const tools = { codex: tool(61), google: tool(43), claude: tool(0) }
  const rows = () => quotaEntries({ tools }, now).map(({ name, value }) => [name, value])
  assert.deepEqual(rows(), [
    ['Codex', 61],
    ['Gemini', 43],
    ['Claude', 0],
  ])
  tools.google.account = '备用'
  assert.deepEqual(rows(), [
    ['Codex', 61],
    ['Gemini', 1],
    ['Claude', 0],
  ])
  tools.codex.profiles[1].info = { signedOut: true, note: '', updated: now, windows: [] }
  tools.claude.version = ''
  assert.deepEqual(rows(), [['Gemini', 1]])
  tools.google.catalog = []
  assert.deepEqual(rows(), [])
  tools.codex.account = '不存在'
  assert.deepEqual(rows(), [])
})

test('最低余量带真实时间窗，失效的低读数不参与，0 和 100 均保留', () => {
  const a = profile('工作', 63)
  a.windows.push(windowOf(25, '7 天'), windowOf(0, '1 小时', 3600000))
  const read = (x: Profile, delta = 0) => quotaReading(x, false, now + delta)
  assert.equal(read(a).value, 25)
  assert.equal(read(a).window, '7d')
  assert.equal(read(a, 299999).value, 25)
  assert.equal(read(a, 300000).source, '待刷新')
  assert.equal(read(a, 300000).value, undefined)
  assert.equal(read(profile('', 0)).value, 0)
  assert.equal(read(profile('', 100)).value, 100)
  assert.equal(read({ ...a, windows: [] }).value, undefined)
  assert.equal(read({ ...a, updated: now + 1 }).value, undefined)
  assert.equal(read({ ...a, native: true }).value, undefined)
  for (const remaining of [-1, 101, NaN, Infinity]) {
    assert.equal(read({ ...a, windows: [windowOf(remaining)] }).value, undefined)
  }
})

test('中转、缓存、手动、过期和未提供各自标注，不能显示为实时读数', () => {
  const a = profile('本机', 29)
  const info = { updated: now, note: '', windows: a.windows }
  const cached = { ...a, info: { ...info, cached: true } }
  assert.equal(quotaReading(cached, false, now + 599999).source, '缓存')
  assert.equal(quotaReading(cached, false, now + 600000).value, undefined)
  assert.equal(quotaReading({ ...a, manual: true }, false, now + 600000).source, '记录')
  assert.equal(quotaReading({ ...a, manual: true, info }, false, now).source, '')
  assert.equal(
    quotaReading({ ...a, info: { ...info, relay: true } }, false, now).source,
    '中转',
  )
  assert.equal(
    quotaReading({ ...a, info: { ...info, signedOut: true } }, false, now).value,
    undefined,
  )
  assert.equal(quotaReading({ ...a, windows: [] }, true, now).source, '读取中')
  assert.equal(quotaReading({ ...a, windows: [] }, false, now).source, '未知')
  assert.equal(quotaReading(a, false, now + 3600000).value, undefined)
})

test('型号只列具体名称，同一 Gemini 型号的思考档合并', () => {
  const t = tool(42)
  t.catalog = [
    { id: '', label: '默认模型' },
    { id: 'gemini-test-xhigh', label: 'Gemini Test (XHigh)' },
    { id: 'gemini-test-low', label: 'Gemini Test (Low)' },
    { id: 'gemini-pro', label: 'Pro' },
  ]
  assert.deepEqual(quotaModels(t), ['Gemini Test', 'Pro'])
})
