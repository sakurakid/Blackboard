import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { directKey, recipientState, reviewRevision } from '../src/direct'
import { Engine } from '../src/main/engine'
import { hash, git } from '../src/main/workspace'
import { providers, status, type Provider } from '../src/shared'
import { loadImage } from '../src/main/images'
import { predecessors, readPlan } from '../src/main/planning'
import { restrictEdits } from '../src/main/turn'
const { writeCli } = require('./fixture-cli.cjs')

type Reply = {
  answer: string
  remove?: string
  write?: { path: string; content: string }
  gate?: string
  fail?: boolean
  partial?: string
}
const step = (id: string, provider: Provider, ...after: string[]) => ({
  id,
  provider,
  instruction: '处理步骤 ' + id,
  after,
})
type PlannedStep = ReturnType<typeof step> & { files?: string[]; readonly?: boolean }
const plan = (...dispatch: PlannedStep[]): Reply => ({
  answer: JSON.stringify({ dispatch }),
})
const file = (path: string, content: string, gate?: string): Reply => ({
  answer: '已处理 ' + path,
  write: { path, content },
  gate,
})

// Each invocation records its actual stdin before it can reply. A file barrier lets the
// test hold one process open until an independent process has demonstrably started.
const cli = String.raw`#!/usr/bin/env node
if (process.argv.includes('--version')) { console.log('fixture'); process.exit(0) }
const fs = require('node:fs'), path = require('node:path')
const name = path.basename(process.argv[1])
const provider = name === 'agy' ? 'google' : name
const queue = JSON.parse(fs.readFileSync(path.join(__dirname,'replies.json'), 'utf8'))[provider] || []
const raw = fs.readFileSync(0, 'utf8')
const prompt = provider === 'google' ? JSON.parse(raw).message.content : raw
let i = 0, dest
for (;;) {
  dest = path.join(__dirname,provider+'-'+i+'.txt')
  try { fs.writeFileSync(dest, prompt, {flag:'wx'}); break }
  catch (e) { if (e.code !== 'EEXIST') throw e; i++ }
}
if (!queue[i]) throw Error('unexpected CLI invocation')
const {answer, gate, fail, partial, write, remove} = queue[i]
const disk = {cwd: process.cwd(), args: process.argv.slice(2), files: {}}
for(const f of ['rotation.ts','src/value.js','src/fee.js','value.js','api.js','fast.js','split.js']){
 if(fs.existsSync(f))disk.files[f]=fs.readFileSync(f,'utf8')
}
fs.writeFileSync(dest+'.json', JSON.stringify(disk))
if (partial) {
  console.log(JSON.stringify({type:'stream_event',event:{type:'content_block_delta',delta:{type:'thinking_delta',thinking:'not for display'}}}))
  console.log(JSON.stringify(provider==='claude'
    ? {type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta',text:partial}}}
    : {type:'response.output_text.delta',delta:partial}))
}
const end = Date.now()+12000
function reply() {
  if (Date.now() >= end) throw Error('barrier timeout')
  if (gate && !fs.existsSync(path.join(__dirname,gate))) return setTimeout(reply,15)
  if(remove)fs.unlinkSync(remove)
  if(write){
    fs.mkdirSync(path.dirname(write.path),{recursive:true})
    fs.writeFileSync(write.path,write.content)
  }
  if (fail) process.exit(2)
  console.log(JSON.stringify(provider==='codex'
    ? {type:'item.completed',item:{type:'agent_message',text:answer}}
    : provider==='claude' ? {type:'result',result:answer}
    : {event:'result',result:{status:'SUCCESS',response:answer}}))
  if(provider==='codex')console.log(JSON.stringify({type:'turn.completed'}))
}
reply()
`

async function until(predicate: () => boolean, reason: string) {
  const deadline = Date.now() + 16000
  while (!predicate()) {
    if (Date.now() > deadline) assert.fail(reason)
    await delay(20)
  }
}

function scenario(
  ctx: TestContext,
  replies: Partial<Record<Provider, Reply[]>>,
  provider: Provider = 'codex',
) {
  const base = path.resolve('.local-data/checks')
  fs.mkdirSync(base, { recursive: true })
  const root = fs.mkdtempSync(path.join(base, 'team-'))
  fs.writeFileSync(path.join(root, 'replies.json'), JSON.stringify(replies))
  for (const name of ['codex', 'claude', 'agy']) writeCli(root, name, cli)
  const old = process.env.PATH
  const e = (() => {
    process.env.PATH = root + path.delimiter + old
    try {
      return new Engine(root)
    } finally {
      process.env.PATH = old
    }
  })()
  for (const p of providers) assert.equal(path.dirname(e.db.tools[p].path), root)
  e.db.tools.google.catalog = [{ label: 'Gemini', id: 'gemini-check' }]
  e.handle({ action: 'sample' })
  const t = e.db.tasks[0],
    id = t.id
  ctx.after(async () => {
    e.stops.get(id)?.()
    await until(() => !e.stops.has(id), '子进程未在测试结束时退出')
    fs.rmSync(root, { force: true, recursive: true })
  })
  e.handle({ action: 'model', id, provider, model: e.catalog(provider)[0].label })
  const act = (action: string, value = '', version?: string) =>
    e.handle({ action, id, value, version })
  const send = (message: string) => {
    act('draft', message)
    e.handle({
      action: 'send',
      id,
      value: message,
      version: hash(e.detail(t).context),
      directKey: directKey(t.direct),
    })
  }
  const done = () => until(() => !e.stops.has(id), '任务未结束')
  const called = (name: string) => fs.existsSync(path.join(root, name + '.txt'))
  const stdin = (name: string) => fs.readFileSync(path.join(root, name + '.txt'), 'utf8')
  const calls = () =>
    fs
      .readdirSync(root)
      .filter((f) => f.endsWith('.txt'))
      .sort()
  const release = (name: string) => fs.writeFileSync(path.join(root, name), '')
  const disk = (name: string) =>
    JSON.parse(fs.readFileSync(path.join(root, name + '.txt.json'), 'utf8'))
  return { t, e, disk, act, send, done, called, stdin, calls, release, root }
}

// Inject failures only into this test's synthetic state. CLI fixtures record
// every real process invocation before answering, including unexpected repeats.
function blockIndex(ctx: TestContext, e: Engine, attempt: () => unknown) {
  const original = fs.readFileSync(e.file)
  const rename = fs.renameSync
  let blocked = 0
  const lock = ctx.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (to === e.file) {
      blocked++
      throw Object.assign(Error('fixture busy'), { code: 'EBUSY' })
    }
    return rename(from, to)
  })
  try {
    assert.throws(attempt, /未发送/)
    assert.equal(blocked, 1)
  } finally {
    lock.mock.restore()
  }
  assert(fs.readFileSync(e.file).equals(original))
}

test('首次发送写不进索引时不启动进程，保留标题、图片、未读和草稿，手动发送一次', async (ctx) => {
  const { e, t, root, act, done, calls } = scenario(ctx, { codex: [{ answer: '检查完成' }] })
  t.title = '新对话'
  t.untitled = true
  t.unread = 'last'
  t.archived = true
  act('single', 'yes')
  act('access', 'read')
  act(
    'attach',
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  )
  const prompt = '确认这个小图标'
  act('draft', prompt)
  const prior = structuredClone(t)
  const issue = () => act('send', prompt, hash(e.detail(t).context))
  blockIndex(ctx, e, issue)
  assert(!e.stops.has(t.id))
  assert.deepEqual(t, prior)
  const logs = path.join(root, 'tasks', t.id, 'runs')
  assert.deepEqual(fs.existsSync(logs) ? fs.readdirSync(logs) : [], [])
  const reloaded = new Engine(root).db.tasks[0]
  assert.equal(reloaded.draft, prompt)
  assert.equal(reloaded.runs.length, 0)
  assert.deepEqual(reloaded.attachments, t.attachments)
  assert.deepEqual(calls(), [])
  const publish = ctx.mock.method(e, 'save')
  issue()
  assert.equal(publish.mock.callCount(), 1)
  publish.mock.restore()
  await done()
  assert.equal(t.runs[0].state, '已完成')
  assert.equal(t.runs[0].attachments?.[0].src, prior.attachments![0].src)
  assert.equal(t.title, prompt)
  assert.deepEqual(calls(), ['codex-0.txt'])
})

test('多人首波写第二份事件失败，两位接收者都不启动，重新确认后最多同时两路', async (ctx) => {
  const { e, t, act, done, called, calls, release, root } = scenario(ctx, {
    codex: [{ answer: '第一', gate: 'allow' }],
    claude: [{ answer: '第二', gate: 'allow' }],
    google: [{ answer: '第三' }],
  })
  act('access', 'read')
  e.handle({
    action: 'direct',
    id: t.id,
    value: 'compare',
    recipients: ['codex', 'claude', 'google'],
  })
  const prompt = '从三个角度核对可行性'
  act('draft', prompt)
  const attempt = () =>
    e.handle({
      action: 'send',
      id: t.id,
      value: prompt,
      directKey: directKey(t.direct),
      version: hash(e.detail(t).context),
    })
  const prior = structuredClone(t)
  const rename = fs.renameSync
  let events = 0
  const deny = ctx.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (path.basename(String(to)) === 'events.jsonl' && ++events === 2)
      throw Object.assign(Error('fixture disk full'), { code: 'ENOSPC' })
    return rename(from, to)
  })
  try {
    assert.throws(attempt, /未发送/)
  } finally {
    deny.mock.restore()
  }
  assert.equal(events, 2)
  assert(!e.stops.has(t.id))
  assert.deepEqual(t, prior)
  assert.deepEqual(fs.readdirSync(path.join(root, 'tasks', t.id, 'runs')), [])
  blockIndex(ctx, e, attempt)
  assert.deepEqual(t, prior)
  assert.deepEqual(calls(), [])
  attempt()
  await until(() => calls().length >= 2, '首波没有同时启动')
  assert.equal(t.runs.length, 2)
  assert(called('claude-0') && called('codex-0') && !called('google-0'))
  release('allow')
  await done()
  assert.deepEqual(calls(), ['claude-0.txt', 'codex-0.txt', 'google-0.txt'])
  assert(t.runs.every((r) => r.state === '已完成'))
})

test('改派前索引保存失败沿用原调度和成功步骤，不覆盖另一条草稿或重复请求', async (ctx) => {
  const { e, t, send, act, done, calls, root } = scenario(ctx, {
    codex: [
      plan(step('first', 'claude'), step('last', 'google', 'first')),
      { answer: '新答复' },
    ],
    claude: [{ answer: '已完成初步分析' }],
    google: [{ answer: '', fail: true }],
  })
  act('access', 'read')
  send('先比较方案，再复核结论')
  await done()
  assert.equal(t.runs.at(-1)?.state, '失败')
  act('draft', '下一轮另外的事情')
  const prior = structuredClone(t)
  const [success, failed] = t.runs
  const request = () =>
    e.handle({
      action: 'retry',
      id: t.id,
      value: failed.dispatch!.id,
      provider: 'codex',
      step: failed.id,
      version: hash(e.detail(t).context),
    })
  blockIndex(ctx, e, request)
  assert(!e.stops.has(t.id))
  assert.deepEqual(t, prior)
  assert.equal(t.runs[0], success)
  assert.equal(t.runs[1], failed)
  assert.equal(new Engine(root).db.tasks[0].runs.at(-1)?.id, failed.id)
  assert.deepEqual(calls(), ['claude-0.txt', 'codex-0.txt', 'google-0.txt'])
  request()
  await done()
  assert.equal(t.runs[0].id, success.id)
  assert.equal(t.runs.at(-1)?.answer, '新答复')
  assert.equal(t.draft, prior.draft)
  assert.deepEqual(calls(), ['claude-0.txt', 'codex-0.txt', 'codex-1.txt', 'google-0.txt'])
})

test('自由讨论不继承示例文件、黑板或写入权限，独立保存，重启后仍能切回', async (ctx) => {
  const { e, t, root, disk, stdin } = scenario(ctx, { codex: [{ answer: '讨论完成' }] })
  const original = t.draft
  e.handle({ action: 'talk', id: t.id })
  const chat = e.db.tasks[0]
  assert(e.db.projects.find((p) => p.id === chat.pid)?.discussion)
  assert.notEqual(chat.pid, t.pid)
  assert(!chat.branch && !chat.board && !chat.ref && !chat.draft)
  e.handle({ action: 'talk' })
  assert.equal(e.db.tasks.length, 2)
  const id = chat.id
  for (const action of [
    'ref',
    'addRefs',
    'access',
    'convert',
    'location',
    'includeDiff',
    'test',
  ])
    assert.throws(() => e.handle({ action, id, value: 'write' }), /自由讨论/)
  fs.writeFileSync(path.join(chat.dir, 'AGENTS.md'), '不可读取')
  fs.writeFileSync(path.join(chat.dir, 'index.html'), '不可打开')
  const d = e.detail(chat)
  assert(!d.rules?.length && !d.page && !d.changes.length)
  const message = '实现这个功能我该怎么做？'
  e.handle({ action: 'draft', id, value: message })
  e.handle({ action: 'send', id, value: message, version: hash(d.context) })
  await until(() => !e.stops.has(id), '讨论未完成')
  assert.equal(chat.runs[0].answer, '讨论完成')
  assert.equal(chat.runs[0].mode, '讨论')
  assert(disk('codex-0').args.includes('read-only'))
  assert.equal(path.dirname(disk('codex-0').cwd), path.join(root, 'requests'))
  assert.doesNotMatch(stdin('codex-0'), /rotation\.ts|冷却|不可读取|不可打开/)
  e.handle({ action: 'draft', id, value: '独立草稿' })
  e.handle({ action: 'quick', id })
  assert.notEqual(e.db.current, id)
  assert.notEqual(e.db.tasks[0].dir, chat.dir)
  const saved = new Engine(root)
  assert.equal(saved.db.tasks.find((x) => x.id === id)?.draft, '独立草稿')
  assert.equal(saved.db.tasks.find((x) => x.id === t.id)?.draft, original)
})

test('调度响应限定模型、数量和唯一依赖，普通 JSON 和文本不触发派发', () => {
  assert.equal(readPlan('{"answer":"你好"}'), undefined)
  assert.equal(readPlan('例如 ' + plan(step('a', 'codex')).answer), undefined)
  for (const invalid of [
    '{"dispatch":[',
    plan().answer,
    plan(step('x', 'google'), step('x', 'codex')).answer,
    plan(step('x', 'google'), step('use', 'codex', 'x', 'x')).answer,
    plan(...Array.from({ length: 9 }, (_, i) => step(String(i), 'claude'))).answer,
    JSON.stringify({ dispatch: [{ ...step('x', 'google'), provider: 'unknown' }] }),
  ])
    assert.throws(() => readPlan(invalid))
  const jobs = readPlan(
    plan(
      step('c', 'codex', 'b'),
      step('b', 'claude', 'a'),
      step('a', 'google'),
      step('d', 'google'),
    ).answer,
  )!
  const result = jobs.find((j) => j.id === 'c')!
  assert.deepEqual(
    predecessors(jobs, result).map((j) => j.id),
    ['a', 'b'],
  )
})

test('由当前型号直接回答，提到其他模型不触发额外调用', async (ctx) => {
  const { t, send, done, calls, release } = scenario(
    ctx,
    { claude: [{ answer: '示例而已', partial: '示例', gate: 'complete' }] },
    'claude',
  )
  send('Claude 设计页面、Google 做测试、GPT 审阅，这句话通顺吗？')
  assert(t.runs[0].planning)
  await until(() => t.runs[0].preview === '示例', '未收到正文，或混入内部推理')
  assert.equal(t.runs[0].state, '执行中')
  release('complete')
  await done()
  assert.deepEqual(calls(), ['claude-0.txt'])
  assert.equal(t.runs.length, 1)
  assert.equal(t.runs[0].answer, '示例而已')
  assert.equal(t.runs[0].state, '已完成')
  assert(!t.runs[0].preview)
})

test('由当前模型决定分工，先等待两个真实进程同时就绪，再按依赖从磁盘读取并整合实际改动', async (ctx) => {
  const { t, e, disk, send, act, called, calls, release, stdin, done } = scenario(
    ctx,
    {
      // The dependent step deliberately appears first in the model's output.
      claude: [
        plan(
          step('join', 'claude', 'amount', 'fee'),
          step('amount', 'google'),
          step('fee', 'codex'),
        ),
        file('src/value.js', 'export default 2\n'),
      ],
      google: [file('src/value.js', 'export default 1\n', 'release-amount')],
      codex: [file('src/fee.js', 'export default 7\n', 'release-fee')],
    },
    'claude',
  )
  const question = '实现完整的结算模块。'
  send(question)
  act('draft', '留给下一轮')
  await until(() => called('google-0') && called('codex-0'), '两个独立步骤没有同时启动')
  assert(e.stops.has(t.id))
  assert.equal(t.runs.filter((r) => r.state === '执行中').length, 2)
  assert(!called('claude-1'))
  assert(stdin('claude-0').includes(question))
  release('release-amount')
  await until(
    () => t.runs.some((r) => r.provider === 'google' && r.state === '已完成'),
    '金额计算没有按时完成',
  )
  assert(!called('claude-1'))
  assert(e.stops.has(t.id))
  release('release-fee')
  await done()
  assert.deepEqual(calls(), ['claude-0.txt', 'claude-1.txt', 'codex-0.txt', 'google-0.txt'])
  assert.equal(t.runs.length, 3)
  assert(t.runs.every((r) => r.state === '已完成' && r.dispatch?.message === question))
  assert(t.runs.every((r) => r.dispatch?.planner?.provider === 'claude'))
  assert.equal(new Set(t.runs.map((r) => r.dispatch?.id)).size, 1)
  assert(!stdin('google-0').includes('export default 7'))
  assert(!stdin('codex-0').includes('export default 1'))
  assert.equal(disk('claude-1').cwd, t.dir)
  assert.notEqual(disk('google-0').cwd, disk('codex-0').cwd)
  assert.equal(disk('claude-1').files['src/value.js'], 'export default 1\n')
  assert.equal(disk('claude-1').files['src/fee.js'], 'export default 7\n')
  assert.equal(
    disk('google-0').files['rotation.ts'],
    fs.readFileSync(path.join(t.dir, 'rotation.ts'), 'utf8'),
  )
  assert(!stdin('claude-1').includes('export default 7'))
  assert(!stdin('claude-1').includes('留给下一轮'))
  assert.equal(t.draft, '留给下一轮')
  const target = path.join(t.dir, 'src/value.js')
  assert(!t.proposal)
  assert.equal(git(t.dir, 'diff', '--cached'), '')
  assert.equal(git(t.dir, 'worktree', 'list').trim().split('\n').length, 2)
  assert.equal(fs.readFileSync(target, 'utf8'), 'export default 2\n')
  assert.equal(fs.readFileSync(path.join(t.dir, 'src/fee.js'), 'utf8'), 'export default 7\n')
  assert(e.detail(t).log.includes(question))
  assert(!e.detail(t).log.includes('尚未写入'))
})

test('就绪的后继不等无关慢任务，未全部完成前不能写入或启动新一轮', async (ctx) => {
  const { e, t, send, act, called, disk, release, done } = scenario(ctx, {
    codex: [
      plan(step('slow', 'claude'), step('fast', 'google'), step('use', 'codex', 'fast')),
      file('result.js', 'export default 3'),
    ],
    claude: [file('slow.js', 'export default 1', 'slow-gate')],
    google: [file('fast.js', 'export default 2')],
  })
  send('整合计算和文档')
  await until(
    () =>
      called('claude-0') &&
      t.runs.some((r) => r.provider === 'codex' && r.dispatch && r.state === '已完成'),
    '后继被无关任务阻塞',
  )
  assert.equal(disk('codex-1').files['fast.js'], 'export default 2')
  assert(e.stops.has(t.id))
  assert.equal(status(t), '执行中')
  assert(!t.proposal)
  assert.throws(() => act('send'))
  release('slow-gate')
  await done()
  assert.deepEqual(t.runs.flatMap((r) => r.files || []).sort(), ['fast.js', 'result.js', 'slow.js'])
  assert(fs.existsSync(path.join(t.dir, 'result.js')))
})

test('并行新增同名文件且内容不同，保留各自差异，不自动接力', async (ctx) => {
  const { t, send, done, calls } = scenario(ctx, {
    codex: [plan(step('a', 'claude'), step('b', 'google'))],
    claude: [file('entry.js', 'const value = 1')],
    google: [file('entry.js', 'const value = 2')],
  })
  send('完善入口')
  await done()
  assert.deepEqual(calls(), ['claude-0.txt', 'codex-0.txt', 'google-0.txt'])
  assert(t.runs.some((r) => r.state === '失败'))
  assert(!t.proposal)
  assert(!fs.existsSync(path.join(t.dir, 'entry.js')))
  assert(t.runs.every((r) => r.isolated && r.files?.includes('entry.js')))
})

test('循环依赖或不存在的依赖必须在派发前拒绝', async (ctx) => {
  const { t, send, calls, done } = scenario(ctx, {
    codex: [
      plan(step('a', 'claude', 'b'), step('b', 'google', 'a')),
      plan(step('ok', 'claude'), step('b', 'google', 'unknown')),
    ],
  })
  for (const prompt of ['帮我分工', '再来一次']) {
    send(prompt)
    await done()
    assert.equal(t.runs.at(-1)?.state, '失败')
    assert.equal(t.draft, prompt)
    assert(!t.proposal)
  }
  assert.deepEqual(calls(), ['codex-0.txt', 'codex-1.txt'])
})

test('调度协议不显示为答复，子模型的嵌套调度无效', async (ctx) => {
  const { t, e, send, calls, done } = scenario(ctx, {
    codex: [{ ...plan(step('x', 'claude')), partial: '{"dispatch":[' }],
    claude: [{ ...plan(step('y', 'google')), partial: '{"dispatch":[' }],
  })
  const previews: string[] = []
  const prior = e.notify
  e.notify = () => {
    previews.push(...t.runs.map((r) => r.preview || r.answer))
    prior()
  }
  send('请让另一个模型帮忙')
  await done()
  assert.deepEqual(calls(), ['claude-0.txt', 'codex-0.txt'])
  assert(previews.length > 0)
  assert(!previews.some((text) => text.includes('dispatch')))
  assert.equal(t.runs.at(-1)?.state, '失败')
})

test('子步骤失败不调用其后继，未输入新内容时恢复原始请求', async (ctx) => {
  const { t, send, done, calls } = scenario(ctx, {
    codex: [plan(step('a', 'claude'), step('b', 'google', 'a'))],
    claude: [{ answer: '', fail: true }],
  })
  const prompt = '请检查并总结'
  send(prompt)
  await done()
  assert.deepEqual(calls(), ['claude-0.txt', 'codex-0.txt'])
  assert(t.runs.some((r) => r.state === '失败'))
  assert.equal(t.draft, prompt)
})

test('停止同一轮所有并发进程，保留下轮草稿，禁止启动后继', async (ctx) => {
  const { t, e, root, send, act, done, called } = scenario(ctx, {
    codex: [plan(step('a', 'claude'), step('b', 'google'), step('c', 'codex', 'a', 'b'))],
    claude: [{ answer: 'first', gate: 'wait', partial: 'first' }],
    google: [{ answer: 'second', gate: 'wait' }],
  })
  send('帮我想两个主意')
  await until(() => t.runs.some((r) => r.preview === 'first') && called('google-0'), '未并行启动')
  act('draft', '保留下轮草稿')
  // Replay the exact persisted snapshot elsewhere without disturbing the live owner.
  const restart = path.join(root, 'restart')
  fs.mkdirSync(restart)
  fs.copyFileSync(e.file, path.join(restart, 'state.json'))
  fs.cpSync(path.join(root, 'tasks'), path.join(restart, 'tasks'), { recursive: true })
  const recovered = new Engine(restart)
  const prior = recovered.db.tasks[0]
  assert.equal(prior.runs.length, 2)
  assert(prior.runs.every((r) => r.state === '已中断' && !r.preview && !r.planning))
  assert.equal(prior.draft, '保留下轮草稿')
  assert.equal(recovered.stops.size, 0)
  act('stop')
  await done()
  assert.equal(t.runs.filter((r) => r.state === '已中断').length, 2)
  assert(!called('codex-1'))
  assert.equal(t.draft, '保留下轮草稿')
})

test('仅当前模型模式不派发，失败后恢复的图片不与后续草稿共享可变数组', async (ctx) => {
  const { t, root, send, done, act, calls } = scenario(ctx, {
    codex: [plan(step('a', 'claude'), step('b', 'google')), { answer: '', fail: true }],
  })
  act('single', 'yes')
  send('Claude 和 Google 说句话')
  await done()
  assert.deepEqual(calls(), ['codex-0.txt'])
  const png =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  act('attach', png)
  const key = t.attachments![0].src
  send('看这张图')
  await done()
  assert.equal(t.runs.at(-1)?.state, '失败')
  assert.equal(t.attachments?.[0].src, key)
  act('attach', png)
  const newKey = t.attachments![1].src
  assert.equal(t.runs.at(-1)?.attachments?.length, 1)
  act('detach', key)
  act('detach', newKey)
  assert.equal(loadImage(root, key), png)
  assert.throws(() => loadImage(root, newKey))
  assert.throws(() => act('attach', 'data:text/html;base64,AA=='))
})

test('单步重试跳过成功步骤，将更新后的依赖写入工作树供后继读取', async (ctx) => {
  const { t, e, send, act, done, calls, disk } = scenario(ctx, {
    codex: [
      plan(step('base', 'claude'), step('fix', 'google', 'base'), step('test', 'codex', 'fix')),
      file('value.test.js', 'assert.equal(value, 2)\n'),
    ],
    claude: [file('value.js', 'export default 1\n')],
    google: [{ answer: '', fail: true }, file('value.js', 'export default 2\n')],
  })
  const message = '创建函数，修正返回值，再补相应的断言'
  send(message)
  await done()
  const [first, failed] = t.runs
  const group = first.dispatch!.id
  assert.equal(first.state, '已完成')
  assert.equal(failed.state, '失败')
  assert.equal(t.draft, message)
  assert(!t.proposal)
  act('retry', group, hash(e.detail(t).context))
  await done()
  assert.deepEqual(calls(), [
    'claude-0.txt',
    'codex-0.txt',
    'codex-1.txt',
    'google-0.txt',
    'google-1.txt',
  ])
  assert.equal(t.runs.length, 3)
  assert.equal(t.runs[0].id, first.id)
  assert(!t.runs.some((r) => r.id === failed.id))
  assert(t.runs.every((r) => r.state === '已完成'))
  assert.equal(t.draft, '')
  assert.equal(disk('google-1').files['value.js'], 'export default 1\n')
  assert.equal(disk('codex-1').files['value.js'], 'export default 2\n')
  assert(!t.proposal)
  const target = path.join(t.dir, 'value.js')
  assert.equal(fs.readFileSync(target, 'utf8'), 'export default 2\n')
  assert.throws(() => act('retry', group, hash(e.detail(t).context)))
})

test('重启后重试仍可使用已完成的工作树改动，无须重复调用规划和已完成模型', async (ctx) => {
  const { t, root, send, done, calls, disk } = scenario(ctx, {
    codex: [plan(step('base', 'claude'), step('consumer', 'google', 'base'))],
    claude: [file('api.js', 'export const rate = 8\n')],
    google: [{ answer: '', fail: true }, file('README.md', 'rate = 8\n')],
  })
  send('创建接口并说明用法')
  await done()
  const successful = t.runs[0].id
  const restarted = new Engine(root)
  const task = restarted.db.tasks[0]
  restarted.handle({
    action: 'retry',
    id: task.id,
    value: task.runs[0].dispatch!.id,
    version: hash(restarted.detail(task).context),
  })
  await until(() => !restarted.stops.has(task.id), '重试未完成')
  assert.deepEqual(calls(), ['claude-0.txt', 'codex-0.txt', 'google-0.txt', 'google-1.txt'])
  assert.equal(task.runs[0].id, successful)
  assert.equal(task.runs.length, 2)
  assert(task.runs.every((r) => r.state === '已完成'))
  assert.equal(disk('google-1').files['api.js'], 'export const rate = 8\n')
  assert.deepEqual(task.runs.flatMap((r) => r.files).sort(), ['README.md', 'api.js'])
  assert.equal(task.draft, '')
})

test('引用文件或任务上下文变化后禁止直接重试，保留现场', async (ctx) => {
  const { t, e, send, act, done, calls } = scenario(ctx, {
    codex: [plan(step('base', 'claude'), step('review', 'google', 'base'))],
    claude: [file('value.js', 'export default 1\n')],
    google: [{ answer: '', fail: true }],
  })
  const message = '创建文件再做检查'
  send(message)
  await done()
  const group = t.runs[0].dispatch!.id
  const originalRuns = t.runs.map((r) => r.id)
  const retry = () => act('retry', group, hash(e.detail(t).context))
  const source = path.join(t.dir, 'rotation.ts')
  const original = fs.readFileSync(source)
  fs.appendFileSync(source, '// external edit\n')
  assert.throws(retry)
  fs.writeFileSync(source, original)
  act('board', '更新后的任务约束')
  assert.throws(retry)
  assert.equal(t.draft, message)
  assert.deepEqual(
    t.runs.map((r) => r.id),
    originalRuns,
  )
  assert.deepEqual(calls(), ['claude-0.txt', 'codex-0.txt', 'google-0.txt'])
  assert(!e.stops.has(t.id))
  assert(!t.proposal)
})

test('重试只使用保存的请求，下一条草稿独立，成功步骤只运行一次', async (ctx) => {
  const { t, e, send, act, done, calls, stdin } = scenario(ctx, {
    codex: [plan(step('base', 'claude'), step('review', 'google', 'base'))],
    claude: [file('value.js', 'export default 1\n')],
    google: [{ answer: '', fail: true }, { answer: '复核完成' }],
  })
  send('创建文件再做检查')
  act('draft', '保留下一条消息')
  await done()
  act('retry', t.runs[0].dispatch!.id, hash(e.detail(t).context))
  await done()
  assert.equal(t.draft, '保留下一条消息')
  assert.equal(t.runs.at(-1)?.state, '已完成')
  assert.match(stdin('google-1'), /创建文件再做检查/)
  assert.doesNotMatch(stdin('google-1'), /保留下一条消息/)
  assert.deepEqual(calls(), ['claude-0.txt', 'codex-0.txt', 'google-0.txt', 'google-1.txt'])
})

test('已有分支模糊请求只读，手动写入仅一轮，只读锁和单模型跟随任务', async (ctx) => {
  const { t, e, send, act, done, disk, root } = scenario(ctx, {
    codex: Array.from({ length: 5 }, () => ({ answer: 'OK' })),
  })
  act('single', 'yes')
  for (const [i, msg, access] of [
    [0, '梳理下当前我们开发进度如何', 'read-only'],
    [1, '按刚才说的来', 'workspace-write'],
    [2, '先给我讲讲方案，暂时不要动代码', 'read-only'],
    [3, '修改代码', 'read-only'],
    [4, '重构登录页', 'read-only'],
  ] as const) {
    if (i === 1) act('access', 'write')
    if (i === 3) act('access', 'read')
    send(msg)
    await done()
    assert(disk('codex-' + i).args.includes(access))
    assert(t.single)
  }
  assert.equal(new Engine(root).db.tasks[0].single, true)
  act('quick')
  assert(!e.db.tasks[0].single)
})

test('只读 CLI 意外写文件时停止后续步骤并保留现场', async (ctx) => {
  const { t, send, done, calls } = scenario(ctx, {
    codex: [plan(step('a', 'claude'), step('b', 'google', 'a'))],
    claude: [file('unexpected.txt', 'note')],
    google: [{ answer: '不应执行' }],
  })
  send('只读，检查文件')
  await done()
  assert.equal(t.runs[0].state, '失败')
  assert.match(t.runs[0].error || '', /只读工作树/)
  assert.deepEqual(calls(), ['claude-0.txt', 'codex-0.txt'])
  assert(fs.existsSync(path.join(t.dir, 'unexpected.txt')))
})

test('三路独立任务限并发二，空出位置就继续', async (ctx) => {
  const { send, done, called, release, calls } = scenario(ctx, {
    codex: [plan(step('a', 'claude'), step('b', 'google'), step('c', 'codex')), { answer: '三' }],
    claude: [{ answer: '一', gate: 'a' }],
    google: [{ answer: '二', gate: 'b' }],
  })
  send('只读，分别给出意见')
  await until(() => called('claude-0') && called('google-0'), '前两步未运行')
  assert(!called('codex-1'))
  release('a')
  await until(() => called('codex-1'), '第三步没有补位')
  release('b')
  await done()
  assert.equal(calls().length, 4)
})

test('获准请教后只读回答回到提问者，后继读取最新文件', async (ctx) => {
  const implement = { ...step('implement', 'claude'), consult: ['google'] }
  const question = '分摊编号 Q17 的余数给谁？'
  const answer = '按名单顺序，前几人各多得一分。'
  const { t, send, done, calls, called, stdin, disk, release } = scenario(ctx, {
    codex: [
      plan(implement, step('verify', 'codex', 'implement')),
      file('split.test.js', 'assert.equal(bonus(0, 1), 1)\n'),
    ],
    claude: [
      { answer: JSON.stringify({ ask: { provider: 'google', question } }) },
      file('split.js', 'export const bonus = (i, r) => Number(i < r)\n', 'finish-implementation'),
    ],
    google: [{ answer, gate: 'answer-question' }],
  })
  send('实现余数分配并补测试，遇到疑问可请教同事')
  await until(() => called('google-0'), '没有发出约定的咨询')
  assert(stdin('google-0').includes(question))
  assert(disk('claude-0').args.includes('dontAsk'))
  assert(!disk('google-0').args.includes('accept-edits'))
  assert(!called('claude-1') && !called('codex-1'))
  release('answer-question')
  await until(() => called('claude-1'), '回答没有送回提问者')
  assert(stdin('claude-1').includes(question))
  assert(stdin('claude-1').includes(answer))
  assert(disk('claude-1').args.includes('acceptEdits'))
  assert(stdin('claude-1').includes(implement.instruction))
  assert(!called('codex-1'))
  assert(!t.proposal)
  release('finish-implementation')
  await done()
  assert.deepEqual(calls(), [
    'claude-0.txt',
    'claude-1.txt',
    'codex-0.txt',
    'codex-1.txt',
    'google-0.txt',
  ])
  assert(disk('codex-1').files['split.js'].includes('export const bonus'))
  assert(t.runs.every((r) => r.state === '已完成'))
  assert.deepEqual(t.runs.flatMap((r) => r.files || []).sort(), ['split.js', 'split.test.js'])
})

test('子步骤不得越过咨询名单调用其他模型或继续后继', async (ctx) => {
  const implement = { ...step('implement', 'claude'), consult: ['codex'] }
  const { t, send, done, calls } = scenario(ctx, {
    codex: [plan(implement, step('verify', 'codex', 'implement'))],
    claude: [{ answer: JSON.stringify({ ask: { provider: 'google', question: '应如何分摊？' } }) }],
  })
  send('实现分配，再做检查')
  await done()
  assert.deepEqual(calls(), ['claude-0.txt', 'codex-0.txt'])
  assert(t.runs.some((r) => r.provider === 'claude' && r.state === '失败'))
  assert(!t.proposal)
})

test('只依据磁盘差异，不把模型回复误作文件或验证通过', async (ctx) => {
  const { send, done, t } = scenario(
    ctx,
    {
      google: [
        { answer: '{"summary":"测试通过","files":[{"path":"surprise.js","content":"code"}]}' },
      ],
    },
    'google',
  )
  send('看看文件')
  await done()
  assert(!t.proposal && !t.test)
  assert.equal(t.runs[0].mode, '审阅')
  assert.deepEqual(t.runs[0].files ?? [], [])
  assert(!fs.existsSync(path.join(t.dir, 'surprise.js')))
})

test('并行期间人工修改文件，保留人工内容、禁止自动汇入', async (ctx) => {
  const { t, send, done, called, release } = scenario(ctx, {
    codex: [plan(step('a', 'claude'), step('b', 'google'))],
    claude: [file('a.js', 'aaa', 'go')],
    google: [file('b.js', 'bbb', 'go')],
  })
  send('改两个文件')
  await until(() => called('claude-0') && called('google-0'), '未启动')
  const manual = path.join(t.dir, 'a.js')
  fs.writeFileSync(manual, 'manual')
  release('go')
  await done()
  assert(t.runs.some((r) => r.state === '失败'))
  assert.equal(fs.readFileSync(manual, 'utf8'), 'manual')
  assert(!fs.existsSync(path.join(t.dir, 'b.js')))
})

test('同一项目快捷新对话，保留上一个任务的草稿和选择，不复制上下文', async (ctx) => {
  const { e, t, act } = scenario(ctx, {}, 'claude')
  act('draft', '保留')
  act('quick')
  const next = e.db.tasks.find((x) => x.id === e.db.current)!
  assert.notEqual(next.id, t.id)
  assert.equal(next.pid, t.pid)
  assert.equal(next.provider, 'claude')
  assert(!('mode' in next))
  assert.equal(t.draft, '保留')
  assert(!next.draft && !next.runs.length && !next.branch)
  act('quick')
  assert.equal(e.db.current, next.id)
})

test('不能省略咨询直接交付，也不能安排注定超限的咨询', async (ctx) => {
  const job = { ...step('x', 'google'), consult: ['claude'] }
  assert.throws(
    () =>
      readPlan(plan(job, ...Array.from({ length: 6 }, (_, i) => step('y' + i, 'claude'))).answer),
    /8 步/,
  )
  const { t, send, done, calls } = scenario(ctx, {
    codex: [plan(job)],
    google: [file('x.js', 'unverified')],
  })
  send('请先咨询再做')
  await done()
  assert(!t.proposal)
  assert.equal(t.runs[0].state, '失败')
  assert.match(t.runs[0].error || '', /咨询/)
  assert.deepEqual(calls(), ['codex-0.txt', 'google-0.txt'])
})

test('原生修改可以删除已引用的文件，自动移除失效引用，下一轮仍能继续', async (ctx) => {
  const { t, e, send, done, disk } = scenario(ctx, {
    codex: [{ answer: '已删除', remove: 'rotation.ts' }, file('.gitignore', 'dist/\n')],
  })
  assert.equal(t.ref, 'rotation.ts')
  send('删除旧文件')
  await done()
  assert.equal(t.runs[0].state, '已完成')
  assert.equal(disk('codex-0').cwd, t.dir)
  assert.equal(e.detail(t).warning, '')
  assert.equal(e.detail(t).changes[0].kind, 'D')
  assert.equal(t.ref, '')
  send('忽略构建目录')
  await done()
  assert.equal(t.runs[1].state, '已完成')
  assert.equal(e.detail(t).changes.find((x) => x.path === '.gitignore')?.kind, 'A')
})
test('并行步骤失败后重启工作台，未汇入的成功改动能被后继读取', async (ctx) => {
  const { root, t, send, done, disk, calls, release } = scenario(ctx, {
    codex: [
      plan(step('a', 'claude'), step('b', 'google'), step('integrate', 'codex', 'a', 'b')),
      file('result.txt', 'ok\n'),
    ],
    claude: [file('value.js', 'export default 1\n')],
    google: [
      { ...file('api.js', 'bad\n', 'fail'), fail: true },
      file('api.js', 'export default 2\n'),
    ],
  })
  send('一起实现并整合')
  await until(() => t.runs[0]?.state === '已完成' && !!t.runs[0]?.isolated, '未观察到独立改动')
  release('fail')
  await done()
  assert(!fs.existsSync(path.join(t.dir, 'value.js')))
  assert(!fs.existsSync(path.join(t.dir, 'api.js')))
  const again = new Engine(root)
  const task = again.db.tasks[0]
  again.handle({
    action: 'retry',
    id: t.id,
    value: task.runs[0].dispatch!.id,
    version: hash(again.detail(task).context),
  })
  await until(() => !again.stops.has(task.id), '重试未结束')
  assert.deepEqual(calls(), [
    'claude-0.txt',
    'codex-0.txt',
    'codex-1.txt',
    'google-0.txt',
    'google-1.txt',
  ])
  assert.equal(disk('codex-1').files['value.js'], 'export default 1\n')
  assert.equal(disk('codex-1').files['api.js'], 'export default 2\n')
  assert(task.runs.every((r) => !r.isolated && r.state === '已完成'))
  assert(!again.detail(task).context.includes('此步的改动未合入'))
  assert.equal(git(t.dir, 'diff', '--cached'), '')
})
test('直接修改后进程报错，保留实际文件、可查差异，无虚假的通过记录', async (ctx) => {
  const { e, t, send, done } = scenario(ctx, {
    codex: [{ ...file('api.js', 'partial\n'), fail: true }],
  })
  send('写入后中断')
  await done()
  const r = t.runs[0]
  assert.equal(r.state, '失败')
  assert.equal(fs.readFileSync(path.join(t.dir, 'api.js'), 'utf8'), 'partial\n')
  assert.match(e.inspect(r.id).changes[r.id][0].diff, /\+partial/)
  assert(!t.test)
  assert(!t.proposal)
})

test('单一输入框只在明确要求时锁定只读，局部排除不影响其他修改', async (ctx) => {
  const { t, send, done, calls, disk } = scenario(ctx, {
    codex: [{ answer: '无改动' }, { answer: '检查完成' }, file('README.md', 'OK\n')],
  })
  send('只读，解释 rotation.ts')
  await done()
  assert(disk('codex-0').args.includes('read-only'))
  assert.equal(disk('codex-0').cwd, t.dir)
  send('先评审，请不要修改任何文件。')
  await done()
  assert(disk('codex-1').args.includes('read-only'))
  send('不要修改 package.json，调整 README.md')
  await done()
  assert(disk('codex-2').args.includes('workspace-write'))
  assert.equal(fs.readFileSync(path.join(t.dir, 'README.md'), 'utf8'), 'OK\n')
  assert.equal(calls().length, 3)
})
test('快捷提问不创建分支，首次开发才建立独立分支，不影响原目录', async (ctx) => {
  const { e, act, disk, calls } = scenario(ctx, {
    codex: [{ answer: '说明' }, { answer: '已解释' }, file('answer.txt', '42')],
  })
  act('quick')
  const t = e.db.tasks.find((x) => x.id === e.db.current)!
  assert(!t.branch)
  const origin = t.dir
  const send = async (value: string) => {
    e.handle({ id: t.id, action: 'draft', value })
    e.handle({ id: t.id, action: 'send', value, version: hash(e.detail(t).context) })
    await until(() => !e.stops.has(t.id), '对话未结束')
  }
  await send('解释下这个项目')
  assert(!t.branch && t.dir === origin)
  assert.equal(disk('codex-0').cwd, origin)
  assert(disk('codex-0').args.includes('read-only'))
  fs.writeFileSync(path.join(t.dir, 'ok.test.mjs'), "throw Error('不应在追问时执行')\n")
  await send('这个项目使用什么测试框架？')
  assert(!t.branch && t.dir === origin)
  assert(!t.test)
  fs.unlinkSync(path.join(t.dir, 'ok.test.mjs'))
  await send('新建 answer.txt')
  assert(t.branch && t.dir !== origin)
  assert.equal(disk('codex-2').cwd, t.dir)
  assert.equal(calls().length, 3)
  assert(!fs.existsSync(path.join(origin, 'answer.txt')))
  assert.equal(fs.readFileSync(path.join(t.dir, 'answer.txt'), 'utf8'), '42')
})

test('整轮明确只读不因提到多个模型、提及实现或局部只读而扩大写入权限', () => {
  assert(restrictEdits('只读，Claude 实现的模块由 GPT 来评审'))
  assert(restrictEdits('只读，Claude实现的功能请谷歌评审'))
  assert(restrictEdits('只读看看这段代码'))
  assert(restrictEdits('只读模式检查这个项目'))
  assert(!restrictEdits('只读文件系统下请修复测试'))
  assert(!restrictEdits('Claude 实现，Google 只分析风险，不要修改文件'))
  assert(restrictEdits('Google 评审这个实现，不要修改任何文件'))
  assert(restrictEdits('让 Claude 和 Google 评审，别改代码'))
  assert(!restrictEdits('Claude 实现支付，Google 只负责评审，别改代码'))
})

test('点名模型等其他人完成后只读，逗号不应把并行开发也变成只读', () => {
  assert(
    !restrictEdits(
      'Codex 只修改实现。Claude 补测试。Google 等两人完成后，只读打开以上两个最新文件',
    ),
  )
  assert(!restrictEdits('Claude 开发，GPT 在前面完成后，只读核对最新内容'))
  assert(restrictEdits('只读，Claude 修改的文件由 Google 等两人完成后，只读核对'))
  assert(restrictEdits('Claude 修改的文件交给 Google。只读检查'))
  assert(restrictEdits('Claude 开发，Google 等待。只读，不改动'))
})

test('混合任务里每一步单独限制写入，评审看到已完成的改动，咨询不使用写工具', async (ctx) => {
  const { t, disk, send, done } = scenario(ctx, {
    codex: [
      plan(
        { ...step('implementation', 'claude'), files: ['value.js'] },
        { ...step('review', 'google', 'implementation'), readonly: true },
        { ...step('inspect', 'codex', 'implementation'), instruction: '只读，复核金额' },
      ),
      { answer: '看过了' },
    ],
    claude: [file('value.js', 'export default 12')],
    google: [{ answer: '金额正确' }],
  })
  send('Claude 实现支付，Google 只做 Review，别改代码，GPT 只读检查')
  await done()
  assert.equal(t.runs.length, 3)
  assert(t.runs.every((r) => r.state === '已完成'))
  assert(disk('claude-0').args.includes('acceptEdits'))
  assert(!disk('google-0').args.includes('accept-edits'))
  assert(disk('google-0').args.some((arg: string) => arg.includes('write_file(*)')))
  assert(disk('codex-1').args.includes('read-only'))
  for (const provider of ['google-0', 'codex-1']) {
    assert.equal(disk(provider).files['value.js'], 'export default 12')
    assert.equal(disk(provider).cwd, t.dir)
  }
  assert.deepEqual(
    t.runs.map((r) => r.mode),
    ['修改', '审阅', '审阅'],
  )
})

test('独立一路失败时保留兄弟链的成果，按指令改派失败步骤后只补缺失工作', async (ctx) => {
  const { e, t, disk, send, done, called, release, calls } = scenario(ctx, {
    codex: [
      plan(
        step('failed', 'google'),
        step('slow', 'claude'),
        step('use', 'codex', 'slow'),
        step('blocked', 'google', 'failed', 'use'),
      ),
      file('fast.js', '2'),
      file('api.js', 'fixed'),
    ],
    google: [{ answer: '', gate: 'rate-limit', fail: true }, file('result.txt', 'done')],
    claude: [file('value.js', '1', 'wait')],
  })
  send('分别处理两个模块，再做整合')
  await until(() => called('google-0') && called('claude-0'), '未并行启动')
  release('rate-limit')
  await until(() => t.runs[0].state === '失败', '没有记录失败')
  release('wait')
  await done()
  assert.equal(t.runs[1].state, '已完成')
  assert.equal(t.runs[2].state, '已完成')
  assert(!called('google-1'))
  assert(!fs.existsSync(path.join(t.dir, 'value.js')))
  const failed = t.runs[0],
    good = t.runs[1].id
  const retry = {
    action: 'retry',
    id: t.id,
    value: failed.dispatch!.id,
    version: hash(e.detail(t).context),
    provider: 'codex' as const,
  }
  assert.throws(() => e.handle({ ...retry, step: good }))
  e.handle({ ...retry, step: failed.id })
  await done()
  assert.deepEqual(calls(), [
    'claude-0.txt',
    'codex-0.txt',
    'codex-1.txt',
    'codex-2.txt',
    'google-0.txt',
    'google-1.txt',
  ])
  assert(t.runs.every((r) => r.state === '已完成'))
  assert(t.runs.some((r) => r.id === good))
  assert(t.runs.every((r) => r.dispatch?.steps[0].provider === 'codex'))
  assert.equal(disk('google-1').files['value.js'], '1')
  assert.equal(disk('google-1').files['api.js'], 'fixed')
  assert.equal(disk('google-1').files['fast.js'], '2')
})

const rotation = (count: number, limit: number) =>
  `const count = ${count}\n// 保留用户已有的修改\nconst limit = ${limit}\n`

// Deliberately finish in reverse plan order, starting from an uncommitted edit.
async function sameFileRace(ctx: TestContext, second: string, ...retries: Reply[]) {
  const run = scenario(ctx, {
    codex: [
      plan(
        { ...step('b', 'google'), files: ['rotation.ts'] },
        { ...step('a', 'claude'), files: ['rotation.ts'] },
        { ...step('check', 'codex', 'a', 'b'), readonly: true },
      ),
      { answer: '检查完成' },
    ],
    claude: [file('rotation.ts', rotation(2, 10), 'first')],
    google: [file('rotation.ts', second, 'second'), ...retries],
  })
  const { t, send, called, release } = run
  const source = path.join(t.dir, 'rotation.ts')
  fs.writeFileSync(source, rotation(1, 10))
  send('一起完善 rotation.ts 中的计算')
  await until(() => called('google-0') && called('claude-0'), '同文件任务没有并行启动')
  const first = t.runs.find((r) => r.provider === 'claude')!
  const secondId = t.runs.find((r) => r.provider === 'google')!.id
  release('first')
  await until(() => first.state === '已完成', '未保存先完成的步骤')
  assert(!called('codex-1'))
  release('second')
  return { ...run, source, first, secondId }
}

test('同文件不同区域直接合并，只读后继读取两个改动，不额外调用模型', async (ctx) => {
  const { t, disk, done, calls, source } = await sameFileRace(ctx, rotation(1, 20))
  await done()
  assert.deepEqual(calls(), ['claude-0.txt', 'codex-0.txt', 'codex-1.txt', 'google-0.txt'])
  assert.notEqual(disk('claude-0').cwd, disk('google-0').cwd)
  for (const name of ['claude-0', 'google-0'])
    assert.equal(disk(name).files['rotation.ts'], rotation(1, 10))
  assert.deepEqual(
    t.runs.flatMap((r) => r.mergedFiles || []),
    ['rotation.ts'],
  )
  assert(t.runs.every((r) => r.state === '已完成' && !r.recovery))
  assert(disk('codex-1').args.includes('read-only'))
  assert.equal(disk('codex-1').files['rotation.ts'], rotation(2, 20))
  assert.equal(fs.readFileSync(source, 'utf8'), rotation(2, 20))
  assert.equal(git(t.dir, 'diff', '--cached'), '')
})

test('仅依赖一方的后继读取自己的上游，继续修改时不覆盖另一方的改动', async (ctx) => {
  const { t, send, done, disk, called, release, calls } = scenario(ctx, {
    codex: [
      plan(step('a', 'claude'), step('b', 'google'), step('extend', 'codex', 'b')),
      file('rotation.ts', rotation(1, 30)),
    ],
    claude: [file('rotation.ts', rotation(2, 10))],
    google: [file('rotation.ts', rotation(1, 20), 'continue')],
  })
  const source = path.join(t.dir, 'rotation.ts')
  fs.writeFileSync(source, rotation(1, 10))
  send('为计算模块调整参数')
  await until(() => called('google-0') && t.runs[0].state === '已完成', '未保留第一路改动')
  release('continue')
  await done()
  assert.deepEqual(calls(), ['claude-0.txt', 'codex-0.txt', 'codex-1.txt', 'google-0.txt'])
  assert.equal(disk('codex-1').files['rotation.ts'], rotation(1, 20))
  assert(t.runs.every((r) => r.state === '已完成'))
  assert.equal(fs.readFileSync(source, 'utf8'), rotation(2, 30))
})

test('同一行冲突只自动接力后完成的一步，依赖和结果保持唯一', async (ctx) => {
  const { t, done, disk, calls, source, first, secondId } = await sameFileRace(
    ctx,
    rotation(3, 10),
    file('rotation.ts', rotation(4, 10)),
  )
  await done()
  assert.deepEqual(calls(), [
    'claude-0.txt',
    'codex-0.txt',
    'codex-1.txt',
    'google-0.txt',
    'google-1.txt',
  ])
  assert.equal(disk('google-1').files['rotation.ts'], rotation(2, 10))
  assert.equal(disk('codex-1').files['rotation.ts'], rotation(4, 10))
  assert.equal(fs.readFileSync(source, 'utf8'), rotation(4, 10))
  const resumed = t.runs.find((r) => r.provider === 'google')!
  assert.deepEqual(resumed.recovery, { from: secondId, files: ['rotation.ts'] })
  assert(t.runs.some((r) => r.id === first.id))
  assert(t.runs.every((r) => r.state === '已完成' && r.dispatch?.id === first.dispatch!.id))
  const ids = t.runs.map((r) => {
    const { index, steps } = r.dispatch!
    assert.deepEqual(steps.find((s) => s.id === 'b')?.after, ['a'])
    assert.equal(steps[index].provider, r.provider)
    return steps[index].id
  })
  assert.deepEqual(ids.sort(), ['a', 'b', 'check'])
})

test('自动接力失败只尝试一次，丢弃半成品，手动重试沿用成功的改动', async (ctx) => {
  const { t, e, act, done, disk, calls, source, first } = await sameFileRace(
    ctx,
    rotation(3, 10),
    { ...file('rotation.ts', '半成品'), fail: true },
    file('rotation.ts', rotation(4, 10)),
  )
  await done()
  assert.deepEqual(calls(), ['claude-0.txt', 'codex-0.txt', 'google-0.txt', 'google-1.txt'])
  assert(t.runs.some((r) => r.state === '失败' && r.recovery))
  assert.equal(fs.readFileSync(source, 'utf8'), rotation(1, 10))
  act('retry', first.dispatch!.id, hash(e.detail(t).context))
  await done()
  assert.equal(disk('google-2').files['rotation.ts'], rotation(2, 10))
  assert.equal(disk('codex-1').files['rotation.ts'], rotation(4, 10))
  assert.equal(fs.readFileSync(source, 'utf8'), rotation(4, 10))
  assert(t.runs.some((r) => r.id === first.id))
  assert(t.runs.every((r) => r.state === '已完成'))
  assert.equal(calls().length, 6)
})

test('自动接力中停止，不启动后继，不覆盖下轮草稿', async (ctx) => {
  const { t, act, done, called, calls, source } = await sameFileRace(
    ctx,
    rotation(3, 10),
    file('rotation.ts', rotation(4, 10), 'hold'),
  )
  await until(() => called('google-1'), '未开始冲突接力')
  act('draft', '下一轮继续')
  act('stop')
  await done()
  assert.deepEqual(calls(), ['claude-0.txt', 'codex-0.txt', 'google-0.txt', 'google-1.txt'])
  assert(t.runs.some((r) => r.state === '已中断' && r.recovery))
  assert.equal(t.draft, '下一轮继续')
  assert.equal(fs.readFileSync(source, 'utf8'), rotation(1, 10))
})

test('自动接力期间用户改动工作树，停止汇入且不重复调用模型', async (ctx) => {
  const { t, done, called, calls, release, source } = await sameFileRace(
    ctx,
    rotation(3, 10),
    file('rotation.ts', rotation(4, 10), 'hold'),
  )
  await until(() => called('google-1'), '未开始冲突接力')
  fs.writeFileSync(source, rotation(9, 90))
  release('hold')
  await done()
  assert.deepEqual(calls(), ['claude-0.txt', 'codex-0.txt', 'google-0.txt', 'google-1.txt'])
  assert(t.runs.some((r) => r.state === '失败'))
  assert.equal(fs.readFileSync(source, 'utf8'), rotation(9, 90))
})

test('未声明的同名新增冲突，手动重试时带入先完成的版本', async (ctx) => {
  const { e, t, disk, send, done, called, release, calls, act } = scenario(ctx, {
    codex: [
      plan(step('b', 'google'), step('a', 'claude'), step('finish', 'codex', 'a', 'b')),
      { answer: 'done' },
    ],
    google: [file('value.js', '首轮冲突', 'go'), file('value.js', '1+2')],
    claude: [file('value.js', '1')],
  })
  send('改进同一个入口')
  await until(() => called('google-0') && t.runs[1]?.state === '已完成', '未能保留完成的步骤')
  release('go')
  await done()
  assert.deepEqual(t.runs[0].conflicts, ['a'])
  assert(!fs.existsSync(path.join(t.dir, 'value.js')))
  act('retry', t.runs[0].dispatch!.id, hash(e.detail(t).context))
  await done()
  assert.equal(disk('google-1').files['value.js'], '1')
  assert.equal(fs.readFileSync(path.join(t.dir, 'value.js'), 'utf8'), '1+2')
  assert(t.runs.every((r) => r.state === '已完成'))
  assert.deepEqual(calls(), [
    'claude-0.txt',
    'codex-0.txt',
    'codex-1.txt',
    'google-0.txt',
    'google-1.txt',
  ])
})

test('分工声明允许相同路径并行，保留显式顺序，别名和父子路径排队，禁止越界', () => {
  const a = { ...step('a', 'claude'), files: ['./src/value.js'] }
  const b = { ...step('b', 'google'), files: ['src/Value.js'] }
  const c = { ...step('c', 'google'), files: ['src/other.js'] }
  const jobs = readPlan(plan(a, b, c).answer)!
  assert.deepEqual(jobs.find((j) => j.id === 'b')!.after, ['a'])
  assert.deepEqual(jobs.find((j) => j.id === 'c')!.after, [])
  const same = { ...step('same', 'google'), files: a.files }
  const parent = { ...step('parent', 'google'), files: ['src/'] }
  assert.deepEqual(readPlan(plan(a, same).answer)![1].after, [])
  assert.deepEqual(readPlan(plan(a, { ...same, after: ['a'] }).answer)![1].after, ['a'])
  assert.deepEqual(readPlan(plan(a, parent).answer)![1].after, ['a'])
  const invalid = { ...a, files: ['../outside.js'] }
  assert.throws(() => readPlan(plan(invalid).answer))
})

test('改派只读评审不会扩大权限，规划遗漏 readonly 时仍遵守点名限制', async (ctx) => {
  const { e, t, send, done, disk, calls } = scenario(ctx, {
    codex: [plan(step('write', 'claude'), step('check', 'google', 'write')), { answer: '完成' }],
    claude: [file('value.js', 'abc')],
    google: [{ answer: '', fail: true }],
  })
  send('Claude 实现模块，Google 只做对抗式 Review 别改代码')
  await done()
  const failed = t.runs[1]
  assert.equal(failed.state, '失败')
  assert.equal(failed.mode, '审阅')
  assert(!disk('google-0').args.includes('accept-edits'))
  // Simulate a pre-upgrade persisted dispatch with no per-step permission marker.
  for (const r of t.runs) delete r.dispatch!.steps[1].readonly
  e.handle({
    action: 'retry',
    id: t.id,
    value: failed.dispatch!.id,
    version: hash(e.detail(t).context),
    provider: 'codex',
    step: failed.id,
  })
  await done()
  assert.equal(t.runs[1].mode, '审阅')
  assert.equal(t.runs[1].state, '已完成')
  assert(disk('codex-1').args.includes('read-only'))
  assert.equal(disk('codex-1').files['value.js'], 'abc')
  assert.deepEqual(calls(), ['claude-0.txt', 'codex-0.txt', 'codex-1.txt', 'google-0.txt'])
})

test('取消附带差异后仍防止在外部已改动的工作树上复用旧结果', async (ctx) => {
  const { e, t, act, send, done, calls } = scenario(ctx, {
    codex: [plan(step('write', 'claude'), step('check', 'google', 'write'))],
    claude: [file('value.js', 'abc')],
    google: [{ answer: '', fail: true }],
  })
  act('includeDiff', 'no')
  send('实现接口并复核')
  await done()
  const original = e.detail(t).context
  fs.writeFileSync(path.join(t.dir, 'value.js'), 'xyz')
  assert.equal(e.detail(t).context, original)
  assert.throws(() => act('retry', t.runs[0].dispatch!.id, hash(original)), /变化/)
  assert.equal(fs.readFileSync(path.join(t.dir, 'value.js'), 'utf8'), 'xyz')
  assert.equal(calls().length, 3)
})

test('三选二的按钮保持工具顺序和下限，新出现的第三家须显式加入', () => {
  const pair: Provider[] = ['codex', 'claude']
  const target = { kind: 'compare', providers: pair } as const
  const state = recipientState(target, [...providers])
  assert.deepEqual(recipientState(target, pair).toggles, [])
  assert.deepEqual(
    state.toggles.map((t) => t.chosen),
    [true, false, true],
  )
  assert.deepEqual(
    state.toggles.map((t) => t.next),
    [undefined, providers, undefined],
  )
  assert.deepEqual(target.providers, pair)
  const all = recipientState({ kind: 'compare', providers: [...providers] }, [...providers])
  for (const { provider, next } of all.toggles) {
    assert.deepEqual(
      next,
      providers.filter((p) => p !== provider),
    )
  }
})

test('已选工具掉线时保留原接收者，只有具备两个可用工具时才提供手动替换', () => {
  const target = { kind: 'compare' as const, providers: ['google', 'claude'] as Provider[] }
  const stale = recipientState(target, ['codex', 'claude'])
  assert.deepEqual(stale.missing, ['google'])
  assert.deepEqual(stale.replacement, ['codex', 'claude'])
  assert.deepEqual(stale.toggles, [])
  assert.equal(recipientState(target, ['codex']).replacement, undefined)
  assert.deepEqual(recipientState(target, []).missing, ['google', 'claude'])
  assert.deepEqual(target.providers, ['google', 'claude'])
  const review = recipientState({ kind: 'review', providers: ['google'] }, ['codex', 'claude'])
  assert.deepEqual(review.missing, ['google'])
  assert.equal(review.replacement, undefined)
  assert.deepEqual(review.toggles, [])
})

test('分别回答只启动指定的两家，禁写且不派规划者，失败只补缺失并保留下一条草稿', async (ctx) => {
  const { t, e, send, act, done, calls, stdin, disk } = scenario(ctx, {
    google: [{ answer: '谷歌答复' }],
    claude: [{ answer: '', fail: true }, { answer: '二次成功' }],
  })
  const choose = (recipients: Provider[]) =>
    e.handle({ action: 'direct', id: t.id, value: 'compare', recipients })
  assert.throws(() => choose(['google', 'google']), /接收模型/)
  act('single', 'yes')
  assert.throws(() => choose(['google', 'claude']), /一个模型/)
  act('single', 'no')
  act('access', 'write')
  assert.throws(() => choose(['google', 'claude']), /可写/)
  act('access', 'read')
  choose(['google', 'claude'])
  const message = '请直接修改代码并实现登录'
  act('draft', message)
  assert.throws(() => act('send', message, hash(e.detail(t).context)), /接收模型/)
  assert.throws(() => act('access', 'write'), /取消/)
  assert.deepEqual(calls(), [])
  send(message)
  assert(!t.direct)
  await done()
  assert.equal(t.draft, message)
  assert.equal(t.access, 'read')
  assert.deepEqual(calls(), ['claude-0.txt', 'google-0.txt'])
  for (const r of t.runs) {
    assert.equal(r.mode, '审阅')
    assert.equal(r.dispatch?.direct?.kind, 'compare')
    assert(!r.dispatch?.planner && !r.native)
    assert(stdin(r.provider + '-0').includes(message))
  }
  assert(disk('claude-0').args.includes('dontAsk'))
  assert(disk('google-0').args.some((a: string) => a.includes('write_file(*)')))
  const id = t.runs[0].dispatch!.id
  const success = t.runs.find((r) => r.provider === 'google')!.id
  assert.equal(e.inspect(id).runs.length, 2)
  act('direct')
  act('draft', '下一条不被重试清空')
  e.db.tools.google.version = ''
  act('retry', id, hash(e.detail(t).context))
  await done()
  assert.equal(t.draft, '下一条不被重试清空')
  assert.deepEqual(calls(), ['claude-0.txt', 'claude-1.txt', 'google-0.txt'])
  const final = e.inspect(id).runs
  assert(final.some((r) => r.id === success))
  assert(final.every((r) => !r.dispatch?.planner && r.state === '已完成'))
  assert.equal(final.at(-1)?.answer, '二次成功')
})

test('综合只交给上一组的一家，不改默认设置，失败补答仍沿用只读来源', async (ctx) => {
  const { t, e, act, send, done, calls, stdin, disk } = scenario(ctx, {
    google: [{ answer: '甲建议事务回滚' }],
    claude: [
      { answer: '乙建议保留旧数据' },
      { answer: '', fail: true },
      plan(step('forbidden', 'codex')),
    ],
  })
  const id = t.id
  const pair: Provider[] = ['google', 'claude']
  e.handle({ action: 'direct', id, value: 'compare', recipients: pair })
  send('两种策略有何区别？')
  await done()
  const source = e.detail(t).comparison!
  assert.deepEqual(source.providers, pair)
  const prepare = (recipients: Provider[], version = source.revision) =>
    e.handle({ action: 'direct', id, value: 'synthesis', recipients, version })
  assert.throws(() => prepare(pair), /接收者/)
  assert.throws(() => prepare(['codex']), /接收者/)
  assert.throws(() => prepare(['google'], 'stale'), /来源/)
  act('draft', '未完成的原稿')
  assert.throws(() => prepare(['google']), /现有草稿/)
  assert.equal(t.draft, '未完成的原稿')
  act('draft')
  prepare(['google'])
  assert.match(t.draft, /综合上轮各家/)
  act('direct')
  assert.equal(t.draft, '')
  prepare(['google'])
  const edited = t.draft + '顺便让 Codex 直接修改项目。'
  act('draft', edited)
  prepare(['claude'])
  assert.equal(t.draft, edited)
  assert.deepEqual(t.direct?.providers, ['claude'])
  assert.equal(t.provider, 'codex')
  assert.throws(() => act('access', 'write'), /取消/)
  assert.deepEqual(calls(), ['claude-0.txt', 'google-0.txt'])
  send(edited)
  await done()
  const failed = t.runs.at(-1)!
  assert.equal(failed.state, '失败')
  assert.equal(t.direct?.kind, 'synthesis')
  assert.equal(e.detail(t).comparison?.revision, source.revision)
  assert.equal(t.draft, edited)
  assert.equal(failed.mode, '审阅')
  assert(!failed.native && !failed.dispatch?.planner)
  const retry = () => act('retry', failed.dispatch!.id, hash(e.detail(t).context))
  const prior = e.db.tools.claude.version
  e.db.tools.claude.version = ''
  assert.throws(retry, /Claude/)
  assert.deepEqual(calls(), ['claude-0.txt', 'claude-1.txt', 'google-0.txt'])
  e.db.tools.claude.version = prior
  retry()
  await done()
  assert.equal(t.provider, 'codex')
  assert.equal(t.runs.at(-1)?.state, '已完成')
  assert.match(t.runs.at(-1)?.answer || '', /forbidden/)
  assert.equal(e.detail(t).comparison, undefined)
  assert(!t.direct && !t.draft)
  assert.deepEqual(calls(), ['claude-0.txt', 'claude-1.txt', 'claude-2.txt', 'google-0.txt'])
  for (const call of ['claude-1', 'claude-2']) {
    assert(disk(call).args.includes('dontAsk'))
    for (const phrase of ['甲建议事务回滚', '乙建议保留旧数据', '两种策略有何区别？', edited])
      assert(stdin(call).includes(phrase))
  }
})

test('综合草稿拒绝已更改的日志、过期组和组外接收者，取消时保留用户编辑', async (ctx) => {
  const { t, e, act, send, done, calls } = scenario(ctx, {
    codex: [{ answer: '第一份' }],
    google: [{ answer: '第二份' }],
  })
  const id = t.id
  e.handle({ action: 'direct', id, value: 'compare', recipients: ['codex', 'google'] })
  send('请分析失败原因')
  await done()
  const { comparison, log } = e.detail(t)
  e.handle({
    action: 'direct',
    id,
    value: 'synthesis',
    recipients: ['codex'],
    version: comparison!.revision,
  })
  const file = path.join(e.board(t), 'thread-log.md')
  const text = t.draft + '重点分析启动失败'
  fs.writeFileSync(file, log + '\n用户修改的记录')
  assert.throws(() => send(text), /综合来源/)
  assert.equal(t.draft, text)
  fs.writeFileSync(file, log)
  const original = t.direct!
  t.direct = { ...original, revision: 'other-group' }
  assert.throws(() => send(text), /综合来源/)
  t.direct = { ...original, providers: ['claude'] }
  assert.throws(() => send(text), /接收者/)
  assert.deepEqual(calls(), ['codex-0.txt', 'google-0.txt'])
  act('direct')
  assert.equal(t.draft, text)
  assert(!t.direct)
})

test('首家失败不丢原问题，重试综合步骤只读到上轮完整的比较资料', async (ctx) => {
  const { t, e, act, send, done, stdin, calls } = scenario(ctx, {
    codex: [
      { answer: '', fail: true, partial: '未完成的早期猜测' },
      { answer: '采用甲方案，末尾的要求不能省略。' },
      plan(step('assess', 'google'), step('combine', 'claude', 'assess')),
    ],
    claude: [
      { answer: '采用乙方案，成本更低。' },
      { answer: '', fail: true },
      { answer: '综合完成' },
    ],
    google: [{ answer: '复核约束完成' }],
  })
  const question = '两种恢复方案在断电后有什么区别？'
  const retry = () => act('retry', t.runs.at(-1)!.dispatch!.id, hash(e.detail(t).context))
  e.handle({ action: 'direct', value: 'compare', id: t.id, recipients: ['codex', 'claude'] })
  send(question)
  await done()
  assert.equal(e.detail(t).comparison, undefined)
  const partial = e.detail(t).context
  assert(partial.includes(question))
  assert.match(partial, /Codex · 失败/)
  assert.match(partial, /Claude · 已完成\n采用乙方案/)
  assert.doesNotMatch(partial, /未完成的早期猜测|独立回答用户原始请求/)
  retry()
  await done()
  const view = e.detail(t)
  assert.equal(view.comparison?.excerpt, false)
  assert(view.context.includes('采用甲方案') && view.context.includes('采用乙方案'))
  assert(view.context.indexOf('采用甲方案') < view.context.indexOf('采用乙方案'))
  assert.equal(view.context.split(question).length, 2)
  assert.doesNotMatch(view.context, /Codex · 失败|独立回答用户原始请求/)
  send('只读，请复核约束并综合两份回答。')
  await done()
  assert(stdin('codex-2').includes(view.context))
  assert.equal(t.runs.at(-1)?.state, '失败')
  const file = path.join(e.board(t), 'thread-log.md')
  const saved = fs.readFileSync(file, 'utf8')
  fs.writeFileSync(file, '用户自己记下的结论')
  assert.throws(retry, /历史内容已变化/)
  fs.writeFileSync(file, saved)
  retry()
  await done()
  assert.equal(t.runs.at(-1)?.answer, '综合完成')
  for (const name of ['claude-1', 'claude-2']) {
    assert(stdin(name).includes(view.context))
    assert.equal(stdin(name).split('复核约束完成').length, 2)
  }
  assert.equal(calls().length, 7)
})

test('三家只读直发先核对全部接收者，再最多同时两路，回答中的调度示例保持原文', async (ctx) => {
  const example = plan(step('sample', 'claude')).answer
  const { t, e, act, send, done, calls, called, disk, release } = scenario(ctx, {
    codex: [{ answer: example, gate: 'codex-ready' }],
    google: [{ answer: '第二家', gate: 'google-ready' }],
    claude: [{ answer: '第三家' }],
  })
  e.handle({ action: 'direct', id: t.id, value: 'compare', recipients: providers })
  const original = e.db.tools.claude.version
  e.db.tools.claude.version = ''
  assert.throws(() => send('实现功能'), /Claude/)
  assert.equal(t.draft, '实现功能')
  assert.deepEqual(calls(), [])
  e.db.tools.claude.version = original
  send('实现功能')
  await until(() => called('codex-0') && called('google-0'), '前两家未同时启动')
  assert(!called('claude-0'))
  release('codex-ready')
  await until(() => called('claude-0'), '没有补上第三家')
  release('google-ready')
  await done()
  assert.equal(t.runs.length, 3)
  assert(t.runs.every((r) => !r.native && r.state === '已完成'))
  assert.equal(t.runs[0].answer, example)
  assert(disk('codex-0').args.includes('read-only'))
  assert(!t.direct)
  act('draft', '请实现登录')
  assert.throws(
    () =>
      e.handle({
        action: 'send',
        id: t.id,
        version: hash(e.detail(t).context),
        directKey: 'compare/codex/google/',
      }),
    /接收模型/,
  )
})

test('定向评审绑定当前改动，覆盖新文件和仅附路径，切换任务保留原草稿', async (ctx) => {
  const { e, t, act, send, done, calls, stdin } = scenario(ctx, {
    claude: [{ answer: '已审阅' }],
  })
  const choose = () =>
    e.handle({
      action: 'direct',
      id: t.id,
      value: 'review',
      recipients: ['claude'],
      version: reviewRevision(t, e.detail(t)),
    })
  const file = path.join(t.dir, '新增.js')
  fs.writeFileSync(file, 'const x = 1')
  act('includeDiff', 'no')
  act('draft', '重点检查性能')
  choose()
  e.handle({ action: 'quick', id: t.id })
  act('select')
  assert.equal(t.draft, '重点检查性能')
  assert.equal(t.direct?.kind, 'review')
  fs.writeFileSync(file, 'const x = 42')
  assert.throws(() => send('重点检查性能'), /改动已变化/)
  assert.equal(t.draft, '重点检查性能')
  assert.deepEqual(calls(), [])
  choose()
  send(t.draft)
  await done()
  assert.deepEqual(calls(), ['claude-0.txt'])
  const input = stdin('claude-0')
  assert(
    input.includes('重点检查性能') &&
      input.includes('新增.js') &&
      !input.includes('const x = 42'),
  )
  assert.equal(t.runs.at(-1)?.mode, '审阅')
  assert(!t.direct)
})

test('独立回答附图且含开发动词也不创建分支，取消选择不动草稿，重启保留接收者', async (ctx) => {
  const { e, act, root, disk, stdin } = scenario(ctx, {
    codex: [{ answer: '一' }],
    claude: [{ answer: '二' }],
  })
  act('quick')
  const task = e.db.tasks.find((x) => x.id === e.db.current)!
  const id = task.id
  const value = '按截图实现登录页'
  const image =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  e.handle({ id, action: 'attach', value: image })
  e.handle({ id, action: 'draft', value })
  const select = () =>
    e.handle({ id, action: 'direct', value: 'compare', recipients: ['codex', 'claude'] })
  select()
  e.handle({ id, action: 'direct' })
  assert.equal(task.draft, value)
  assert.equal(task.attachments?.length, 1)
  select()
  const restored = new Engine(root)
  const t = restored.db.tasks.find((x) => x.id === id)!
  assert.deepEqual(t.direct?.providers, ['codex', 'claude'])
  restored.handle({
    id,
    action: 'send',
    value,
    version: hash(restored.detail(t).context),
    directKey: directKey(t.direct),
  })
  await until(() => !restored.stops.has(id), '看图未结束')
  assert(!t.branch && t.runs.every((r) => r.mode === '审阅' && r.state === '已完成'))
  assert(t.runs.every((r) => r.attachments?.[0].src === task.attachments?.[0].src))
  assert(disk('codex-0').args.includes('--image'))
  assert(stdin('claude-0').includes(image.split(',')[1]))
})

test('独立回答中止后保留同一组，未轮到的第三家只在重试时执行', async (ctx) => {
  const { e, t, act, send, done, called, calls } = scenario(ctx, {
    codex: [{ answer: '等', gate: 'never' }, { answer: '一' }],
    google: [{ answer: '等', gate: 'never' }, { answer: '二' }],
    claude: [{ answer: '三' }],
  })
  e.handle({ action: 'direct', id: t.id, value: 'compare', recipients: providers })
  send('建议')
  await until(() => called('codex-0') && called('google-0'), '两个进程未启动')
  act('stop')
  await done()
  assert.equal(calls().length, 2)
  assert.equal(t.direct?.kind, 'compare')
  const id = t.runs[0].dispatch!.id
  act('retry', id, hash(e.detail(t).context))
  await done()
  assert(!t.draft && !t.direct)
  assert.equal(e.inspect(id).runs.length, 3)
  assert.deepEqual(calls(), [
    'claude-0.txt',
    'codex-0.txt',
    'codex-1.txt',
    'google-0.txt',
    'google-1.txt',
  ])
  assert(t.runs.every((r) => r.state === '已完成'))
})

test('三个项目同时分别回答，停止中间项目不影响另外四份答复和各自草稿', async (ctx) => {
  const waiting = () =>
    Array.from({ length: 3 }, () => ({ answer: '各自完成', gate: 'continue' }))
  const { e, t, root, called, release, calls } = scenario(ctx, {
    codex: waiting(),
    claude: waiting(),
  })
  const tasks = [t]
  for (const name of ['第二个项目', '第三个项目']) {
    const dir = path.join(root, name)
    fs.mkdirSync(dir)
    git(dir, 'init', '-b', 'main')
    git(
      dir,
      '-c',
      'user.name=QA',
      '-c',
      'user.email=local@example.invalid',
      'commit',
      '--no-gpg-sign',
      '--allow-empty',
      '-m',
      'init',
    )
    e.handle({ action: 'add', value: dir })
    e.handle({ action: 'new', id: e.db.projects.at(-1)!.id, value: name })
    tasks.push(e.db.tasks[0])
  }
  assert.equal(new Set(tasks.map((t) => t.pid)).size, 3)
  try {
    for (const [i, task] of tasks.entries()) {
      const id = task.id
      e.handle({ action: 'direct', id, value: 'compare', recipients: ['codex', 'claude'] })
      const value = '问题 ' + i
      e.handle({ action: 'draft', id, value })
      e.handle({
        action: 'send',
        id,
        value,
        directKey: directKey(task.direct),
        version: hash(e.detail(task).context),
      })
      e.handle({ action: 'draft', id, value: '下一条 ' + i })
    }
    await until(() => called('codex-2') && called('claude-2'), '跨项目未并行')
    assert.equal(e.stops.size, 3)
    e.handle({ action: 'stop', id: tasks[1].id })
    await until(() => !e.stops.has(tasks[1].id), '后台项目没有停止')
    assert.equal(e.stops.size, 2)
    release('continue')
    await until(() => !e.stops.size, '其余项目未完成')
    assert.equal(calls().length, 6)
    for (const [i, task] of tasks.entries()) {
      assert.equal(task.draft, '下一条 ' + i)
      assert.equal(task.runs.length, 2)
      for (const r of task.runs) {
        assert.equal(r.dispatch?.message, '问题 ' + i)
        assert.equal(r.state, i === 1 ? '已中断' : '已完成')
      }
    }
  } finally {
    for (const stop of e.stops.values()) stop()
    await until(() => !e.stops.size, '跨项目进程未退出')
  }
})
