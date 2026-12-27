// Extended, opt-in local workload for project-load-win.cjs. The actors below
// speak the three actual CLI protocols without using accounts or the network.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { usageMock } = require('./usage-fixture.cjs')

function actor(long) {
  const fs = require('node:fs')
  const path = require('node:path')
  const provider = path.basename(process.argv[1])
  const raw = fs.readFileSync(0, 'utf8')
  const input = provider === 'agy' ? JSON.parse(raw).message.content : raw
  const key = input.match(/后台处理 (code|docs|chat)/)?.[1]
  const emit = (item) => console.log(JSON.stringify(item))
  const finish = (answer) => {
    if (provider === 'agy')
      return emit({ event: 'result', result: { status: 'SUCCESS', response: answer } })
    if (provider === 'claude') return emit({ type: 'result', result: answer })
    emit({ type: 'item.completed', item: { type: 'agent_message', text: answer } })
    emit({ type: 'turn.completed' })
  }
  fs.appendFileSync(path.join(__dirname, 'calls'), provider + ' ' + (key || 'initial') + '\n')
  if (
    process.argv.includes('accept-edits') ||
    process.argv.includes('acceptEdits') ||
    process.argv.includes('workspace-write')
  )
    process.exit(2)
  if (!key && input.includes('生成长回复')) return finish(long)
  if (!key || provider !== { code: 'codex', docs: 'claude', chat: 'agy' }[key]) process.exit(3)
  const prefix = path.join(__dirname, key)
  fs.writeFileSync(prefix + '.pid', String(process.pid), { flag: 'wx' })
  const limit = Date.now() + 540000
  let count = 0
  function pulse() {
    if (Date.now() > limit) process.exit(4)
    if (fs.existsSync(path.join(__dirname, 'stop'))) {
      fs.writeFileSync(prefix + '.count', String(count))
      return finish('完成 ' + key)
    }
    const text = key + '-' + ++count + ' 正在核对。\n'
    if (provider === 'agy')
      emit({
        event: 'step_update',
        step_update: { step_index: 1, state: 'ACTIVE', text_delta: text },
      })
    else if (provider === 'claude')
      emit({
        type: 'stream_event',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text } },
      })
    else emit({ type: 'response.output_text.delta', delta: text })
    setTimeout(pulse, 300)
  }
  pulse()
}

function setup(dir, env, long) {
  fs.writeFileSync(path.join(dir, 'mode'), 'partner-all')
  for (const key of ['HOME', 'USERPROFILE', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME']) env[key] = dir
  env.DESK_TEST_ACCOUNTS = '1'
  delete env.ANTHROPIC_BASE_URL
  return usageMock(
    "if (['exec','--print','--no-server'].includes(args[0])) return (" +
      actor.toString() +
      ')(' +
      JSON.stringify(long) +
      ')',
  )
}

function exited(pid) {
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    if (error.code !== 'ESRCH') throw error
    return true
  }
}

async function run({
  dir,
  groups,
  act,
  task,
  ask,
  until,
  stop,
  meter,
  measure,
  selectChat,
  long,
}) {
  const smoke = process.argv.includes('--soak-smoke')
  const windowMs = smoke ? 16000 : 450000
  const interval = smoke ? 8000 : 60000
  const owners = { code: 'codex', docs: 'claude', chat: 'google' }
  const keys = Object.keys(owners)
  const file = (name) => path.join(dir, name)
  const initial = await act('get')
  assert.equal(
    new Set(initial.projects.filter((p) => !p.discussion).map((p) => p.name)).size,
    1,
  )
  const calls = () => fs.readFileSync(file('calls'), 'utf8').trim().split('\n').sort()
  assert.deepEqual(calls(), ['codex initial'])
  const expected = calls()
  for (const key of keys) {
    const provider = owners[key]
    const option = initial.tools[provider].catalog?.[0]
    assert(option, 'Missing model for ' + provider)
    await act('model', {
      id: groups[key].background,
      provider,
      model: option.label,
      modelId: option.id,
    })
  }
  let sample = 0
  for (const wave of [1, 2]) {
    for (const key of keys) {
      const { background } = groups[key]
      const value = '后台处理 ' + key
      if (wave === 2 && key === 'docs') {
        // Resubmit the restored interrupted question without reconstructing it.
        await act('select', { id: background })
        const saved = await task(background)
        assert.equal(saved.draft, value)
        const db = await act('get')
        await act('send', { id: background, value: saved.draft, version: db.detail.contextKey })
      } else await ask(act, background, value)
      expected.push((key === 'chat' ? 'agy' : owners[key]) + ' ' + key)
    }
    for (const key of keys) await until(() => fs.existsSync(file(key + '.pid')))
    assert.deepEqual(calls(), expected.sort())
    await selectChat()
    const start = performance.now()
    for (let ms = 0; ms < windowMs; ms += interval) {
      await wait(Math.max(0, start + ms - performance.now()))
      await measure(++sample)
    }
    await wait(Math.max(0, start + windowMs - performance.now()))
    assert.deepEqual(calls(), expected.sort())
    for (const key of keys) {
      const { background } = groups[key]
      const db = await act('select', { id: background })
      const current = db.tasks.find((t) => t.id === background).runs.at(-1)
      assert.equal(current.state, '执行中', key + ' stopped before release: ' + current.error)
      assert.equal(current.provider, owners[key])
      if (key !== 'chat') assert(current.preview?.includes(key + '-'))
      for (const other of keys)
        if (other !== key) assert(!current.preview?.includes(other + '-'))
    }
    if (wave === 1) {
      const id = groups.docs.background
      await act('select', { id })
      await act('stop', { id })
      await until(async () => (await task(id)).runs.at(-1).state === '已中断')
    }
    stop()
    for (const key of keys) {
      const { background, id, draft } = groups[key]
      await act('select', { id: background })
      await until(async () => (await task(background)).runs.at(-1).state !== '执行中')
      const { runs } = await task(background)
      assert.equal(runs.length, wave)
      if (wave === 1 && key === 'docs') assert.equal(runs[0].state, '已中断')
      else {
        assert.equal(runs.at(-1).answer, '完成 ' + key)
        assert(Number(fs.readFileSync(file(key + '.count'), 'utf8')) >= (smoke ? 25 : 900))
      }
      const pid = Number(fs.readFileSync(file(key + '.pid'), 'utf8'))
      assert(Number.isSafeInteger(pid) && pid > 0)
      await until(() => exited(pid))
      fs.unlinkSync(file(key + '.pid'))
      const db = await act('select', { id })
      const foreground = db.tasks.find((t) => t.id === id)
      assert.equal(foreground.draft, draft)
      assert.equal(foreground.runs.length, key === 'chat' ? 1 : 0)
      if (key === 'chat') assert.equal(foreground.runs[0].answer, long)
      if (key === 'code') assert.equal(db.detail.changes[0].path, 'rotation.ts')
    }
    fs.unlinkSync(file('stop'))
    console.log(
      'Completed wave',
      wave,
      Math.round(performance.now() - start),
      'ms, all CLI children exited',
    )
  }
  const final = await meter()
  await wait(smoke ? 1200 : 30000)
  const rest = await meter()
  assert.deepEqual(calls(), expected.sort())
  console.log(
    JSON.stringify({
      samples: sample,
      requests: calls().length,
      finishMiB: final.appMiB,
      finishByProcess: final.memory,
      restMiB: rest.appMiB,
      restByProcess: rest.memory,
    }),
  )
}
module.exports = { setup, run }
