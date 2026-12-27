// Validate the compiled application without starting Vite or creating a package.
// Only the verified, non-input Windows desktop can reach this launcher.
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { withSuite } = require('./windows-suite.cjs')
const { copyTree } = require('../scripts/copy-tree.cjs')
const { writeCli, portableEnv } = require('./fixture-cli.cjs')
const { name, productName, version, main } = require('../package.json')

function cases(args) {
  if (!args.length)
    return [['smoke'], ['quick-review-win'], ['review-win', '--smoke', '--files']]
  const dpi = ['--100', '--125', '--150', '--175', '--200']
  const scenarios = new Map([
    ['smoke', []],
    ['quick-review-win', [...dpi, '--dual', '--focus']],
    ['review-win', [...dpi, '--smoke', '--files']],
    ['discussion-smoke', dpi],
    ['workflow-smoke', dpi],
    ['outputs-smoke', dpi],
    ['account-refresh-win', ['--idle']],
    ['appearance-win', dpi],
  ])
  const [only, test, ...flags] = args
  const allowed = scenarios.get(test)
  if (
    only !== '--only' ||
    !allowed ||
    flags.some((flag) => !allowed.includes(flag)) ||
    flags.filter((f) => dpi.includes(f)).length > 1 ||
    (flags.includes('--dual') && flags.includes('--focus'))
  )
    throw Error(
      '用法 npm run smoke:dev -- --only <场景> [参数]，可选场景 ' +
        [...scenarios.keys()].join('、'),
    )
  return [[test, ...flags]]
}

function environment(home) {
  const env = portableEnv(home)
  for (const key of Object.keys(env))
    if (
      /^(?:CODEX_|CLAUDE_|AGY_|GIT_(?!CONFIG_(NOSYSTEM|GLOBAL)$)|(?:ALL|HTTP|HTTPS)_PROXY$|NODE_OPTIONS$|NODE_PATH$)/i.test(
        key,
      )
    )
      delete env[key]
  const git = process.env.PATH.split(path.delimiter)
    .map((dir) => dir.replace(/^"|"$/g, ''))
    .find(
      (dir) =>
        path.isAbsolute(dir) &&
        fs.statSync(path.join(dir, 'git.exe'), { throwIfNoEntry: false })?.isFile(),
    )
  if (!git) throw Error('请先将 Git for Windows 加入 PATH')
  env.PATH += path.delimiter + git
  env.CODEX_HOME = path.join(home, '.codex')
  env.CLAUDE_CONFIG_DIR = path.join(home, '.claude')
  env.DESK_TEST = '1'
  env.BLACKBOARD_DEV_SMOKE = '1'
  // The scenarios prepend their own usable shims. Never fall through to a
  // model installed next to Node or Git if a scenario only supplies one CLI.
  for (const cli of ['codex', 'claude', 'agy'])
    writeCli(home, cli, '#!/usr/bin/env node\nprocess.exit(1)\n')
  return env
}

async function run(args) {
  if (
    process.platform !== 'win32' ||
    !/^BlackboardTest-[0-9a-f-]{36}$/.test(process.env.BB_TEST_DESKTOP)
  )
    throw Error('请使用 npm run smoke:dev 从 Windows 隔离桌面启动')
  delete process.env.BB_TEST_DESKTOP
  require('./test-setup.cjs')
  const capture = args.includes('--capture')
  const tests = cases(args.filter((x) => x !== '--capture'))
  await withSuite(
    (dir) => {
      const cwd = path.join(dir, '小黑板 源码')
      fs.mkdirSync(cwd)
      fs.writeFileSync(
        path.join(cwd, 'package.json'),
        JSON.stringify({ name, productName, version, main }),
        { flag: 'wx' },
      )
      copyTree(path.join(__dirname, '..', 'out'), path.join(cwd, 'out'))
      for (const [scenario, ...flags] of tests) {
        const home = fs.mkdtempSync(path.join(dir, 'home-'))
        console.log('Development Electron', version, scenario, ...flags)
        execFileSync(
          process.execPath,
          [
            path.join(__dirname, scenario + '.cjs'),
            ...flags,
            ...(capture ? ['--capture'] : []),
          ],
          { cwd, env: environment(home), windowsHide: true, stdio: 'inherit' },
        )
      }
      const screens = path.join(cwd, '.local-data', 'screens')
      if (capture && fs.existsSync(screens)) {
        const dest = path.resolve(__dirname, '../.local-data')
        fs.mkdirSync(dest, { recursive: true })
        const output = fs.mkdtempSync(path.join(dest, 'ui-'))
        copyTree(screens, output)
        console.log('UI captures', output)
      }
    },
    console,
    { sourceTests: true },
  )
  console.log('Verified development Windows UI', tests.length, 'scenarios')
}

if (require.main === module)
  run(process.argv.slice(2)).catch((error) => {
    console.error(error)
    process.exitCode = 1
  })

module.exports = { cases }
