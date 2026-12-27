import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { blockedDetail, type Detail, type Run, type Task } from '../src/shared'
import {
  artifactValue,
  extractArtifacts,
  latestPackage,
  triageState,
} from '../src/renderer/triage'
import { resolveOutput } from '../src/main/outputs'
import { scenario } from './team-fixture'
import { git } from '../src/main/workspace'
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

test('blockedDetail produces short secret-free reasons for all blocked classes', () => {
  assert.equal(blockedDetail(makeTask()), undefined)
  const python = makeTask({
    test: {
      state: '失败',
      command: 'python -m pytest',
      version: 'v',
      unavailable: true,
      output: 'private traceback',
    },
  })
  assert.equal(blockedDetail(python), '请检查 Python 和 pytest 环境')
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

const changedFile = (path: string, kind: 'A' | 'M' | 'D' | '?' = 'A') => ({
  path,
  kind,
  diff: '',
  plus: 0,
  minus: 0,
  key: path,
})

test('文件入口只归属本轮真实写入，排除正文举例、上轮遗留和未合入文件', () => {
  const paths = ['a.zip', 'old.md', 'dist/new.zip', 'docs/new.md', 'iso.zip']
  const detail = makeDetail({ changes: paths.map((p) => changedFile(p)) })
  const older = makeRun({ id: 'old', files: paths.slice(0, 2) })
  const read = makeRun({ id: 'read', mode: '审阅', answer: '参考 old.md 和 a.zip', files: [] })
  const only = (run: Run) => makeTask({ runs: [older, run] })
  for (const r of [
    read,
    makeRun({ answer: '看 a.zip' }),
    makeRun({ state: '已中断' }),
    makeRun({ isolated: true, files: ['iso.zip'] }),
  ]) {
    assert.deepEqual(extractArtifacts(only(r), detail, false), [])
    assert.equal(latestPackage(only(r), detail, false), undefined)
  }
  const dispatch = { id: 'current', index: 0, steps: [], message: 'm' }
  const writer = makeRun({
    id: 'writer',
    dispatch,
    files: ['dist/new.zip', 'docs/new.md'],
    answer: '不要用 a.zip 或 old.md。',
  })
  const lastWriter = makeRun({
    id: 'last',
    dispatch: { ...dispatch, index: 1 },
    files: ['dist/new.zip'],
  })
  const review = { ...read, dispatch: { ...dispatch, index: 2 } }
  const task = makeTask({ runs: [older, writer, lastWriter, review] })
  assert.deepEqual(extractArtifacts(task, detail, false), [
    { kind: 'package', runId: 'last', target: 'dist/new.zip', label: 'new.zip' },
    { kind: 'file', runId: 'writer', target: 'docs/new.md', label: 'new.md' },
  ])
  assert.equal(latestPackage(task, detail, false)?.runId, 'last')
  assert.deepEqual(extractArtifacts(task, { ...detail, warning: '工作区已改变' }, false), [])
  assert.deepEqual(extractArtifacts(task, makeDetail(), false), [])
  assert.deepEqual(extractArtifacts(task, detail, true), [])
  assert.deepEqual(extractArtifacts({ ...task, closed: true }, detail, false), [])
  assert.deepEqual(extractArtifacts(task, undefined, false), [])
  const pending = makeRun({
    isolated: true,
    files: ['iso.zip'],
    dispatch: { ...dispatch, index: 3 },
  })
  assert.equal(
    latestPackage({ ...task, runs: [...task.runs, pending] }, detail, false),
    undefined,
  )
})

test('中断只给本轮能安全预览的残留文件，完整性待核对', () => {
  const files = [
    'dist/remove.zip',
    'doc/removed.md',
    'dist/new.zip',
    'dist/new.zip.sha256',
    'dist/test.html',
    'doc/说明.md',
  ]
  const detail = makeDetail({
    changes: [
      changedFile('old.zip'),
      changedFile('old.md'),
      ...files.map((f, i) => changedFile(f, i < 2 ? 'D' : '?')),
    ],
  })
  for (const state of ['失败', '已中断'] as const) {
    const task = makeTask({ runs: [makeRun({ id: 'current', state, files })] })
    const info = triageState(task, detail, {
      discussing: false,
      running: false,
      paused: false,
      statusText: state,
    })!
    assert.deepEqual(
      info.artifacts.map((x) => x.target),
      ['dist/new.zip', 'doc/说明.md'],
    )
    assert.match(info.evidence, /待核对/)
    assert.equal(latestPackage(task, detail, false), undefined)
  }
})

test('已提交包只在任务分支、版本、工作区和写入来源仍一致时提供入口', (ctx) => {
  const { t, e } = scenario(ctx, {})
  const target = 'docs/版本#50%.zip'
  fs.mkdirSync(path.dirname(path.join(t.dir, target)), { recursive: true })
  fs.writeFileSync(path.join(t.dir, target), 'fixture-not-an-archive')
  t.runs.push(makeRun({ id: 'writer', files: [target] }))
  const save = () =>
    git(
      t.dir,
      '-c',
      'user.name=Tester',
      '-c',
      'user.email=tester@localhost',
      'commit',
      '--allow-empty',
      '--no-gpg-sign',
      '-m',
      'test',
    )
  git(t.dir, 'add', '--', target, 'rotation.ts')
  save()
  t.commit = git(t.dir, 'rev-parse', 'HEAD').trim()
  t.commitRunId = 'writer'
  const shortcut = () => latestPackage(t, e.detail(t), false)
  assert.equal(shortcut()?.target, target)
  const info = resolveOutput(e.root, e.db, {
    id: 'writer',
    value: artifactValue(target),
    intent: 'info',
  })
  assert.equal(info.kind, 'package')
  if (info.kind === 'package') assert.equal(info.info.name, '版本#50%.zip')
  fs.writeFileSync(path.join(t.dir, target), 'changed')
  assert.equal(shortcut(), undefined)
  fs.writeFileSync(path.join(t.dir, target), 'fixture-not-an-archive')
  assert.equal(shortcut()?.runId, 'writer')
  git(t.dir, 'checkout', '-b', 'elsewhere')
  assert.equal(shortcut(), undefined)
  git(t.dir, 'checkout', t.branch)
  save()
  assert.equal(shortcut(), undefined)
})

test('中断时正文清空，快捷入口仍根据本轮文件清单找回包和说明', () => {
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
        files: [
          'dist/deleted.zip',
          'docs/deleted.md',
          'dist/release-0.11.3.zip',
          '升级说明.md',
        ],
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
  assert.equal(warn.evidence, '')
  assert.equal(warn.summary, '检测到外部改动')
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
  assert.equal(prop.evidence, '')
  assert.equal(prop.summary, '1 个文件')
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
          files: ['dist/out.zip'],
          state: '已中断',
          answer: '已打包 dist/out.zip',
          dispatch: { id: 'di', index: 1, steps: [], message: 'm' },
        }),
      ],
    }),
    makeDetail({ changes: [changedFile('dist/out.zip')] }),
    { discussing: false, running: false, paused: false, statusText: '已中断' },
  )!
  assert.equal(interrupted.badge, '已中断')
  assert.equal(interrupted.tone, 'gold')
  assert.equal(interrupted.evidence, '含未合入改动 · 文件待核对')
  assert.deepEqual(
    interrupted.actions.map((a) => a.kind),
    ['step', 'unmerged', 'diff'],
  )
  assert.equal(interrupted.artifacts[0].target, 'dist/out.zip')
})

test('限流只给原账号和原型号的最近单步。旧记录、复核或新账号不能误换接收者', () => {
  const rejection = makeRun({
    state: '失败',
    error: 'HTTP 429: account-private',
    modelId: 'id-1',
    limitReason: 'request',
  })
  const task = makeTask({ runs: [rejection], modelId: 'id-1' })
  const detail = makeDetail()
  const profile = { name: rejection.account, windows: [] }
  const opts = {
    discussing: true,
    running: false,
    paused: false,
    statusText: '失败',
    switchProfile: profile,
  }
  const actions = (t: Task) => triageState(t, detail, opts)!.actions.map((a) => a.kind)
  const info = triageState(task, detail, opts)!
  assert.equal(info.badge, 'Codex 请求受限')
  assert.equal(blockedDetail(task), info.badge)
  assert.doesNotMatch(JSON.stringify(info), /account-private/)
  assert.deepEqual(actions(task), ['model', 'step'])
  assert.deepEqual(
    triageState(task, detail, { ...opts, switchProfile: undefined })!.actions.map(
      (a) => a.kind,
    ),
    ['step'],
  )
  assert.equal(triageState(task, detail, { ...opts, running: true }), undefined)
  for (const update of [
    { provider: 'claude' as const },
    { modelId: 'id-2' },
    { model: 'other' },
    { runs: [{ ...rejection, account: 'other' }] },
    { runs: [{ ...rejection, limitReason: undefined }] },
    { runs: [{ ...rejection, dispatch: { id: 'group', message: 'm', index: 0, steps: [] } }] },
  ])
    assert.deepEqual(actions({ ...task, ...update }), ['step'])
  const native = {
    ...profile,
    native: true,
    info: { note: '', windows: [], updated: 1, identity: 'a***@example.org' },
  }
  const full: Task = {
    ...task,
    runs: [{ ...rejection, limitReason: 'quota', accountLabel: native.info.identity }],
  }
  const quota = triageState(full, detail, { ...opts, switchProfile: native })!
  assert.equal(quota.badge, 'Codex 额度已用尽')
  assert.equal(blockedDetail(full), quota.badge)
  assert.deepEqual(
    quota.actions.map((a) => a.kind),
    ['model', 'step'],
  )
  native.info.identity = 'b***@example.org'
  assert.deepEqual(
    triageState(full, detail, { ...opts, switchProfile: native })!.actions.map((a) => a.kind),
    ['step'],
  )
  const pair = makeTask({
    runs: [
      {
        ...rejection,
        dispatch: {
          id: 'pair',
          index: 1,
          message: 'm',
          steps: [],
          direct: { kind: 'pair', providers: ['claude', 'codex'] },
        },
      },
    ],
  })
  assert.deepEqual(actions(pair), ['step'])
  assert.equal(triageState(pair, detail, opts)!.badge, '复核未完成')
})

test('顶栏和文件计数共用一个差异入口，测试失败保留实测证据', () => {
  const opts = {
    discussing: false,
    running: false,
    paused: false,
    changesBelow: true,
    statusText: '测试失败',
  }
  const detail = makeDetail({ changes: [changedFile('src/app.ts')] })
  const task = makeTask({
    test: {
      command: 'npm test',
      version: 'v1',
      state: '失败',
      output: '',
      evidence: { version: 1, counts: '0/4' },
    },
  })
  const failed = triageState(task, detail, opts)!
  assert.deepEqual([failed.badge, failed.summary, failed.evidence], ['测试失败', '0/4', ''])
  assert.deepEqual(
    failed.actions.map((a) => a.kind),
    ['test'],
  )
  const copy = triageState(task, { ...detail, canBorrow: true, borrowHint: 'diff' }, opts)!
  assert.deepEqual(
    [copy.badge, copy.summary, copy.actions.map((a) => a.kind)],
    ['测试失败', '缺少 diff', ['test']],
  )
  task.test!.missingDependency = 'diff'
  const missing = triageState(task, detail, opts)!
  assert.deepEqual([missing.badge, missing.summary], ['未运行 · 缺少依赖', 'diff'])
  task.test = { command: 'npm test', version: 'v1', state: '已中断', output: '' }
  const stopped = triageState(task, detail, { ...opts, statusText: '已中断' })!
  assert.equal(stopped.badge, '测试已中断')
  assert.equal(stopped.summary, '')
  assert.deepEqual(
    stopped.actions.map((a) => a.kind),
    ['test'],
  )
  const unmerged = makeRun({ id: 'iso', state: '已中断', isolated: true, files: ['x'] })
  const held = triageState(makeTask({ runs: [unmerged] }), detail, {
    ...opts,
    statusText: '已中断',
  })!
  assert.equal(held.evidence, '含未合入改动')
  assert.deepEqual(
    held.actions.map((a) => a.kind),
    ['step', 'unmerged'],
  )
})

test('最近的普通失败只归纳内置提示，保留正文与不明确的诊断', () => {
  const read = 'CLI 未发出完成事件，回答可能不完整，请重试。'
  const show = (error: string, fields: Partial<Run> = {}, paused = false) => {
    const run = makeRun({ mode: '讨论', state: '失败', error, ...fields })
    const task = makeTask({ runs: [run] })
    const result = triageState(task, undefined, {
      discussing: true,
      running: false,
      paused,
      statusText: '失败',
    })!
    assert.equal(run.error, error)
    assert.equal(result.compactRun, undefined)
    assert(result.actions.some((a) => a.kind === 'step'))
    return result.summary
  }
  for (const [error, label] of [
    [read, '未确认完成'],
    ['CLI 未发出完成事件，请先核对工作目录，再重试。', '未确认完成'],
    ['登录已失效，请先在本机 CLI 登录，再回到这里重试。', '登录失效'],
    ['未收到有效回答，请检查本地登录、版本和模型权限', '未收到有效回复'],
    ['CLI 未获准执行本轮操作，请指定项目内测试文件或使用项目测试命令', '需要授权'],
    ['Google 请求的操作需要授权。可在消息中写明项目内的文件路径，或换模型重试。', '需要授权'],
    [
      '本机 CLI 不支持参数 --output-format，请更新 CLI 或在设置里切换程序后重试。',
      '不支持该参数',
    ],
  ]) {
    assert.equal(show(error), label)
    assert.equal(show(error, {}, true), label)
  }
  for (const fields of [
    { state: '已中断' as const },
    { answer: '已返回一部分' },
    { preview: '未结束' },
    { isolated: true },
    { images: [{ name: 'sample', src: 'test' }] },
    { dispatch: { id: 'group', index: 0, steps: [], message: '讨论' } },
  ])
    assert.equal(show(read, fields), read)
  for (const other of [
    read + ' 另有提示',
    '请先登录',
    '工作区保存失败',
    'CLI 未发出完成事件',
  ]) {
    assert.equal(show(other), other)
  }
  const partner: Run['dispatch'] = {
    id: 'ask',
    index: 0,
    steps: [{ provider: 'google', instruction: '只读提问', readonly: true }],
    message: '看看这个思路',
    direct: { kind: 'partner', providers: ['google'] },
  }
  const probe = (fields: Partial<Run>) =>
    show(read, { provider: 'google', dispatch: partner, ...fields })
  assert.equal(probe({}), '未确认完成')
  assert.equal(probe({ mode: '审阅' }), '未确认完成')
  for (const fields of [
    { mode: '修改' as const },
    { files: ['README.md'] },
    { answer: '回复片段' },
    { preview: '草稿' },
    { dispatch: { ...partner, steps: [{ ...partner.steps[0], readonly: false }] } },
    { dispatch: { ...partner, steps: [...partner.steps, partner.steps[0]] } },
    { dispatch: { ...partner, direct: { ...partner.direct!, kind: 'compare' as const } } },
  ])
    assert.equal(probe(fields), read)
  assert.equal(show('HTTP 429', { limitReason: 'request' }), '')
})

test('只压缩顶栏已经说明的最近单次空回复，历史和实质错误仍显示在对话中', () => {
  const opts = { discussing: true, running: false, paused: false, statusText: '已中断' }
  const stop = makeRun({ mode: '讨论', state: '已中断', error: '本轮已停止' })
  const show = (run: Partial<Run>) =>
    triageState(makeTask({ runs: [{ ...stop, ...run }] }), makeDetail(), opts)!
  const manual = show({})
  assert.equal(manual.compactRun, stop.id)
  assert.equal(manual.evidence, '')
  assert.equal(manual.summary, '')
  assert.deepEqual(
    manual.actions.map((a) => a.kind),
    ['step'],
  )
  for (const error of [
    '连续 8 分钟没有收到有效进展，已停止',
    '工具运行超过 10 分钟，已停止',
    '本步骤已达 15 分钟上限',
  ]) {
    const info = show({ error })
    assert.equal(info.compactRun, stop.id)
    assert.equal(info.summary, error)
  }
  assert.equal(show({ error: '中断前保存失败，请检查目录' }).compactRun, undefined)
  assert.equal(show({ answer: '部分结果' }).compactRun, undefined)
  assert.equal(show({ preview: '仍在写' }).compactRun, undefined)
  assert.equal(
    show({ dispatch: { id: 'team', index: 0, steps: [], message: 'discuss' } }).compactRun,
    undefined,
  )
  assert.equal(show({ isolated: true }).compactRun, undefined)
  const task = makeTask({ runs: [stop, makeRun({ id: 'new' })] })
  assert.equal(triageState(task, makeDetail(), { ...opts, statusText: '已回复' }), undefined)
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
