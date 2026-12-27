import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { activityLog, args, projectChecks, requestedChecks, run } from '../src/main/providers'
import { googleVision } from '../src/main/vision'
import type { Provider, Run, Tool } from '../src/shared'

function turn(provider: Provider): Run {
  return {
    provider,
    model: '默认模型',
    modelId: provider === 'google' ? 'gemini-test' : undefined,
    id: 'run',
    mode: '修改',
    account: '本机',
    state: '执行中',
    prompt: '',
    context: '',
    answer: '',
    time: '',
  }
}

test('只有显式提供工作目录才开放文件工具，保留本地沙箱与权限边界', () => {
  const workspace = path.resolve('project')
  const logs = path.resolve('requests')
  assert(args(turn('codex')).includes('read-only'))
  const codex = args(turn('codex'), workspace, logs)
  assert(codex.includes('workspace-write'))
  for (const flags of [
    codex,
    args(turn('codex')),
    args({ ...turn('codex'), mode: '审阅' }, workspace),
  ]) {
    assert(flags.includes('memories.use_memories=false'))
    assert(flags.includes('memories.generate_memories=false'))
    assert(flags.includes('web_search="disabled"'))
    assert(!flags.includes('--no-read-memories'))
  }
  assert(!codex.includes('--ignore-rules'))
  assert(!codex.includes('features.shell_tool=false'))
  assert(args(turn('claude')).includes('dontAsk'))
  const claude = args(turn('claude'), workspace, logs)
  assert(claude.includes('Bash(node --test)'))
  assert(claude.includes('Bash(npm test)'))
  assert(claude.includes('--strict-mcp-config'))
  const sandbox = JSON.parse(claude[claude.indexOf('--settings') + 1]).sandbox
  assert(
    sandbox.enabled && !sandbox.allowUnsandboxedCommands && !sandbox.autoAllowBashIfSandboxed,
  )
  const google = args(turn('google'), workspace, logs)
  assert(google.includes('--sandbox') && google.includes('--no-server'))
  const googleRead = args({ ...turn('google'), mode: '审阅' }, workspace)
  assert.equal(google[google.indexOf('--print-timeout') + 1], '1810s')
  for (const flags of [googleRead, args(turn('google'))]) {
    assert.equal(flags[flags.indexOf('--print-timeout') + 1], '910s')
  }
  assert.equal(google[google.indexOf('--log-file') + 1], path.join(logs, 'agy.log'))
  const permissions = (argv: string[]) =>
    JSON.parse(argv[argv.indexOf('--settings') + 1]).permissions
  assert(permissions(google).allow.includes('command(npm test)'))
  assert(permissions(google).deny.includes('mcp(*)'))
  assert(permissions(args(turn('google'))).deny.includes('command(*)'))
  for (const flags of [codex, claude, google]) {
    assert.doesNotMatch(flags.join(' '), /bypass|dangerously|yolo|command\(\*\)|Bash\(\*\)/i)
  }
})

test('按用户明确要求批准尚未新建的单文件命令，拒绝越界、符号链接及通配规则', (t) => {
  const parent = path.resolve('.local-data/checks')
  fs.mkdirSync(parent, { recursive: true })
  const root = fs.mkdtempSync(path.join(parent, 'cli-paths-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.symlinkSync(parent, path.join(root, 'outside'), 'junction')
  const extra = [
    'node --check test/receipt.test.js',
    'node --test test/split.test.js',
    'node --check ./receipt.mjs',
  ]
  const allowed = requestedChecks(
    root,
    '运行 ' +
      extra.join(' 和 ') +
      '。\n' +
      [
        'node --check ../bad.js',
        'node --test ./outside/file.js',
        'node --test ./test/../file.js',
        'node --test /tmp/file.js',
        'node --test test/*.js',
        'node --test test/sample.js;echo untrusted',
        'node --test --require=abc.js',
        'node --check x.js$(pwd)',
      ].join('\n'),
  )
  assert.deepEqual(allowed, [...projectChecks, ...extra])
  const claude = args(turn('claude'), root, parent, allowed)
  const google = args(turn('google'), root, parent, allowed)
  for (const cmd of extra) {
    assert(claude.includes('Bash(' + cmd + ')'))
    assert(
      JSON.parse(google[google.indexOf('--settings') + 1]).permissions.allow.includes(
        'command(' + cmd + ')',
      ),
    )
  }
})

test('轨迹提取三家实际读写及测试结果，不回传任意命令、文件内容或工作区外路径', () => {
  const cwd = path.resolve('work')
  const actions: string[] = []
  const emit = activityLog(cwd, (a) => actions.push(a))
  emit({
    type: 'item.started',
    item: { type: 'command_execution', command: "/bin/zsh -lc 'cat a.js b.js'" },
  })
  emit({
    type: 'item.completed',
    item: {
      type: 'file_change',
      changes: [{ path: path.join(cwd, 'a.js') }, { path: '../private' }],
    },
  })
  emit({
    type: 'item.started',
    item: { id: 'n', type: 'command_execution', command: "/bin/zsh -c 'node --test'" },
  })
  emit({
    type: 'item.completed',
    item: { id: 'n', type: 'command_execution', exit_code: 0, aggregated_output: 'private' },
  })
  emit({
    type: 'assistant',
    message: {
      content: [
        { type: 'tool_use', name: 'Edit', input: { file_path: 'b.js', new_string: 'private' } },
        { type: 'tool_use', name: 'Bash', id: 'c', input: { command: 'npm test' } },
      ],
    },
  })
  emit({
    type: 'user',
    message: {
      content: [{ type: 'tool_result', tool_use_id: 'c', is_error: true, content: 'private' }],
    },
  })
  emit({
    step_update: {
      state: 'ACTIVE',
      tool_info: { name: 'read_file', parameters: { Path: 'src/c.js' } },
    },
  })
  emit({
    step_update: {
      step_index: 2,
      state: 'ACTIVE',
      tool_info: { name: 'run_command', parameters: { CommandLine: 'go test ./...' } },
    },
  })
  emit({
    step_update: {
      step_index: 2,
      state: 'DONE',
      tool_info: { name: 'run_command', output: 'Command exited with code 0.\nprivate' },
    },
  })
  emit({
    sessionUpdate: 'tool_call',
    kind: 'execute',
    rawInput: { CommandLine: 'npm test && echo private' },
  })
  assert.deepEqual(actions, [
    '读取 a.js、b.js',
    '修改 a.js',
    '运行 node --test',
    '测试命令完成 · node --test',
    '修改 b.js',
    '运行 npm test',
    '测试命令失败 · npm test',
    '读取 src/c.js',
    '运行 go test ./...',
    '测试命令完成 · go test ./...',
    '执行本地命令',
  ])
})

test('带图的 Gemini 仅对当前会话的测试入口授予一次执行权限', () => {
  const sent: any[] = []
  const child = {
    stdin: { write: (s: string) => sent.push(JSON.parse(s)) },
  } as unknown as ChildProcessWithoutNullStreams
  let output = ''
  const updates: string[] = []
  const receive = googleVision(
    child,
    '/work',
    'gemini-test',
    [],
    '修复',
    (a) => (output = a),
    undefined,
    projectChecks,
    undefined,
    (u) => updates.push(u.sessionUpdate),
  )
  const delta = (sessionId: string) =>
    receive({
      method: 'session/update',
      params: {
        sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: '无效' },
        },
      },
    })
  delta('')
  receive({ id: 1, result: { agentCapabilities: { promptCapabilities: { image: true } } } })
  receive({
    id: 2,
    result: { sessionId: 'one', models: { availableModels: [{ modelId: 'gemini-test' }] } },
  })
  receive({ id: 3, result: {} })
  assert.equal(sent.at(-1).params.modeId, 'accept-edits')
  receive({ id: 5, result: {} })
  const request = (CommandLine: string, sessionId = 'one') => {
    receive({
      id: 42,
      method: 'session/request_permission',
      params: {
        sessionId,
        toolCall: { kind: 'execute', rawInput: { CommandLine } },
        options: [
          { kind: 'allow_always', optionId: 'always' },
          { kind: 'allow_once', optionId: 'once' },
        ],
      },
    })
    return sent.at(-1).result.outcome
  }
  delta('another')
  assert.deepEqual(updates, [])
  assert.deepEqual(request('node --test'), { outcome: 'selected', optionId: 'once' })
  assert.equal(request('node --test', 'another').outcome, 'cancelled')
  assert.equal(request('npm test && git commit').outcome, 'cancelled')
  assert.equal(request('git add .').outcome, 'cancelled')
  receive({
    method: 'session/update',
    params: {
      sessionId: 'one',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '完成' } },
    },
  })
  receive({ id: 4, result: { stopReason: 'end_turn' } })
  delta('one')
  assert.deepEqual(updates, ['agent_message_chunk'])
  assert.equal(output, '完成')
})

test(
  'CLI 在空工作树直接写文件，消息从 stdin 传入，未收到完成事件时不交付中间回复',
  { timeout: 20000 },
  async (t) => {
    const parent = path.resolve('.local-data/checks')
    fs.mkdirSync(parent, { recursive: true })
    const root = fs.mkdtempSync(path.join(parent, 'cli-native-'))
    t.after(() => fs.rmSync(root, { recursive: true, force: true }))
    const work = path.join(root, '新项目')
    fs.mkdirSync(work)
    const { writeCli } = require('./fixture-cli.cjs')
    const bin = writeCli(
      root,
      'codex',
      `#!/usr/bin/env node
    const fs=require('fs')
    const msg=fs.readFileSync(0,'utf8')
    if(msg==='讨论断线') {
      console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',phase:'final_answer',text:'不完整的讨论'}}))
      return
    }
    if(process.argv.includes(msg)||process.env.PWD!==process.cwd()||process.env.GIT_DIR) process.exit(2)
    fs.writeFileSync('hello.txt',msg)
    console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',phase:'commentary',text:'中间回复'}}))
    if(msg==='版本')console.error("error: unexpected argument '--example' found")
    if(msg==='登录')console.error('401 Unauthorized: login required')
    if(msg==='失败')console.log(JSON.stringify({type:'turn.failed',error:{message:'限流'}}))
    if(msg==='受限')console.log(JSON.stringify({type:'turn.failed',error:{message:'agy: no output produced — a tool required the command permission: --dangerously-skip-permissions'}}))
    if(msg==='断线')console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',phase:'final_answer',text:'半截回答'}}))
    if(msg==='仅进度')console.log(JSON.stringify({type:'turn.completed'}))
    if(msg==='执行'){
      console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',phase:'final_answer',text:'已写入'}}))
      console.log(JSON.stringify({type:'turn.completed'}))
    }`,
    )
    const tool: Tool = {
      path: bin,
      paths: [bin],
      version: '1',
      account: '本机',
      profiles: [{ name: '本机', native: true, windows: [] }],
    }
    async function invoke(input: string) {
      const r = turn('codex')
      await new Promise<void>((done) => run(root, tool, r, input, done, undefined, work))
      assert.equal(fs.readFileSync(path.join(work, 'hello.txt'), 'utf8'), input)
      assert.deepEqual(fs.readdirSync(work), ['hello.txt'])
      return r
    }
    const completed = await invoke('执行')
    assert.equal(completed.state, '已完成')
    assert.equal(completed.answer, '已写入')
    const chat = { ...turn('codex'), mode: '讨论' as const }
    await new Promise<void>((done) => run(root, tool, chat, '讨论断线', done))
    assert.equal(chat.state, '失败')
    assert.equal(chat.answer, '')
    assert.match(chat.error || '', /完成事件/)
    assert.match((await invoke('版本')).error || '', /不支持参数 --example.*更新/)
    assert.match((await invoke('登录')).error || '', /登录.*重试/)
    const blocked = await invoke('受限')
    assert.equal(blocked.state, '失败')
    assert.match(blocked.error || '', /未获准/)
    assert.doesNotMatch(blocked.error || '', /dangerously/)
    for (const input of ['失败', '中断', '仅进度', '断线']) {
      const r = await invoke(input)
      assert.equal(r.state, '失败')
      assert.equal(r.answer, '')
      assert.match(
        r.error || '',
        input === '失败' ? /限流/ : input === '仅进度' ? /有效回答/ : /完成事件/,
      )
    }
  },
)

test('讨论模式下每家 CLI 都必须给出完成事件，携带半截正文的零退出码仍是失败', async (ctx) => {
  const base = path.resolve('.local-data/checks')
  fs.mkdirSync(base, { recursive: true })
  const root = fs.mkdtempSync(path.join(base, 'chat-end-'))
  ctx.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const { writeCli } = require('./fixture-cli.cjs')
  for (const provider of ['codex', 'claude', 'google'] as const) {
    const packet =
      provider === 'codex'
        ? { type: 'item.completed', item: { type: 'agent_message', text: '未完成' } }
        : provider === 'claude'
          ? { type: 'assistant', message: { content: [{ type: 'text', text: '未完成' }] } }
          : { event: 'message', message: { role: 'model', content: '未完成' } }
    const bin = writeCli(
      root,
      provider,
      [
        '#!/usr/bin/env node',
        'require("node:fs").readFileSync(0)',
        'console.log(' + JSON.stringify(JSON.stringify(packet)) + ')',
      ].join('\n'),
    )
    const tool: Tool = {
      path: bin,
      paths: [bin],
      version: 'fixture',
      account: '本机',
      profiles: [{ name: '本机', native: true, windows: [] }],
    }
    const r = turn(provider)
    r.mode = '讨论'
    await new Promise<void>((done) => run(root, tool, r, '请回复', done))
    assert.equal(r.state, '失败', provider)
    assert.equal(r.answer, '', provider)
    assert.match(r.error || '', /完成事件.*重试/, provider)
  }
})
