import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Model, Profile, Provider, Task, Tool } from '../src/shared'
import {
  activeChoice,
  browseCatalog,
  modelChoices,
  moveChoice,
  namedProvider,
  providerQuickChoice,
} from '../src/renderer/model-choices'

const profile = (overrides: Partial<Profile> = {}): Profile => ({
  name: '默认',
  native: true,
  windows: overrides.windows ?? overrides.info?.windows ?? [],
  updated: overrides.updated ?? overrides.info?.updated,
  ...overrides,
})
const tool = (catalog: Model[], version = 'fixture', prof: Profile = profile()): Tool => ({
  catalog,
  version,
  path: 'bin',
  paths: [],
  profiles: [prof],
  account: prof.name,
})
const codex = tool([
  { id: 'code-long', label: 'Coder Long' },
  { id: 'code', label: 'Coder' },
  { id: '', label: '默认模型' },
])
const google = tool([
  { id: 'gemini-4-pro-high', label: 'Gemini 4 Pro (High)' },
  { id: 'gemini-4-pro-low', label: 'Gemini 4 Pro (Low)' },
])
const claude = tool(
  [
    { id: 'haiku', label: 'Haiku' },
    { id: '', label: '默认模型' },
  ],
  '',
)
const db = { tools: { codex, claude, google } }
const find = (term: string) => modelChoices(db, 'codex', term, codex.catalog!)
const baseTask = (overrides: Partial<Task> = {}) => ({
  provider: 'claude' as Provider,
  model: 'Sonnet',
  modelId: 'sonnet',
  effort: undefined,
  fast: false,
  preferences: undefined,
  ...overrides,
})
test('浏览沿用原顺序，筛选时 ID 与名称精确命中优先，多个词不限顺序', () => {
  assert.deepEqual(
    find('   ').map((x) => x.model.id),
    ['code-long', 'code', ''],
  )
  assert.equal(find(' CODE ')[0].model.id, 'code')
  assert.equal(find('coder')[0].model.id, 'code')
  assert.equal(find('Long   OpenAI')[0].model.id, 'code-long')
  assert.deepEqual(
    find(' LOW  反重力  4 ').map((row) => row.model.id),
    ['gemini-4-pro-low'],
  )
  assert.equal(find('gemini-4-pro-high')[0].provider, 'google')
  assert.equal(find('Agy').length, 2)
  assert.equal(find('ANTHROPIC').length, 2)
  assert.equal(find('unknown').length, 0)
  assert.equal(namedProvider('反重力'), 'google')
  assert.equal(namedProvider(' OpenAI '), 'codex')
  assert.equal(namedProvider('未知'), undefined)
})
test('空查询不预选，空结果或全灰时 Enter 和方向键都没有目标', () => {
  assert.equal(activeChoice(find(''), undefined, ''), undefined)
  for (const term of ['xyz', 'haiku', 'claude']) {
    const matches = find(term)
    assert.equal(activeChoice(matches, undefined, term), undefined)
    assert.equal(moveChoice(matches, undefined, -1), undefined)
    assert.equal(moveChoice(matches, undefined, 1), undefined)
  }
  const initial = activeChoice(find('coder'), undefined, 'coder')!
  assert.equal(initial.model.label, 'Coder')
  assert.equal(activeChoice(find('coder'), undefined, 'coder')?.key, 'codex:code')
})
test('按键浏览跳过不可用项，刷新按标识定位，目标消失时不确认邻项', () => {
  const rows = [...find('coder'), ...find('claude'), ...find('agy')]
  assert.equal(moveChoice(rows, undefined, 1), rows[0])
  assert.equal(moveChoice(rows, undefined, -1), rows.at(-1))
  assert.equal(moveChoice(rows, rows.at(-1), 1), rows[0])
  assert.equal(moveChoice(rows, rows[1], 1), rows[4])
  assert.equal(moveChoice(rows, rows[4], -1), rows[1])
  const key = rows[4].key
  assert.equal(activeChoice([...rows].reverse(), key, 'agy'), rows[4])
  assert.equal(activeChoice(rows.slice(5), key, 'agy'), undefined)
  assert.equal(activeChoice([{ ...rows[4], disabled: true }], key, 'agy'), undefined)
})
test('同名默认项按厂商隔离，刷新时不把临时的默认项当成正式匹配', () => {
  assert.deepEqual(
    find('默认模型').map((x) => x.key),
    ['codex:', 'claude:'],
  )
  const loading = {
    ...db,
    refreshing: true,
    tools: { ...db.tools, codex: tool([{ id: '', label: '默认模型' }]) },
  }
  assert.deepEqual(modelChoices(loading, 'codex', 'OpenAI', []), [])
  assert.equal(activeChoice(find('默认模型'), 'claude:', '默认模型'), undefined)
})

test('快切按有效偏好或唯一无歧义型号直达，多型号无偏好不盲选', () => {
  assert.equal(browseCatalog(db, 'google').length, 1)
  const directSingle = providerQuickChoice(db, baseTask(), 'google')
  assert.equal(directSingle.kind, 'direct')
  if (directSingle.kind === 'direct') {
    assert.equal(directSingle.origin, 'single')
    assert.equal(directSingle.choice.model.id, 'gemini-4-pro-high')
    assert.equal(directSingle.subtitle, '高')
  }
  const savedPref = providerQuickChoice(
    db,
    baseTask({
      preferences: {
        google: { model: 'Gemini 4 Pro (Low)', modelId: 'gemini-4-pro-low', account: '默认' },
      },
    }),
    'google',
  )
  assert.equal(savedPref.kind, 'direct')
  if (savedPref.kind === 'direct') {
    assert.equal(savedPref.origin, 'preference')
    assert.equal(savedPref.choice.model.id, 'gemini-4-pro-low')
    assert.equal(savedPref.subtitle, '低')
  }
  const multi = providerQuickChoice(db, baseTask(), 'codex')
  assert.equal(multi.kind, 'expand')
  if (multi.kind === 'expand') assert.equal(multi.reason, 'choose')
  const withCodexPref = providerQuickChoice(
    {
      tools: {
        ...db.tools,
        codex: tool([
          { id: 'code', label: 'Coder', efforts: ['low', 'high'], defaultEffort: 'low', fast: true },
          { id: '', label: '默认模型' },
        ]),
      },
    },
    baseTask({
      preferences: {
        codex: { model: 'Coder', modelId: 'code', effort: 'high', fast: true, account: '默认' },
      },
    }),
    'codex',
  )
  assert.equal(withCodexPref.kind, 'direct')
  if (withCodexPref.kind === 'direct') {
    assert.equal(withCodexPref.origin, 'preference')
    assert.equal(withCodexPref.subtitle, '高 · 快速')
  }
})

test('快切拦截已下架偏好、账号切换、刷新中、缺失和未登录，不把反重力池混作原生 Claude', () => {
  const now = Date.parse('2026-12-27T01:00:00Z')
  const delisted = providerQuickChoice(
    db,
    baseTask({
      preferences: {
        google: { model: 'Gemini Old', modelId: 'gemini-removed', account: '默认' },
      },
    }),
    'google',
    { now },
  )
  assert.equal(delisted.kind, 'expand')
  if (delisted.kind === 'expand') {
    assert.equal(delisted.reason, 'unavailable-preference')
    assert.equal(delisted.label, '原偏好已不可用')
  }
  const switchedAccount = providerQuickChoice(
    {
      tools: {
        ...db.tools,
        codex: tool([{ id: 'code', label: 'Coder' }], 'v1', profile({ name: '工作', native: false })),
      },
    },
    baseTask({
      preferences: {
        codex: { model: 'Coder', modelId: 'code', account: '默认' },
      },
    }),
    'codex',
    { now },
  )
  assert.equal(switchedAccount.kind, 'expand')
  if (switchedAccount.kind === 'expand') {
    assert.equal(switchedAccount.reason, 'account-changed')
    assert.equal(switchedAccount.label, '账号已切换，请重选')
  }
  const switchedIdentity = providerQuickChoice(
    {
      tools: {
        ...db.tools,
        codex: tool(
          [{ id: 'code', label: 'Coder' }],
          'v1',
          profile({ info: { identity: 'b@example.org', note: '', updated: now, windows: [] } }),
        ),
      },
    },
    baseTask({
      preferences: {
        codex: { model: 'Coder', modelId: 'code', account: '默认', identity: 'a@example.org' },
      },
    }),
    'codex',
    { now },
  )
  assert.equal(switchedIdentity.kind, 'expand')
  if (switchedIdentity.kind === 'expand') assert.equal(switchedIdentity.reason, 'account-changed')

  const activeSwitchedAccount = providerQuickChoice(
    {
      tools: {
        ...db.tools,
        codex: tool([{ id: 'code', label: 'Coder' }], 'v1', profile({ name: '工作', native: false })),
      },
    },
    baseTask({
      provider: 'codex',
      model: 'Coder',
      modelId: 'code',
      preferences: {
        codex: { model: 'Coder', modelId: 'code', account: '默认' },
      },
    }),
    'codex',
    { now },
  )
  assert.equal(activeSwitchedAccount.kind, 'expand')
  if (activeSwitchedAccount.kind === 'expand')
    assert.equal(activeSwitchedAccount.reason, 'account-changed')

  const refreshing = providerQuickChoice(
    {
      refreshing: true,
      refreshingProviders: ['codex'],
      tools: { ...db.tools, codex: tool([{ id: '', label: '默认模型' }]) },
    },
    baseTask(),
    'codex',
    { now },
  )
  assert.equal(refreshing.kind, 'blocked')
  if (refreshing.kind === 'blocked') assert.equal(refreshing.reason, 'refreshing')

  const missing = providerQuickChoice(
    { tools: { ...db.tools, claude: { ...tool([], ''), path: '' } } },
    baseTask({ provider: 'codex', model: 'Coder', modelId: 'code' }),
    'claude',
    { now },
  )
  assert.equal(missing.kind, 'blocked')
  if (missing.kind === 'blocked') assert.equal(missing.reason, 'missing')

  const failed = providerQuickChoice(db, baseTask({ provider: 'codex', model: 'Coder', modelId: 'code' }), 'claude', { now })
  assert.equal(failed.kind, 'blocked')
  if (failed.kind === 'blocked') assert.equal(failed.reason, 'failed')

  const partnerDb = {
    tools: {
      ...db.tools,
      google: tool(
        google.catalog!,
        'v1',
        profile({
          info: {
            note: '',
            updated: now,
            windows: [{ label: '7 天', remaining: 14, reset: new Date(now + 3600000).toISOString() }],
            partner: {
              models: [
                { id: 'claude-opus-high', label: 'Claude Opus (High)', partner: true },
                { id: 'claude-sonnet-low', label: 'Claude Sonnet (Low)', partner: true },
              ],
              windows: [{ label: '5 小时', remaining: 39, reset: new Date(now + 3600000).toISOString() }],
            },
          },
        }),
      ),
      claude: tool(
        [{ id: 'sonnet', label: 'Sonnet' }],
        'v1',
        profile({ info: { signedOut: true, note: '', updated: now, windows: [] } }),
      ),
    },
  }
  const signedOutNative = providerQuickChoice(
    partnerDb,
    baseTask({ provider: 'codex', model: 'Coder', modelId: 'code' }),
    'claude',
    { now },
  )
  assert.equal(signedOutNative.kind, 'blocked')
  if (signedOutNative.kind === 'blocked') {
    assert.equal(signedOutNative.reason, 'signed-out')
    assert.equal(signedOutNative.partnerCount, 2)
  }
  const reviewerMode = providerQuickChoice(
    partnerDb,
    baseTask({ provider: 'codex', model: 'Coder', modelId: 'code' }),
    'google',
    { reviewers: ['google'], now },
  )
  assert.equal(reviewerMode.partnerCount, 0)
  assert.equal(reviewerMode.quotaTone, 'low')
  assert.equal(reviewerMode.quotaText, '7d 14%')
})

test('快切区分额度用尽、未知、缓存、过期、记录和中转', () => {
  const now = Date.parse('2026-12-27T01:00:00Z')
  const reset = new Date(now + 3600000).toISOString()
  const read = (prof: Profile) =>
    providerQuickChoice(
      { tools: { ...db.tools, google: tool(google.catalog!, 'v1', prof) } },
      baseTask(),
      'google',
      { now },
    )
  const exhausted = read(profile({ updated: now, info: { note: '', updated: now, windows: [{ label: '5 小时', remaining: 0, reset }] } }))
  assert.equal(exhausted.quotaTone, 'exhausted')
  assert.equal(exhausted.quotaText, '5h 0% · 用尽')
  const unknown = read(profile({ info: { note: '暂无', updated: now, windows: [] } }))
  assert.equal(unknown.quotaTone, 'muted')
  assert.equal(unknown.quotaText, '未知')
  const cached = read(profile({ updated: now, info: { cached: true, note: '', updated: now, windows: [{ label: '5 小时', remaining: 62, reset }] } }))
  assert.equal(cached.quotaText, '缓存 5h 62%')
  const stale = read(profile({ updated: now - 301000, info: { note: '', updated: now - 301000, windows: [{ label: '5 小时', remaining: 62, reset }] } }))
  assert.equal(stale.quotaText, '待刷新')
  assert.equal(stale.quotaTone, 'muted')
  const manual = read(profile({ native: false, manual: true, updated: now, windows: [{ label: '5 小时', remaining: 46, reset }] }))
  assert.equal(manual.quotaText, '记录 5h 46%')
  const relay = read(profile({ info: { relay: true, note: '', updated: now, windows: [] } }))
  assert.equal(relay.quotaText, '中转')
})
