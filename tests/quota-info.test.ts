import assert from 'node:assert/strict'
import test from 'node:test'
import {
  canLocate,
  currentTarget,
  quotaEntries,
  quotaGroups,
  quotaFamilies,
  quotaTarget,
  quotaReading,
} from '../src/renderer/quota-info'
import { displayModel, type Profile, type Tool } from '../src/shared'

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
  const families = quotaFamilies(t.catalog)
  assert.deepEqual(
    families.map((x) => displayModel(x.model)),
    ['Gemini Test', 'Pro'],
  )
  assert.deepEqual(
    families.map((x) => x.count),
    [2, 1],
  )
})

test('额度展开优先标出当前系列，已移除的档位不冒充已选，原始清单顺序不变', () => {
  const models = [
    { id: 'gemini-one', label: 'One' },
    { id: 'gemini-test-high', label: 'Test (High)' },
    { id: 'gemini-test-low', label: 'Test (Low)' },
    { id: 'gemini-next', label: 'Next' },
  ]
  const order = (selected?: string) =>
    quotaFamilies(models, selected).map((x) => [displayModel(x.model), !!x.current])
  assert.deepEqual(order('gemini-test-low'), [
    ['Test', true],
    ['One', false],
    ['Next', false],
  ])
  assert.deepEqual(order('gemini-test-medium'), [
    ['One', false],
    ['Test', false],
    ['Next', false],
  ])
  assert.deepEqual(order(), order('other'))
  assert.equal(models[0].id, 'gemini-one')
})

test('额度中的型号定位绑定来源、账号、系列清单，其他系列刷新不会改动选择', () => {
  const tools = { codex: tool(30), google: tool(45), claude: tool(80) }
  const db = { tools, current: 'one' }
  tools.google.catalog = [
    { id: 'gemini-trial-high', label: 'Trial (High)' },
    { id: 'gemini-trial-low', label: 'Trial (Low)' },
  ]
  const group = quotaGroups(db, now).find((g) => g.provider === 'google')!
  const target = quotaTarget(db, group, group.models[0])
  assert(currentTarget(db, target, now))
  tools.google.catalog.push({ id: 'gemini-something', label: 'Else' })
  assert(currentTarget(db, target, now))
  db.current = 'other'
  assert(!currentTarget(db, target, now))
  db.current = 'one'
  tools.google.account = '备用'
  assert(!currentTarget(db, target, now))
  tools.google.account = '常用'
  tools.google.path = 'other'
  assert(!currentTarget(db, target, now))
  tools.google.path = 'cli'
  tools.google.catalog[1].label = '已更名'
  assert(!currentTarget(db, target, now))
  tools.google.catalog[1].label = 'Trial (Low)'
  assert(currentTarget(db, target, now))
  tools.google.catalog.shift()
  assert(!currentTarget(db, target, now))
})

test('旧值只可查看，缓存到期或已重置后不能从旧读数定位型号', () => {
  const db = { tools: { codex: tool(30), google: tool(45), claude: tool(80) } }
  const read = (delta: number) => quotaGroups(db, now + delta)[0]
  const a = db.tools.codex.profiles[1]
  a.info = { updated: now, windows: a.windows, note: '' }
  assert(canLocate(read(299999)))
  assert(!canLocate(read(300000)))
  assert.equal(read(300000).reading.value, undefined)
  assert.equal(read(300000).reading.stale, true)
  a.info.cached = true
  assert(canLocate(read(599999)))
  assert(!canLocate(read(600000)))
  a.windows[0].reset = new Date(now + 50).toISOString()
  assert(!canLocate(read(51)))
  a.info.signedOut = true
  assert(!canLocate(read(0)))
  assert.equal(read(0).reading.source, '未登录')
})
