// Run project tests with Unicode on both sides of the temporary dependency copy.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const build = require('../scripts/win.cjs')
const { managed } = require('../scripts/cleanup.cjs')
const root = path.resolve('.local-data/checks')
fs.mkdirSync(root, { recursive: true })
const temp = fs.mkdtempSync(path.join(root, 'win-path-'))
try {
  const target = path.join(temp, '小黑板 构建')
  const executable = build(target)
  assert(managed(path.dirname(executable), false))
  assert.deepEqual(fs.readdirSync(temp), ['小黑板 构建'])
  execFileSync(process.execPath, [path.resolve('tests/dependencies-smoke.cjs')], {
    stdio: 'inherit',
    windowsHide: true,
    env: { ...process.env, DESK_TEST: '1', DESK_APP: executable },
  })
  console.log('Windows build, launch and exit under a Chinese path with spaces OK')
} finally {
  if (path.dirname(temp) === root && path.basename(temp).startsWith('win-path-'))
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
}
