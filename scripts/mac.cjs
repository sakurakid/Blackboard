const fs = require('node:fs'),
  path = require('node:path'),
  { execFileSync: exec } = require('node:child_process')
if (process.platform !== 'darwin') throw Error('请在 macOS 上打包')
const { productName: name, version } = require('../package.json'),
  staging = process.argv.includes('--stage'),
  root = path.resolve(staging ? '.local-data/reliability-qa/stage' : '.'),
  data = path.join(root, '.local-data'),
  dest = path.join(root, 'dist', name + '.app')
fs.mkdirSync(data, { recursive: true })
const { managed, oldBuilds } = require('./cleanup.cjs')
const temp = fs.mkdtempSync(path.join(data, 'mac-build-')),
  bundle = path.join(temp, name + '.app'),
  contents = path.join(bundle, 'Contents')
const resources = path.join(contents, 'Resources'),
  plist = path.join(contents, 'Info.plist')
const run = (cmd, ...args) => exec(cmd, args, { stdio: ['ignore', 'ignore', 'inherit'] })
const icons = path.resolve('.local-data', 'Blackboard.iconset')
fs.mkdirSync(icons, { recursive: true })
fs.mkdirSync(path.dirname(dest), { recursive: true })
if (fs.existsSync(dest) && !managed(dest)) throw Error('目标路径已有其他应用，不覆盖')
run('ditto', path.resolve('node_modules/electron/dist/Electron.app'), bundle)
fs.renameSync(path.join(contents, 'MacOS', 'Electron'), path.join(contents, 'MacOS', name))
require('./write-app.cjs')(resources)
for (const [k, v] of Object.entries({
  CFBundleDisplayName: name,
  CFBundleName: name,
  CFBundleExecutable: name,
  CFBundleIdentifier: 'local.blackboard.desk',
  CFBundleShortVersionString: version,
  CFBundleVersion: version,
}))
  run('plutil', '-replace', k, '-string', v, plist)
for (const edge of [16, 32, 128, 256, 512])
  for (const scale of [1, 2]) {
    const size = String(scale * edge)
    run(
      'sips',
      '-s',
      'format',
      'png',
      '-z',
      size,
      size,
      'assets/blackboard.svg',
      '--out',
      path.join(icons, 'icon_' + edge + 'x' + edge + (scale === 2 ? '@2x' : '') + '.png'),
    )
  }
run('iconutil', '-c', 'icns', icons, '-o', path.join(resources, 'electron.icns'))
run('codesign', '--force', '--deep', '--sign', '-', bundle)
run('codesign', '--verify', '--deep', '--strict', bundle)
const prior = path.join(data, 'prior-' + Date.now() + '.app')
if (fs.existsSync(dest)) fs.renameSync(dest, prior)
try {
  fs.renameSync(bundle, dest)
} catch (e) {
  if (fs.existsSync(prior) && !fs.existsSync(dest)) fs.renameSync(prior, dest)
  throw e
}
fs.rmdirSync(temp)
// Only retire verified copies after the new signed bundle is in place.
for (const backup of oldBuilds(data)) {
  try {
    run('codesign', '--verify', '--deep', '--strict', backup)
    fs.rmSync(backup, { recursive: true })
  } catch {
    console.warn('无法验证或清理，保留', backup)
  }
}
console.log(dest)
