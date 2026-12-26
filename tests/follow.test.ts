import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { directKey } from '../src/direct'
import { Engine } from '../src/main/engine'
import { hash } from '../src/main/workspace'
import type { AnswerSource, Provider, Task } from '../src/shared'
import { file, scenario, until } from './team-fixture'

const image =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

function actions(e: Engine, t: Task) {
  const id = t.id
  const direct = (value: string, recipients?: Provider[], source?: AnswerSource) =>
    e.handle({
      action: 'direct',
      id,
      value,
      recipients,
      source,
      directKey: directKey(t.direct),
    })
  const send = (value: string) => {
    e.handle({ action: 'draft', id, value })
    e.handle({
      action: 'send',
      id,
      value,
      directKey: directKey(t.direct),
      version: hash(e.detail(t).context),
    })
  }
  const done = () => until(() => !e.stops.has(id), '没有收到答复')
  const compare = async (q = '两种方式怎样取舍？', first: Provider = 'google') => {
    direct('compare', [first, 'claude'])
    send(q)
    await done()
    return e.detail(t).answers!
  }
  return { direct, send, done, compare }
}

test('讨论沿选中回答继续，保留草稿，换人只问一次，不附其他回答、旧消息或上轮图片', async (ctx) => {
  const { e, calls, stdin, root } = scenario(ctx, {
    codex: [{ answer: '早先内部消息' }, { answer: '采用分档计费' }, { answer: '下面是反例' }],
    claude: [{ answer: '按天折算' }],
  })
  e.handle({ action: 'talk' })
  const t = e.db.tasks[0]
  const { direct, send, done, compare } = actions(e, t)
  const id = t.id
  e.handle({ action: 'single', id, value: 'yes' })
  send('独立旧问题')
  await done()
  e.handle({ action: 'rename', id, value: '计费' })
  e.handle({ action: 'single', id, value: 'no' })
  e.handle({ action: 'attach', id, value: image })
  const refs = await compare('费用怎么算？', 'codex')
  assert.deepEqual(
    refs.map((x) => x.provider),
    ['codex', 'claude'],
  )
  const source = refs[1]
  assert(!JSON.stringify(refs).includes('按天折算'))
  const before = t.provider
  const draft = '请举一个反例'
  e.handle({ action: 'draft', id, value: draft })
  direct('follow', ['claude'], source)
  const key = directKey(t.direct)
  assert.equal(t.draft, draft)
  assert.equal(t.attachments?.length, 0)
  assert.deepEqual(t.direct?.providers, ['claude'])
  assert.throws(() => direct('pair', ['claude', 'codex'], source), /Git/)
  assert.throws(() => direct('follow', ['google', 'codex'], source), /接收/)
  direct('follow', ['codex'], source)
  assert.notEqual(directKey(t.direct), key)
  assert.equal(t.provider, before)
  assert.equal(calls().length, 3)
  assert.equal(t.draft, draft)
  const preview = e.detail(t).context
  assert.match(preview, /费用怎么算？/)
  assert.match(preview, /按天折算/)
  assert.doesNotMatch(preview, /分档计费|早先内部消息|独立旧问题|thread-log\.md/)
  assert.throws(
    () =>
      e.handle({ action: 'send', id, version: hash(preview), directKey: key, value: draft }),
    /接收/,
  )
  const fresh = new Engine(root)
  const saved = fresh.db.tasks.find((x) => x.id === id)!
  assert.equal(saved.draft, draft)
  assert.equal(directKey(saved.direct), directKey(t.direct))
  const next = actions(fresh, saved)
  next.send(draft)
  await next.done()
  const r = saved.runs.at(-1)!
  assert.equal(r.mode, '讨论')
  assert(!r.dispatch?.planner && !r.native && !r.attachments?.length)
  assert.equal(r.state, '已完成')
  assert.equal(calls().length, 4)
  assert(!saved.direct && !saved.draft && !fresh.detail(saved).answers)
  assert(stdin('codex-2').includes(preview))
  assert.equal(stdin('codex-2').split('按天折算').length, 2)
  assert.doesNotMatch(stdin('codex-2'), /分档计费|早先内部消息|独立旧问题/)
  assert.match(stdin('codex-2'), /请举一个反例/)
})

test('可从不完整的一轮选择已完成的回答，停用的原模型不改派，取消保留新草稿和附件', async (ctx) => {
  const { e, t, calls, act, called, release, stdin } = scenario(ctx, {
    google: [{ answer: '可以选择' }],
    claude: [{ answer: '不可选择', partial: '不能当成完整答复', fail: true, gate: 'later' }],
    codex: [{ answer: '只读参考' }],
  })
  const { direct, send, done } = actions(e, t)
  direct('compare', ['google', 'claude'])
  send('哪个方案合适？')
  await until(() => called('claude-0') && t.runs[0]?.state === '已完成', '等待少了一位')
  assert(!e.detail(t).answers?.length)
  release('later')
  await done()
  const d = e.detail(t)
  assert.equal(d.comparison, undefined)
  assert.deepEqual(
    d.answers?.map((x) => x.provider),
    ['google'],
  )
  const source = d.answers![0]
  act('draft', '新草稿')
  act('attach', image)
  const files = structuredClone(t.attachments)
  e.db.tools.google.version = ''
  direct('follow', ['google'], source)
  assert.throws(() => send('新草稿'), /Google|Gemini|反重力|谷歌/)
  assert.deepEqual(t.direct?.providers, ['google'])
  assert.equal(calls().length, 2)
  direct('')
  assert(!t.direct)
  assert.equal(t.draft, '新草稿')
  assert.deepEqual(t.attachments, files)
  direct('follow', ['codex'], source)
  send('修改费用算法')
  await done()
  assert.equal(t.runs.at(-1)?.mode, '审阅')
  assert.equal(t.runs.at(-1)?.attachments?.length, 1)
  assert.match(stdin('codex-0'), /可以选择/)
  assert.doesNotMatch(stdin('codex-0'), /不能当成完整答复|不可选择/)
  assert.equal(calls().length, 3)
})
test('用原问题和整份回答校验选择，修改、删除、换轮都不能借用旧答复', async (ctx) => {
  const { e, t, calls, act } = scenario(ctx, {
    google: [{ answer: '原意见' }, { answer: '另一轮' }],
    claude: [{ answer: '对照' }, { answer: '新对照' }],
  })
  const { direct, compare, send } = actions(e, t)
  const source = (await compare())[0]
  const original = e.detail(t).log
  const log = path.join(e.board(t), 'thread-log.md')
  const choose = (s: AnswerSource) => direct('follow', ['claude'], s)
  assert.throws(() => choose({ ...source, provider: 'claude' }), /回答/)
  assert.throws(() => choose({ ...source, revision: '0'.repeat(64) }), /回答/)
  choose(source)
  for (const value of [original.replace('原意见', '用户更正'), '']) {
    fs.writeFileSync(log, value)
    const d = e.detail(t)
    assert(!d.answers?.length)
    assert.doesNotMatch(d.context, /原意见|对照/)
    assert.throws(() => send('保留这条'), /回答|来源/)
    assert.equal(t.draft, '保留这条')
  }
  assert.equal(calls().length, 2)
  fs.writeFileSync(log, original)
  act('direct')
  await compare('另一个问题')
  assert.throws(() => choose(source), /回答/)
  assert.equal(calls().length, 4)
})
test('追问中断只补这一步，不重复选中内容、不覆盖下一条，已完成后旧选择作废', async (ctx) => {
  const { e, t, act, calls, stdin } = scenario(ctx, {
    google: [{ answer: '首选方案' }],
    claude: [{ answer: '其他方案' }],
    codex: [{ answer: '', fail: true }, { answer: '补上缺口' }],
  })
  const { direct, compare, send, done } = actions(e, t)
  const source = (await compare())[0]
  direct('follow', ['codex'], source)
  send('哪里还有问题？')
  await done()
  const failed = t.runs.at(-1)!
  assert.equal(failed.state, '失败')
  assert.deepEqual(t.direct?.source, source)
  assert.equal(t.draft, '哪里还有问题？')
  assert.equal(e.detail(t).answers?.[0].id, source.id)
  act('draft', '下一轮草稿')
  act('retry', failed.dispatch!.id, hash(e.detail(t).context))
  await done()
  assert.equal(calls().length, 4)
  assert.equal(t.draft, '下一轮草稿')
  assert(!t.direct && !e.detail(t).answers)
  assert.equal(t.runs.at(-1)?.state, '已完成')
  for (const key of ['codex-0', 'codex-1']) {
    assert.equal(stdin(key).split('首选方案').length, 2)
    assert.doesNotMatch(stdin(key), /其他方案|下一轮草稿/)
  }
})

test('项目沿选定方案执行和复核，计划只作参考，执行人自评和其他答案不交给复核人', async (ctx) => {
  const { e, t, calls, stdin, act } = scenario(ctx, {
    google: [{ answer: '仅改说明书，增加首次登录步骤。' }],
    claude: [{ answer: '删除兼容层' }, { answer: '未验证，请补充示例。' }],
    codex: [{ ...file('入门.md', '首次登录\n'), answer: '已经全部验收 SELF_CHECK' }],
  })
  const { compare, direct, send, done } = actions(e, t)
  const source = (await compare('怎样帮助新人？'))[0]
  const plan = () => direct('pair', ['codex', 'claude'], source)
  direct('follow', ['codex'], source)
  act('draft', '请只谈风险')
  plan()
  assert.equal(t.draft, '请只谈风险')
  assert.throws(() => send('只读，谈谈风险'), /只读/)
  assert.equal(calls().length, 2)
  direct('follow', ['codex'], source)
  plan()
  assert.deepEqual(t.direct?.source, source)
  send('编写入门文档，并保留兼容层')
  await done()
  assert.equal(t.runs.at(-1)?.state, '已完成')
  assert.equal(t.runs.at(-1)?.reviewedVersion, e.detail(t).version)
  assert.equal(fs.readFileSync(path.join(t.dir, '入门.md'), 'utf8'), '首次登录\n')
  for (const key of ['codex-0', 'claude-1']) {
    const text = stdin(key)
    assert.match(text, /怎样帮助新人？/)
    assert.match(text, /仅供参考/)
    assert.match(text, /编写入门文档，并保留兼容层/)
    assert.equal(text.split('仅改说明书').length, 2)
    assert.doesNotMatch(text, /SELF_CHECK|删除兼容层|请只谈风险/)
  }
  assert(!t.direct && !e.detail(t).answers)
  assert.equal(calls().length, 4)
})

test('长问题和长答复在 16000 字内保留首尾，改掉省略区也拒绝旧选择', async (ctx) => {
  const { e, t, calls } = scenario(ctx, {
    google: [{ answer: '回答开头' + '👩🏽‍💻'.repeat(3000) + '回答结尾' }],
    claude: [{ answer: '无关的短答案' }],
  })
  const { compare, direct } = actions(e, t)
  const source = (await compare('提问开头' + '测'.repeat(18000) + '提问结尾'))[0]
  const before = e.detail(t).context.length
  direct('follow', ['google'], source)
  const d = e.detail(t)
  assert(d.selectedExcerpt)
  assert(d.context.length <= before + 300)
  assert.match(d.context, /提问开头.*\n.*省略.*\n.*提问结尾/s)
  assert.match(d.context, /回答开头(?:👩🏽‍💻)*\n.*省略.*\n(?:👩🏽‍💻)*回答结尾/)
  assert.doesNotMatch(d.context, /无关的短答案|�/)
  const g = t.runs.find((r) => r.id === source.id)!
  const fileName = path.join(e.board(t), 'thread-log.md')
  const mid = '👩🏽‍💻'.repeat(1200)
  const change = (s: string) => s.replace(mid + '👩🏽‍💻', mid + '👨🏽‍💻')
  g.answer = change(g.answer)
  fs.writeFileSync(fileName, change(d.log))
  assert.notEqual(e.detail(t).answers?.[0].revision, source.revision)
  assert.throws(() => direct('follow', ['claude'], source), /回答/)
  assert.equal(calls().length, 2)
})

test('仅当前模型不借用其他接收者，换账号或旧选择也必须停下重选', async (ctx) => {
  const { e, t, calls, act } = scenario(ctx, {
    google: [{ answer: '原回答' }],
    claude: [{ answer: '另一个方案' }],
    codex: [{ answer: '我的看法' }],
  })
  const { compare, direct, send, done } = actions(e, t)
  const choices = await compare()
  const source = choices[0]
  act('single', 'yes')
  direct('follow', ['google'], source)
  assert.throws(() => send('请继续'), /一个模型/)
  assert.throws(() => direct('pair', ['codex', 'claude'], source), /一个模型/)
  direct('follow', ['codex'], source)
  const before = directKey(t.direct)
  direct('follow', ['codex'], choices[1])
  assert.notEqual(directKey(t.direct), before)
  const prior = e.db.tools.codex.account
  e.db.tools.codex.account = '另一个账号'
  assert.throws(() => send('请继续'), /账号/)
  assert.equal(calls().length, 2)
  e.db.tools.codex.account = prior
  send('请继续')
  await done()
  assert(t.single)
  assert.equal(calls().length, 3)
  assert.equal(t.runs.at(-1)?.provider, 'codex')
})

test('执行中删改选定回答，保留新文件，复核不会收到已经撤回的资料', async (ctx) => {
  const { e, t, calls, called, release } = scenario(ctx, {
    google: [{ answer: '同意在发布前试用' }],
    claude: [{ answer: '改用白名单' }],
    codex: [file('试用.md', '第一步\n', 'hold')],
  })
  const { compare, direct, send, done } = actions(e, t)
  const source = (await compare())[0]
  direct('follow', ['codex'], source)
  direct('pair', ['codex', 'claude'], source)
  send('编写试用文档')
  await until(() => called('codex-0'), '执行人未接手')
  const log = path.join(e.board(t), 'thread-log.md')
  fs.writeFileSync(log, '已撤回旧讨论')
  release('hold')
  await done()
  assert.equal(calls().length, 3)
  assert.equal(fs.readFileSync(log, 'utf8'), '已撤回旧讨论')
  assert.equal(t.runs.at(-1)?.state, '已完成')
  assert.match(t.runs.at(-1)?.reviewGap || '', /记录已修改/)
  assert.equal(fs.readFileSync(path.join(t.dir, '试用.md'), 'utf8'), '第一步\n')
})

test('部分失败恢复的旧问题和图不会跟着追问，取消可找回，新贴的同一张图片按新附件保留', async (ctx) => {
  const { e, t, act, stdin } = scenario(ctx, {
    codex: [{ answer: '建议先试点' }, { answer: '试点地区需要选择' }],
    claude: [{ answer: '', fail: true }],
  })
  const { direct, compare, send, done } = actions(e, t)
  const question = '这份表格怎么看？'
  act('attach', image)
  const initial = t.attachments![0].src
  const source = (await compare(question, 'codex'))[0]
  assert.equal(t.draft, question)
  assert.equal(t.attachments![0].src, initial)
  direct('follow', ['codex'], source)
  assert.equal(t.draft, '')
  assert.equal(t.attachments?.length, 0)
  direct('pair', ['codex', 'claude'], source)
  direct('follow', ['codex'], source)
  direct('')
  assert.equal(t.draft, question)
  assert.equal(t.attachments![0].src, initial)
  act('draft', '找出可能出错的地方')
  act('attach', image)
  const added = t.attachments![1].src
  assert.notEqual(initial, added)
  direct('follow', ['codex'], source)
  assert.equal(t.draft, '找出可能出错的地方')
  assert.deepEqual(
    t.attachments?.map((x) => x.src),
    [added],
  )
  send(t.draft)
  await done()
  assert.equal(t.runs.at(-1)?.state, '已完成')
  assert.deepEqual(
    t.runs.at(-1)?.attachments?.map((x) => x.src),
    [added],
  )
  assert.equal(stdin('codex-1').split(question).length, 2)
  assert.equal(t.runs[0].attachments![0].src, initial)
})

test('沿方案执行后只重试失败的复核，来源已变时不重发旧问题和答案', async (ctx) => {
  const { e, t, act, calls, stdin } = scenario(ctx, {
    google: [{ answer: '先核对目录，再演练迁移' }],
    claude: [{ answer: '只复制文件' }, { answer: '', fail: true }, { answer: '缺少回滚演练' }],
    codex: [file('迁移.md', '核对目录\n')],
  })
  const { direct, compare, send, done } = actions(e, t)
  const choice = (await compare())[0]
  direct('follow', ['codex'], choice)
  direct('pair', ['codex', 'claude'], choice)
  send('编写迁移步骤')
  await done()
  const last = t.runs.at(-1)!
  assert.equal(last.state, '失败')
  assert.equal(last.provider, 'claude')
  assert(!e.detail(t).answers)
  const retry = () => act('retry', last.dispatch!.id, hash(e.detail(t).context))
  const log = path.join(e.board(t), 'thread-log.md')
  const previous = fs.readFileSync(log, 'utf8')
  fs.writeFileSync(log, '用户已移除原始方案')
  assert.throws(retry, /历史|原回答|变化/)
  assert.equal(calls().length, 4)
  fs.writeFileSync(log, previous)
  act('draft', '这段新草稿不应转发')
  retry()
  await done()
  assert.deepEqual(calls(), [
    'claude-0.txt',
    'claude-1.txt',
    'claude-2.txt',
    'codex-0.txt',
    'google-0.txt',
  ])
  assert.equal(t.draft, '这段新草稿不应转发')
  assert.equal(t.runs.at(-1)?.state, '已完成')
  assert.match(stdin('claude-2'), /先核对目录，再演练迁移/)
  assert.doesNotMatch(stdin('claude-2'), /新草稿|只复制文件/)
  assert.equal(t.runs.at(-1)?.context, last.context)
})
