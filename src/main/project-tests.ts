import fs from 'node:fs'
import path from 'node:path'
import {
  spawn,
  installed,
  executables,
  outsideCheckout,
  runtimeDirs,
  stopWindows,
} from './commands'
import { stripVTControlCharacters } from 'node:util'
import type { Detail, TestResult } from '../shared'
import { missingDependency } from './local-dependencies'
import { jvmPlan, runJvmTests } from './jvm-tests'
import { redact } from './providers'
import { hash } from './workspace'
import { managerArgs, managerVersionIssue, nodeTestPlan } from './node-test-plan'
import { mavenCommand, mavenIssue, mavenPlan } from './maven-tests'
import { windowsPytest, pytestProbe, pytestIssue } from './pytest-windows'
import { GoReport } from './go-report'
import { TestReport } from './test-evidence'
import { watchTests } from './test-timeout'

type Plan = NonNullable<Detail['testPlan']>
export const testPlanKey = (plan: Plan) =>
  plan.manager?.key ??
  plan.mavenKey ??
  plan.pytestKey ??
  hash(JSON.stringify(plan.blocked ? plan : [plan.command, plan.script]))
export function testPlan(dir: string, changed: string[] = []): Plan | undefined {
  const exists = (file: string) => fs.existsSync(path.join(dir, file))
  const node = nodeTestPlan(dir)
  if (node) return node
  if (exists('go.mod')) return { command: 'go test -json -count=1 ./...' }
  if (exists('Cargo.toml')) return { command: 'cargo test' }
  const files = fs.readdirSync(dir)
  if (files.some((x) => /\.test\.[cm]?js$/.test(x))) return { command: 'node --test' }
  for (const folder of ['test', 'tests', 'src']) {
    try {
      const full = path.join(dir, folder)
      if (
        fs.lstatSync(full).isDirectory() &&
        fs.readdirSync(full).some((x) => /\.test\.[cm]?js$/.test(x))
      )
        return { command: 'node --test' }
    } catch {}
  }
  if (exists('tests') && (exists('pyproject.toml') || exists('pytest.ini')))
    return process.platform === 'win32'
      ? windowsPytest(dir).plan
      : { command: 'python3 -m pytest' }
  return jvmPlan(dir, changed) ?? (files.includes('pom.xml') ? mavenPlan(dir) : undefined)
}

export function runTests(
  dir: string,
  plan: Plan,
  result: TestResult,
  done: () => void,
  tools?: string,
) {
  if (result.command.startsWith('JUnit 4 ')) return runJvmTests(dir, result, done)
  const [exe, ...args] = plan.command.split(' ')
  function unavailable(message: string, missing?: string) {
    let cancelled = false
    queueMicrotask(() => {
      if (!cancelled) {
        if (missing) result.missingDependency = missing
        else result.unavailable = true
      }
      result.state = cancelled ? '已停止' : '失败'
      result.output = cancelled ? '已取消' : message
      done()
    })
    return () => {
      cancelled = true
    }
  }
  if (plan.blocked) return unavailable(plan.blocked)
  const maven = exe === 'mvn'
  if (maven) {
    if (
      plan.command !== mavenCommand ||
      !plan.mavenKey ||
      testPlan(dir)?.mavenKey !== plan.mavenKey
    )
      return unavailable('Maven 测试配置已变化，请重新核对。')
    const issue = mavenIssue(dir)
    if (issue) return unavailable(issue)
  }
  // Test selection and launch can be separated by copying dependencies or a
  // version probe. Recheck even if the project did not pin a manager version.
  function samePlan() {
    const next = testPlan(dir)
    return next?.command === plan.command && testPlanKey(next) === testPlanKey(plan)
  }
  const node = plan.manager || exe === 'node'
  const go = exe === 'go'
  if ((node || go) && !samePlan()) return unavailable('测试配置已变化，请重新核对。')
  const missing = node && missingDependency(dir, exe === 'pnpm')
  if (missing)
    return unavailable(
      exe === 'pnpm'
        ? '未运行测试。请先在当前工作目录准备 ' + missing + '。不会自动安装或借用原项目的依赖。'
        : '未运行测试。工作树缺少 ' +
            missing +
            '，可能误用上级目录的同名依赖。请先准备当前项目的依赖。',
      missing,
    )
  const win = process.platform === 'win32'
  const python = win && (exe === 'python3' || exe === 'python') ? windowsPytest(dir) : undefined
  if (
    python &&
    (!plan.pytestKey ||
      python.plan.pytestKey !== plan.pytestKey ||
      python.plan.command !== plan.command)
  )
    return unavailable('Python 环境或 pytest 配置已变化，请重新核对。')
  const start = Date.now()
  // Finder has a minimal PATH. Do not inherit API credentials or runtime injection options.
  const env: NodeJS.ProcessEnv = { CI: '1', NO_COLOR: '1', GIT_TERMINAL_PROMPT: '0' }
  for (const key of [
    'HOME',
    'USER',
    'LANG',
    'TMPDIR',
    'TEMP',
    'TMP',
    'SystemRoot',
    'USERPROFILE',
    'LOCALAPPDATA',
    'APPDATA',
    'PATHEXT',
    'npm_config_cache',
  ]) {
    if (process.env[key]) env[key] = process.env[key]
  }
  if (python) {
    env.PYTHON_MANAGER_AUTOMATIC_INSTALL = '0'
    env.PYTHONIOENCODING = 'utf-8'
  }
  if (maven) {
    env.MAVEN_SKIP_RC = '1'
    env.MAVEN_BASEDIR = dir
  }
  if (go) {
    // Use installed modules, not a toolchain or dependencies fetched for a
    // project. An inherited GOFLAGS=-run filter would change the test scope.
    Object.assign(env, {
      GOENV: 'off',
      GOTOOLCHAIN: 'local',
      GOPROXY: 'off',
      GONOPROXY: 'none',
      GOFLAGS: '-p=2',
      GOWORK: fs.existsSync(path.join(dir, 'go.work')) ? path.join(dir, 'go.work') : 'off',
    })
    for (const key of ['GOPATH', 'GOMODCACHE']) {
      const value = process.env[key]
      if (value && value.split(path.delimiter).every(path.isAbsolute)) env[key] = value
    }
  }
  const external = maven || go
  const dirs = external ? runtimeDirs().filter((d) => outsideCheckout(dir, d)) : runtimeDirs()
  if (tools && !python) {
    const bin = exe === 'python3' ? 'py' : exe === 'go' ? 'go' : exe === 'cargo' ? 'cargo' : ''
    if (bin && fs.existsSync(path.join(tools, bin, 'bin', exe))) {
      const local = path.join(tools, bin, 'bin')
      if (exe === 'python3') dirs.unshift(local)
      else if (!dirs.some((d) => fs.existsSync(path.join(d, exe)))) {
        dirs.unshift(local)
        if (go) env.GOPATH ??= path.join(tools, 'cache/gopath')
        if (exe === 'cargo')
          Object.assign(env, {
            CARGO_HOME: path.join(tools, 'cargo'),
            RUSTUP_HOME: path.join(tools, 'rustup'),
          })
      }
    }
    if (go) env.GOCACHE = path.join(tools, 'cache/go')
    if (exe === 'cargo')
      env.CARGO_TARGET_DIR = path.join(tools, 'cache/target', path.basename(dir))
  }
  if (python || (tools && exe === 'python3'))
    Object.assign(env, { PYTHONDONTWRITEBYTECODE: '1', PYTEST_ADDOPTS: '-p no:cacheprovider' })
  env.PATH = dirs.join(path.delimiter)
  if (env.TMPDIR) env.npm_config_cache = path.join(env.TMPDIR, 'npm-tests')
  // Use a trusted PATH, never a same-named script in the project root.
  const program = python
    ? python.program
    : win || plan.manager || external
      ? executables(exe, dirs).find(
          (file) =>
            installed(file) &&
            (!external || outsideCheckout(dir, fs.realpathSync.native(file))),
        )
      : exe
  if (!program && (plan.manager || external))
    return unavailable('本机未找到 ' + exe + '，请检查安装和 PATH。')
  if (!program) throw Error('未在本机 PATH 找到 ' + exe)
  const flags = plan.manager ? managerArgs(exe, env) : []
  const probeArgs = python ? pytestProbe : ['--version']
  const launch = (probe: boolean) =>
    spawn(program, [...flags, ...(probe ? probeArgs : args)], {
      // pnpm 10 discards --config flags for --version, which can trigger a
      // download before a script starts. Keep that probe outside the project.
      cwd: probe && (exe === 'pnpm' || python) ? path.dirname(program) : dir,
      env,
      windowsHide: true,
      detached: !win,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  let stopped = '',
    output = ''
  function append(chunk: string) {
    report.append(chunk)
    if (!go) log(chunk)
  }
  function log(chunk: string) {
    output += chunk
    if (output.length > 48000) output = output.slice(-24000)
  }
  function stop(reason = '已手动停止') {
    if (stopped) return
    stopped = reason
    if (!child.pid) return
    if (win) return stopWindows(child)
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      child.kill('SIGKILL')
    }
  }
  const expected = plan.manager?.version
  const probe = !!(expected || python)
  let child = launch(probe)
  const timer = watchTests(stop, !!node)
  const report = go
    ? new GoReport(log)
    : new TestReport(maven ? 'maven' : undefined, timer.line)
  function checkScript() {
    child.stdout!.setEncoding('utf8').on('data', append)
    child.stderr!.setEncoding('utf8').on('data', go ? log : append)
    child.on('error', (e) => log('\n无法运行 ' + exe + '，请检查本机环境。' + e.message))
    child.once('close', finish)
  }
  if (probe) {
    let actual = ''
    child.stdout!.setEncoding('utf8').on('data', (s) => {
      actual = (actual + s).slice(-200)
    })
    child.stderr!.resume()
    child.on('error', () => {
      actual = ''
    })
    child.once('close', (code) => {
      if (stopped) return finish(null)
      const issue = python
        ? pytestIssue(code, actual.trim())
        : managerVersionIssue(exe, expected!, code, actual.trim())
      if (issue) output = issue
      else {
        try {
          if (samePlan() && (python || !missingDependency(dir, exe === 'pnpm'))) {
            child = launch(false)
            checkScript()
            return
          }
          output = '检查期间测试配置或依赖有变化，请核对后重试。'
        } catch {
          output = '无法启动 ' + exe + '，请检查本地安装。'
        }
      }
      result.unavailable = true
      finish(null)
    })
  } else checkScript()
  function finish(code: number | null) {
    timer.close()
    const summary = report.finish(code === 0)
    const { state: evidence, counts, empty } = summary
    const plain = stripVTControlCharacters(output).trim()
    if (!stopped && (code === 0 || evidence === 'failed' || empty))
      result.evidence = {
        version: 1,
        counts,
        empty,
        ...(code === 0 && 'breakdown' in summary ? { breakdown: summary.breakdown } : {}),
      }
    const note =
      go &&
      code !== 0 &&
      /GOPROXY=off|missing go\.sum entry|no required module provides package/i.test(plain)
        ? '缺少 Go 模块或校验记录。请先准备本地依赖，工作台不会自动下载。'
        : maven && code !== 0 && /in offline mode/i.test(plain)
          ? 'Maven 离线模式缺少依赖或插件。请先在本机准备项目依赖，再重新测试。'
          : empty === 'partial'
            ? '有一批未执行有效用例，请检查测试范围和跳过条件。'
            : empty
              ? '未执行有效用例，请检查测试范围和跳过条件。'
              : ''
    if (!result.unavailable) result.exitCode = code
    result.duration = Date.now() - start
    result.output = redact([plain, stopped || note].filter(Boolean).join('\n'))
      .replaceAll(dir, '.')
      .slice(-16000)
    result.state = stopped
      ? '已停止'
      : code !== 0 || empty || evidence === 'failed'
        ? '失败'
        : evidence === 'passed'
          ? '通过'
          : '仅命令成功'
    done()
  }
  return stop
}
