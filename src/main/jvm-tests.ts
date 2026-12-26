import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { stripVTControlCharacters } from 'node:util'
import type { TestResult } from '../shared'
import { isPlainPath, read, readProjectText, validatePath } from './workspace'
import { redact } from './providers'
import { stopWindows } from './commands'

const win = process.platform === 'win32'
const home = os.homedir()
const prefix = 'JUnit 4 '
const source =
  /^((?:[a-zA-Z0-9_][\w-]*\/)*)src\/(main|test)\/java\/((?:[a-zA-Z_]\w*\/)*[a-zA-Z_]\w*)\.java$/
function plain(file: string) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  return stat?.isFile() && stat.nlink === 1 && isPlainPath(file)
}

// Never use the checkout's wrapper, PATH, JAVA_HOME or a project-supplied classpath.
function runtime(version: string) {
  const roots =
    process.platform === 'darwin'
      ? ['/Library/Java/JavaVirtualMachines', path.join(home, 'Library/Java/JavaVirtualMachines')]
      : win
        ? ['C:/Program Files/Java', 'C:/Program Files/Eclipse Adoptium']
        : ['/usr/lib/jvm']
  const binary = (name: string) => name + (win ? '.exe' : '')
  const javac = roots
    .flatMap((root) =>
      fs
        .globSync(
          (process.platform === 'darwin' ? '*/Contents/Home/bin/' : '*/bin/') + binary('javac'),
          { cwd: root },
        )
        .map((name) => path.resolve(root, name)),
    )
    .find((tool) => plain(tool) && plain(path.join(path.dirname(tool), binary('java'))))
  if (!javac) return
  const gradle = path.join(home, '.gradle')
  const jar = (group: string, name: string, v: string) => {
    const file = name + '-' + v + '.jar'
    const choices = [
      'caches/modules-2/files-2.1/' + group + '/' + name + '/' + v + '/*/',
      'wrapper/dists/gradle-*/*/gradle-*/lib/',
      'wrapper/dists/gradle-*/*/gradle-*/lib/plugins/',
    ]
    for (const pattern of choices) {
      const found = fs
        .globSync(pattern + file, { cwd: gradle })
        .map((f) => path.join(gradle, f))
        .find(plain)
      if (found && !found.includes(path.delimiter)) return found
    }
  }
  const junit = jar('junit', 'junit', version)
  const matcher = jar('org.hamcrest', 'hamcrest-core', '1.3')
  if (junit && matcher)
    return {
      javac,
      java: path.join(path.dirname(javac), binary('java')),
      cp: junit + path.delimiter + matcher,
    }
}

function prepare(dir: string, changed: string[]) {
  const tests = new Set<string>()
  let module: string | undefined
  for (const file of changed) {
    if (!file.endsWith('.java')) continue
    validatePath(file)
    const match = source.exec(file)
    if (!match || (module !== undefined && module !== match[1]) || !plain(path.join(dir, file)))
      return
    const [, root, scope, name] = match
    module = root
    if (scope === 'test' && !name.endsWith('Test')) return
    tests.add(root + 'src/test/java/' + name + (scope === 'main' ? 'Test' : '') + '.java')
  }
  if (module === undefined || tests.size > 32) return
  const build = module + 'build.gradle'
  const script = read(dir, fs.existsSync(path.join(dir, build)) ? build : build + '.kts')
  const version = script
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .match(
      /^[ \t]*testImplementation[ \t]*\(?[ \t]*['"]junit:junit:(4\.\d{1,2}(?:\.\d{1,2})?)['"][ \t]*\)?[ \t]*;?[ \t]*(?:\/\/.*)?$/m,
    )?.[1]
  if (!version) return
  const sources: string[] = []
  const classes: string[] = []
  const list = [...tests].sort()
  for (const test of list) {
    validatePath(test)
    if (!plain(path.join(dir, test))) return
    const name = source.exec(test)![3]
    const main = module + 'src/main/java/' + name.slice(0, -4) + '.java'
    if (fs.lstatSync(path.join(dir, main), { throwIfNoEntry: false })) {
      validatePath(main)
      if (!plain(path.join(dir, main))) return
      sources.push(main)
    }
    sources.push(test)
    classes.push(name.replaceAll('/', '.'))
  }
  const tools = runtime(version)
  if (tools)
    return {
      command: prefix + list.join(' '),
      sources,
      classes,
      tools,
      version,
    }
}

export function jvmPlan(dir: string, changed: string[]) {
  try {
    const p = prepare(dir, changed)
    if (p)
      return {
        command: p.command,
        script:
          '仅本地 JVM · JUnit ' +
          p.version +
          ' · 仅编译并运行对应单元测试，不执行 Gradle 或 Android 构建。\n' +
          p.classes.join('\n'),
      }
  } catch {}
}

export function runJvmTests(dir: string, result: TestResult, done: () => void): () => void {
  const start = Date.now()
  let child: ChildProcess | undefined,
    stopped = '',
    passed = false,
    out = '',
    tmp = ''
  const stop = (reason = '已手动停止') => {
    if (stopped) return
    stopped = reason
    if (!child?.pid) return
    const proc = child
    if (win) return stopWindows(proc)
    proc.stdout?.destroy()
    proc.stderr?.destroy()
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      proc.kill('SIGKILL')
    }
  }
  const timer = setTimeout(() => stop('本地 JVM 测试超时，已停止'), 120000)
  const append = (s: string) => {
    out = (out + s).slice(-24000)
  }
  function run(bin: string, args: string[]) {
    return new Promise<number | null>((resolve, reject) => {
      const env: NodeJS.ProcessEnv = {
        HOME: tmp,
        TMPDIR: tmp,
        TEMP: tmp,
        TMP: tmp,
        LANG: 'en_US.UTF-8',
      }
      if (win) env.SystemRoot = process.env.SystemRoot
      const proc = spawn(bin, args, {
        cwd: tmp,
        env,
        windowsHide: true,
        detached: !win,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      child = proc
      proc.stdout.setEncoding('utf8').on('data', append)
      proc.stderr.setEncoding('utf8').on('data', append)
      proc.once('error', reject)
      proc.once('close', (code) => {
        child = undefined
        resolve(code)
      })
    })
  }
  async function execute() {
    if (stopped) return
    result.exitCode = null
    const p = prepare(dir, result.command.slice(prefix.length).split(' '))
    if (!p || p.command !== result.command) throw Error()
    tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'desk-junit-'))
    if (stopped) return
    if (tmp.includes(path.delimiter)) throw Error()
    // Compile only the selected regular UTF-8 files. Resolve and recheck each
    // path while taking the snapshot, never let javac walk the repository.
    const inputs: string[] = []
    for (const f of p.sources) {
      const file = path.join(tmp, f)
      await fs.promises.mkdir(path.dirname(file), { recursive: true })
      await fs.promises.writeFile(file, readProjectText(dir, f), { flag: 'wx' })
      if (stopped) return
      inputs.push(file)
    }
    const { javac, java, cp } = p.tools
    result.exitCode = await run(javac, [
      '-proc:none',
      '-encoding',
      'UTF-8',
      '-sourcepath',
      tmp,
      '-classpath',
      cp,
      '-d',
      tmp,
      ...inputs,
    ])
    if (stopped || result.exitCode !== 0) return
    result.exitCode = await run(java, [
      '-Djava.io.tmpdir=' + tmp,
      '-Duser.home=' + tmp,
      '-cp',
      cp + path.delimiter + tmp,
      'org.junit.runner.JUnitCore',
      ...p.classes,
    ])
    if (result.exitCode === 0) {
      const count = /(?:^|\n)OK \(([1-9]\d*) tests?\)\s*$/.exec(out)?.[1]
      if (count && Number.isSafeInteger(Number(count))) {
        result.evidence = { version: 1, counts: count + '/' + count }
        passed = true
      } else append('\n没有发现可确认的测试用例')
    }
  }
  void Promise.resolve()
    .then(execute)
    .catch(() => append('无法运行本地 JVM 测试，请检查文件、JDK 和本地依赖。'))
    .finally(async () => {
      clearTimeout(timer)
      if (tmp)
        await fs.promises
          .rm(tmp, { recursive: true, force: true, maxRetries: 2 })
          .catch(() => append('\n临时目录清理失败'))
      result.state = stopped ? '已停止' : passed ? '通过' : '失败'
      const text = stripVTControlCharacters(tmp ? out.replaceAll(tmp, '<tmp>') : out)
        .replaceAll(dir, '.')
        .replaceAll(home, '~')
      result.output = redact(text + '\n' + stopped)
        .trim()
        .slice(-16000)
      result.duration = Date.now() - start
      done()
    })
  return () => stop()
}
