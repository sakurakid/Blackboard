const fs = require('node:fs')
const path = require('node:path')

function directory(folder) {
  const s = fs.lstatSync(folder, { throwIfNoEntry: false })
  return !!s?.isDirectory() && !s.isSymbolicLink() && fs.realpathSync(folder) === folder
}
// Reuse a bounded buffer even for the Electron executable. Keep the old
// per-file digest so existing builds and backups can still be verified.
function fileDigest(file, buffer = Buffer.allocUnsafe(256 * 1024)) {
  const sum = require('node:crypto').createHash('sha256')
  const fd = fs.openSync(file, 'r')
  try {
    let used
    while ((used = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0)
      sum.update(buffer.subarray(0, used))
    return sum.digest()
  } finally {
    fs.closeSync(fd)
  }
}

// Refuse to rotate an unpacked Windows distribution if anything was added or modified.
function fingerprint(folder) {
  const crypto = require('node:crypto')
  const hash = crypto.createHash('sha256')
  const buffer = Buffer.allocUnsafe(256 * 1024)
  function walk(dir) {
    for (const entry of fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))) {
      const file = path.join(dir, entry.name)
      if (file === path.join(folder, '.build-inventory')) continue
      hash.update(JSON.stringify(path.relative(folder, file)))
      if (entry.isDirectory()) walk(file)
      else if (entry.isFile())
        hash.update(fileDigest(file, buffer))
      else throw Error('构建目录含链接或未知文件')
    }
  }
  walk(folder)
  return hash.digest('hex')
}
function validWindowsBuild(folder) {
  const file = path.join(folder, '.build-inventory')
  return fs.lstatSync(file).isFile() && fs.readFileSync(file, 'utf8') === fingerprint(folder)
}
function managed(app, mac = true) {
  const marker = path.join(
    app,
    mac ? 'Contents/Resources/app' : 'resources/app',
    'blackboard-build',
  )
  try {
    return (
      directory(app) &&
      fs.lstatSync(marker).isFile() &&
      fs.realpathSync(marker) === marker &&
      fs.readFileSync(marker, 'utf8') === 'local' &&
      !fs.existsSync(path.join(app, '.local-data')) &&
      (mac ? fs.readdirSync(app).every((name) => name === 'Contents') : validWindowsBuild(app))
    )
  } catch {
    return false
  }
}
// Only versioned, locally built copies. Never follow a symlink or act on a data directory.
function oldBuilds(root) {
  if (!directory(root)) return []
  return fs
    .readdirSync(root)
    .filter((n) => /^prior-\d{13}\.app$/.test(n))
    .sort()
    .reverse()
    .map((n) => path.join(root, n))
    .filter((f) => managed(f))
    .slice(1)
}
function caches(root) {
  if (!directory(root)) return []
  const files = []
  for (const name of fs.readdirSync(root)) {
    const match = /^smoke-(\d+)(?:-[a-f0-9]{8})?$/.exec(name)
    if (!match) continue
    const dir = path.join(root, name)
    if (
      !directory(dir) ||
      !fs.lstatSync(path.join(dir, 'state.json'), { throwIfNoEntry: false })?.isFile()
    )
      continue
    try {
      process.kill(Number(match[1]), 0)
      continue
    } catch (e) {
      if (e.code !== 'ESRCH') continue
    }
    for (const leaf of [
      'Cache',
      'Code Cache',
      'GPUCache',
      'DawnGraphiteCache',
      'DawnWebGPUCache',
    ]) {
      const item = path.join(dir, 'sessionData', leaf)
      if (directory(item)) files.push(item)
    }
  }
  return files
}
function clean(root, apply) {
  const list = caches(root)
  if (apply) for (const dir of list) fs.rmSync(dir, { recursive: true })
  return list
}
module.exports = { managed, oldBuilds, clean, fingerprint, fileDigest }
if (require.main === module) {
  const apply = process.argv.includes('--apply')
  const list = clean(path.resolve(__dirname, '../.local-data'), apply)
  console.log(
    apply ? '已清理' : '预览',
    list.length,
    '个已退出的测试实例缓存，保留任务、工作树和正式数据。',
  )
  if (!apply) console.log('执行清理请使用 npm run clean:qa -- --apply')
}
