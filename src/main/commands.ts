import { spawn } from 'cross-spawn'
import { spawn as spawnNative, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// No shell strings or model prompts. cross-spawn handles the Windows shim
// layer when a locally installed command resolves to .cmd or .bat.
export { spawn }

// Windows may export "Path". A copy of process.env is case-sensitive and
// Node only passes one spelling to the child, so construct a single PATH.
export function windowsEnvironment(source: NodeJS.ProcessEnv) {
  const env = { ...source }
  const keys = Object.keys(env)
    .filter((k) => k.toUpperCase() === 'PATH')
    .sort()
  const dirs = (env[keys[0]] || '').split(';')
  for (const key of keys) delete env[key]
  const appData = source.APPDATA || source.AppData
  if (appData && !appData.includes(';')) dirs.push(path.win32.join(appData, 'npm'))
  const seen = new Set<string>()
  env.PATH = dirs
    .map((d) => d.trim().replace(/^"(.*)"$/, '$1'))
    .filter((d) => {
      if (!path.win32.isAbsolute(d) || path.win32.parse(d).root.length < 2) return false
      const key = path.win32.normalize(d).replace(/\\$/, '').toLowerCase()
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .join(';')
  return env
}

export function runtimeDirs() {
  const win = process.platform === 'win32'
  const env = win ? windowsEnvironment(process.env) : process.env
  return [
    ...(env.PATH || '').split(path.delimiter).filter(path.isAbsolute),
    path.join(os.homedir(), '.local/share/mise/installs/node/lts/bin'),
    ...(win ? [] : ['/opt/homebrew/bin', '/usr/local/bin']),
    path.join(os.homedir(), '.cargo/bin'),
  ]
}

// A shim may have exited while a descendant still holds its pipes. Release
// our handles, but never issue taskkill for an exited child or retry its PID.
const stopping = new WeakSet<ChildProcess>()
// The worker normally stays alive while taskkill runs. On quit, wait for
// those bounded helpers before terminating the Electron utility process.
const helpers = new Set<ChildProcess>()
export function drainStops() {
  return Promise.all(
    [...helpers].map((child) => new Promise<void>((done) => child.once('close', () => done()))),
  )
}
export function stopWindows(child: ChildProcess) {
  if (stopping.has(child)) return
  stopping.add(child)
  child.stdin?.destroy()
  child.stdout?.destroy()
  child.stderr?.destroy()
  const running = () => child.exitCode === null && child.signalCode === null && !child.killed
  if (!child.pid || !running()) return
  const tool = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe')
  const fallback = () => {
    if (running()) child.kill('SIGKILL')
  }
  try {
    const helper = spawnNative(tool, ['/PID', String(child.pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 4000,
    })
    helpers.add(helper)
    helper.once('error', fallback).once('close', (code) => {
      helpers.delete(helper)
      if (code !== 0) fallback()
    })
  } catch {
    fallback()
  }
}

export function executables(name: string, dirs: string[], windows = process.platform === 'win32') {
  const paths = windows ? path.win32 : path.posix
  const suffixes = windows ? ['.exe', '.cmd', '.bat'] : ['']
  return [
    ...new Set(
      dirs
        .map((x) => x.replace(/^"(.*)"$/, '$1'))
        .filter((x) => paths.isAbsolute(x))
        .flatMap((dir) => suffixes.map((suffix) => paths.join(dir, name + suffix))),
    ),
  ]
}
// Even an absolute PATH entry can point into the current checkout.
export function outsideCheckout(dir: string, location: string) {
  const relative = path.relative(dir, location)
  return path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep)
}

export function installed(file: string) {
  try {
    fs.accessSync(file, fs.constants.X_OK)
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

export function commandOutput(
  bin: string,
  argv: string[],
  options: { timeout: number; signal?: AbortSignal; cwd?: string; windowsHide?: boolean },
) {
  const { signal, timeout, cwd } = options
  signal?.throwIfAborted()
  return new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    const win = process.platform === 'win32'
    const child = spawn(bin, argv, {
      cwd,
      env: win ? windowsEnvironment(process.env) : undefined,
      detached: !win,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = '',
      stderr = '',
      finished = false
    const abort = () => stop('已取消')
    // A Windows shim may exit before its descendants close inherited pipes.
    // Bound the wait independently of the child's close event.
    const timer = setTimeout(() => stop('命令超时'), timeout)
    function clear() {
      finished = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
    }
    function stop(message: string) {
      if (finished) return
      clear()
      reject(Error(message))
      if (win) return stopWindows(child)
      child.stdout.destroy()
      child.stderr.destroy()
      if (!child.pid) return
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
    }
    function check() {
      if (stdout.length + stderr.length > 1_048_576) stop('命令输出过长')
    }
    signal?.addEventListener('abort', abort, { once: true })
    child.stdout.setEncoding('utf8').on('data', (s) => {
      stdout += s
      check()
    })
    child.stderr.setEncoding('utf8').on('data', (s) => {
      stderr += s
      check()
    })
    child.once('error', (e) => {
      clear()
      reject(e)
    })
    child.once('close', (code) => {
      clear()
      if (code === 0) resolve({ stdout, stderr })
      else reject(Object.assign(Error('命令未成功完成'), { code }))
    })
  })
}
