// Count actual CLI invocations in an isolated desktop build. Pass --idle to
// additionally let a real five-minute poll deadline elapse while minimized.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { _electron } = require('playwright-core')
const { desktopEnv, writeCli, windowsLaunch } = require('./fixture-cli.cjs')
const { usageMock } = require('./usage-fixture.cjs')

const script = usageMock(String.raw`
const tool=path.basename(process.argv[1])
if(['app-server','models','usage','login','auth'].includes(args[0])){
  const id=require('node:crypto').randomUUID()
  fs.writeFileSync(path.join(__dirname,'reads',tool+' '+args[0]+'.'+id),'')
}
if(args[0]==='app-server' && fs.existsSync(path.join(__dirname,'hang'))){
  fs.writeFileSync(path.join(__dirname,'stuck'),String(process.pid))
  return setTimeout(()=>process.exit(2),45000)
}
if(args[0]==='exec'&&tool==='codex'){
  fs.readFileSync(0)
  reply({type:'item.completed',item:{type:'agent_message',text:'本机演练'}})
  return reply({type:'turn.completed'})
}
if(tool==='claude'&&args.includes('--model')){
  fs.readFileSync(0)
  return reply({type:'result',result:'本机演练'})
}
`)

async function until(check, reason) {
  const start = Date.now()
  while (Date.now() - start < 14000) {
    if (await check()) return
    await wait(35)
  }
  throw Error(reason)
}

const codex = ['codex app-server']
const google = ['agy models', 'agy usage', 'agy login']
const all = [...codex, ...google, 'claude auth']
const gone = (pid) => {
  try {
    process.kill(pid, 0)
    return false
  } catch (e) {
    if (e.code !== 'ESRCH') throw e
    return true
  }
}

async function run() {
  const base = path.resolve('.local-data/checks')
  fs.mkdirSync(base, { recursive: true })
  const root = fs.mkdtempSync(path.join(base, 'refresh-'))
  const dir = path.join(root, 'reads')
  fs.mkdirSync(dir)
  const env = desktopEnv(root)
  for (const key of ['HOME', 'USERPROFILE', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME']) env[key] = root
  env.DESK_TEST_ACCOUNTS = '1'
  delete env.ANTHROPIC_BASE_URL
  const bins = ['codex', 'claude', 'agy'].map((k) => writeCli(root, k, script))
  fs.writeFileSync(path.join(root, 'mode'), 'partner-all')
  const app = await _electron.launch({
    ...windowsLaunch(env.DESK_APP || path.resolve('dist/windows/Blackboard.exe')),
    env,
    timeout: 25000,
  })
  let last
  try {
    const p = await app.firstWindow()
    const act = (action, extra = {}) =>
      p.evaluate((c) => window.desk.invoke(c), { action, ...extra })
    const view = (method) =>
      app.evaluate(
        ({ BrowserWindow }, name) => BrowserWindow.getAllWindows()[0][name](),
        method,
      )
    const errors = []
    p.on('pageerror', (e) => errors.push(e.message))
    const seen = new Set()
    const recent = () => fs.readdirSync(dir).filter((n) => !seen.has(n))
    const verify = async (name, expected) => {
      if (expected.length)
        await until(
          async () => recent().length >= expected.length && !(await act('get')).refreshing,
          name,
        )
      else await wait(430)
      const entries = recent()
      const commands = entries.map((n) => n.split('.')[0]).sort()
      assert.deepEqual(commands, expected.slice().sort(), name)
      for (const n of entries) seen.add(n)
      console.log(name, commands.length, commands.join(', '))
    }
    await p.locator('footer .quota-item[data-provider=partner]').waitFor({ timeout: 15000 })
    const db = await act('get')
    assert.deepEqual(
      ['codex', 'claude', 'google'].map((k) => db.tools[k].path),
      bins,
    )
    await verify('Initial', all)
    // Repeated visibility signals during startup must not re-probe a CLI.
    await verify('Startup settled', [])
    const id = (await act('talk')).current
    await act('single', { id, value: 'yes' })
    let n = 0
    const ask = async (provider, partner = false) => {
      const m = db.tools[provider].catalog[0]
      await act('model', { id, provider, model: m.label, modelId: m.id })
      if (partner) await act('direct', { id, value: 'partner', model: 'claude-opus-high' })
      const value = '简单交流，不使用其他模型'
      await act('draft', { id, value })
      const saved = await act('get')
      const target = saved.tasks[0].direct
      const directKey = target && [target.kind, target.model.id, target.revision].join('/')
      await act('send', { id, value, version: saved.detail.contextKey, directKey })
      n++
      await until(async () => {
        const steps = (await act('get')).tasks[0].runs
        if (steps.length !== n || steps.at(-1).state === '执行中') return false
        assert.equal(steps.at(-1).state, '已完成', steps.at(-1).error)
        return true
      }, 'Task did not finish')
    }
    if (process.argv.includes('--idle')) {
      await view('minimize')
      await until(() => view('isMinimized'), 'Could not minimize')
      const start = Date.now()
      console.log('Waiting past a real poll deadline in the minimized window')
      await wait(305000)
      assert(await view('isMinimized'))
      await verify('Minimized ' + (Date.now() - start) + ' ms', [])
      await view('restore')
      await verify('Restored expired', all)
      return
    }
    await ask('codex')
    await verify('Codex', codex)
    await ask('google')
    await verify('Gemini', google)
    await ask('codex', true)
    await verify('Partner via Antigravity with Codex default', google)
    await ask('claude')
    await verify('Standalone without metered usage', [])
    await view('minimize')
    await until(() => view('isMinimized'), 'Could not minimize')
    await ask('codex')
    await ask('codex')
    await verify('Two turns while minimized', [])
    await view('restore')
    await verify('Restored pending', codex)
    await view('hide')
    await until(async () => !(await view('isVisible')), 'Could not hide')
    await act('syncAccounts', { value: 'force' })
    await verify('Manual while hidden', all)
    await view('show')
    await verify('Fresh after show', [])
    const flag = path.join(root, 'hang')
    const file = path.join(root, 'stuck')
    const stall = async () => {
      fs.writeFileSync(flag, '')
      await act('syncAccounts', { value: 'force' })
      await until(async () => {
        const db = await act('get')
        return (
          fs.existsSync(file) &&
          fs.statSync(file).size > 0 &&
          db.refreshingProviders.join(',') === 'codex'
        )
      }, 'Slow query blocked other accounts')
      const pid = Number(fs.readFileSync(file, 'utf8'))
      assert(Number.isSafeInteger(pid) && pid > 0 && !gone(pid))
      fs.unlinkSync(flag)
      fs.unlinkSync(file)
      return pid
    }
    const old = await stall()
    await act('profile', { provider: 'codex', value: '个人' })
    await until(() => gone(old), 'Aborted Codex shim left a child process')
    await verify('Profile switch during slow read', [...all, ...codex, ...codex])
    const selected = (await act('get')).tools.codex.profiles.find((a) => a.name === '个人')
    assert.equal(selected.windows[0].remaining, 100)
    await act('account', { provider: 'codex', value: db.tools.codex.account })
    await verify('Native again', codex)
    last = await stall()
    assert(!fs.existsSync(path.join(root, 'unexpected-call')))
    assert.deepEqual(errors, [])
  } finally {
    await app.close()
  }
  if (last) await until(() => gone(last), 'Quit left a child process')
  console.log('Account reads, visibility, switching and worker shutdown OK')
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
