// Exercise the installed Codex executable against loopback only. Claude is a
// local fixture. All jobs pause at a barrier before taking a memory sample.
require('./test-setup.cjs')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const http = require('node:http')
const { execFileSync } = require('node:child_process')
const { _electron } = require('playwright-core')
const { desktopEnv, writeCli } = require('./fixture-cli.cjs')
const { inCopy } = require('./sidebar-bench.cjs')
const { directKey } = require('../src/direct.ts')
const { setTimeout: wait } = require('node:timers/promises')

if (process.platform !== 'win32') throw Error('需要 Windows')
const codex =
  process.env.CODEX_BENCH_EXE ||
  path.join(
    process.env.APPDATA,
    'npm/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe',
  )
if (
  !fs.existsSync(codex) ||
  !path.isAbsolute(codex) ||
  path.basename(codex).toLowerCase() !== 'codex.exe'
)
  throw Error('需要本地 Codex，可用 CODEX_BENCH_EXE 指定可信 codex.exe')
const base = path.resolve('.local-data/checks')
fs.mkdirSync(base, { recursive: true })
const root = fs.mkdtempSync(path.join(base, 'concurrency-'))
const answer = 'local-test-result'
const pending = []
const server = http.createServer((req, res) => {
  let data = ''
  req.on('data', (buf) => (data += buf))
  req.on('end', () => {
    if (req.url === '/mock-claude') {
      pending.push(() => res.end(answer))
      return
    }
    if (!req.url.startsWith('/v1/responses') || !data.includes('local-multi-project')) {
      res.writeHead(404)
      res.end('{}')
      return
    }
    const model = JSON.parse(data).model
    pending.push(() => {
      const item = {
        type: 'message',
        id: 'msg_01',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text: answer, annotations: [] }],
      }
      const response = {
        id: 'resp_01',
        object: 'response',
        model,
        created_at: Math.floor(Date.now() / 1000),
        status: 'completed',
        output: [item],
        usage: { input_tokens: 100, output_tokens: 6, total_tokens: 106 },
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const emit = (type, obj) =>
        res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...obj }) + '\n\n')
      emit('response.created', { response: { ...response, status: 'in_progress', output: [] } })
      emit('response.output_item.added', {
        output_index: 0,
        item: { ...item, status: 'in_progress', content: [] },
      })
      emit('response.output_text.delta', {
        item_id: 'msg_01',
        output_index: 0,
        content_index: 0,
        delta: answer,
      })
      emit('response.output_item.done', { output_index: 0, item })
      emit('response.completed', { response })
      res.end()
    })
  })
})

function setup(url) {
  const script = `#!/usr/bin/env node
const fs=require('node:fs'),path=require('node:path')
const provider=path.basename(process.argv[1])
const url=${JSON.stringify(url)}
const args=process.argv.slice(2)
if(args.includes('--version')) {console.log('local');process.exit()}
const input=fs.readFileSync(0,'utf8')
if(!input.includes('local-multi-project')) process.exit(2)
const dir=fs.mkdtempSync(path.join(__dirname,provider+'-'))
if(provider==='claude'){
  fs.writeFileSync(path.join(dir,'pid'),String(process.pid))
  require('node:http').get(url+'/mock-claude',res=>{
    res.resume();res.on('end',()=>console.log(JSON.stringify({type:'result',result:'local-test-result'})))
  })
} else {
  if(provider!=='codex'||!args.includes('read-only')||!args.includes('--ignore-user-config'))process.exit(3)
  args.splice(-1,0,'-c','model_provider="fixture"','-c','model_providers.fixture.name="Local"','-c','model_providers.fixture.base_url="'+url+'/v1"','-c','model_providers.fixture.wire_api="responses"')
  const proxy='http://127.0.0.1:1'
  const child=require('node:child_process').spawn(${JSON.stringify(codex)},args,{
    windowsHide:true,stdio:['pipe','inherit','inherit'],
    env:{SystemRoot:process.env.SystemRoot,ComSpec:process.env.ComSpec,PATH:process.env.PATH,PATHEXT:process.env.PATHEXT,
      USERPROFILE:dir,HOME:dir,APPDATA:dir,LOCALAPPDATA:dir,CODEX_HOME:dir,TEMP:dir,TMP:dir,
      NO_PROXY:'127.0.0.1,localhost',HTTP_PROXY:proxy,HTTPS_PROXY:proxy,ALL_PROXY:proxy}
  })
  fs.writeFileSync(path.join(dir,'pid'),String(child.pid))
  child.stdin.end(input)
  child.on('exit',code=>process.exitCode=code||0)
}
`
  return ['codex', 'claude', 'agy'].map((name) => writeCli(root, name, script))
}
function project(n) {
  const repo = path.join(root, 'project-' + n)
  fs.mkdirSync(repo)
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-C',
        repo,
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'user.name=QA',
        '-c',
        'user.email=local@example.invalid',
        ...args,
      ],
      { stdio: 'ignore', windowsHide: true },
    )
  git('init', '-b', 'main')
  git('commit', '--no-gpg-sign', '--allow-empty', '-m', 'init')
  return repo
}

async function main(executablePath) {
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
  const paths = setup('http://127.0.0.1:' + server.address().port)
  const app = await _electron.launch({
    executablePath,
    args: [],
    env: desktopEnv(root),
    timeout: 25000,
  })
  const mib = (n) => Math.round(n * 10) / 10
  const memory = async () =>
    mib(
      await app.evaluate(
        ({ app }) => app.getAppMetrics().reduce((n, p) => n + p.memory.privateBytes, 0) / 1024,
      ),
    )
  try {
    console.log('Measured build', await app.evaluate(({ app }) => app.getVersion()))
    const p = await app.firstWindow()
    p.setDefaultTimeout(16000)
    const act = (action, extra = {}) =>
      p.evaluate((c) => window.desk.invoke(c), { action, ...extra })
    await p.locator('.start-choice').first().waitFor()
    const { tools } = await act('get')
    assert.deepEqual([tools.codex.path, tools.claude.path, tools.google.path], paths)
    const tasks = []
    for (let i = 1; i <= 3; i++) {
      await app.evaluate(
        ({ dialog }, repo) =>
          (dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [repo] })),
        project(i),
      )
      const db = await act('folder')
      const created = await act('new', { id: db.projects.at(-1).id, value: '项目 ' + i })
      tasks.push(created.current)
    }
    assert.equal(new Set(tasks).size, 3)
    await wait(800)
    console.log('Idle private MiB', await memory())
    for (const n of [1, 2, 3]) {
      const prior = new Set(fs.readdirSync(root))
      const start = Date.now()
      for (const id of tasks.slice(0, n)) {
        await act('select', { id })
        const value = 'local-multi-project'
        await act('draft', { id, value })
        const db = await act('direct', {
          id,
          value: 'compare',
          recipients: ['codex', 'claude'],
        })
        const task = db.tasks.find((x) => x.id === id)
        await act('send', {
          id,
          value,
          directKey: directKey(task.direct),
          version: db.detail.contextKey,
        })
      }
      while (pending.length < 2 * n) {
        if (Date.now() - start > 16000) {
          const db = await act('get')
          const runs = db.tasks.find((t) => t.id === db.current).runs
          throw Error(
            '就绪 ' +
              pending.length +
              '/' +
              2 * n +
              ' ' +
              runs.map((r) => r.error || r.state).join(','),
          )
        }
        await wait(30)
      }
      const readyMs = Date.now() - start
      await wait(300)
      const samples = fs
        .readdirSync(root)
        .filter((x) => !prior.has(x) && /^(codex|claude)-/.test(x))
        .map((x) => ({
          type: x.split('-')[0],
          pid: Number(fs.readFileSync(path.join(root, x, 'pid'), 'utf8')),
        }))
      assert.equal(samples.length, n * 2)
      assert(samples.every((s) => Number.isInteger(s.pid) && s.pid > 0))
      const ps =
        'Get-Process -Id ' +
        samples.map((x) => x.pid).join(',') +
        ' | ForEach-Object { Write-Output ($_.Id.ToString()+","+($_.PrivateMemorySize64.ToString())) }'
      const values = execFileSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', ps],
        { encoding: 'utf8', windowsHide: true },
      )
        .trim()
        .split(/\r?\n/)
        .map((row) => row.split(',').map(Number))
      const privateMiB = (type) =>
        mib(
          samples
            .filter((s) => s.type === type)
            .reduce((total, s) => total + values.find((v) => v[0] === s.pid)[1], 0) / 1048576,
        )
      const appMiB = await memory()
      const snapshot = await act('get')
      const snapshotBytes = Buffer.byteLength(JSON.stringify(snapshot))
      const release = Date.now()
      for (const respond of pending.splice(0)) respond()
      // Only the one-project trial keeps the same task on screen throughout.
      // Sample the first frame containing the answer, not just the process event.
      let readable
      if (n === 1) {
        const run = snapshot.tasks
          .find((task) => task.id === tasks[0])
          .runs.find((r) => r.provider === 'codex' && r.state === '执行中')
        const mark = await p.waitForFunction(
          ({ id, answer, release }) => {
            const el = document.getElementById('run-' + id)?.querySelector('.answer')
            if (!el?.innerText.includes(answer)) return
            const rect = el.getBoundingClientRect()
            if (!rect.height || rect.bottom <= 0 || rect.top >= innerHeight) return
            return {
              readableMs: Date.now() - release,
              preview: el.classList.contains('streaming'),
            }
          },
          { id: run.id, answer, release },
        )
        readable = await mark.jsonValue()
        await mark.dispose()
      }
      for (const id of tasks.slice(0, n)) {
        let task = (await act('select', { id })).tasks.find((x) => x.id === id)
        while (task.runs.some((r) => r.state === '执行中')) {
          assert(Date.now() - release < 15000)
          await wait(40)
          task = (await act('get')).tasks.find((x) => x.id === id)
        }
        assert(task.runs.slice(-2).every((r) => r.state === '已完成' && r.answer === answer))
      }
      console.log(
        JSON.stringify({
          projects: n,
          active: n * 2,
          readyMs,
          ...readable,
          drainMs: Date.now() - release,
          appMiB,
          snapshotBytes,
          codexMiB: privateMiB('codex'),
          mockMiB: privateMiB('claude'),
        }),
      )
    }
  } finally {
    for (const respond of pending.splice(0)) respond()
    await app.close()
  }
}
inCopy(main)
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => {
    server.closeAllConnections()
    server.close()
    if (path.dirname(root) === base && path.basename(root).startsWith('concurrency-'))
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 })
  })
