// Run the same source tests from a disposable working directory. Do not
// enumerate or clean older test runs in the application or project folder.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { withSuite } = require('./windows-suite.cjs')

function plan(args) {
  const root = path.dirname(__dirname)
  const defaults = fs
    .readdirSync(__dirname, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.test.ts'))
    .map((entry) => path.join(__dirname, entry.name))
  const allowed = new Set([...defaults, path.join(__dirname, 'pair-timeout.ts')])
  const files = []
  const flags = []
  for (const arg of args) {
    if (arg === 'tests/*.test.ts' || arg === 'tests\\*.test.ts') files.push(...defaults)
    else if (!arg.startsWith('-') && arg.endsWith('.ts')) {
      const file = path.resolve(root, arg)
      if (!allowed.has(file) || !fs.lstatSync(file).isFile())
        throw Error('未找到本地测试 ' + arg)
      files.push(file)
    } else flags.push(arg)
  }
  if (!flags.some((s) => /^--test-concurrency(?:=|$)/.test(s)))
    flags.unshift('--test-concurrency=' + Math.min(os.availableParallelism(), 4))
  const selected = files.length ? [...new Set(files)] : defaults
  if (!selected.length) throw Error('没有可运行的测试')
  return {
    args: [
      require.resolve('tsx/cli'),
      '--require',
      require.resolve('./test-setup.cjs'),
      '--test',
      ...flags,
      ...selected,
    ],
    config: path.join(root, 'tsconfig.json'),
  }
}

async function run(args) {
  const test = plan(args)
  await withSuite(
    (dir) => {
      fs.mkdirSync(path.join(dir, '.local-data', 'checks'), { recursive: true })
      const result = spawnSync(process.execPath, test.args, {
        cwd: dir,
        windowsHide: true,
        stdio: 'inherit',
        env: { ...process.env, TSX_TSCONFIG_PATH: test.config },
      })
      if (result.error) throw result.error
      if (result.status !== 0) throw Error('测试未完成 ' + (result.signal || result.status))
    },
    console,
    { sourceTests: true },
  )
}

if (require.main === module)
  run(process.argv.slice(2)).catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })

module.exports = { plan }
