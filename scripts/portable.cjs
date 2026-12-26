const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { execFileSync } = require('node:child_process')
const { managed, fileDigest } = require('./cleanup.cjs')
const { version, productName } = require('../package.json')

const runtime = new Set([
  'Blackboard.exe',
  'chrome_100_percent.pak',
  'chrome_200_percent.pak',
  'd3dcompiler_47.dll',
  'dxcompiler.dll',
  'dxil.dll',
  'ffmpeg.dll',
  'icudtl.dat',
  'libEGL.dll',
  'libGLESv2.dll',
  'LICENSE',
  'LICENSES.chromium.html',
  'resources.pak',
  'snapshot_blob.bin',
  'v8_context_snapshot.bin',
  'version',
  'vk_swiftshader_icd.json',
  'vk_swiftshader.dll',
  'vulkan-1.dll',
  'resources/Libraries.txt',
  'resources/app/blackboard-build',
  'resources/app/package.json',
  'resources/app/out/main/index.js',
  'resources/app/out/main/worker.js',
  'resources/app/out/preload/index.js',
  'resources/app/out/renderer/index.html',
])

// The build fingerprint alone cannot reject a file already present during build.
function allowed(file) {
  return (
    runtime.has(file) ||
    file === 'resources/app/out/main/Blackboard.Job.exe' ||
    /^locales\/[\w-]+\.pak$/.test(file) ||
    /^resources\/app\/out\/main\/chunks\/outputs-[\w-]+\.js$/.test(file) ||
    /^resources\/app\/out\/renderer\/assets\/(?:index|markdown|math)-[\w-]+\.(?:js|css)$/.test(
      file,
    )
  )
}

function inventory(dir) {
  if (!managed(dir, false)) throw Error('构建目录已变化或含个人数据，请检查后重新构建')
  const list = []
  const missing = new Set(runtime)
  function collect(folder) {
    for (const name of fs.readdirSync(folder).sort()) {
      const source = path.join(folder, name)
      const stat = fs.lstatSync(source)
      const file = path.relative(dir, source).split(path.sep).join('/')
      if (stat.isDirectory()) {
        collect(source)
        continue
      }
      if (!stat.isFile() || stat.nlink !== 1) throw Error('不允许链接或特殊文件 ' + file)
      if (file === '.build-inventory') continue
      if (!allowed(file)) throw Error('发现未列入发行清单的文件 ' + file)
      missing.delete(file)
      list.push({ source, entry: productName + '/' + file })
    }
  }
  collect(dir)
  if (
    missing.size ||
    !list.some((x) => x.entry.endsWith('/locales/zh-CN.pak')) ||
    !list.some((x) => x.entry.endsWith('/locales/en-US.pak'))
  )
    throw Error('Windows 构建不完整，请重新构建')
  return list
}

const guide = [
  '小黑板 Blackboard ' + version + ' · Windows x64',
  '',
  '升级前请先退出小黑板，备份原目录，保留 .local-data。不要删除或分享这个数据目录。',
  '升级时把新版 Blackboard 文件夹内的程序文件覆盖到原位置。项目和工作树保持原路径。',
  '',
  '首次使用',
  '1. 把整个 Blackboard 文件夹解压到可写的位置。请勿在 ZIP 内直接运行。',
  '   若提示后台保护未就绪，请检查解压是否完整及系统的 .NET Framework 4.x 与应用限制。',
  '2. 双击 Blackboard.exe。点「体验本地示例」可离线试用，无需模型账号。',
  '3. 发送消息前请安装并登录至少一个支持的 CLI。小黑板沿用本机 Codex、Claude Code 或 Antigravity。',
  '4. 在首页输入问题，按 Enter 发送，Shift+Enter 换行。点「打开项目」可在 Git 项目中开发、测试、审阅改动并提交到本地分支。',
  '',
  '首次运行会在程序旁创建 .local-data，保存对话、账号配置、草稿和工作区等数据。',
  '发送、重试或改派会把本轮问题和相关材料交给参与的模型。启动时会查询 CLI 的账号和可用模型。',
  '工作进程意外断开后，点「重新载入记录」不会重发请求。请先核对已写入的文件和其他操作。',
  '分享给别人时请使用最初下载的 ZIP，切勿重新打包使用过的文件夹。',
].join('\r\n')

function release(previous) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('需要 Windows x64')
  const app = path.resolve('dist/windows')
  const name = productName + '-' + version + '-win-x64.zip'
  const target = path.resolve('dist', name)
  const checksum = target + '.sha256'
  if (fs.existsSync(target) || fs.existsSync(checksum))
    throw Error('同版本文件已存在，未覆盖 ' + name)
  const items = inventory(app)
  if (!items.some((x) => x.entry === productName + '/resources/app/out/main/Blackboard.Job.exe'))
    throw Error('缺少 Windows 进程保护组件，请重新构建')
  const metadata = JSON.parse(
    fs.readFileSync(path.join(app, 'resources/app/package.json'), 'utf8'),
  )
  if (metadata.version !== version || metadata.productName !== productName)
    throw Error('版本不符，请先运行 npm run win')
  const home = fs.realpathSync.native(os.tmpdir())
  const temp = fs.mkdtempSync(path.join(home, 'blackboard-zip-'))
  try {
    const extract = path.join(temp, '解压 验收')
    const archive = path.join(temp, name)
    const readme = path.join(temp, '使用说明.txt')
    const manifest = path.join(temp, 'manifest.json')
    console.log('Windows ZIP 测试目录', temp)
    fs.writeFileSync(readme, '\uFEFF' + guide)
    items.push({ source: readme, entry: productName + '/使用说明.txt' })
    const buffer = Buffer.allocUnsafe(256 * 1024)
    const sum = (file) => fileDigest(file, buffer).toString('hex')
    const checks = items.map((x) => sum(x.source))
    fs.writeFileSync(manifest, JSON.stringify(items))
    const digest = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-File',
        path.join(__dirname, 'portable.ps1'),
        '-Manifest',
        manifest,
        '-Archive',
        archive,
        '-Destination',
        extract,
      ],
      { encoding: 'utf8', windowsHide: true },
    )
      .trim()
      .toLowerCase()
    if (!/^[a-f0-9]{64}$/.test(digest) || digest !== sum(archive)) throw Error('ZIP 校验不一致')
    for (const [i, item] of items.entries()) {
      const dest = path.join(extract, item.entry)
      if (!fs.lstatSync(dest).isFile() || checks[i] !== sum(dest))
        throw Error('解压内容不一致 ' + item.entry)
    }
    console.log('已核对', items.length, '个归档文件')
    const extracted = path.join(extract, productName)
    const args = [path.join(__dirname, '../tests/portable-smoke.cjs'), extracted]
    if (previous) args.push(path.resolve(previous))
    execFileSync(process.execPath, args, { cwd: temp, stdio: 'inherit', windowsHide: true })
    fs.copyFileSync(archive, target, fs.constants.COPYFILE_EXCL)
    if (sum(target) !== digest) throw Error('输出文件校验失败')
    fs.writeFileSync(checksum, digest + '  ' + name + '\r\n', { flag: 'wx' })
    console.log(target, digest)
  } finally {
    // Only remove this invocation's own temporary unpacked test profile and fixtures.
    if (path.dirname(temp) === home && path.basename(temp).startsWith('blackboard-zip-'))
      fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
  }
}

module.exports = { allowed, inventory }
if (require.main === module) {
  const args = process.argv.slice(2)
  if (args.length && (args.length !== 2 || args[0] !== '--upgrade-from'))
    throw Error('用法 npm run zip:win [-- --upgrade-from 旧版构建目录]')
  release(args[1])
}
