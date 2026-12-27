// Exercise a real saved step after the task has undone all its changes.
// The background reply completes while a Chinese composition is still open.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')

function fixture() {
  const fs = require('node:fs')
  if (process.argv.includes('--version')) return console.log('fixture')
  const reply = (text) => {
    const item = { type: 'agent_message', text }
    console.log(JSON.stringify({ type: 'item.completed', item }))
    console.log(JSON.stringify({ type: 'turn.completed' }))
  }
  const input = fs.readFileSync(0, 'utf8')
  fs.appendFileSync(__dirname + '/requests', '1')
  if (input.includes('生成本轮的检查记录') && process.argv.includes('workspace-write')) {
    // Keep the combined undo patch below the normal Git command limit.
    fs.mkdirSync('检查')
    for (let n = 0; n < 80; n++) {
      const id = String(n).padStart(2, '0')
      const rows = Array.from(
        { length: 740 },
        (_, i) => 'STEP_' + id + '_' + String(i).padStart(3, '0') + ' ' + 'x'.repeat(59),
      )
      fs.writeFileSync('检查/记录-' + id + '.md', rows.join('\n') + '\n', { flag: 'wx' })
    }
    return reply('已留下 80 份检查记录。')
  }
  if (!input.includes('后台核对说明') || !process.argv.includes('read-only')) process.exit(3)
  fs.writeFileSync(__dirname + '/ready', '1', { flag: 'wx' })
  const deadline = Date.now() + 90000
  function poll() {
    if (fs.existsSync(__dirname + '/stop')) return reply('后台核对结束。')
    if (Date.now() >= deadline) process.exit(4)
    setTimeout(poll, 35)
  }
  poll()
}

async function frames(p, count, offset) {
  return p.evaluate(
    async ([n, offset]) => {
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
      const toggle = document.querySelector('.step-toggle')
      const run = async (trigger, ready) => {
        const limit = performance.now() + 5000
        trigger.click()
        do {
          await frame()
          if (ready()) return
        } while (performance.now() <= limit)
        throw Error('Step preview did not settle')
      }
      const times = []
      let room = Infinity
      for (let i = 0; i < n; i++) {
        await run(toggle, () => document.querySelectorAll('.step-file').length === 80)
        const index = (offset + i * 37) % 80
        const button = document.querySelectorAll('.step-file')[index]
        button.scrollIntoView({ block: 'center', behavior: 'instant' })
        button.focus({ preventScroll: true })
        await frame()
        const start = performance.now()
        await run(button, () => {
          const panel = document.querySelector('.step-preview[aria-busy="false"]')
          if (!panel) return false
          const expected = 'STEP_' + String(index).padStart(2, '0') + '_'
          if (
            !panel.textContent.includes(expected + '000') ||
            panel.textContent.includes(expected + '739') ||
            panel.previousElementSibling !== button ||
            panel.querySelectorAll('pre > div').length !== 240 ||
            !button.textContent.includes('仅显示部分') ||
            document.querySelectorAll('.step-preview').length !== 1
          )
            throw Error('Wrong historical preview ' + index)
          const body = panel.closest('.step-body').getBoundingClientRect()
          const viewport = panel.closest('.stream').getBoundingClientRect()
          const row = button.getBoundingClientRect()
          const first = panel.querySelector('.plus')
          const top = first.getBoundingClientRect()
          const third = first.nextElementSibling.nextElementSibling.getBoundingClientRect()
          const bottom = Math.min(body.bottom, viewport.bottom)
          room = Math.min(room, bottom - top.top)
          if (
            row.top < Math.max(body.top, viewport.top) - 1 ||
            top.top < row.bottom - 1 ||
            third.bottom > bottom + 1
          )
            throw Error(
              'Selected preview not visible ' +
                JSON.stringify({ index, row, top, third, body, viewport }),
            )
          return true
        })
        times.push(performance.now() - start)
        await run(toggle, () => !document.querySelector('.step-file,.step-preview'))
      }
      return { times, room: Math.floor(room) }
    },
    [count, offset],
  )
}

async function run({ app, p, session, dir, act, ask, until, meter, stats, stop }) {
  const sample = await act('sample')
  const original = sample.tasks.find((x) => x.id === sample.current)
  const id = (await act('new', { id: original.pid, value: '交接核查' })).current
  const current = (db) => db.tasks.find((task) => task.id === id)
  await ask(act, id, '请编写项目文档，生成本轮的检查记录')
  await p.reload()
  await p.locator('#task-' + id + '.active').waitFor()
  await p.locator('.step-toggle').waitFor({ timeout: 45000 })
  const written = await act('get')
  const owner = current(written)
  assert.equal(owner.runs.length, 1)
  assert.equal(owner.runs[0].state, '已完成', owner.runs[0].error)
  assert.equal(owner.undo?.files.length, 80)
  const data = path.dirname(await app.evaluate(({ app }) => app.getPath('userData')))
  assert.match(path.basename(data), /^smoke-\d+-[\da-f]+$/)
  const record = path.join(data, 'tasks', id, 'runs', owner.runs[0].id, 'diffs.json')
  const bytes = fs.statSync(record).size
  assert(bytes > 4 * 1024 * 1024)
  const undone = await act('undo', { id, version: owner.undo.id })
  assert.equal(current(undone).restored.files.length, 80)
  assert.equal(undone.detail.changes.length, 0)
  assert(!JSON.stringify(undone).includes('STEP_01_000'))
  const draft = '写到这里'
  await act('draft', { id, value: draft })
  await p.reload()
  await p.locator('.restored').waitFor()
  const box = p.locator('.compose textarea')
  assert.equal(await box.inputValue(), draft)
  const batch = async (label, count, offset) => {
    const before = await meter(true)
    const { times, room } = await frames(p, count, offset)
    const after = await meter()
    assert.equal(after.pids, before.pids)
    assert.deepEqual(after.calls, { stepDiff: count })
    assert.equal(after.refresh, 0)
    assert.equal(after.stepMs.length, count)
    assert.equal(await box.inputValue(), draft)
    await wait(2000)
    const idle = await meter()
    console.log(
      JSON.stringify({
        label,
        bytes,
        room,
        frame: stats(times),
        read: stats(after.stepMs),
        calls: after.calls,
        refresh: after.refresh,
        afterMiB: after.appMiB,
        idleMiB: idle.appMiB,
        after: after.memory,
        idle: idle.memory,
      }),
    )
  }
  await batch('warm', 6, 1)
  // 37 is coprime to 80, and 20 * 37 = 20 mod 80. Visit each file exactly once.
  for (let wave = 0; wave < 4; wave++) await batch('step-' + (wave + 1), 20, wave * 20)
  await wait(30000)
  const rest = await meter()
  console.log(JSON.stringify({ label: 'rest', memory: rest.memory, restMiB: rest.appMiB }))

  const other = (await act('talk')).current
  await ask(act, other, '只读讨论，后台核对说明')
  await until(() => fs.existsSync(path.join(dir, 'ready')))
  await act('select', { id })
  await p.reload()
  await p.locator('#task-' + id + '.active').waitFor()
  // Target the last row with a real pointer click in a short viewport, too.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(860, 600))
  await p.waitForFunction(() => window.innerWidth < 910)
  await p.locator('.step-toggle').click()
  const row = p.locator('.step-file').last()
  await row.click()
  await p
    .locator('.step-preview')
    .getByText(/STEP_79_000/)
    .first()
    .waitFor()
  const visible = await row.evaluate((button) => {
    const header = button.getBoundingClientRect()
    const body = button.closest('.step-body').getBoundingClientRect()
    const thread = button.closest('.stream').getBoundingClientRect()
    const first = button.nextElementSibling.querySelector('.plus')
    const third = first.nextElementSibling.nextElementSibling
    return (
      header.top >= Math.max(thread.top, body.top) - 1 &&
      first.getBoundingClientRect().top >= header.bottom - 1 &&
      third.getBoundingClientRect().bottom <= Math.min(thread.bottom, body.bottom) + 1
    )
  })
  assert(visible, 'Last file preview is not readable in the compact window')
  await box.focus()
  await box.press('Control+End')
  const panel = p.locator('.step-body')
  await panel.evaluate((el) => {
    const line = el.querySelector('.step-preview .plus')
    el.scrollTop += line.getBoundingClientRect().top - el.getBoundingClientRect().top + 370
  })
  const check = () =>
    panel.evaluate((el) => {
      const region = el.getBoundingClientRect()
      const y = el.querySelector('.step-preview pre').getBoundingClientRect().top
      const box = document.querySelector('.compose textarea')
      return {
        text: box.value,
        focus: document.activeElement === box,
        line: y - region.top,
        top: el.closest('.stream').scrollTop,
        selected: el.querySelector('button[aria-expanded=true]')?.title,
      }
    })
  await meter(true)
  const compose = (text) =>
    session.send('Input.imeSetComposition', {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    })
  await compose('jiancha')
  const before = await check()
  assert(before.focus && before.text === draft + 'jiancha')
  assert.equal(before.selected, '检查/记录-79.md')
  stop()
  await p.locator('#task-' + other + ' .unread-dot').waitFor()
  const during = await check()
  assert.deepEqual(during, before)
  await compose('检查')
  await session.send('Input.insertText', { text: '检查' })
  await wait(600)
  const stable = await check()
  assert.deepEqual(stable, { ...before, text: draft + '检查' })
  const after = await meter()
  assert(!after.calls.stepDiff && !after.calls.inspect && !after.calls.send)
  const done = await act('get')
  assert.equal(done.current, id)
  assert.equal(current(done).draft, draft + '检查')
  assert.equal(current(done).runs.length, 1)
  assert.equal(done.detail.changes.length, 0)
  const background = await act('select', { id: other })
  assert.equal(background.tasks.find((t) => t.id === other).runs[0].answer, '后台核对结束。')
  assert.equal(fs.readFileSync(path.join(dir, 'requests'), 'utf8'), '11')
  console.log(
    'Background completed during composition, 80 files, draft + focus + scroll held',
    JSON.stringify(after.calls),
  )
}
module.exports = { run, source: ';(' + fixture.toString() + ')()' }
