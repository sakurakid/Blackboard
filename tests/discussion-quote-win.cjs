// Use the same free discussion that already has a first prompt and an image.
// Only the second, local receiver writes this request; the system clipboard stays untouched.
const fs = require('node:fs')
const assert = require('node:assert/strict')
const path = require('node:path')

const receiver = String.raw`#!/usr/bin/env node
const fs=require('node:fs')
if (process.argv.includes('--version')){console.log('fixture');process.exit(0)}
if (process.argv[2]==='auth'){console.log('{"loggedIn":true}');process.exit(0)}
if (process.argv.includes('acceptEdits'))process.exit(12)
const message=fs.readFileSync(0,'utf8')
fs.writeFileSync(__dirname+'/received-quote.txt',message,{flag:'wx'})
console.log(JSON.stringify({type:'result',result:'先定时间，每晚睡前读十分钟就好。'}))
`

async function check({ p, box, shot, snapshot, root, context, panel }) {
  const before = await box.inputValue()
  const incoming = path.join(root, 'received-quote.txt')
  const body = p.locator('.stream .message .answer .prose p').first()
  const badge = p.locator('.box .opinion')
  const floating = p.locator('button.quote-selected')
  const first = '先选两本书'
  const chosen = '再安排阅读时间'
  const draft = '如果晚上很累，有更容易坚持的办法吗？'
  const select = async (text) => {
    await body.evaluate((el, text) => {
      const node = el.firstChild
      const start = node.textContent.indexOf(text)
      if (start < 0) throw Error('Missing selected text')
      document.activeElement.blur()
      const range = document.createRange()
      range.setStart(node, start)
      range.setEnd(node, start + text.length)
      const selection = getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
    }, text)
    await floating.waitFor()
  }
  const choose = async (name) => {
    const key = { Codex: 'codex', Google: 'google', Claude: 'claude' }[name]
    await p.locator('.tools .model').click()
    const picker = p.locator('.model-picker')
    const direct = picker.locator(
      '.provider-row[data-provider=' + key + '] .provider-direct:not(.provider-expand)',
    )
    if (await direct.count()) await direct.click()
    else {
      await picker
        .locator('.provider-row[data-provider=' + key + '] :is(.provider-expand, .provider-more)')
        .first()
        .click()
      await picker.locator('.model-row:enabled').first().click()
    }
    await picker.waitFor({ state: 'hidden' })
  }
  assert.equal(await p.locator('.stream .quote-opinion').count(), 0)
  await box.fill(draft)
  await select(first)
  await shot('talk-selection')
  await p.keyboard.press('r')
  await badge.getByText(first, { exact: true }).waitFor()
  assert.equal(await box.inputValue(), draft)
  assert(await box.evaluate((input) => input === document.activeElement))
  await box.press('r')
  assert.equal(await box.inputValue(), draft + 'r')
  await box.fill(draft)
  await select(chosen)
  assert.match(await floating.innerText(), /替换引用/)
  await floating.click()
  await badge.getByText(chosen, { exact: true }).waitFor()
  await badge.getByLabel('移除引用').click()
  await badge.waitFor({ state: 'hidden' })
  assert.equal(await box.inputValue(), draft)
  assert.equal(await p.locator('.agency').getAttribute('aria-label'), '自动协作')
  await select(chosen)
  await floating.click()
  await badge.getByText(chosen, { exact: true }).waitFor()
  assert.equal(await badge.locator('.opinion-label').textContent(), 'Codex')
  assert.equal(await p.locator('.send-review,.review-badge,.branch-link').count(), 0)
  await choose('Claude')
  await p.reload()
  await badge.getByText(chosen, { exact: true }).waitFor()
  assert.equal((await snapshot()).tasks[0].provider, 'claude')
  assert.equal(await box.inputValue(), draft)
  assert.equal(await p.locator('.agency').getAttribute('aria-label'), '仅当前模型')
  assert.equal(await p.locator('.tools .send').isEnabled(), true)
  await shot('talk-quote')
  await context.click()
  await panel.getByText(/引用选段/).waitFor()
  assert.doesNotMatch(
    await panel.locator('.context-sources').innerText(),
    /近期对话|任务标题|原始要求|张图片/,
  )
  await panel.locator('summary').click()
  const proof = await panel.locator('.context-text').innerText()
  assert(proof.includes(chosen))
  assert.doesNotMatch(proof, /先选两本书|本周读书计划|Codex|thread-log|历史回答/)
  await shot('talk-quote-context')
  await p.keyboard.press('Escape')
  assert(!fs.existsSync(incoming))
  await box.press('Enter')
  await p.getByText('先定时间，每晚睡前读十分钟就好。', { exact: true }).waitFor()
  assert.equal(await badge.count(), 0)
  assert.equal(await p.locator('.stream .opinion').count(), 1)
  assert.equal(await p.locator('.agency').getAttribute('aria-label'), '自动协作')
  assert.equal((await snapshot()).tasks[0].runs.length, 2)
  const text = fs.readFileSync(incoming, 'utf8')
  assert(text.includes(chosen) && text.includes(draft))
  assert.doesNotMatch(text, /先选两本书|本周读书计划|Codex|thread-log|rotation\.ts|data:image/)
  await shot('talk-quote-sent')
  await choose('Codex')
  await box.fill(before)
  console.log(
    'Discussion selection, replacement, receiver, material, reload, draft and single delivery OK',
  )
}

module.exports = { receiver, check }
