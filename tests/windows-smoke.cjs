const { execFileSync } = require('node:child_process')
const path = require('node:path')
const fs = require('node:fs')
const { productName } = require('../package.json')

if (process.platform !== 'win32') throw Error('请在 Windows 上验证打包版')
const exe = path.resolve('dist/windows', productName + '.exe')
if (!fs.existsSync(exe)) throw Error('请先运行 npm run win')

// Exercise the installed files in a separate test profile. Live account and
// model checks are opt-in and intentionally absent from this suite.
require('./test-setup.cjs')
const env = { ...process.env, DESK_APP: exe, DESK_TEST: '1' }
delete env.DESK_TEST_ACCOUNTS
delete env.ELECTRON_RUN_AS_NODE
for (const test of [
  'smoke',
  'discussion-smoke',
  'reading-smoke',
  'direct-smoke',
  'workflow-smoke',
  'review-win',
  'inspector-smoke',
  'progress-smoke',
  'outputs-smoke',
  'collaboration-smoke',
  'dependencies-smoke',
  'windows-path-smoke',
]) {
  const args = [path.join(__dirname, test + '.cjs')]
  if (test === 'review-win') args.push('--smoke')
  execFileSync(process.execPath, args, { env, stdio: 'inherit' })
  if (test === 'review-win') {
    execFileSync(process.execPath, [...args, '--files'], { env, stdio: 'inherit' })
  }
}
