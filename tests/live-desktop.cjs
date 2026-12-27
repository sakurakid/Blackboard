// Explicit, billable desktop integration test. Only synthetic project data is used.
const { _electron } = require('playwright-core')
const assert = require('node:assert/strict')
const { setTimeout: wait } = require('node:timers/promises')

async function main() {
  if (process.env.DESK_LIVE !== '1') throw Error('设置 DESK_LIVE=1 才能使用真实模型额度')
  const { handoffProject } = require('tsx/cjs/api').require('./live-handoff.ts', __filename)
  const relay = handoffProject(['RED', 'GREEN', 'BLUE'])
  const env = { ...process.env, DESK_TEST: '1', DESK_TEST_ACCOUNTS: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  const app = await _electron.launch({
    args: env.DESK_APP ? [] : ['.'],
    executablePath: env.DESK_APP,
    env,
    timeout: 25000,
  })
  try {
    const p = await app.firstWindow()
    p.setDefaultTimeout(32000)
    const errors = []
    p.on('pageerror', (e) => errors.push(e.message))
    const state = () => p.evaluate(() => window.desk.invoke({ action: 'get' }))
    const task = (db) => db.tasks.find((t) => t.id === db.current)
    const click = (text, scope = p) => scope.getByText(text, { exact: true }).first().click()
    const dialog = p.locator('dialog[open]:not(.lightbox)')
    const box = p.locator('.compose textarea')
    async function until(label, predicate, timeout = 30000) {
      const deadline = Date.now() + timeout
      while (Date.now() < deadline) {
        assert.deepEqual(errors, [])
        const db = await state()
        if (predicate(db)) return db
        await wait(350)
      }
      throw Error(label + ' 超时')
    }
    const chain = [
      ['google', 'Google'],
      ['claude', 'Claude'],
      ['codex', 'Codex'],
    ]
    await p.locator('.open-project').waitFor()
    assert.equal((await state()).tasks.length, 0, '需要隔离的空测试配置')
    await app.evaluate(({ dialog }, project) => {
      const open = dialog.showOpenDialog
      dialog.showOpenDialog = async () => {
        dialog.showOpenDialog = open
        return { canceled: false, filePaths: [project] }
      }
    }, relay.project)
    await p.locator('.open-project').click()
    const title = '桌面文件接力'
    await dialog.locator('input').first().fill(title)
    await dialog.locator('.branch-options summary').click()
    await dialog.locator('input').last().fill(relay.branch)
    await click('创建任务', dialog)
    await box.waitFor()
    const info = await until(
      '三家 CLI',
      (db) =>
        !db.refreshing &&
        chain.every(([k]) => db.tools[k].version && db.tools[k].catalog?.some((m) => m.id)),
      75000,
    )
    assert.equal(info.projects[0].path, relay.project)
    assert.equal(task(info).title, title)
    assert(!('mode' in task(info)))
    assert.equal(task(info).branch, relay.branch)
    assert.equal(task(info).runs.length, 0)
    for (const [i, [provider, label]] of chain.entries()) {
      const draft = relay.prompt(i)
      await box.fill(draft)
      await p.getByTitle('切换模型').click()
      const key = { Codex: 'codex', Google: 'google', Claude: 'claude' }[label]
      const expand = p.locator(
        '.provider-row[data-provider=' + key + '] :is(.provider-expand, .provider-more)',
      )
      if (await expand.count()) await expand.first().click()
      else await p.locator('.provider-row[data-provider=' + key + '] .provider-direct').click()
      const row = p.locator('.model-row').first()
      await row.waitFor()
      let modelId = await row.getAttribute('title')
      assert(modelId && modelId !== '沿用 CLI 配置')
      await row.click()
      await p.locator('.float').waitFor({ state: 'detached' })
      if (provider === 'google') {
        const low = modelId.replace(/-(xhigh|high|medium)$/, '-low')
        if (low !== modelId && info.tools.google.catalog.some((m) => m.id === low)) {
          await p.getByTitle('切换模型').click()
          await p.locator('.selected-model').getByTitle('思考强度').click()
          await p.locator('.tuning-choice[data-value="low"]').click()
          await p.locator('.selected-model').getByTitle('思考强度').waitFor()
          await p.keyboard.press('Escape')
          await p.locator('.float').waitFor({ state: 'detached' })
          modelId = low
        }
      }
      if (!task(info).single) await p.locator('.agency').filter({ hasText: '自动协作' }).click()
      await p.locator('.agency').filter({ hasText: '仅当前模型' }).waitFor()
      assert.equal(await box.inputValue(), draft)
      const db = await state(),
        t = task(db)
      assert.equal(t.id, task(info).id)
      assert.equal(t.modelId, modelId)
      assert.equal(t.provider, provider)
      assert.equal(t.draft, draft)
      assert.equal(t.runs.length, i)
      assert(t.single && !t.ref && !t.refs?.length && !t.proposal)
      if (i) assert(db.detail.log.includes(relay.prompt(i - 1)))
      await p.getByTitle('发送', { exact: true }).click()
      assert.equal(await dialog.count(), 0, '发送不应弹出确认框')
      await until(provider + ' 启动', (db) => task(db).runs.length > i)
      const done = await until(
        provider + ' 执行与自动测试',
        (db) => {
          const t = task(db)
          return t.runs[i].state !== '执行中' && t.test?.state !== '测试中'
        },
        600000,
      )
      assert.equal(await dialog.count(), 0)
      relay.checkStep(task(done), done.detail, i, provider, modelId)
      assert.notEqual(db.detail.version, done.detail.version)
      if (i === 1) {
        await p.reload()
        await box.waitFor()
        assert.equal(task(await state()).id, t.id)
      }
    }
    await click('提交到分支')
    await click('确认提交', dialog)
    const delivered = await until('提交到本地任务分支', (db) => task(db).commit)
    relay.checkCommit(task(delivered))
    assert(await box.isEditable())
    assert.equal(await box.inputValue(), '')
    assert.deepEqual(errors, [])
  } finally {
    await app.close()
  }
}
main().catch((e) => {
  console.error(e.stack?.slice(0, 450))
  process.exitCode = 1
})
