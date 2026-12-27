import fs from 'node:fs'
import path from 'node:path'
import { isPlainPath, readProjectText } from './workspace'

// Parse UTF-8 manifests with or without a BOM. Identity checks still use the original bytes.
export function parsePackageJson(raw: string) {
  return JSON.parse(raw.replace(/^\uFEFF/, ''))
}

// Never share the developer's writable node_modules or copy environment files.
// Reuse is opt-in for one explicit test, only with a matching npm lock and manifest.
export function canBorrow(source: string, dir: string) {
  const deps = path.join(source, 'node_modules')
  try {
    if (
      source === dir ||
      fs.lstatSync(path.join(dir, 'node_modules'), { throwIfNoEntry: false }) ||
      !fs.lstatSync(deps).isDirectory() ||
      !isPlainPath(deps) ||
      fs.existsSync(path.join(deps, '.modules.yaml'))
    )
      return false
    if (
      fs.existsSync(path.join(source, 'npm-shrinkwrap.json')) ||
      fs.existsSync(path.join(dir, 'npm-shrinkwrap.json'))
    )
      return false
    for (const name of ['package.json', 'package-lock.json']) {
      const origin = readProjectText(source, name)
      if (origin !== readProjectText(dir, name)) return false
      const manifest = parsePackageJson(origin)
      if (
        !manifest ||
        manifest.workspaces ||
        (name === 'package-lock.json' && !manifest.lockfileVersion)
      )
        return false
    }
    return true
  } catch {
    return false
  }
}

export async function withLocalDependencies(
  root: string,
  source: string,
  dir: string,
  signal: AbortSignal,
  verify: () => void,
  test: () => Promise<void>,
) {
  signal.throwIfAborted()
  if (!canBorrow(source, dir)) throw Error('本地依赖或锁文件已变化，请在工作目录准备依赖')
  const deps = path.join(source, 'node_modules'),
    link = path.join(dir, 'node_modules')
  const temp = await fs.promises.mkdtemp(path.join(root, 'test-deps-'))
  const owned = await fs.promises.lstat(temp)
  const copy = path.join(temp, 'node_modules')
  let count = 0,
    size = 0,
    attached: fs.Stats | undefined
  try {
    await fs.promises.cp(deps, copy, {
      recursive: true,
      verbatimSymlinks: true,
      mode: fs.constants.COPYFILE_FICLONE,
      async filter(file) {
        signal.throwIfAborted()
        if (
          /^(?:\.git|\.cache|\.npmrc|\.env.*|credentials.*|secrets?\.json|id_rsa|.*\.(?:pem|key|p12|pfx))$/i.test(
            path.basename(file),
          )
        )
          return false
        const stat = await fs.promises.lstat(file)
        if (++count > 60000 || (size += stat.size) > 512_000_000)
          throw Error('依赖超过 512 MB 或 6 万项，请在工作目录准备依赖')
        if (stat.isSymbolicLink()) {
          const dest = await fs.promises.readlink(file)
          // Only relative, package-internal shims are portable. Do not follow
          // workspace links to sibling projects when making the copy.
          if (
            path.isAbsolute(dest) ||
            !path.resolve(path.dirname(file), dest).startsWith(deps + path.sep) ||
            !(await fs.promises.realpath(file)).startsWith(deps + path.sep)
          )
            throw Error('依赖含外部链接，请在工作目录准备依赖')
        } else if (!stat.isFile() && !stat.isDirectory()) throw Error('无法复制特殊文件')
        return true
      },
    })
    signal.throwIfAborted()
    verify()
    if (!canBorrow(source, dir)) throw Error('依赖准备期间文件发生变化，请重试')
    fs.symlinkSync(copy, link, process.platform === 'win32' ? 'junction' : 'dir')
    attached = fs.lstatSync(link)
    await test()
  } finally {
    if (attached) {
      const now = fs.lstatSync(link, { throwIfNoEntry: false })
      if (
        !now?.isSymbolicLink() ||
        now.dev !== attached.dev ||
        now.ino !== attached.ino ||
        !isPlainPath(dir)
      )
        throw Error('测试改变了依赖目录，已保留现场')
      fs.unlinkSync(link)
    }
    const check = fs.lstatSync(temp, { throwIfNoEntry: false })
    if (
      check?.isDirectory() &&
      owned.ino === check.ino &&
      owned.dev === check.dev &&
      isPlainPath(temp)
    )
      await fs.promises.rm(temp, { recursive: true, force: true })
  }
}

// Task checkouts live below the desktop installation. Node and npm search
// ancestor directories, so a missing package can silently resolve to Desk's
// dependency (possibly a different version) and produce a false positive.
export function missingDependency(dir: string, pnpm = false) {
  let manifest
  try {
    manifest = parsePackageJson(readProjectText(dir, 'package.json'))
  } catch {
    return
  }
  const packages = Object.keys({
    ...manifest.dependencies,
    ...manifest.devDependencies,
    ...manifest.peerDependencies,
  }).filter((name) => /^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(name))
  if (pnpm) {
    // npm's leftover node_modules can resolve packages too, but it cannot
    // stand in for a local pnpm install in this checkout.
    const modules = path.join(dir, 'node_modules')
    const local = fs.lstatSync(modules, { throwIfNoEntry: false })
    const required = packages.filter((name) => {
      if (manifest.optionalDependencies?.[name]) return false
      if (manifest.dependencies?.[name] || manifest.devDependencies?.[name]) return true
      return !manifest.peerDependenciesMeta?.[name]?.optional
    })
    if (!local && !required.length) return
    if (
      !local?.isDirectory() ||
      !fs.lstatSync(path.join(modules, '.modules.yaml'), { throwIfNoEntry: false })?.isFile()
    )
      return 'pnpm 依赖'
    return required.find((name) => !fs.existsSync(path.join(modules, name)))
  }
  if (!packages.length) return
  for (let parent = path.dirname(dir); ; parent = path.dirname(parent)) {
    const modules = path.join(parent, 'node_modules')
    if (fs.existsSync(modules)) {
      const installed = new Set(fs.readdirSync(modules))
      const missing = packages.find(
        (name) =>
          installed.has(name.split('/')[0]) &&
          fs.existsSync(path.join(modules, name)) &&
          !fs.existsSync(path.join(dir, 'node_modules', name)),
      )
      if (missing) return missing
    }
    if (path.dirname(parent) === parent) return
  }
}
