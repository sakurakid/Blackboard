const fs = require('node:fs')
const path = require('node:path')
const { managed, fingerprint } = require('./cleanup.cjs')
const executable = require('../package.json').productName + '.exe'
if (process.platform !== 'win32') throw Error('请在 Windows 上使用本机 Electron 打包')
const dest = path.resolve('dist/windows')
const data = path.resolve('.local-data')
fs.mkdirSync(data, { recursive: true })
fs.mkdirSync('dist', { recursive: true })
if (fs.existsSync(dest) && !managed(dest, false)) throw Error('目标目录已有其他内容，不覆盖')
const temp = fs.mkdtempSync(path.join(data, 'win-build-'))
fs.cpSync('node_modules/electron/dist', temp, { recursive: true })
fs.renameSync(path.join(temp, 'electron.exe'), path.join(temp, executable))
require('./write-app.cjs')(path.join(temp, 'resources'))
fs.writeFileSync(path.join(temp, '.build-inventory'), fingerprint(temp), { flag: 'wx' })
const backup = path.join(data, 'win-prior')
if (fs.existsSync(dest)) {
  if (fs.existsSync(backup)) {
    if (!managed(backup, false)) throw Error('上次备份不属于本应用，请先检查')
    fs.rmSync(backup, { recursive: true })
  }
  fs.renameSync(dest, backup)
}
try {
  fs.renameSync(temp, dest)
} catch (e) {
  if (fs.existsSync(backup) && !fs.existsSync(dest)) fs.renameSync(backup, dest)
  throw e
}
console.log(path.join(dest, executable))
