import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Engine } from '../src/main/engine'
import { hash } from '../src/main/workspace'
import { codexModels, googleModels } from '../src/main/catalog'
import { args, message } from '../src/main/providers'
const { writeCli } = require('./fixture-cli.cjs')

test('型号和 CLI 参数分离，保留 Codex 顺序，Gemini 系列内按推理强度排列', () => {
  assert.deepEqual(
    codexModels([
      { model: 'gpt-6', displayName: 'GPT 6' },
      { model: 'internal', hidden: true },
      { model: 'gpt-6' },
      { model: '--flag' },
    ]),
    [{ id: 'gpt-6', label: 'GPT 6' }],
  )
  const list = googleModels(
    'Fetching models...\ngemini-one-low\tOne (Low)\nclaude-opus\tOpus\ngemini-two-high\tTwo (High)\ngemini-one-xhigh\tOne (XHigh)\ngemini-one-high\tOne (High)\ngemini-one-xhigh\tOne (XHigh)',
  )
  assert.deepEqual(
    list.map((m) => m.id),
    ['gemini-one-xhigh', 'gemini-one-high', 'gemini-one-low', 'gemini-two-high'],
  )
  assert.equal(
    message({ event: 'result', result: { status: 'ERROR', response: 'partial' } }, 'google'),
    '',
  )
})
test('旧任务迁移到三家 CLI，Google 仅接受清单里的 ID，隔离输入，重启后保留选择', async () => {
  const parent = path.resolve('.local-data/checks')
  fs.mkdirSync(parent, { recursive: true })
  // The log path contains request IDs and may itself contain 429.
  const dir = fs.mkdtempSync(path.join(parent, 'upgrade-429-'))
  const old = new Engine(dir)
  old.handle({ action: 'sample' })
  const saved = JSON.parse(fs.readFileSync(old.file, 'utf8'))
  const marker = 'only-on-stdin-7XKQ'
  saved.tasks[0].draft += '\n' + marker
  delete saved.tools.google
  fs.writeFileSync(old.file, JSON.stringify(saved))
  const e = new Engine(dir)
  const t = e.db.tasks[0],
    id = t.id
  const bin = writeCli(
    dir,
    'agy',
    `#!/usr/bin/env node
    if(process.argv.includes('--version')){console.log('fixture');process.exit(0)}
    const data=JSON.parse(require('fs').readFileSync(0,'utf8'))
    const marker = ${JSON.stringify(marker)}
    if(data.event!=='user'||!data.message.content.includes('429')||!data.message.content.includes(marker)||process.argv.join(' ').includes(marker)||!process.argv.includes('gemini-Exact'))process.exit(2)
    console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',response:'verified'}}))
  `,
  )
  e.handle({ action: 'pin', provider: 'google', value: bin })
  e.db.tools.google.catalog = [{ label: 'One (High)', id: 'gemini-Exact' }]
  const select = (model: string) => e.handle({ action: 'model', provider: 'google', id, model })
  assert.throws(() => select('--flag'), /型号/)
  assert.throws(() => e.handle({ action: 'profile', provider: 'google', value: '其他' }), /agy/)
  assert.throws(
    () =>
      e.handle({
        action: 'model',
        id,
        provider: 'google',
        model: 'One (High)',
        modelId: 'gemini-old',
      }),
    /型号不可用/,
  )
  assert.notEqual(t.modelId, 'gemini-Exact')
  select('One (High)')
  assert.equal(t.draft, saved.tasks[0].draft)
  e.handle({ action: 'send', id, version: hash(e.detail(t).context) })
  for (let i = 0; e.stops.size && i < 120; i++) await delay(40)
  const r = t.runs[0]
  assert.equal(r.state, '已完成')
  assert(args(r).includes('--sandbox'))
  assert.equal(r.answer, 'verified')
  const next = new Engine(dir)
  assert.equal(next.db.tasks[0].modelId, 'gemini-Exact')
  assert(next.detail(next.db.tasks[0]).context.includes('verified'))
  e.db.tools.google.catalog = []
  e.handle({ action: 'draft', id, value: '不能再问下架的型号' })
  assert.throws(
    () => e.handle({ action: 'send', id, version: hash(e.detail(t).context) }),
    /请刷新 Gemini 型号/,
  )
  assert.equal(t.runs.length, 1)
  assert.equal(t.draft, '不能再问下架的型号')
})
