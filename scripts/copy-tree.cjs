const fs = require('node:fs')
const path = require('node:path')

// Node 24.14 on Windows can mangle non-ASCII paths in recursive cpSync.
// Keep each file operation on the Unicode path returned by Node.
function* entries(folder, base = '') {
  const current = path.join(folder, base)
  if (!fs.lstatSync(current).isDirectory()) throw Error('无法复制目录或链接 ' + current)
  for (const name of fs.readdirSync(current)) {
    const file = path.join(base, name)
    const source = path.join(folder, file)
    const stat = fs.lstatSync(source)
    const directory = stat.isDirectory()
    if (!directory && (!stat.isFile() || stat.nlink !== 1))
      throw Error('不复制链接或特殊文件 ' + file)
    yield { source, file, directory }
    if (directory) yield* entries(folder, file)
  }
}

function outside(src, dest) {
  const relative = path.relative(src, dest)
  if (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))
    throw Error('复制目标不能位于源目录内')
}

function copyTree(from, to) {
  const src = path.resolve(from)
  const dest = path.resolve(to)
  if (!fs.lstatSync(src).isDirectory()) throw Error('源目录不存在或属于链接')
  outside(src, dest)
  if (!fs.lstatSync(dest, { throwIfNoEntry: false })) fs.mkdirSync(dest, { recursive: true })
  if (!fs.lstatSync(dest).isDirectory() || fs.readdirSync(dest).length)
    throw Error('目标目录已有内容或属于链接，不覆盖')
  outside(fs.realpathSync(src), fs.realpathSync(dest))
  for (const { source, file, directory } of entries(src)) {
    const output = path.join(dest, file)
    if (directory) fs.mkdirSync(output)
    else fs.copyFileSync(source, output, fs.constants.COPYFILE_EXCL)
  }
}
module.exports = { copyTree, entries }
