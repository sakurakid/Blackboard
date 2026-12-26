// Opt-in checks use an isolated, synthetic Git project and the installed CLIs.
import { Engine } from '../src/main/engine'
import { git, hash } from '../src/main/workspace'
import { randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import type { Detail, Provider, Task } from '../src/shared'

// The desktop test uses the same fixture and evidence checks through tsx/cjs/api.
export function handoffProject(parts: string[]) {
  if (process.env.DESK_LIVE !== '1') throw Error('需要 DESK_LIVE=1 才会消耗真实模型额度')
  for (const key of Object.keys(process.env))
    if (/^(ANTHROPIC_|CLAUDE_CONFIG_DIR|CODEX_HOME|GIT_|DESK_TEST_RESUME)/.test(key))
      delete process.env[key]
  const parent = path.resolve('.local-data/checks')
  fs.mkdirSync(parent, { recursive: true })
  const root = fs.mkdtempSync(path.join(parent, 'handoff-'))
  const project = path.join(root, 'project')
  const key = randomBytes(8).toString('hex')
  const branch = 'test/relay'
  fs.mkdirSync(project)
  git(project, 'init', '-b', 'main')
  git(project, 'config', '--local', 'user.name', 'Desk QA')
  git(project, 'config', '--local', 'user.email', 'test@example.invalid')
  git(project, 'config', '--local', 'commit.gpgsign', 'false')
  // The random prefix is only on disk. No selected files or prescribed reply format.
  fs.writeFileSync(path.join(project, 'seed.txt'), key + '\n')
  fs.writeFileSync(
    path.join(project, 'relay.test.cjs'),
    `const test = require('node:test')
const assert = require('node:assert/strict')
const read = name => require('node:fs').readFileSync(name + '.txt', 'utf8')
test('relay sequence', () => {
  const parts = ${JSON.stringify(parts)}
  const expected = parts.map((_, i) =>
    [read('seed').trim(), ...parts.slice(0, i + 1)].join('-') + '\\n')
  assert(expected.includes(read('relay')))
})
`,
  )
  git(project, 'add', 'seed.txt', 'relay.test.cjs')
  git(project, 'commit', '-m', 'Seed offline relay test')
  const head = git(project, 'rev-parse', 'HEAD').trim()
  const expected = (i: number) => [key, ...parts.slice(0, i + 1)].join('-') + '\n'
  const prompt = (i: number) =>
    (i ? '读取已有的 relay.txt，在原有这一行末尾追加 -' : '读取 seed.txt，在该行末尾追加 -') +
    parts[i] +
    (i ? '，更新' : '，新建') +
    ' relay.txt。文件只有一行，行末保留一个 LF。只改这个文件，运行 node --test。不要安装依赖、联网、暂存或提交。简述结果，不复述文件内容。'
  const checkBranch = (t: Task, tip: string) => {
    assert.notEqual(t.dir, project)
    assert.equal(t.branch, branch)
    assert.equal(git(t.dir, 'branch', '--show-current').trim(), branch)
    assert.equal(git(t.dir, 'rev-parse', 'HEAD').trim(), tip)
    assert.equal(git(project, 'rev-parse', 'main').trim(), head)
    assert.equal(git(project, 'status', '--porcelain'), '')
  }
  function checkStep(t: Task, d: Detail, i: number, provider: Provider, model: string) {
    assert.equal(t.runs.length, i + 1)
    const r = t.runs[i]
    assert.equal(r.provider, provider)
    assert.equal(r.modelId, model)
    assert.equal(r.state, '已完成', r.error?.slice(0, 180))
    assert(r.native && r.solo && !r.dispatch && !t.proposal && !t.commit)
    assert(!t.ref && !t.refs?.length && !t.board && !d.warning)
    assert(!r.prompt.includes(key) && !r.context.includes('引用文件'))
    if (!i) assert(!r.context.includes(key))
    assert.deepEqual(r.files, ['relay.txt'])
    assert.deepEqual(
      d.changes.map((x) => [x.path, x.kind]),
      [['relay.txt', 'A']],
    )
    assert(d.changes[0].diff.includes('+' + expected(i)))
    assert.equal(fs.readFileSync(path.join(t.dir, 'relay.txt'), 'utf8'), expected(i))
    assert.equal(t.test?.command, 'node --test')
    assert.equal(t.test.state, '通过')
    assert.equal(t.test.version, d.version)
    assert.equal(t.test.exitCode, 0)
    checkBranch(t, head)
    console.log(
      provider,
      model,
      r.files,
      t.test.command,
      t.test.state,
      r.actions?.length || 0,
      'actions',
    )
  }
  function checkCommit(t: Task) {
    assert(t.commit)
    checkBranch(t, t.commit)
    assert.equal(git(t.dir, 'rev-parse', 'HEAD^').trim(), head)
    assert.equal(git(t.dir, 'status', '--porcelain'), '')
    assert.equal(git(t.dir, 'diff', '--name-only', head, t.commit), 'relay.txt\n')
    assert.equal(git(project, 'show', branch + ':relay.txt'), expected(parts.length - 1))
    assert(!('mode' in t))
    console.log('PASS', branch, t.commit)
  }
  return { root, project, branch, prompt, expected, checkStep, checkCommit }
}

async function main() {
  const relay = handoffProject(['ALPHA', 'BETA', 'GAMMA'])
  if (process.platform === 'darwin') process.env.PATH = '/usr/bin:/bin:/usr/sbin:/sbin'
  const engine = new Engine(relay.root, () => {}, true)
  try {
    await engine.accounts!.refresh()
    engine.handle({ action: 'add', value: relay.project })
    const p = engine.db.projects[0]
    const t = engine.newTask(p.id, '本机 CLI 文件接力', p.base, relay.branch)
    const id = t.id
    // Exercise disk handoff without the default diff in each subsequent prompt.
    engine.handle({ action: 'includeDiff', id, value: 'no' })
    const chain: Provider[] = ['codex', 'claude', 'google']
    const models = chain.map((provider) => {
      const options = engine.catalog(provider).filter((m) => m.id)
      const model =
        (provider === 'google' && options.find((m) => m.id.endsWith('-low'))) || options[0]
      assert(model && engine.db.tools[provider].version, provider + ' CLI 或型号不可用')
      return model
    })
    for (const [i, provider] of chain.entries()) {
      const model = models[i]
      const draft = relay.prompt(i)
      engine.handle({ action: 'draft', id, value: draft })
      engine.handle({ action: 'model', id, provider, model: model.label })
      engine.handle({ action: 'single', id, value: 'yes' })
      assert.equal(t.draft, draft)
      const { context, version } = engine.detail(t)
      assert(!context.includes('本轮前的完整差异'))
      engine.handle({ action: 'send', id, version: hash(context) })
      const deadline = Date.now() + 600000
      while (engine.stops.has(id)) {
        assert(Date.now() < deadline, provider + ' 执行超时')
        await wait(200)
      }
      const d = engine.detail(t)
      relay.checkStep(t, d, i, provider, model.id)
      assert.notEqual(d.version, version)
      const r = t.runs[i]
      const delta = engine.inspect(r.id).changes[r.id]
      assert.equal(delta[0].path, 'relay.txt')
      assert(delta[0].diff.includes('\n+' + relay.expected(i)))
      if (i) assert(delta[0].diff.includes('\n-' + relay.expected(i - 1)))
    }
    engine.handle({ action: 'deliver', id, version: engine.detail(t).version })
    relay.checkCommit(t)
  } finally {
    for (const stop of engine.stops.values()) stop()
    engine.accounts!.stop()
  }
}

if (require.main === module)
  main().catch((e) => {
    console.error(e.message)
    process.exitCode = 1
  })
