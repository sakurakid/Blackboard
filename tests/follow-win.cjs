// Runs inside the two-provider packaged Windows scenario. Each mock writes
// a separate file exclusively, so an extra invocation cannot pass unnoticed.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const script = String.raw`
if (text.includes('付款通知迟到') || text.includes('分步迁移说明')) {
  const ask=text.includes('付款通知迟到')
  const selected=text.includes('用户选定的回答')
  const write=args.includes('workspace-write')
  const action=ask?'ask':!selected?'compare':write?'write':'check'
  fs.writeFileSync(path.join(__dirname,action+'-'+name+'.follow'),text,{flag:'wx'})
  if (write){
    if (ask || !selected || name!=='codex')process.exit(10)
    fs.writeFileSync('迁移.md','先备份，再切换。\n')
  }else if (!args.includes(name==='claude'?'dontAsk':'read-only'))process.exit(11)
  const reply=ask?'支付回调可能晚于自动解锁，应保留核对记录。':write?'全部已验证 SELF_APPROVED':selected?'文档缺少恢复旧版本的方法。':name==='codex'?'采用原地覆盖。':'分两步操作，先备份再切换。'
  if(name==='codex'){
    console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:reply}}))
    console.log(JSON.stringify({type:'turn.completed'}))
  }else console.log(JSON.stringify({type:'result',result:reply}))
  return
}
`
const logs = (root) =>
  fs
    .readdirSync(root)
    .filter((x) => x.endsWith('.follow'))
    .sort()
const request = (root, name) => fs.readFileSync(path.join(root, name + '.follow'), 'utf8')
const fit = async (locator) =>
  assert(
    await locator.evaluate(
      (el) =>
        el.scrollWidth <= el.clientWidth + 1 &&
        el.getBoundingClientRect().top >= 0 &&
        el.getBoundingClientRect().bottom <= innerHeight,
    ),
  )
const setSize = (app) =>
  app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(860, 600))
const choice = (p) => p.getByRole('button', { name: '沿 Claude 的回答继续' })
const loaded = (p, who) =>
  p.waitForFunction((who) => {
    const el = document.querySelector('.follow-recipients select')
    return el && !el.disabled && el.value === who
  }, who)
async function ask({ app, p, box, root, shot, state, earlyEnter }) {
  await setSize(app)
  const draft = '如果付款通知迟到，怎样避免重复预订？'
  const receiver = p.getByLabel('追问对象')
  const bar = p.locator('.follow-recipients')
  const execute = p.getByRole('button', { name: '按此执行' })
  assert.equal(await p.locator('.follow-answer').count(), 2)
  await box.fill(draft)
  await shot('follow-compare')
  await earlyEnter(choice(p))
  await loaded(p, 'claude')
  assert.equal(await box.inputValue(), draft)
  assert.equal(await execute.count(), 0)
  assert.deepEqual(logs(root), [])
  await p.getByLabel('取消引用回答').click()
  await bar.waitFor({ state: 'hidden' })
  assert.equal(await box.inputValue(), draft)
  await choice(p).focus()
  await choice(p).press('Enter')
  await loaded(p, 'claude')
  await receiver.selectOption('codex')
  await loaded(p, 'codex')
  await fit(bar)
  await shot('follow-ask')
  assert.deepEqual(logs(root), [])
  await p.reload()
  await loaded(p, 'codex')
  assert.equal(await box.inputValue(), draft)
  await p.getByTitle('查看下轮上下文').click()
  const preview = p.locator('.context-panel')
  await preview.getByText(/上轮图片/).waitFor()
  await preview.locator('.context-raw summary').click()
  const material = await preview.locator('.context-text').innerText()
  assert.match(material, /短暂锁定时段/)
  assert.doesNotMatch(material, /唯一约束/)
  await fit(preview)
  await shot('follow-material')
  await p.keyboard.press('Escape')
  await box.press('Enter')
  await p
    .getByText(/支付回调可能晚于自动解锁/)
    .first()
    .waitFor()
  assert.deepEqual(logs(root), ['ask-codex.follow'])
  assert(request(root, 'ask-codex').includes(material))
  assert.doesNotMatch(request(root, 'ask-codex'), /唯一约束/)
  assert.equal(await p.locator('.follow-answer').count(), 0)
  assert.equal(await p.locator('.source-heading').count(), 1)
  const snapshot = await state()
  const task = snapshot.tasks.find((t) => t.id === snapshot.current)
  assert(!task.direct && !task.draft && task.runs.length === 3)
  assert.equal(task.runs.at(-1).mode, '讨论')
  await shot('follow-asked')
}
async function execute({ p, box, root, shot, state, pid }) {
  const created = await p.evaluate(
    (id) => window.desk.invoke({ action: 'new', id, value: '更新文档' }),
    pid,
  )
  await p.reload()
  await p.locator('#task-' + created.current + '.active').waitFor()
  await box.fill('分步迁移说明应该怎么写？')
  await p.getByTitle('添加附件', { exact: true }).click()
  await p.locator('.attachment-menu').getByText('两家分别回答').click()
  await p.locator('.direct-recipients').waitFor()
  await box.press('Enter')
  await choice(p).waitFor()
  await box.fill('先只读，讨论一下风险')
  await choice(p).click()
  await loaded(p, 'claude')
  const toPair = p.getByRole('button', { name: '按此执行' })
  await fit(toPair)
  await shot('follow-project')
  await toPair.click()
  const pair = p.locator('.pair-recipients')
  const actor = pair.getByLabel('执行人', { exact: true })
  await pair.getByText(/当前要求为只读/).waitFor()
  assert.equal(await actor.inputValue(), 'claude')
  assert(await p.locator('.compose .send').isDisabled())
  await pair.getByRole('button', { name: '改为追问', exact: true }).click()
  await loaded(p, 'claude')
  assert.equal(await box.inputValue(), '先只读，讨论一下风险')
  await p.getByLabel('追问对象').selectOption('codex')
  await loaded(p, 'codex')
  await toPair.click()
  await pair.waitFor()
  assert.equal(await actor.inputValue(), 'codex')
  assert.equal(await pair.getByLabel('复核人', { exact: true }).inputValue(), 'claude')
  await box.fill('按此方案修改迁移.md 是否可行？')
  await pair
    .getByRole('status')
    .filter({ hasText: /改为追问.*如「更新 README.md」/ })
    .waitFor()
  await p.locator('.tools .foot').getByText('本轮只读', { exact: true }).waitFor()
  assert(await p.locator('.compose .send').isDisabled())
  await box.press('Enter')
  await fit(pair)
  await shot('follow-question')
  const draft = '请按此方案编写迁移.md，列出备份、切换和还原方法。'
  await box.fill(draft)
  await p.locator('.compose .send:enabled').waitFor()
  await fit(pair)
  const prior = ['ask-codex.follow', 'compare-claude.follow', 'compare-codex.follow']
  assert.deepEqual(logs(root), prior)
  await shot('follow-execute')
  await p.getByTitle('查看下轮上下文').click()
  const preview = p.locator('.context-panel')
  await preview.getByText(/复核人也会看到/).waitFor()
  assert.deepEqual(await preview.locator('.context-access').allInnerTexts(), [
    '执行 · 可写',
    '复核 · 只读',
  ])
  await preview.locator('.context-raw summary').click()
  await fit(preview)
  await shot('follow-pair-context')
  await p.keyboard.press('Escape')
  await box.press('Enter')
  await p
    .getByText(/文档缺少恢复旧版本的方法/)
    .first()
    .waitFor()
  assert.deepEqual(logs(root), [...prior, 'check-claude.follow', 'write-codex.follow'].sort())
  for (const which of ['write-codex', 'check-claude']) {
    const text = request(root, which)
    assert.match(text, /分两步操作/)
    assert(text.includes(draft))
    assert.doesNotMatch(text, /采用原地覆盖|SELF_APPROVED|先只读，讨论一下风险/)
  }
  const d = await state()
  const task = d.tasks.find((t) => t.id === created.current)
  assert.equal(task.runs.at(-1).reviewedVersion, d.detail.version)
  assert(!task.direct && task.runs.length === 4)
  await shot('follow-reviewed')
  console.log(
    'Selected answer, keyboard, cancelled and restored drafts, single call and independent review OK',
  )
}
async function partial({ p, box, retry }) {
  const original = await box.inputValue()
  assert.match(original, /两个 Git 恢复方案/)
  const choice = p.locator('.follow-answer')
  assert.equal(await choice.count(), 1)
  await choice.click()
  await loaded(p, 'codex')
  assert.equal(await box.inputValue(), '')
  assert.equal(await retry.count(), 0)
  await p.reload()
  await loaded(p, 'codex')
  assert.equal(await box.inputValue(), '')
  await p.getByLabel('取消引用回答').click()
  await retry.waitFor()
  assert.equal(await box.inputValue(), original)
}
module.exports = { script, ask, execute, partial }
