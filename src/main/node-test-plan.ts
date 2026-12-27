import fs from 'node:fs'
import path from 'node:path'
import type { Detail } from '../shared'
import { parsePackageJson } from './local-dependencies'
import { redact } from './providers'
import { hash, projectFileKey, readProjectText } from './workspace'

type Plan = NonNullable<Detail['testPlan']>
const locks = [
  ['package-lock.json', 'npm'],
  ['npm-shrinkwrap.json', 'npm'],
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
] as const

// A recognized test that we cannot run must still gate commit and merge.
// Never splice repository-provided executable names or arguments into a command.
export function nodeTestPlan(dir: string): Plan | undefined {
  // Only a missing manifest or an absent test script permits another runner.
  // existsSync follows dangling links and would hide a broken root manifest.
  let manifest, raw
  try {
    if (!fs.lstatSync(path.join(dir, 'package.json'), { throwIfNoEntry: false })) return
    raw = readProjectText(dir, 'package.json')
    manifest = parsePackageJson(raw)
  } catch {
    return {
      command: '项目测试',
      blocked:
        '无法读取或解析根目录的 package.json。请检查它是否为 5 MB 以内的普通 UTF-8 JSON 文件。',
    }
  }
  const object = (v: unknown) => v !== null && typeof v === 'object' && !Array.isArray(v)
  if (!object(manifest))
    return {
      command: '项目测试',
      blocked: '请检查根目录的 package.json，文件内容应为 JSON 对象。',
    }
  const scripts = manifest.scripts
  if (scripts === undefined) return
  if (!object(scripts))
    return { command: '项目测试', blocked: '请将 package.json 的 scripts 配置为对象。' }
  if (scripts.test === undefined) return
  if (typeof scripts.test !== 'string' || !scripts.test.trim())
    return {
      command: '项目测试',
      blocked: '请将 package.json 的 scripts.test 配置为非空命令。',
    }
  const script = redact(
    ['pretest', 'test', 'posttest']
      .filter((k) => typeof scripts[k] === 'string' && scripts[k])
      .map((k) => k + ' → ' + scripts[k])
      .join('\n'),
  )
  const blocked = (reason: string): Plan => ({ command: '项目测试', script, blocked: reason })
  const present = locks.filter(([file]) => fs.existsSync(path.join(dir, file)))
  const [first] = present
  const declared = manifest.packageManager
  // Accept the integrity suffix written by Corepack. Only compare the version
  // here; Corepack itself owns verification of the manager distribution.
  const match =
    typeof declared === 'string' &&
    declared.length <= 220 &&
    /^(npm|pnpm|yarn|bun)@(\d+\.\d+\.\d+)(?:\+sha(?:224|256|384|512)\.[a-f0-9]+)?$/.exec(
      declared,
    )
  if (declared !== undefined && !match)
    return blocked('无法识别 packageManager，请核对包管理器名称和完整版本号。')
  const chosen = match ? match[1] : first?.[1]
  if (present.some(([, manager]) => manager !== chosen))
    return blocked('包管理器配置冲突，请核对 packageManager 和根目录的锁文件。')
  if (manifest.devEngines?.packageManager && manifest.devEngines.packageManager.name !== chosen)
    return blocked('请核对 devEngines.packageManager 与根目录的包管理器配置。')
  if (chosen === 'yarn' || chosen === 'bun')
    return blocked('项目使用 ' + chosen + '，暂不支持自动运行它的测试。')
  if (
    !chosen &&
    (manifest.devEngines?.packageManager ||
      fs.existsSync(path.join(dir, 'pnpm-workspace.yaml')))
  )
    return blocked('无法确定包管理器，请核对根目录的 packageManager 或锁文件。')
  if (chosen === 'pnpm' && manifest.pnpm?.executionEnv?.nodeVersion)
    return blocked('项目要求切换 Node.js 版本，小黑板不会自动下载运行环境。')
  // A root lock can be ignored by Git. Bind the confirmation to its bytes
  // even if the manager, file name, size and modification time are unchanged.
  const files: string[] = present.map(([name]) => name)
  if (chosen === 'pnpm' && fs.existsSync(path.join(dir, 'pnpm-workspace.yaml')))
    files.push('pnpm-workspace.yaml')
  let key: string
  try {
    const inputs = files.map((name) => [name, projectFileKey(dir, name)])
    key = hash(JSON.stringify([raw, inputs]))
  } catch {
    return blocked('无法核对锁文件或工作区配置。请检查文件是否为 5 MB 以内的普通文件。')
  }
  const version = match ? match[2] : undefined
  const source = match
    ? 'packageManager · ' + chosen + '@' + version
    : first
      ? first[0]
      : '未声明包管理器或锁文件，沿用 npm test。'
  return {
    command: chosen === 'pnpm' ? 'pnpm test' : 'npm test',
    script,
    // Compare the original manifest even if redaction made two scripts look alike.
    manager: { source, version, key },
  }
}

// Both the version probe and the actual script use local tools. CLI options
// outrank pnpm-workspace.yaml, including an explicit verifyDepsBeforeRun: install.
// Project test scripts themselves still run arbitrary project code.
export function managerArgs(exe: string, env: NodeJS.ProcessEnv) {
  Object.assign(env, {
    COREPACK_ENABLE_NETWORK: '0',
    COREPACK_ENABLE_PROJECT_SPEC: '0',
    COREPACK_ENABLE_AUTO_PIN: '0',
    COREPACK_DEFAULT_TO_LATEST: '0',
    COREPACK_ENV_FILE: '0',
  })
  if (exe !== 'pnpm') return []
  return [
    '--config.manage-package-manager-versions=false',
    '--config.package-manager-strict=true',
    '--config.package-manager-strict-version=true',
    '--config.pm-on-fail=error',
    '--config.verify-deps-before-run=false',
    '--config.use-node-version=',
    '--config.runtime-on-fail=error',
    '--config.offline=true',
  ]
}

export function managerVersionIssue(
  exe: string,
  expected: string,
  code: number | null,
  text: string,
) {
  const version = code === 0 && /^\d+\.\d+\.\d+$/.test(text) ? text : ''
  if (version === expected) return ''
  return (
    '项目要求 ' +
    exe +
    '@' +
    expected +
    '，' +
    (version ? '本机版本为 ' + version : '无法确认本机版本') +
    '。请先在本机准备匹配的版本。'
  )
}
