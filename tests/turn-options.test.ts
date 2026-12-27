import assert from 'node:assert/strict'
import test from 'node:test'
import { contextInfo, previewText } from '../src/renderer/context-info'
import { firstTitle, turnMessage, turnModel, turnScope } from '../src/turn-options'
import { reviewPrompt } from '../src/direct'
import type { Direct, Model, Project, Snapshot, Task, Tool } from '../src/shared'

const project = {
  git: true,
  id: 'project',
  base: 'main',
  name: '小黑板',
  path: 'repo',
  refs: [],
} as Project
const tool = (...catalog: Model[]): Tool => ({
  path: 'tool',
  paths: [],
  version: 'v1',
  account: 'local',
  profiles: [{ name: 'local', native: true, windows: [] }],
  catalog,
})
const opus = { label: 'Claude High', id: 'claude-high', partner: true as const }
const direct: Direct = { kind: 'partner', model: opus, providers: ['google'], revision: 'one' }
function sample() {
  const t: Task = {
    base: 'main',
    head: '',
    events: [],
    seen: [],
    original: [],
    id: 'task',
    pid: project.id,
    title: '新对话',
    untitled: true,
    branch: '',
    dir: 'repo',
    runs: [],
    provider: 'codex',
    model: 'Example',
    modelId: 'ex',
    effort: 'low',
    fast: true,
    preferences: { google: { model: 'Gemini Low', modelId: 'gemini-low' } },
    draft: '修复错误',
    board: '',
    closed: false,
    ref: '',
  }
  const db: Snapshot = {
    profilesRoot: 'profiles',
    tools: {
      codex: tool({ id: 'ex', label: 'Example' }),
      google: tool(
        { id: 'gemini-high', label: 'Gemini High' },
        { id: 'gemini-low', label: 'Gemini Low' },
      ),
      claude: tool({ id: 'sonnet', label: 'Sonnet' }),
    },
    projects: [project],
    current: t.id,
    tasks: [t],
    detail: {
      context: '任务目标\n新对话\n\nissue.md\n\n\nthread-log.md\n',
      changes: [],
      log: '',
      dirty: false,
      warning: '',
      version: 'fixture',
    },
  }
  db.tools.google.profiles[0].info = {
    note: '',
    updated: Date.now(),
    windows: [],
    partner: { models: [opus], windows: [] },
  }
  return { t, db, show: () => contextInfo(db, t, t.draft) }
}

test('预览只替换自动命名的首行，保留资料内的同名文本与空行，并遵守脱敏和长度限制', () => {
  const { t, db } = sample()
  const body = db.detail!.context
  assert.equal(Buffer.byteLength(body), 49)
  assert.equal(previewText(t, '', body), body)
  const message = '🟦'.repeat(38) + '\n下一段'
  assert.equal(firstTitle(message), '🟦'.repeat(36))
  assert.equal(
    previewText(t, message, body + body),
    body.replace('新对话', '🟦'.repeat(36)) + body,
  )
  assert.doesNotMatch(previewText(t, 'token=sample-only', body), /sample-only/)
  assert.equal(previewText(t, 'abc', '用户提供的标题\n' + body), '用户提供的标题\n' + body)
  t.untitled = false
  assert.equal(previewText(t, message, body), body)
  assert.equal(firstTitle(''), '图片讨论')
  const review: Direct = { kind: 'review', providers: ['claude'] }
  assert.equal(firstTitle('', review), '审阅当前改动')
  assert.equal(turnMessage('', review), reviewPrompt)
})

test('任务在同一项目内发起修改时新建独立分支，问题、锁定只读、指定接收者均不取得写权限', () => {
  const { t, show } = sample()
  assert.deepEqual(turnScope(t, project, t.draft, undefined), {
    writing: false,
    checkout: true,
    readable: true,
  })
  assert(show().write)
  const disk = { ...project, git: false, base: '' }
  assert(!turnScope(t, disk, t.draft, undefined).checkout)
  t.branch = 'topic'
  assert(turnScope(t, project, t.draft, undefined).writing)
  assert(!turnScope(t, project, '为什么有错？', undefined).writing)
  assert(!turnScope(t, project, t.draft, undefined, false).writing)
  assert(turnScope(t, project, '补单测', undefined, true).writing)
  t.access = 'read'
  assert(!show().write)
  t.access = 'write'
  assert(!turnScope(t, project, '只读，帮我修改', undefined).writing)
  for (const kind of ['review', 'synthesis', 'compare', 'partner'] as const)
    assert(!turnScope(t, project, t.draft, { ...direct, kind }).writing)
})

test('按此执行仅识别本人写出的明确文件指令，引用的回答不改变权限', () => {
  const { t, db, show } = sample()
  const source = { id: 'answer', provider: 'google', revision: 'answer-1' } as const
  const pair: Direct = { kind: 'pair', providers: ['codex', 'claude'], source }
  db.detail!.answers = [source]
  t.direct = pair
  const requests = [
    '按选中方案编写清单.md，列出版本号',
    '请按此方案更新 README.md。',
    '帮我照该方案修改 src/renderer/app.tsx',
    '依据上述方案修复 src\\main.js',
    '按照所选方案创建 docs/迁移.md，列明回滚步骤。',
  ]
  for (const draft of requests) {
    t.draft = draft
    assert(show().write && !show().invalid, draft)
    assert(turnScope(t, project, draft, pair).checkout, draft)
    assert(!turnScope(t, project, draft, undefined).checkout, draft)
    assert(!turnScope(t, project, draft, { ...pair, source: undefined }).checkout, draft)
    assert(!turnScope(t, project, draft, { ...pair, kind: 'follow' }).checkout, draft)
  }
  t.branch = 'topic'
  t.board = requests[0]
  for (const draft of [
    '继续',
    '按选中方案讨论一下',
    '按此方案编写回复',
    '按方案写个总结',
    '按选中方案更新 README.md 吗？',
    '按此方案修改 README.md 是否可行',
    '按此方案修改 README.md 的风险',
    '按选中方案编写清单.md，先确认再动手',
    '按所选方案修改 README.md 前先确认',
    '按选中方案编写清单.md，只列步骤',
    '按方案别改清单.md',
    '按方案“编写清单.md”',
    '若按选中方案编写清单.md',
    '“请按此方案更新 README.md”',
    '> 请按此方案更新 README.md',
    '按此方案更新 README.md，列出版本号吗',
    '按此方案更新 README.md，列出版本号后先征求意见',
    '按此方案更新 ' + 'a.'.repeat(20000) + 'md',
  ]) {
    t.draft = draft
    const result = show()
    assert(!result.write && result.invalid, draft.slice(0, 40))
  }
  t.draft = requests[0]
  assert(turnScope(t, project, t.draft, pair).writing)
  assert(!turnScope(t, project, t.draft, pair, false).writing)
  assert(!turnScope(t, { ...project, git: false }, t.draft, pair).writing)
  t.access = 'read'
  assert(!show().write)
  assert(!turnScope(t, project, t.draft, pair, true).writing)
  t.access = 'write'
  assert(!turnScope(t, project, t.draft + '，只读', pair).writing)
})

test('多方分别采用本轮可用的档位，次选型号退市后预览与发送同时更换候选，缺失工具保持可见', () => {
  const { t, db, show } = sample()
  t.direct = { kind: 'compare', providers: ['claude', 'google'] }
  assert(!show().write)
  assert.deepEqual(
    show().rows.map((r) => r.id),
    ['sonnet', 'gemini-low'],
  )
  const before = show().route
  db.tools.google.catalog!.pop()
  assert.notEqual(show().route, before)
  const choice = turnModel(t, 'google', db.tools.google.catalog!)
  assert.equal(show().rows[1].id, choice.modelId)
  assert.equal(choice.modelId, 'gemini-high')
  db.tools.google.catalog = []
  assert(show().invalid)
  assert.equal(show().rows[1].issue, '型号不可用')
  db.tools.claude.version = ''
  assert.equal(show().rows[0].issue, '未检测到')
  assert.deepEqual(
    show().rows.map((r) => r.provider),
    t.direct.providers,
  )
})

test('反重力指定的只读型号不沿用默认强度或快速模式，确认过期、账号和路径切换分别识别', () => {
  const { db, t, show } = sample()
  t.direct = direct
  assert(!show().invalid)
  assert.equal(show().rows.length, 1)
  assert.equal(show().rows[0].id, opus.id)
  assert.deepEqual(show().rows[0].flags, [])
  const original = show().route
  db.tools.google.path = 'other'
  assert.notEqual(show().route, original)
  db.tools.google.path = 'tool'
  db.tools.google.profiles[0].info!.identity = 'changed'
  assert.notEqual(show().route, original)
  db.confirmPartner = true
  assert(show().invalid)
  assert.equal(show().rows[0].issue, '待确认')
  delete db.confirmPartner
  db.tools.google.profiles[0].info!.partner!.windows = [
    { label: '7 天', remaining: 0, reset: '' },
  ]
  assert.match(show().rows[0].issue, /用尽/)
})

test('资料来源取自任务和已生成的上下文，失效审阅和综合来源不会显示成可执行', () => {
  const { db, t, show } = sample()
  t.board = '约束'
  t.refs = ['a.ts', 'b.ts']
  db.detail!.hasThread = true
  db.detail!.diffSummary = '仅附路径'
  assert.deepEqual(show().sources, ['黑板', '近期对话', '2 个引用文件', '变更路径'])
  for (const kind of ['review', 'synthesis'] as const) {
    t.direct = { kind, revision: 'earlier', providers: ['claude'] }
    assert(show().invalid)
    assert(show().changed)
    assert(!show().write)
  }
})
