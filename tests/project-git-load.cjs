// Run only in the disposable desktop fixture. Measure the complete click-to-edit
// path, and count real Git commands without adding production instrumentation.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const git = (cwd, ...args) =>
  execFileSync(
    'git',
    ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args],
    {
      cwd,
      windowsHide: true,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  ).trim()
const name = (n) => 'src/模块 ' + String(n % 100).padStart(2, '0') + '/file-' + n + '.ts'
const body = (n, digit = 1) => 'export const value' + n + ' = ' + digit + '\n'
const write = (base, file, text) =>
  fs.writeFileSync(path.join(base, file), text, { flag: 'wx' })

function prepare(dir, env) {
  const repo = path.join(dir, '万文件项目')
  fs.mkdirSync(repo)
  git(repo, 'init', '-b', 'main')
  for (let n = 0; n < 10000; n++) {
    if (n < 100) fs.mkdirSync(path.dirname(path.join(repo, name(n))), { recursive: true })
    write(repo, name(n), body(n))
  }
  fs.appendFileSync(path.join(repo, '.git/info/exclude'), '\n/cache/\n')
  git(repo, 'add', '.')
  git(repo, '-c', 'gc.auto=0', 'commit', '-m', 'base', '--no-gpg-sign', '-q')
  env.GIT_TRACE2_EVENT = path.join(dir, 'git-events.jsonl')
  env.GIT_TRACE2_EVENT_NESTING = '1'
  return repo
}

function commands(trace, n) {
  const calls = {},
    byId = new Map()
  let gitMs = 0
  for (const line of fs.readFileSync(trace, 'utf8').split('\n')) {
    if (!line.includes('"cmd_name"') && !line.includes('"exit"')) continue
    const e = JSON.parse(line)
    if (e.event === 'cmd_name') byId.set(e.sid, e.name)
    const key = byId.get(e.sid)
    if (key && e.event === 'exit') {
      calls[key] = (calls[key] || 0) + 1
      gitMs += e.t_abs * 1000
    }
  }
  assert(calls.status >= n, 'Missing Git Trace2 events')
  // Git internal time excludes process startup. The IPC measurement includes it.
  return { calls, gitInternalMsPerSwitch: +(gitMs / n).toFixed(1) }
}

async function run({ repo, trace, app, p, act, meter, switchTasks, stats }) {
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })
  }, repo)
  const project = (await act('folder')).projects.at(-1)
  const task = await act('new', {
    id: project.id,
    value: '检查变更',
    base: project.base,
    branch: 'bench/changes',
  })
  const id = task.current
  assert(!task.detail.warning, task.detail.warning)
  const root = task.tasks.find((t) => t.id === id).dir
  const suite = fs.realpathSync.native(path.dirname(path.dirname(repo)))
  assert(fs.realpathSync.native(root).startsWith(suite + path.sep))
  assert(root !== repo && git(root, 'branch', '--show-current') === 'bench/changes')
  assert.equal(git(root, 'ls-files', '-z').split('\0').length - 1, 10000)
  const chat = (await act('talk')).current
  const groups = { code: { id, draft: '代码审查' }, chat: { id: chat, draft: '另一个问题' } }
  for (const group of Object.values(groups))
    await act('draft', { id: group.id, value: group.draft })
  await p.reload()
  await p.locator('#task-' + chat + '.active').waitFor()
  fs.mkdirSync(path.join(root, 'cache'))
  for (let i = 0; i < 1000; i++) write(root, 'cache/' + i + '.log', 'ignored')
  const modify = (i, digit) => fs.writeFileSync(path.join(root, name(i)), body(i, digit))
  const remove = (i) => fs.unlinkSync(path.join(root, name(i)))
  const add = (i) => '新文件 ' + i + '.md'

  async function segment(label, n) {
    fs.writeFileSync(trace, '')
    const before = await meter(true)
    const times = await switchTasks(p, groups, n)
    const after = await meter()
    assert.equal(after.select[id].length, n)
    assert.equal(after.select[chat].length, n)
    console.log(
      JSON.stringify({
        label,
        n,
        frame: stats(times.code),
        ipc: stats(after.select[id]),
        discussion: stats(times.chat),
        ...commands(trace, n),
        appMiB: [before.appMiB, after.appMiB],
      }),
    )
  }
  async function inspect(expected) {
    const { detail } = await act('select', { id })
    assert(!detail.warning, detail.warning)
    const found = {}
    for (const change of detail.changes) {
      assert(!change.omitted && change.diff)
      found[change.kind] = (found[change.kind] || 0) + 1
    }
    assert.deepEqual(found, expected)
    await act('select', { id: chat })
    await p.locator('#task-' + chat + '.active').waitFor()
    return detail
  }
  async function phase(label, expected) {
    await segment(label + '-cold', 1)
    await segment(label, 20)
    return inspect(expected)
  }
  for (let i = 0; i < 80; i++) modify(i, 2)
  const first = await phase('modified', { M: 80 })
  const changed = path.join(root, name(0))
  const at = fs.statSync(changed).mtime
  modify(0, 3)
  fs.utimesSync(changed, at, at)
  const second = await inspect({ M: 80 })
  assert.notEqual(second.version, first.version)
  assert(second.changes.find((c) => c.path === name(0)).diff.includes('value0 = 3'))
  for (let i = 40; i < 60; i++) remove(i)
  for (let i = 60; i < 80; i++) {
    modify(i, 1)
    write(root, add(i), '交付物\n')
  }
  const mixed = await phase('mixed', { M: 40, D: 20, A: 20 })
  const lock = path.resolve(root, git(root, 'rev-parse', '--git-path', 'index.lock'))
  assert(lock.startsWith(repo + path.sep + '.git' + path.sep))
  fs.writeFileSync(lock, 'held', { flag: 'wx' })
  assert.equal((await inspect({ M: 40, D: 20, A: 20 })).version, mixed.version)
  assert.equal(fs.readFileSync(lock, 'utf8'), 'held')
  fs.unlinkSync(lock)
  for (let i = 0; i < 80; i++) {
    if (i < 40 || i >= 60) remove(i)
    if (i >= 60) fs.unlinkSync(path.join(root, add(i)))
  }
  await phase('deleted', { D: 80 })
  // A burst must not let an older response overwrite the last active draft.
  await p.evaluate(
    async ([a, b]) => {
      for (const target of [a, b, a]) {
        document.getElementById('task-' + target).click()
        await new Promise((resolve) => setTimeout(resolve, 150))
      }
    },
    [id, chat],
  )
  const editor = p.locator('.compose textarea')
  await p.locator('#task-' + id + '.active').waitFor()
  await p.waitForFunction(() => !document.querySelector('.compose textarea')?.readOnly)
  const db = await act('get')
  assert.equal(db.current, id)
  assert.equal(await editor.inputValue(), groups.code.draft)
  assert.equal(db.tasks.find((t) => t.id === id).draft, groups.code.draft)
  assert.equal(
    (await act('select', { id: chat })).tasks.find((t) => t.id === chat).draft,
    groups.chat.draft,
  )
  assert.equal(git(repo, 'status', '--porcelain'), '')
  console.log(
    'Verified 10k tracked, 1k ignored, 80 changes, same-size rewrite, index lock and original repository',
  )
}

module.exports = { prepare, run }
