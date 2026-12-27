import { randomUUID } from 'node:crypto'
import { suggestion } from './legacy-proposal'
import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Engine } from '../src/main/engine'
import { hash, git } from '../src/main/workspace'
import { args, usage } from '../src/main/providers'
import {
  closeVersion,
  selectedTask,
  type Task,
  type Profile,
  type Provider,
  type Command,
} from '../src/shared'
const top = path.resolve('.local-data/checks')
fs.mkdirSync(top, { recursive: true })
const dir = fs.mkdtempSync(path.join(top, 'mac-'))
const e = new Engine(dir)
e.handle({ action: 'sample' })
const t = e.db.tasks[0],
  p = e.db.projects[0],
  id = t.id
const act = (action: string, value = '', version?: string) =>
  e.handle({ action, value, id, version })
const file = path.join(t.dir, 'rotation.ts')
const wait = async (check: () => boolean) => {
  for (let i = 0; i < 150; i++) {
    if (check()) return
    await delay(30)
  }
  throw Error('timeout')
}
function stub(provider: Provider, body: string) {
  const cli = path.join(dir, provider + ' 测试')
  fs.writeFileSync(
    cli,
    '#!/usr/bin/env node\nif(process.argv.includes("--version")){console.log("example");process.exit()}\n' +
      body,
    { mode: 0o700 },
  )
  e.handle({ action: 'pin', provider, value: cli })
}
function send(q: string) {
  act('draft', q)
  act('send', '', hash(e.detail(t).context))
}
test('真实 Git 工作树与主目录分离，拒绝清理脏工作树', async () => {
  assert.equal(e.detail(t).changes[0].plus, 3)
  assert.equal(git(p.path, 'status', '--porcelain'), '')
  await assert.rejects(e.request({ action: 'close', id, version: closeVersion(t) }), /未提交/)
  assert(fs.existsSync(file))
})
test('接力前显示真实上下文，确认后冻结账号与型号', async () => {
  stub(
    'codex',
    `let s='';process.stdin.on('data',c=>s+=c);process.stdin.on('end',()=>{
 if(!s.includes('请检查')||!s.includes('rotation.ts'))process.exit(2)
 const json=JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'已读取冷却条件'}})
 process.stdout.write(json.slice(0,10));setTimeout(()=>{console.log(json.slice(10));console.log(JSON.stringify({type:'turn.completed'}))},60)
 })`,
  )
  e.db.tools.codex.catalog = [{ label: 'GPT-5.4', id: 'gpt-5.4' }]
  e.handle({ action: 'model', id, provider: 'codex', model: 'GPT-5.4' })
  send('只读， 请检查')
  e.handle({ action: 'profile', provider: 'codex', value: '备用' })
  await wait(() => !e.stops.size)
  const r = t.runs.at(-1)!
  assert.equal(r.state, '已完成')
  assert.equal(r.answer, '已读取冷却条件')
  assert.equal(r.account, '默认')
  assert.equal(r.model, 'GPT-5.4')
  assert(args(r, t.dir).includes('read-only'))
  assert.match(fs.readFileSync(path.join(e.board(t), 'thread-log.md'), 'utf8'), /冷却条件/)
})
function legacy(content: string) {
  t.runs.push({
    id: randomUUID(),
    provider: t.provider,
    model: t.model,
    account: e.db.tools[t.provider].account,
    mode: '修改',
    time: new Date().toLocaleString(),
    state: '已完成',
    prompt: '补充注释',
    answer: '历史建议（建议待确认）',
    context: e.detail(t).context,
  })
  t.proposal = suggestion(
    JSON.stringify({ summary: '历史建议', content }),
    new Map([['rotation.ts', fs.readFileSync(file, 'utf8')]]),
  ).proposal
  e.sync(t)
}
test('Claude 继承黑板，在任务工作树中直接修改并返回自然语言', async () => {
  stub(
    'claude',
    `let s='';process.stdin.on('data',c=>s+=c);process.stdin.on('end',()=>{
 if(!s.includes('已读取冷却条件')||!s.includes('仅调整注释'))process.exit(2)
 require('fs').writeFileSync('rotation.ts','// 已更新\\n')
 console.log(JSON.stringify({type:'result',result:'已调整注释'}))
 })`,
  )
  e.handle({ action: 'model', id, provider: 'claude', model: 'Sonnet' })
  act('board', '仅调整注释')
  send('请补充注释')
  await wait(() => !e.stops.size)
  assert(!t.proposal)
  assert.equal(fs.readFileSync(file, 'utf8'), '// 已更新\n')
  assert.equal(t.runs[1].answer, '已调整注释')
  assert.deepEqual(t.runs[1].files, ['rotation.ts'])
  assert.equal(t.runs[0].provider, 'codex')
  assert.match(t.runs[1].context, /已读取冷却条件/)
})
test('兼容历史待处理建议，外部保存后不得覆盖', () => {
  const before = fs.readFileSync(file, 'utf8')
  legacy('// 新的注释\n')
  assert(t.proposal)
  const key = hash(t.proposal.diff)
  fs.writeFileSync(file, '// 人工编辑')
  assert.throws(() => act('apply', '', key), /拒绝覆盖/)
  assert.equal(fs.readFileSync(file, 'utf8'), '// 人工编辑')
  fs.writeFileSync(file, before)
  act('apply', '', key)
  assert.match(e.detail(t).context, /已写入 rotation.ts/)
  assert.doesNotMatch(e.detail(t).context, /建议待确认/)
  assert.equal(fs.readFileSync(file, 'utf8'), '// 新的注释\n')
})
test('放弃建议后接力记录与文件一致，不改写已发送快照', async () => {
  const content = fs.readFileSync(file, 'utf8')
  legacy('// discard\n')
  assert(t.proposal)
  const sent = t.runs.at(-1)!.context
  act('discard')
  assert.equal(t.runs.at(-1)!.context, sent)
  assert.equal(fs.readFileSync(file, 'utf8'), content)
  assert.match(e.detail(t).context, /已放弃，未写入/)
  assert.doesNotMatch(e.detail(t).log, /建议待确认/)
  assert.throws(() => act('discard'), /没有待处理建议/)
})
test('旧的接力历史根据决策恢复，保留逐轮上下文', () => {
  // Old releases stored full histories inline. Re-create that file, not the new index.
  const legacy = JSON.parse(JSON.stringify(e.db))
  const task = legacy.tasks[0]
  for (const r of task.runs)
    r.answer = r.answer.replace(/（已写入 rotation.ts|（已放弃，未写入/g, '（建议待确认')
  const history = path.join(e.board(t), 'thread-log.md')
  const expected = fs.readFileSync(history, 'utf8')
  fs.writeFileSync(
    history,
    expected.replace(/（已写入 rotation.ts|（已放弃，未写入/g, '（建议待确认'),
  )
  fs.writeFileSync(e.file, JSON.stringify(legacy))
  const migrated = new Engine(dir)
  assert.equal(migrated.detail(migrated.db.tasks[0]).log, expected)
  assert.equal(migrated.db.tasks[0].runs.at(-1)!.context, t.runs.at(-1)!.context)
})
test('预览后文件改变阻止发送，拒绝越界引用', () => {
  act('draft', '内容')
  const key = hash(e.detail(t).context)
  fs.appendFileSync(file, '// changed\n')
  assert.throws(() => act('send', '', key), /重新发送/)
  assert.throws(() => act('ref', '../../state.json'))
  assert.throws(() => act('ref', '.env'))
  fs.symlinkSync(file, path.join(t.dir, 'indirect.ts'))
  assert.throws(() => act('ref', 'indirect.ts'))
  fs.unlinkSync(path.join(t.dir, 'indirect.ts'))
})
test('主动停止 CLI 子树，重启保留草稿及中断标记', async () => {
  const marker = path.join(dir, 'child-alive')
  stub(
    'claude',
    `const child=require('child_process').spawn(process.execPath,['-e',"setInterval(()=>require('fs').appendFileSync("+JSON.stringify(${JSON.stringify(marker)})+",'x'),45)"])
 setInterval(()=>{},500)`,
  )
  send('保留草稿')
  await wait(() => fs.existsSync(marker))
  act('stop')
  await wait(() => !e.stops.size)
  assert.equal(t.runs.at(-1)?.state, '已中断')
  const n = fs.statSync(marker).size
  await delay(240)
  assert.equal(fs.statSync(marker).size, n)
  assert.equal(t.draft, '保留草稿')
  const snapshot = JSON.parse(JSON.stringify(e.db))
  snapshot.tasks[0].runs.at(-1).state = '执行中'
  fs.writeFileSync(e.file, JSON.stringify(snapshot))
  const recovered = new Engine(dir)
  assert.equal(recovered.db.tasks[0].runs.at(-1)?.state, '已中断')
  assert.equal(recovered.db.tasks[0].draft, '保留草稿')
})
test('重启保留已看标记，拒绝过期审阅，保留分支后清理，主分支不变', async () => {
  const base = git(p.path, 'rev-parse', 'HEAD')
  git(p.path, 'config', 'user.name', 'Blackboard')
  git(p.path, 'config', 'user.email', 'example@localhost')
  const d = e.detail(t)
  act('mark', d.changes[0].key, d.version)
  const restored = new Engine(dir)
  assert.equal(restored.db.current, t.id)
  assert.deepEqual(selectedTask(restored.snapshot())?.seen, [d.changes[0].key])
  act('check', '', d.version)
  fs.appendFileSync(file, '// changed again\n')
  assert.throws(
    () => restored.handle({ action: 'mark', id, value: d.changes[0].key, version: d.version }),
    /刷新/,
  )
  assert.deepEqual(selectedTask(restored.snapshot())?.seen, [])
  assert.throws(() => act('commit', '', d.version), /刷新/)
  assert.equal(t.seen.length, 0)
  const next = e.detail(t)
  act('mark', next.changes[0].key, next.version)
  act('check', '', next.version)
  act('commit', '', next.version)
  assert(t.commit)
  const after = e.detail(t)
  assert.equal(after.changes.length, 0)
  assert.equal(after.committed?.[0].path, 'rotation.ts')
  assert.match(after.committed![0].diff, /changed again/)
  await e.request({ action: 'close', id, version: closeVersion(t) })
  assert.deepEqual(e.detail(t).committed, after.committed)
  assert(!fs.existsSync(t.dir))
  assert.equal(git(p.path, 'rev-parse', 'HEAD'), base)
  assert.equal(git(p.path, 'rev-parse', t.branch).trim(), t.commit)
})
test('从远端跟踪引用创建，非 Git 只读，跨项目草稿隔离', async () => {
  act('draft', '保留草稿')
  git(p.path, 'update-ref', 'refs/remotes/origin/dev', 'HEAD')
  const rt = e.newTask(p.id, '远端', 'refs/remotes/origin/dev', 'test/from-remote')
  assert.equal(rt.head, git(p.path, 'rev-parse', 'HEAD').trim())
  await e.request({ action: 'close', id: rt.id, version: closeVersion(rt) })
  const folder = path.join(dir, '含 空格的文档')
  fs.mkdirSync(folder)
  e.handle({ action: 'add', value: folder })
  const other = e.db.projects.at(-1)!
  assert.equal(other.git, false)
  assert.throws(() => e.newTask(other.id, '修改', '', 'x'))
  const note = e.newTask(other.id, '记录', '', '')
  e.handle({ action: 'draft', id: note.id, value: 'new' })
  const copy = new Engine(dir)
  assert.equal(copy.db.tasks[0].draft, 'new')
  assert.equal(copy.db.tasks.find((x) => x.id === t.id)?.draft, '保留草稿')
})
test('CLI 限额窗口转换为剩余值，真实 0 不丢失', () => {
  const account: Profile = { name: '示例', windows: [] }
  const resets_at = Date.now() / 1000 + 3600
  usage(
    {
      rate_limits: {
        primary: { used_percent: 54, resets_at, window_minutes: 300 },
        secondary: { used_percent: 100, resets_at, window_minutes: 10080 },
      },
    },
    account,
  )
  assert.deepEqual(
    account.windows.map((x) => x.remaining),
    [46, 0],
  )
})

test('从讨论转为修改保留同一任务，能审阅并提交新增文件', async () => {
  const note = e.newTask(p.id, '继续处理', '', '')
  const action = (c: Command) => e.handle({ ...c, id: note.id })
  action({ action: 'draft', value: '继续' })
  action({ action: 'board', value: '只加文档' })
  action({ action: 'convert', base: 'refs/heads/main', branch: 'test/convert' })
  assert.equal(note.draft, '继续')
  assert.equal(note.board, '只加文档')
  assert.equal(note.branch, 'test/convert')
  assert.notEqual(note.dir, p.path)
  fs.writeFileSync(path.join(note.dir, '说明.md'), '完成\n')
  const d = e.detail(note)
  assert.equal(d.changes[0].kind, 'A')
  action({ action: 'mark', value: d.changes[0].key, version: d.version })
  action({ action: 'check', version: d.version })
  action({ action: 'commit', version: d.version })
  assert(note.commit)
  await e.request({ action: 'close', id: note.id, version: closeVersion(note) })
})
