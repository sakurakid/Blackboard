import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { blockedDetail, type Detail, type Run, type Task } from '../src/shared'
import { extractLocalOutputs } from '../src/renderer/output-links'
import { extractArtifacts, latestPackage, triageState } from '../src/renderer/triage'
import { History } from '../src/main/history'

function makeRun(overrides: Partial<Run> = {}): Run {
  return {
    id: overrides.id ?? 'r1',
    provider: overrides.provider ?? 'codex',
    account: overrides.account ?? 'default',
    model: overrides.model ?? 'gpt-test',
    mode: overrides.mode ?? '修改',
    prompt: overrides.prompt ?? 'do work',
    context: overrides.context ?? '',
    answer: overrides.answer ?? '',
    time: overrides.time ?? '2026-12-27 10:00',
    state: overrides.state ?? '已完成',
    ...overrides,
  }
}

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: overrides.id ?? 't1',
    pid: overrides.pid ?? 'p1',
    title: overrides.title ?? '示例任务',
    dir: overrides.dir ?? '/tmp/demo',
    base: overrides.base ?? 'refs/heads/main',
    branch: overrides.branch ?? 'blackboard/t1',
    head: overrides.head ?? 'abc1234',
    provider: overrides.provider ?? 'codex',
    model: overrides.model ?? 'gpt-test',
    board: overrides.board ?? '',
    runs: overrides.runs ?? [],
    seen: overrides.seen ?? [],
    events: overrides.events ?? [],
    original: overrides.original ?? [],
    closed: overrides.closed ?? false,
    ref: overrides.ref ?? '',
    draft: overrides.draft ?? '',
    ...overrides,
  }
}

function makeDetail(overrides: Partial<Detail> = {}): Detail {
  return {
    changes: [],
    log: '',
    context: '',
    version: 'v1',
    warning: '',
    dirty: false,
    ...overrides,
  }
}

test('extractLocalOutputs extracts unique local files and skips remote/fenced content', () => {
  const md = [
    '已生成到 dist/app-0.11.3.zip 和 `dist/app-0.11.3.zip.sha256`。',
    '更新了 [升级说明](docs/upgrade.md#L12) 以及 docs/upgrade.md:20。',
    '参考 src/main/engine.ts:45 和 https://example.com/guide.md 与 http://localhost:3000/index.html。',
    '还有 file:///C:/secret.txt。',
    '```',
    'dist/ignored-in-fence.zip',
    'docs/ignored.md',
    '```',
  ].join('\n')
  assert.deepEqual(extractLocalOutputs(md), [
    'dist/app-0.11.3.zip',
    'dist/app-0.11.3.zip.sha256',
    'docs/upgrade.md',
    'src/main/engine.ts',
  ])
})

test('blockedDetail produces short secret-free reasons for all blocked classes', () => {
  assert.equal(blockedDetail(makeTask()), undefined)
  assert.equal(
    blockedDetail(makeTask({ runs: [makeRun({ state: '已完成' })] })),
    undefined,
  )
  assert.equal(
    blockedDetail(makeTask({ runs: [makeRun({ state: '执行中' })] })),
    undefined,
  )
  assert.equal(
    blockedDetail(
      makeTask({
        commit: 'deadbeef',
        integration: {
          source: 'deadbeef',
          target: 'refs/heads/main',
          state: '已中断',
        },
      }),
    ),
    '合并已中断',
  )
  assert.equal(
    blockedDetail(
      makeTask({
        commit: 'deadbeef',
        integration: {
          source: 'deadbeef',
          target: 'refs/heads/main',
          state: '失败',
          message: '检测到合并冲突',
        },
      }),
    ),
    '合并冲突，待处理',
  )
  assert.equal(
    blockedDetail(
      makeTask({
        commit: 'deadbeef',
        integration: {
          source: 'deadbeef',
          target: 'refs/heads/main',
          state: '失败',
          message: '无法快进',
        },
      }),
    ),
    '合并失败',
  )
  assert.equal(
    blockedDetail(
      makeTask({
        proposal: { path: 'a.ts', content: 'x', before: '', diff: '' },
      }),
    ),
    '1 个文件待写入',
  )
  assert.equal(
    blockedDetail(
      makeTask({
        test: { command: 'npm test', version: 'v1', state: '仅命令成功', output: '' },
      }),
    ),
    '仅命令退出 0，未证实通过',
  )
  assert.equal(
    blockedDetail(
      makeTask({
        test: { command: 'npm test', version: 'v1', state: '已中断', output: '' },
      }),
    ),
    '测试已中断',
  )
  assert.equal(
    blockedDetail(
      makeTask({
        test: {
          command: 'npm test',
          version: 'v1',
          state: '失败',
          output: '',
          evidence: { version: 1, empty: 'all' },
        },
      }),
    ),
    '无有效测试用例',
  )
  assert.equal(
    blockedDetail(
      makeTask({
        test: {
          command: 'npm test',
          version: 'v1',
          state: '失败',
          output: '',
          evidence: { version: 1, empty: 'partial' },
        },
      }),
    ),
    '部分用例未实测',
  )
  assert.equal(
    blockedDetail(
      makeTask({
        test: {
          command: 'npm test',
          version: 'v1',
          state: '失败',
          output: '',
          missingDependency: 'vitest',
        },
      }),
    ),
    '测试缺少依赖',
  )
  assert.equal(
    blockedDetail(
      makeTask({
        test: {
          command: 'npm test',
          version: 'v1',
          state: '失败',
          output: '',
          evidence: { version: 1, counts: '2 失败 / 5 通过' },
        },
      }),
    ),
    '测试失败 · 2 失败 / 5 通过',
  )
  assert.equal(
    blockedDetail(
      makeTask({
        runs: [
          makeRun({
            state: '失败',
            dispatch: {
              id: 'd1',
              index: 1,
              steps: [],
              message: 'm',
              direct: { kind: 'pair', providers: ['codex', 'claude'] },
            },
          }),
        ],
      }),
    ),
    '复核步骤未完成',
  )
  assert.equal(
    blockedDetail(
      makeTask({
        runs: [
          makeRun({
            state: '已完成',
            dispatch: {
              id: 'd1',
              index: 0,
              steps: [],
              message: 'm',
              direct: { kind: 'pair', providers: ['codex', 'claude'] },
            },
          }),
        ],
      }),
    ),
    '改动待复核',
  )
  assert.equal(
    blockedDetail(
      makeTask({
        runs: [makeRun({ state: '已中断', error: 'token=sk-secret-value' })],
      }),
    ),
    '执行已中断',
  )
  assert.equal(
    blockedDetail(
      makeTask({
        runs: [makeRun({ state: '失败', error: 'token=sk-secret-value' })],
      }),
    ),
    '执行失败',
  )
})

test('extractArtifacts and latestPackage pick latest non-isolated turn only', () => {
  const older = makeRun({
    id: 'r0',
    answer: '旧版 dist/old.zip 与 docs/old.md',
    state: '已完成',
  })
  const iso = makeRun({
    id: 'r1',
    isolated: true,
    answer: '隔离 dist/iso.zip 与 docs/iso.md',
    files: ['a.ts'],
    state: '已完成',
    dispatch: { id: 'd2', index: 0, steps: [], message: 'm' },
  })
  const main = makeRun({
    id: 'r2',
    answer: '已打包 dist/app.zip 和 dist/app.zip.sha256，说明见 升级说明.md。',
    state: '已中断',
    dispatch: { id: 'd2', index: 1, steps: [], message: 'm' },
  })
  const task = makeTask({ runs: [older, iso, main] })
  assert.deepEqual(extractArtifacts(task, undefined, false), [
    { kind: 'package', runId: 'r2', target: 'dist/app.zip', label: 'app.zip' },
    { kind: 'file', runId: 'r2', target: '升级说明.md', label: '升级说明.md' },
  ])
  assert.equal(extractArtifacts(task, undefined, true).length, 0)
  assert.equal(extractArtifacts(makeTask({ ...task, closed: true }), undefined, false).length, 0)
  // Interrupted latest turn must not advertise latestPackage for completed footer shortcut.
  assert.equal(latestPackage(task, undefined, false), undefined)
  const completedTask = makeTask({ runs: [older, { ...main, state: '已完成' }] })
  assert.deepEqual(latestPackage(completedTask, undefined, false), {
    kind: 'package',
    runId: 'r2',
    target: 'dist/app.zip',
    label: 'app.zip',
  })
})

test('extractArtifacts falls back to detail.changes when interrupted run cleared answer', () => {
  const interrupted = makeTask({
    runs: [
      makeRun({
        id: 'iso-x',
        isolated: true,
        state: '已完成',
        dispatch: { id: 'd9', index: 0, steps: [], message: 'm' },
      }),
      makeRun({
        id: 'main-x',
        isolated: false,
        state: '已中断',
        answer: '',
        dispatch: { id: 'd9', index: 1, steps: [], message: 'm' },
      }),
    ],
  })
  const detail = makeDetail({
    changes: [
      { path: 'dist/deleted.zip', kind: 'D', diff: '', plus: 0, minus: 0, key: 'k0' },
      { path: 'src/index.ts', kind: 'M', diff: '', plus: 2, minus: 1, key: 'k1' },
      { path: 'docs/deleted.md', kind: 'D', diff: '', plus: 0, minus: 0, key: 'k2' },
      { path: 'dist/release-0.11.3.zip', kind: '?', diff: '', plus: 0, minus: 0, key: 'k3' },
      { path: '升级说明.md', kind: 'A', diff: '', plus: 3, minus: 0, key: 'k4' },
    ],
  })
  assert.deepEqual(extractArtifacts(interrupted, detail, false), [
    { kind: 'package', runId: 'main-x', target: 'dist/release-0.11.3.zip', label: 'release-0.11.3.zip' },
    { kind: 'file', runId: 'main-x', target: '升级说明.md', label: '升级说明.md' },
  ])
  // Code-only edits must not create redundant file chips
  const codeOnly = makeDetail({
    changes: [{ path: 'src/app.js', kind: 'M', diff: '', plus: 1, minus: 0, key: 'k5' }],
  })
  assert.deepEqual(extractArtifacts(interrupted, codeOnly, false), [])
})

test('triageState covers all 6 blocker classes and returns undefined for running/normal', () => {
  assert.equal(
    triageState(makeTask(), makeDetail(), {
      discussing: false,
      running: false,
      paused: false,
      statusText: '已回复',
    }),
    undefined,
  )
  assert.equal(
    triageState(makeTask(), makeDetail(), {
      discussing: false,
      running: true,
      paused: false,
      statusText: '测试失败',
    }),
    undefined,
  )
  // 1. detail.warning
  const warn = triageState(makeTask(), makeDetail({ warning: '检测到外部改动' }), {
    discussing: false,
    running: false,
    paused: true,
    statusText: '待核对',
  })!
  assert.equal(warn.badge, '待核对')
  assert.equal(warn.tone, 'gold')
  assert.equal(warn.evidence, '工作区待核对')
  assert.deepEqual(
    warn.actions.map((a) => a.kind),
    ['refresh', 'jump'],
  )
  // 2. proposal
  const prop = triageState(
    makeTask({ proposal: { path: 'a.ts', content: '1', before: '', diff: '' } }),
    makeDetail(),
    { discussing: false, running: false, paused: false, statusText: '待写入' },
  )!
  assert.equal(prop.badge, '待写入')
  assert.equal(prop.evidence, '尚未写入工作区')
  assert.deepEqual(
    prop.actions.map((a) => a.kind),
    ['apply'],
  )
  // 3. merge failed
  const merge = triageState(
    makeTask({
      commit: '12345678abcd',
      integration: {
        source: '12345678abcd',
        target: 'refs/heads/main',
        state: '失败',
        message: '合并冲突',
      },
    }),
    makeDetail({
      committed: [{ path: 'a.ts', kind: 'M', diff: '', plus: 1, minus: 0, key: 'k' }],
    }),
    { discussing: false, running: false, paused: false, statusText: '待核对' },
  )!
  assert.equal(merge.badge, '待核对')
  assert.equal(merge.evidence, '本地提交 12345678')
  assert.deepEqual(
    merge.actions.map((a) => a.kind),
    ['committedDiff'],
  )
  // 4. test blocked
  const tst = triageState(
    makeTask({
      test: { command: 'npm test', version: 'v1', state: '仅命令成功', output: '' },
    }),
    makeDetail({
      changes: [{ path: 'a.ts', kind: 'M', diff: '', plus: 1, minus: 0, key: 'k' }],
    }),
    { discussing: false, running: false, paused: false, statusText: '待核对' },
  )!
  assert.equal(tst.badge, '待核对')
  assert.equal(tst.tone, 'gold')
  assert.equal(tst.evidence, '1 个本地改动')
  assert.deepEqual(
    tst.actions.map((a) => a.kind),
    ['test', 'diff'],
  )
  // 5. pair review
  const pair = triageState(
    makeTask({
      runs: [
        makeRun({
          id: 'p2',
          state: '失败',
          dispatch: {
            id: 'dp',
            index: 1,
            steps: [],
            message: 'm',
            direct: { kind: 'pair', providers: ['codex', 'claude'] },
          },
        }),
      ],
    }),
    makeDetail(),
    { discussing: false, running: false, paused: false, statusText: '复核未完成' },
  )!
  assert.equal(pair.badge, '复核未完成')
  assert.equal(pair.tone, 'red')
  assert.equal(pair.evidence, '无本地改动')
  assert.equal(pair.actions[0].kind, 'step')
  // 6. run interrupted + unmerged isolated step + artifact
  const interrupted = triageState(
    makeTask({
      runs: [
        makeRun({
          id: 'iso1',
          isolated: true,
          files: ['a.ts'],
          state: '已完成',
          dispatch: { id: 'di', index: 0, steps: [], message: 'm' },
        }),
        makeRun({
          id: 'run2',
          state: '已中断',
          answer: '已打包 dist/out.zip',
          dispatch: { id: 'di', index: 1, steps: [], message: 'm' },
        }),
      ],
    }),
    makeDetail(),
    { discussing: false, running: false, paused: false, statusText: '已中断' },
  )!
  assert.equal(interrupted.badge, '已中断')
  assert.equal(interrupted.tone, 'gold')
  assert.equal(interrupted.evidence, '含未合入改动')
  assert.deepEqual(
    interrupted.actions.map((a) => a.kind),
    ['step', 'unmerged'],
  )
  assert.equal(interrupted.artifacts[0].target, 'dist/out.zip')
})

test('History persists blocker detail lazily, expires stale detail, validates, and flags unreadable runs', (ctx) => {
  const root = path.resolve('.local-data/checks')
  fs.mkdirSync(root, { recursive: true })
  const dir = fs.mkdtempSync(path.join(root, 'triage-hist-'))
  ctx.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'state.json')
  const h = new History(file)
  const t = makeTask({
    id: 'blocked-1',
    runs: [makeRun({ id: 'r1', state: '已中断' })],
  })
  const db = {
    projects: [],
    tasks: [t],
    tools: {
      codex: { paths: [], path: '', version: '', account: '', profiles: [] },
      google: { paths: [], path: '', version: '', account: '', profiles: [] },
      claude: { paths: [], path: '', version: '', account: '', profiles: [] },
    },
    current: 'other',
    profilesRoot: dir,
  }
  h.save(db, new Map())
  const h2 = new History(file)
  const loaded = h2.load()!
  const lazy = loaded.tasks[0]
  assert.equal(h2.loaded(lazy), false)
  assert.equal(h2.summaryView(lazy).summary?.detail, '执行已中断')
  assert.equal(h2.loaded(lazy), false)

  // Corrupt the revision and verify unreadable sets specific detail
  const taskDir = path.join(dir, 'tasks', 'blocked-1')
  const rev = fs.readdirSync(taskDir)[0]
  fs.writeFileSync(path.join(taskDir, rev), 'broken-json')
  assert.throws(() => lazy.runs, /无法读取/)
  assert.equal(h2.summaryView(lazy).summary?.status, '待核对')
  assert.equal(h2.summaryView(lazy).summary?.detail, '无法读取任务历史')

  // Invalid detail string in index is stripped, and expired test clears detail
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  raw.tasks[0].history.detail = 'bad\nline'
  fs.writeFileSync(file, JSON.stringify(raw))
  const h3 = new History(file)
  const loaded3 = h3.load()!
  assert.equal(h3.summaryView(loaded3.tasks[0]).summary?.detail, undefined)

  raw.tasks[0].history.status = '测试通过'
  raw.tasks[0].history.detail = 'old'
  raw.tasks[0].test = { command: 'npm test', version: 'v1', state: '已过期', output: '' }
  fs.writeFileSync(file, JSON.stringify(raw))
  const h4 = new History(file)
  const loaded4 = h4.load()!
  assert.equal(h4.summaryView(loaded4.tasks[0]).summary?.status, '有改动')
  assert.equal(h4.summaryView(loaded4.tasks[0]).summary?.detail, undefined)
})
