import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Model, Tool } from '../src/shared'
import {
  activeChoice,
  modelChoices,
  moveChoice,
  namedProvider,
} from '../src/renderer/model-choices'

const tool = (catalog: Model[], version = 'fixture'): Tool => ({
  catalog,
  version,
  path: 'bin',
  paths: [],
  profiles: [],
  account: '',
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
