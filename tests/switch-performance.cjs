// Standalone benchmark only. Observe synchronous Git calls in this process
// before importing Engine. All worktrees and CLI probes use disposable data.
require('./test-setup.cjs')
const cp = require('node:child_process'),
  fs = require('node:fs'),
  path = require('node:path')
const orig = cp.execFileSync
let count = 0,
  diffTime = 0,
  diffs = 0,
  gitTime = 0
cp.execFileSync = function (bin, args, ...rest) {
  const start = performance.now()
  try {
    return orig(bin, args, ...rest)
  } finally {
    if (bin === 'git') {
      count++
      gitTime += performance.now() - start
      if (args.includes('diff')) {
        diffTime += performance.now() - start
        diffs++
      }
    }
  }
}
require('node:module').syncBuiltinESMExports()
const { Engine } = require('../src/main/engine.ts')
const { writeCli } = require('./fixture-cli.cjs')
fs.mkdirSync(path.resolve('.local-data/checks'), { recursive: true })
const root = fs.mkdtempSync(path.resolve('.local-data/checks/switch-')),
  repo = path.join(root, 'repo')
fs.mkdirSync(repo)
const git = (...args) =>
  orig('git', ['-C', repo, '-c', 'core.hooksPath=/dev/null', ...args], { stdio: 'pipe' })
git('init', '-b', 'main')
for (let i = 0; i < 80; i++)
  fs.writeFileSync(path.join(repo, 'file' + i + '.ts'), 'export const x = ' + i + '\n')
git('add', '.')
git(
  '-c',
  'user.name=Local QA',
  '-c',
  'user.email=qa@example.invalid',
  'commit',
  '-m',
  'base',
  '--no-gpg-sign',
)
for (const name of ['codex', 'agy', 'claude'])
  writeCli(root, name, '#!/usr/bin/env node\nconsole.log("fixture")\n')
process.env.PATH = root + path.delimiter + process.env.PATH
const e = new Engine(path.join(root, 'data'))
e.handle({ action: 'add', value: repo })
const p = e.db.projects[0]
const t = e.newTask(p.id, 'switch', p.base, 'task/switch')
e.handle({ action: 'talk' })
const chat = e.db.current
for (const n of [0, 1, 20, 80]) {
  for (let i = 0; i < n; i++)
    fs.writeFileSync(path.join(t.dir, 'file' + i + '.ts'), 'export const x = ' + (i + 1) + '\n')
  const records = []
  for (let j = 0; j < 3; j++) {
    e.handle({ action: 'select', id: chat }, true)
    count = 0
    diffTime = 0
    diffs = 0
    gitTime = 0
    const start = performance.now()
    const result = e.handle({ action: 'select', id: t.id }, true)
    const ms = Math.round(performance.now() - start)
    if (
      result.detail.warning ||
      result.detail.changes.length !== n ||
      result.detail.changes.some((x) => x.kind !== 'M')
    )
      throw Error(result.detail.warning || 'mismatch')
    records.push({ ms, git: Math.round(gitTime), count, diffs, diffMs: Math.round(diffTime) })
  }
  console.log(JSON.stringify({ n, records }))
}
