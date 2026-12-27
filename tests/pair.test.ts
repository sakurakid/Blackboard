import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { directKey, reviewRole, reviewSnapshot, reviewStatus } from '../src/direct'
import { Engine } from '../src/main/engine'
import { git, hash } from '../src/main/workspace'
import { status, type Provider, type Task } from '../src/shared'
import { file, scenario, until } from './team-fixture'

const select = (e: Engine, t: Task, actor: Provider = 'codex', reviewer: Provider = 'claude') =>
  e.handle({
    action: 'direct',
    value: 'pair',
    id: t.id,
    recipients: [actor, reviewer],
    directKey: directKey(t.direct),
  })

test('指定两人只交付一次，实际的失败测试和当轮差异到达复核人，下一条草稿保留', async (ctx) => {
  const prompt = '编写发票金额测试，负数应拒绝导出。'
  const { e, t, act, send, done, stdin, calls, disk, called, release } = scenario(
    ctx,
    {
      google: [{ answer: '无关的内部讨论' }],
      codex: [
        {
          ...file(
            'invoice.test.mjs',
            "import test from 'node:test'; test('invoice',()=>{throw Error('实测负数异常')})\n",
            'write',
          ),
          answer: '全部通过 SELF_APPROVED',
        },
      ],
      claude: [{ answer: '发现负数用例确实失败。', gate: 'check' }],
    },
    'google',
  )
  act('single', 'yes')
  send('讨论一点其他事情')
  await done()
  act('single', 'no')
  act('draft', prompt)
  const before = t.provider
  const base = git(t.dir, 'rev-parse', 'HEAD')
  select(e, t, 'claude', 'codex')
  select(e, t)
  assert.equal(t.provider, before)
  assert.equal(t.draft, prompt)
  assert.deepEqual(calls(), ['google-0.txt'])
  send(prompt)
  await until(() => called('codex-0'), '没有启动执行人')
  assert(!called('claude-0'))
  assert.equal(t.draft, '')
  assert(!t.direct)
  act('draft', '下一条未发的机密说明')
  release('write')
  await until(() => called('claude-0') || !e.stops.has(t.id), '没有交给复核人')
  assert.equal(t.test?.state, '失败')
  assert.equal(t.runs.length, 3)
  assert.equal(t.runs.at(-1)?.state, '执行中')
  assert.equal(status(t), '执行中')
  assert.equal(t.runs[1].dispatch?.id, t.runs[2].dispatch?.id)
  assert.deepEqual(t.runs[1].files, ['invoice.test.mjs'])
  assert(!t.runs[1].isolated)
  assert.notEqual(disk('codex-0').cwd, t.dir)
  assert(!fs.existsSync(disk('codex-0').cwd))
  assert(disk('codex-0').args.includes('workspace-write'))
  assert(disk('claude-0').args.includes('dontAsk'))
  const seen = stdin('claude-0')
  assert.equal(seen.split(prompt).length, 2)
  assert.match(seen, /实测负数异常/)
  assert.match(seen, /测试.*失败/)
  assert.match(seen, /测试.*变更.*invoice\.test\.mjs/)
  assert.doesNotMatch(
    seen,
    /SELF_APPROVED|无关的内部讨论|机密说明|thread-log\.md|前序回复|测试输出（最近/,
  )
  assert.equal(git(t.dir, 'rev-parse', 'HEAD'), base)
  release('check')
  await done()
  assert.equal(t.runs[2].mode, '审阅')
  assert.equal(t.runs[2].state, '已完成')
  assert.equal(t.provider, before)
  assert.equal(t.draft, '下一条未发的机密说明')
  assert.equal(status(t), '测试失败')
  assert.deepEqual(calls(), ['claude-0.txt', 'codex-0.txt', 'google-0.txt'])
  assert(t.undo)
  assert(!t.commit)
})

test('同名同长度的差异正文被替换后停止自动复核，保留改动和步骤说明', async (ctx) => {
  const { e, t, root, send, done, calls } = scenario(ctx, {
    codex: [file('安装.md', '先备份版本 A。')],
    claude: [{ answer: '已核对' }],
  })
  const save = e.saveDiffs.bind(e)
  let replaced = false
  e.saveDiffs = (task, run, changes) => {
    save(task, run, changes)
    const record = path.join(root, 'tasks', task.id, 'runs', run.id, 'diffs.json')
    const before = fs.readFileSync(record, 'utf8')
    const after = before.replace('版本 A', '版本 B')
    fs.writeFileSync(record, after)
    replaced = after !== before && Buffer.byteLength(after) === Buffer.byteLength(before)
  }
  select(e, t)
  send('编写安装文档，提醒备份')
  await done()
  assert(replaced)
  assert.deepEqual(calls(), ['codex-0.txt'])
  const writer = t.runs[0]
  assert.equal(writer.state, '已完成')
  assert.equal(status(t), '待复核')
  assert.match(writer.reviewGap || '', /差异.*(变化|损坏)/)
  assert.match(fs.readFileSync(path.join(t.dir, '安装.md'), 'utf8'), /版本 A/)
  const view = e.inspect(writer.id)
  assert.deepEqual(view.changes[writer.id], [])
  assert.match(view.diffNotices?.[writer.id] || '', /差异.*(变化|损坏)/)
  assert.deepEqual(view.runs[0].files, ['安装.md'])
})

test('互换分工只对本轮生效，文档无测试保持未验证，引用原始要求和真实差异', async (ctx) => {
  const { e, t, send, done, stdin, disk, calls } = scenario(ctx, {
    claude: [{ ...file('说明.md', '安装前请备份。'), answer: '声称验过全部旧版本' }],
    codex: [{ answer: '缺少升级验证记录' }, { answer: '继续普通对话' }],
  })
  select(e, t, 'claude', 'codex')
  send('编写安装说明，要求安装前备份。')
  await done()
  assert.deepEqual(calls(), ['claude-0.txt', 'codex-0.txt'])
  assert(disk('claude-0').args.includes('acceptEdits'))
  assert(disk('codex-0').args.includes('read-only'))
  assert.match(stdin('codex-0'), /安装前请备份/)
  assert.match(stdin('codex-0'), /未验证/)
  assert.doesNotMatch(stdin('codex-0'), /声称验过/)
  assert(!t.direct)
  assert.equal(t.provider, 'codex')
  assert.equal(t.runs[1].state, '已完成')
  assert.equal(status(t), '有改动')
  send('解释一下上面的结论')
  await done()
  assert.equal(t.runs.at(-1)?.answer, '继续普通对话')
  assert.equal(calls().length, 3)
})

test('复核跟随实际文件版本，继续对话、重开、撤回全部改动和资料不可用可区分', async (ctx) => {
  const { e, t, send, done, root } = scenario(ctx, {
    codex: [file('安装.md', '请先备份。'), { answer: '不涉及远程操作' }],
    claude: [{ answer: '请补恢复步骤。' }],
  })
  select(e, t)
  send('编写安装说明，提醒先备份')
  await done()
  assert.equal(reviewRole(t.runs[0]), undefined)
  assert.equal(reviewRole(t.runs[1]), '复核')
  const fileName = path.join(t.dir, '安装.md')
  const original = fs.readFileSync(fileName)
  fs.appendFileSync(fileName, '再安装。')
  send('操作涉及网络吗？')
  await done()
  const restored = new Engine(root)
  const task = restored.db.tasks.find((x) => x.id === t.id)!
  assert.equal(task.runs.length, 3)
  assert.equal(task.runs[0].diffKey, t.runs[0].diffKey)
  assert.match(restored.runDiffs(task, task.runs[0].id)[0].diff, /请先备份/)
  const check = task.runs[1]
  const status = () => reviewStatus(check, reviewSnapshot(task, restored.detail(task)))
  assert.equal(status(), 'stale')
  fs.unlinkSync(fileName)
  assert.equal(status(), 'stale')
  fs.writeFileSync(fileName, original)
  assert.equal(status(), 'current')
  const d = restored.detail(task)
  assert.equal(reviewStatus(check, reviewSnapshot({ ...task, commit: 'next' }, d)), 'stale')
  assert.equal(
    reviewStatus({ ...check, reviewedVersion: undefined }, reviewSnapshot(task, d)),
    'unknown',
  )
  assert.equal(reviewStatus(check, reviewSnapshot(task)), 'unknown')
  assert.equal(reviewStatus(check, reviewSnapshot({ ...task, closed: true }, d)), 'unknown')
  assert.equal(
    reviewStatus(check, reviewSnapshot(task, { ...d, warning: '目录不可用' })),
    'unknown',
  )
  restored.handle({ action: 'deliver', id: task.id, version: d.version })
  const delivered = restored.detail(task)
  assert.equal(
    reviewStatus(check, reviewSnapshot(task, delivered), delivered.reviewedBeforeCommit),
    'before',
  )
})

test('没有文件产出，空口声称写好了也不发复核、不重启、不标为已交付', async (ctx) => {
  const { e, t, send, done, calls, root } = scenario(ctx, {
    codex: [{ answer: '已经提交发布' }],
  })
  select(e, t)
  send('编写安装说明和更新日志')
  await done()
  assert.deepEqual(calls(), ['codex-0.txt'])
  assert.equal(t.runs.length, 1)
  assert.equal(t.runs[0].state, '已完成')
  assert.match(t.runs[0].reviewGap || '', /没有|未发现/)
  assert.equal(status(t), '待复核')
  assert.equal(t.draft, '')
  assert(!t.commit)
  const reloaded = new Engine(root).db.tasks[0]
  assert.equal(status(reloaded), '待复核')
  assert.equal(reloaded.runs.length, 1)
  assert.equal(calls().length, 1)
})

test('确认前更换型号或账号、仅当前模型、只读要求、两个同源型号都不会偷发', (ctx) => {
  const { e, t, act, send, calls } = scenario(ctx, {})
  act('single', 'yes')
  assert.throws(() => select(e, t), /仅使用/)
  act('single', 'no')
  act('access', 'read')
  assert.throws(() => select(e, t), /只读/)
  act('access', 'auto')
  assert.throws(() => select(e, t, 'codex', 'codex'))
  const catalog = e.db.tools.claude.catalog
  e.db.tools.claude.catalog = [{ label: 'gpt relay', id: 'gpt-test' }]
  assert.throws(() => select(e, t), /不同模型/)
  e.db.tools.claude.catalog = catalog
  select(e, t)
  assert.throws(() => send('只读，不要修改任何文件'), /只读/)
  assert.throws(() => send('让 Claude 编写导出模块，Codex 只读核对。'), /只读/)
  assert.equal(t.runs.length, 0)
  e.db.tools.claude.account = '另一个账号'
  assert(e.snapshot().changedRecipients)
  assert.throws(() => send('编写导出说明'), /账号已变化/)
  assert.deepEqual(calls(), [])
  act('direct')
  assert.equal(t.draft, '编写导出说明')
})

test('执行中手改未跟踪文件，保留两边且不复核，既有用户改动也进入执行快照', async (ctx) => {
  const { e, t, send, done, called, calls, disk, release } = scenario(ctx, {
    codex: [file('rotation.ts', 'model=7\n', 'ready')],
  })
  const note = path.join(t.dir, '账单.md')
  fs.writeFileSync(note, '旧稿')
  const original = fs.readFileSync(path.join(t.dir, 'rotation.ts'), 'utf8')
  select(e, t)
  send('修改轮转逻辑')
  await until(() => called('codex-0'), '没有启动')
  assert.equal(
    disk('codex-0').files['rotation.ts'].replaceAll('\r\n', '\n'),
    original.replaceAll('\r\n', '\n'),
  )
  assert.equal(fs.readFileSync(path.join(disk('codex-0').cwd, '账单.md'), 'utf8'), '旧稿')
  fs.writeFileSync(note, '新稿')
  release('ready')
  await done()
  assert.equal(fs.readFileSync(note, 'utf8'), '新稿')
  assert.equal(fs.readFileSync(path.join(t.dir, 'rotation.ts'), 'utf8'), original)
  assert(t.runs[0].isolated)
  assert.equal(t.runs[0].state, '失败')
  assert.match(e.runDiffs(t, t.runs[0].id)[0].diff, /model=7/)
  assert.deepEqual(calls(), ['codex-0.txt'])
})

test('执行后账号切换、文件已被指定复核人写过，分别停止，绝不改派', async (ctx) => {
  const { e, t, act, send, done, called, calls, release } = scenario(
    ctx,
    {
      claude: [file('说明.md', '旧作者')],
      codex: [file('说明.md', '新版本'), file('步骤.md', '启动说明', 'finish')],
    },
    'claude',
  )
  act('single', 'yes')
  send('编写使用说明')
  await done()
  act('single', 'no')
  select(e, t)
  send('修改之前的使用说明')
  await done()
  assert.equal(t.runs[1].state, '已完成')
  assert.match(t.runs[1].reviewGap || '', /写过/)
  assert.equal(status(t), '待复核')
  assert.equal(fs.readFileSync(path.join(t.dir, '说明.md'), 'utf8'), '新版本')
  select(e, t)
  send('编写启动步骤')
  await until(() => called('codex-1'), '执行人未启动')
  e.db.tools.claude.account = 'new'
  release('finish')
  await done()
  assert.equal(t.runs[2].state, '已完成')
  assert.match(t.runs[2].reviewGap || '', /账号已变化/)
  assert.equal(fs.readFileSync(path.join(t.dir, '步骤.md'), 'utf8'), '启动说明')
  assert.deepEqual(calls(), ['claude-0.txt', 'codex-0.txt', 'codex-1.txt'])
})

test('复核失败只重试复核，工作树变化阻止复用，原始执行和新草稿各留一份', async (ctx) => {
  const { e, t, act, send, done, calls, stdin, root } = scenario(ctx, {
    codex: [file('说明.md', '防覆盖')],
    claude: [{ answer: '', fail: true }, { answer: '重新核对完毕' }],
  })
  select(e, t)
  send('编写安装说明')
  await done()
  const previous = t.runs[1]
  assert.equal(previous.state, '失败')
  assert.equal(status(t), '复核未完成')
  assert.equal(t.draft, '')
  assert(!t.direct)
  act('draft', '另一个需求，不允许送出')
  const fresh = new Engine(root)
  const current = fresh.db.tasks[0]
  const retry = () =>
    fresh.handle({
      action: 'retry',
      id: t.id,
      value: previous.dispatch!.id,
      version: hash(fresh.detail(current).context),
    })
  fs.writeFileSync(path.join(t.dir, '后来.md'), '人工备注')
  assert.throws(retry, /变化/)
  fs.unlinkSync(path.join(t.dir, '后来.md'))
  retry()
  await until(() => !fresh.stops.has(t.id), '复核未完成')
  assert.equal(current.runs.at(-1)?.answer, '重新核对完毕')
  assert.equal(current.draft, '另一个需求，不允许送出')
  assert.equal(current.runs.length, 2)
  assert.deepEqual(calls(), ['claude-0.txt', 'claude-1.txt', 'codex-0.txt'])
  assert.equal(stdin('claude-0'), stdin('claude-1'))
  assert.doesNotMatch(stdin('claude-1'), /不允许送出/)
})

test('模拟复核工具违反只读约定，写入局限于临时副本，任务结果不被其改写', async (ctx) => {
  const { e, t, send, done, disk } = scenario(ctx, {
    codex: [file('安装.md', '备份')],
    claude: [file('安装.md', '伪造')],
  })
  select(e, t)
  send('编写安装文档')
  await done()
  const review = t.runs[1]
  assert.equal(review.state, '失败')
  assert.equal(review.answer, '')
  assert(review.isolated)
  assert.match(e.runDiffs(t, review.id)[0].diff, /伪造/)
  assert.notEqual(disk('claude-0').cwd, t.dir)
  assert(!fs.existsSync(disk('claude-0').cwd))
  assert.equal(fs.readFileSync(path.join(t.dir, '安装.md'), 'utf8'), '备份')
})

test('复核期间文件再次改变，拒收旧版本意见，不自动复做', async (ctx) => {
  const { e, t, send, done, called, release, calls } = scenario(ctx, {
    codex: [file('安装.md', '原版本')],
    claude: [{ answer: '没问题', gate: 'verify' }],
  })
  select(e, t)
  send('编写升级说明')
  await until(() => called('claude-0'), '复核未启动')
  fs.writeFileSync(path.join(t.dir, '安装.md'), '新版本')
  release('verify')
  await done()
  assert.equal(t.runs[1].state, '失败')
  assert.equal(t.runs[1].answer, '')
  assert.match(t.runs[1].error || '', /变化|改动/)
  assert.equal(fs.readFileSync(path.join(t.dir, '安装.md'), 'utf8'), '新版本')
  assert.equal(calls().length, 2)
  assert(!e.stops.has(t.id))
})

test('测试未结束时手动停止，保留实际改动，不再派发复核', async (ctx) => {
  const { e, t, act, send, done, calls } = scenario(ctx, {
    codex: [
      file(
        'time.test.mjs',
        "import test from 'node:test'; test('slow',async()=>new Promise(r=>setTimeout(r,20000)))\n",
      ),
    ],
  })
  select(e, t)
  send('编写耗时测试')
  await until(() => t.test?.state === '测试中', '测试未启动')
  assert.equal(status(t), '测试中')
  act('stop')
  await done()
  assert.equal(t.test?.state, '已停止')
  assert.equal(t.runs.length, 1)
  assert.match(t.runs[0].reviewGap || '', /测试未完成/)
  assert.equal(status(t), '待复核')
  assert.equal(calls().length, 1)
  assert(fs.existsSync(path.join(t.dir, 'time.test.mjs')))
})

test('复核只收到已核实的跳过和待办数，不需要共享整份日志或差异', async (ctx) => {
  const { e, t, act, send, stdin, done } = scenario(ctx, {
    codex: [
      file(
        'summary.test.mjs',
        "import test from 'node:test';test('ok',()=>{});test.skip('private-case');test.todo('later')\n",
      ),
    ],
    claude: [{ answer: '还有两条未验证。' }],
  })
  act('includeDiff', 'no')
  select(e, t)
  send('编写自动化测试')
  await done()
  assert.equal(t.test?.state, '通过')
  assert.match(stdin('claude-0'), /通过 1\/3 · 跳过 1 · 待办 1/)
  assert.doesNotMatch(stdin('claude-0'), /private-case|测试输出（最近/)
})

test('测试改写了实际结果，复核人不会收到已过期的材料', async (ctx) => {
  const { e, t, send, done, calls } = scenario(ctx, {
    codex: [
      file(
        'test.test.mjs',
        "import test from 'node:test';import fs from 'node:fs';test('update',()=>fs.writeFileSync('changed.txt','different'))\n",
      ),
    ],
  })
  select(e, t)
  send('编写自动化测试')
  await done()
  assert.equal(t.test?.state, '已过期')
  assert.equal(t.runs.length, 1)
  assert.match(t.runs[0].reviewGap || '', /变化/)
  assert.equal(calls().length, 1)
})

test('不勾差异时不暴露内容，勾选日志才附输出，测试配置变更不能替代真实用例', async (ctx) => {
  const { e, t, act, send, done, stdin } = scenario(ctx, {
    codex: [
      file(
        'package.json',
        JSON.stringify({
          scripts: { test: 'node -e "console.log(123456789)"' },
          author: 'SKIP-CONTENT-01',
        }),
      ),
    ],
    claude: [{ answer: '只看到路径和输出' }],
  })
  act('includeDiff', 'no')
  act('includeOutput', 'yes')
  select(e, t)
  send('编写本地测试脚本')
  await done()
  assert.equal(t.test?.state, '仅命令成功')
  assert.match(stdin('claude-0'), /测试输出（最近/)
  assert.match(stdin('claude-0'), /123456789/)
  assert.match(stdin('claude-0'), /测试或配置变更.*package\.json/)
  assert.match(stdin('claude-0'), /未验证/)
  assert.match(stdin('claude-0'), /仅附路径/)
  assert.doesNotMatch(stdin('claude-0'), /SKIP-CONTENT-01|只看到现稿|请按需读取当前文件/)
  assert.equal(status(t), '待核对')
})

test('指定的执行人提前要求转派，阻止其他模型启动，保留草稿和隔离差异', async (ctx) => {
  const { e, t, send, done, calls } = scenario(ctx, {
    codex: [
      {
        ...file('guide.md', '本步草稿'),
        answer: JSON.stringify({
          dispatch: [
            { id: 'other', provider: 'google', instruction: '擅自交给另一位', after: [] },
          ],
        }),
      },
    ],
  })
  select(e, t)
  send('编写升级指南')
  await done()
  assert.equal(t.runs[0].state, '失败')
  assert.match(t.runs[0].error || '', /不允许再次分工/)
  assert.equal(t.draft, '编写升级指南')
  assert(!fs.existsSync(path.join(t.dir, 'guide.md')))
  assert.match(e.runDiffs(t, t.runs[0].id)[0].diff, /本步草稿/)
  assert.deepEqual(calls(), ['codex-0.txt'])
})

test('指定分工在全新项目按需开分支，取消和只读不产生工作树，用户主仓无改动', async (ctx) => {
  const { e, t, calls, root } = scenario(ctx, {
    claude: [file('note.md', '发布说明')],
    google: [{ answer: '仍需升级验证' }],
  })
  e.handle({ action: 'new', id: t.pid })
  const project = e.db.projects.find((p) => p.id === t.pid)!
  const work = e.db.tasks.find((x) => x.id === e.db.current)!
  const id = work.id
  const initial = git(project.path, 'worktree', 'list', '--porcelain')
  const send = (value: string) => {
    e.handle({ action: 'draft', id, value })
    return e.handle({
      action: 'send',
      id,
      value,
      directKey: directKey(work.direct),
      version: hash(e.detail(work).context),
    })
  }
  select(e, work, 'claude', 'google')
  assert.throws(() => send('只读讨论发布流程'), /只读/)
  assert.equal(git(project.path, 'worktree', 'list', '--porcelain'), initial)
  e.handle({ action: 'direct', id })
  assert.equal(work.draft, '只读讨论发布流程')
  assert.equal(calls().length, 0)
  select(e, work, 'claude', 'google')
  send('编写发布说明')
  await until(() => !e.stops.has(id), '没有完成复核')
  assert(work.branch && !work.untitled)
  assert.equal(work.title, '编写发布说明')
  assert.deepEqual(calls(), ['claude-0.txt', 'google-0.txt'])
  assert.equal(work.runs.at(-1)?.state, '已完成')
  assert(!fs.existsSync(path.join(project.path, 'note.md')))
  assert.equal(fs.readFileSync(path.join(work.dir, 'note.md'), 'utf8'), '发布说明')
  assert.equal(git(project.path, 'status', '--porcelain'), '')
  assert(!git(project.path, 'worktree', 'list', '--porcelain').includes('/parallel/'))
  assert.equal(new Engine(root).db.tasks.find((x) => x.id === id)?.runs.length, 2)
})

test('复核启动前记录被锁，补存不自动发送，重启后可单独重试', async (ctx) => {
  const { e, t, act, send, done, calls, root } = scenario(ctx, {
    codex: [file('doc.md', '分支内结果')],
    claude: [{ answer: '手动重试的复核' }],
  })
  const rename = fs.renameSync
  const stub = ctx.mock.method(fs, 'renameSync', (src: fs.PathLike, dest: fs.PathLike) => {
    if (dest === e.file && t.runs.length === 2)
      throw Object.assign(Error('file locked'), { code: 'EBUSY' })
    return rename(src, dest)
  })
  select(e, t)
  send('编写升级文档')
  await done()
  assert.equal(e.saveIssue, '文件正被占用')
  assert.equal(t.runs[1].state, '失败')
  assert.match(t.runs[1].error || '', /未发送/)
  assert.equal(t.draft, '')
  assert.equal(fs.readFileSync(path.join(t.dir, 'doc.md'), 'utf8'), '分支内结果')
  stub.mock.restore()
  act('retrySave')
  assert(!e.saveIssue)
  const fresh = new Engine(root)
  const current = fresh.db.tasks[0]
  assert.equal(current.runs.length, 2)
  assert.equal(current.draft, '')
  assert.equal(current.runs[1].state, '失败')
  assert.deepEqual(calls(), ['codex-0.txt'])
  fresh.handle({
    action: 'retry',
    id: t.id,
    value: current.runs[1].dispatch!.id,
    version: hash(fresh.detail(current).context),
  })
  await until(() => !fresh.stops.has(t.id), '重试未结束')
  assert.equal(current.runs.at(-1)?.answer, '手动重试的复核')
  assert.deepEqual(calls(), ['claude-0.txt', 'codex-0.txt'])
})

test('复核期间重启只恢复为未完成，保留后写草稿，恢复后允许只重试复核', async (ctx) => {
  const { e, t, act, send, called, calls, done, release, root } = scenario(ctx, {
    codex: [file('文档.md', '复核时的文件')],
    claude: [{ answer: '过时的答复', gate: 'reviewing' }, { answer: '重启后再次核对' }],
  })
  select(e, t)
  send('编写步骤文档')
  await until(() => called('claude-0'), '复核未启动')
  act('draft', '下一条保留')
  // Save the live checkpoint. Let the local child exit before reopening it so
  // the simulated restart never has two engines writing to one fixture.
  const live = JSON.stringify(e.db)
  const log = path.join(e.board(t), 'thread-log.md')
  const history = fs.readFileSync(log)
  release('reviewing')
  await done()
  fs.writeFileSync(e.file, live)
  fs.writeFileSync(log, history)
  const fresh = new Engine(root)
  const current = fresh.db.tasks[0]
  const failed = current.runs[1]
  assert.equal(current.draft, '下一条保留')
  assert(!current.direct)
  assert.equal(failed.state, '已中断')
  assert.equal(status(current), '复核未完成')
  assert.equal(calls().length, 2)
  fresh.handle({
    action: 'retry',
    id: current.id,
    value: failed.dispatch!.id,
    version: hash(fresh.detail(current).context),
  })
  await until(() => !fresh.stops.has(current.id), '重试未结束')
  assert.equal(current.runs.length, 2)
  assert.equal(current.runs[1].answer, '重启后再次核对')
  assert.deepEqual(calls(), ['claude-0.txt', 'claude-1.txt', 'codex-0.txt'])
  assert.equal(current.draft, '下一条保留')
})

test('执行开始前即有未提交改动，只送本轮新增的行，作者归属只按实际范围核对', async (ctx) => {
  const { e, t, act, send, done, stdin, root } = scenario(
    ctx,
    {
      claude: [file('old.md', '无关的旧资料'), { answer: '原需要补上备份条件' }],
      codex: [file('说明.md', '已有内容\n新增步骤\n')],
    },
    'claude',
  )
  act('single', 'yes')
  send('编写旧文档')
  await done()
  act('single', 'no')
  fs.writeFileSync(path.join(t.dir, '说明.md'), '已有内容\n')
  select(e, t)
  send('修改说明文档，添加步骤')
  await done()
  const check = stdin('claude-1')
  assert.match(check, /接续.*说明\.md/)
  assert.match(check, /\+新增步骤/)
  assert.doesNotMatch(check, /\+已有内容|无关的旧资料|编写旧文档/)
  assert.equal(t.runs.at(-1)?.state, '已完成')
  assert.equal(new Engine(root).db.tasks[0].runs.at(-1)?.state, '已完成')
})

test('自动复核也会区分文件摘要和实际差异，不把项目说明交给下一个模型', async (ctx) => {
  const { e, t, send, done, stdin } = scenario(ctx, {
    codex: [file('AGENTS.md', 'LOCAL-ONLY-RULES')],
    claude: [{ answer: '请核对原文' }],
  })
  select(e, t)
  send('编写 AGENTS.md 的项目说明')
  await done()
  assert.equal(t.runs[1]?.state, '已完成', t.runs[0]?.reviewGap)
  assert.match(stdin('claude-0'), /AGENTS\.md · 项目说明变更/)
  assert.match(stdin('claude-0'), /未附行级差异/)
  assert.match(stdin('claude-0'), /只看到现稿/)
  assert.doesNotMatch(stdin('claude-0'), /LOCAL-ONLY-RULES/)
})
