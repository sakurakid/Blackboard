// The Unicode build is also the suite's temporary copy. Compare its complete
// inventory with the shipping build before running anything, then recheck both.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const build = require('../scripts/win.cjs')
const { managed } = require('../scripts/cleanup.cjs')
const { withSuite } = require('./windows-suite.cjs')

function inventory(folder) {
  assert(managed(folder, false), '请先运行 npm run win 并保留原始构建目录')
  return fs.readFileSync(path.join(folder, '.build-inventory'), 'utf8')
}

async function runWindows(cases = []) {
  if (process.platform !== 'win32') throw Error('请在 Windows 上验证打包版')
  require('./test-setup.cjs')
  const original = path.resolve('dist/windows')
  const expected = inventory(original)
  const start = performance.now()
  await withSuite((dir) => {
    const target = path.join(dir, '小黑板 构建')
    const executable = build(target)
    const copy = path.dirname(executable)
    assert.equal(inventory(copy), expected, '临时构建与交付目录不同，请重新打包')
    assert.deepEqual(fs.readdirSync(dir).sort(), ['.suite-owner', '小黑板 构建'])
    const env = { ...process.env, DESK_APP: executable, DESK_TEST: '1' }
    delete env.DESK_TEST_ACCOUNTS
    delete env.ELECTRON_RUN_AS_NODE
    const run = (cwd, [name, ...args]) =>
      execFileSync(process.execPath, [path.join(__dirname, name + '.cjs'), ...args], {
        cwd,
        env,
        stdio: 'inherit',
        windowsHide: true,
      })
    // Exercise paths containing Chinese characters in the app and its project.
    run(target, ['dependencies-smoke'])
    console.log('Windows build, launch and exit under a Chinese path with spaces OK')
    for (const test of cases) {
      // The second dependency test exercises a project outside the install root.
      run(test[0] === 'dependencies-smoke' ? dir : target, test)
    }
    assert.equal(inventory(copy), expected, '测试期间程序副本被改动')
    assert.equal(inventory(original), expected, '测试期间交付目录被改动')
    if (process.argv.includes('--capture')) {
      const output = fs.mkdtempSync(path.resolve(__dirname, '../.local-data/ui-'))
      require('../scripts/copy-tree.cjs').copyTree(
        path.join(target, '.local-data/screens'),
        output,
      )
      console.log('UI captures', output)
    }
  })
  console.log(
    'Verified Windows suite',
    cases.length + 1,
    'scenarios',
    Math.round(performance.now() - start),
    'ms',
  )
}
module.exports = { runWindows }
if (require.main === module)
  runWindows().catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
