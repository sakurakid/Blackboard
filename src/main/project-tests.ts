import fs from 'node:fs'
import path from 'node:path'
import { spawn, installed, executables, runtimeDirs, stopWindows } from './commands'
import { stripVTControlCharacters } from 'node:util'
import type { Detail, TestResult } from '../shared'
import { inheritedDependency } from './local-dependencies'
import { jvmPlan, runJvmTests } from './jvm-tests'
import { redact } from './providers'
import { hash, readProjectText } from './workspace'
import { TestReport } from './test-evidence'

type Plan = NonNullable<Detail['testPlan']>
export const testPlanKey = (plan: Plan) => hash(JSON.stringify([plan.command, plan.script]))
export function testPlan(dir: string, changed: string[] = []): Plan | undefined {
  const exists = (file: string) => fs.existsSync(path.join(dir, file))
  if (exists('package.json')) {
    try {
      const scripts = JSON.parse(readProjectText(dir, 'package.json')).scripts
      if (typeof scripts?.test === 'string' && scripts.test.trim()) {
        const script = ['pretest', 'test', 'posttest']
          .filter((k) => scripts[k])
          .map((k) => k + ' → ' + scripts[k])
          .join('\n')
        return { command: 'npm test', script: redact(script) }
      }
    } catch {}
  }
  if (exists('go.mod')) return { command: 'go test ./...' }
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
    return { command: 'python3 -m pytest' }
  return jvmPlan(dir, changed)
}

export function runTests(dir: string, result: TestResult, done: () => void, tools?: string) {
  if (result.command.startsWith('JUnit 4 ')) return runJvmTests(dir, result, done)
  const [exe, ...args] = result.command.split(' ')
  const missing = (exe === 'npm' || exe === 'node') && inheritedDependency(dir)
  if (missing) {
    let stopped = false
    queueMicrotask(() => {
      if (!stopped) result.missingDependency = missing
      result.state = stopped ? '已停止' : '失败'
      result.output = stopped
        ? '已取消'
        : '未运行测试。工作树缺少 ' +
          missing +
          '，可能误用上级目录的同名依赖。请先准备当前项目的依赖。'
      done()
    })
    return () => {
      stopped = true
    }
  }
  const win = process.platform === 'win32'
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
  const dirs = runtimeDirs()
  if (tools) {
    const bin = exe === 'python3' ? 'py' : exe === 'go' ? 'go' : exe === 'cargo' ? 'cargo' : ''
    if (bin && fs.existsSync(path.join(tools, bin, 'bin', exe))) {
      const local = path.join(tools, bin, 'bin')
      if (exe === 'python3') dirs.unshift(local)
      else if (!dirs.some((d) => fs.existsSync(path.join(d, exe)))) {
        dirs.unshift(local)
        if (exe === 'cargo')
          Object.assign(env, {
            CARGO_HOME: path.join(tools, 'cargo'),
            RUSTUP_HOME: path.join(tools, 'rustup'),
          })
      }
    }
    if (exe === 'go')
      Object.assign(env, {
        GOCACHE: path.join(tools, 'cache/go'),
        GOPATH: path.join(tools, 'cache/gopath'),
      })
    if (exe === 'cargo') env.CARGO_TARGET_DIR = path.join(tools, 'cache/target', path.basename(dir))
    if (exe === 'python3')
      Object.assign(env, { PYTHONDONTWRITEBYTECODE: '1', PYTEST_ADDOPTS: '-p no:cacheprovider' })
  }
  env.PATH = dirs.join(path.delimiter)
  if (env.TMPDIR) env.npm_config_cache = path.join(env.TMPDIR, 'npm-tests')
  // Use a trusted PATH, never a same-named script in the project root.
  const program = win ? executables(exe, dirs).find(installed) : exe
  if (!program) throw Error('未在本机 PATH 找到 ' + exe)
  const child = spawn(program, args, {
    cwd: dir,
    env,
    windowsHide: true,
    detached: !win,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stopped = '',
    output = ''
  const report = new TestReport()
  function append(chunk: string) {
    report.append(chunk)
    output += chunk
    if (output.length > 48000) output = output.slice(-24000)
  }
  child.stdout.setEncoding('utf8').on('data', append)
  child.stderr.setEncoding('utf8').on('data', append)
  child.on('error', (e) => append('\n无法运行 ' + exe + '，请检查本机环境。' + e.message))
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
  const timer = setTimeout(() => stop('超时，已停止（5 分钟）'), 300000)
  child.once('close', (code) => {
    clearTimeout(timer)
    const plain = stripVTControlCharacters(output).trim()
    const { state: evidence, counts, empty } = report.finish()
    if (!stopped && (code === 0 || evidence === 'failed' || empty))
      result.evidence = { version: 1, counts, empty }
    const note =
      empty === 'partial'
        ? '有一批未执行有效用例，请检查测试范围和跳过条件。'
        : empty
          ? '未执行有效用例，请检查测试范围和跳过条件。'
          : ''
    result.exitCode = code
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
  })
  return stop
}
