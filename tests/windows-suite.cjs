// Isolate this invocation only. No discovery or deletion of other test profiles.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { entries } = require('../scripts/copy-tree.cjs')

const prefix = 'win-suite-'

function local(parent) {
  if (!fs.lstatSync(parent).isDirectory() || fs.realpathSync(parent) !== parent)
    throw Error('测试目录不能使用链接或重定向')
}

async function withSuite(run, log = console) {
  // Keep the application copy and throwaway repositories off the project
  // volume. Expand Windows short paths before Electron and Git see them.
  const target = process.env.BLACKBOARD_TEST_TMP || os.tmpdir()
  if (!path.isAbsolute(target)) throw Error('测试临时目录必须是绝对路径')
  const root = path.resolve(target)
  if (process.env.BLACKBOARD_TEST_TMP || process.platform === 'win32') local(root)
  const base = fs.realpathSync.native(root)
  local(base)
  const dir = fs.mkdtempSync(path.join(base, prefix))
  const id = randomUUID()
  const marker = path.join(dir, '.suite-owner')
  fs.writeFileSync(marker, id, { flag: 'wx' })
  log.log('Windows suite', dir)
  try {
    await run(dir)
    local(base)
    local(dir)
    if (
      path.dirname(dir) !== base ||
      !/^win-suite-[a-zA-Z0-9]{6}$/.test(path.basename(dir)) ||
      !fs.lstatSync(marker).isFile() ||
      fs.readFileSync(marker, 'utf8') !== id
    )
      throw Error('测试目录标记不匹配，保留现场')

    // Reuse the package walker: it rejects junctions, symlinks and shared files.
    let bytes = 0
    for (const { source, directory } of entries(dir)) {
      if (!directory) bytes += fs.statSync(source).size
    }
    fs.rmSync(dir, { recursive: true, maxRetries: 8, retryDelay: 250 })
    log.log('Released Windows test files', (bytes / 1048576).toFixed(1), 'MiB')
  } catch (error) {
    log.error('Windows suite evidence', dir)
    throw error
  }
}
module.exports = { withSuite }
