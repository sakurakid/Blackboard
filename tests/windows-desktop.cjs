// Windows-only infrastructure. Launch only the test entry points below.
// Keep the argument vector intact (including Unicode and spaces) across PowerShell.
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { spawnSync } = require('node:child_process')
const { randomUUID } = require('node:crypto')

const targets = new Map([
  ['smoke', ['tests/smoke.cjs']],
  ['dev', ['tests/windows-dev.cjs']],
  ['suite', ['tests/windows-smoke.cjs']],
  ['zip', ['scripts/portable.cjs']],
  ['performance', ['tests/performance-win.cjs']],
  ['typing', ['tests/typing-win.cjs']],
  ['projects', ['tests/project-load-win.cjs']],
  ['review', ['tests/review-win.cjs']],
  ['multi', ['--require', 'tsx/cjs', 'tests/concurrency-win.cjs']],
])

function task([name, ...args]) {
  if (!targets.has(name)) throw Error('Unknown desktop test')
  return [...targets.get(name), ...args]
}
function run(bin, args, options = {}) {
  const result = spawnSync(bin, args, { windowsHide: true, stdio: 'inherit', ...options })
  if (result.error) throw result.error
  return result.status ?? 1
}
function shell(args, options) {
  const bin = path.join(
    process.env.SystemRoot,
    'System32/WindowsPowerShell/v1.0/powershell.exe',
  )
  return run(
    bin,
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-File',
      path.join(__dirname, 'windows-desktop.ps1'),
      ...args,
    ],
    options,
  )
}

function start(args) {
  const command = task(args)
  if (process.platform !== 'win32') return run(process.execPath, command)
  const desktop = 'BlackboardTest-' + randomUUID()
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'blackboard-desktop-'))
  const output = path.join(folder, 'output.log')
  try {
    return shell([], {
      env: {
        ...process.env,
        BB_TEST_NODE: process.execPath,
        BB_TEST_DESKTOP: desktop,
        BB_TEST_REQUEST: JSON.stringify({ args, output }),
      },
    })
  } finally {
    if (fs.existsSync(output)) {
      process.stdout.write(fs.readFileSync(output))
      fs.unlinkSync(output)
    }
    fs.rmdirSync(folder)
  }
}
function child() {
  const { args, output } = JSON.parse(process.env.BB_TEST_REQUEST)
  const fd = fs.openSync(output, 'wx')
  const options = { stdio: ['ignore', fd, fd] }
  try {
    // Check an actual grandchild before any Electron or fixture process can run.
    const code = shell(['-Verify'], options)
    if (code !== 0) return code
    delete process.env.BB_TEST_NODE
    delete process.env.BB_TEST_REQUEST
    if (args[0] !== 'dev') delete process.env.BB_TEST_DESKTOP
    return run(process.execPath, task(args), options)
  } catch (error) {
    fs.writeSync(fd, error.stack + '\n')
    return 1
  } finally {
    fs.closeSync(fd)
  }
}
if (require.main === module) {
  process.exitCode = process.argv[2] === '--child' ? child() : start(process.argv.slice(2))
}
