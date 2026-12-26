import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import test from 'node:test'
import assert from 'node:assert/strict'
import { drainStops, executables, stopWindows, windowsEnvironment } from '../src/main/commands'

test('Windows 运行时合并 Path，保留优先顺序，补入用户 npm，不带当前目录', () => {
  const root = 'C:\\Users\\用户 A\\AppData\\Roaming'
  const source = {
    Path: ';"C:\\Program Files\\Node";.;.\\bin;D:tools;\\tmp;D:\\bin;d:\\BIN\\;',
    APPDATA: root,
    LANG: 'zh_CN',
  }
  const env = windowsEnvironment(source)
  assert.equal(env.PATH, 'C:\\Program Files\\Node;D:\\bin;' + root + '\\npm')
  assert.ok(!Object.hasOwn(env, 'Path'))
  assert.equal(env.LANG, source.LANG)
  assert(!Object.hasOwn(source, 'PATH'))
  assert.ok(executables('npm', env.PATH.split(';'), true).includes(root + '\\npm\\npm.cmd'))
})

test('Windows PATH 不重复追加 npm，缺少有效 APPDATA 时不回退到相对目录', () => {
  const PATH = 'D:\\bin;C:\\Me\\NPM\\'
  assert.deepEqual(windowsEnvironment({ Path: 'E:\\other', PATH, APPDATA: 'C:\\me' }), {
    PATH,
    APPDATA: 'C:\\me',
  })
  for (const APPDATA of [undefined, '', '.', 'E:relative', 'C:\\invalid;D:\\other']) {
    assert.equal(windowsEnvironment({ APPDATA }).PATH, '')
  }
})

test('进程已退出时，停止操作只释放管道，重复调用不再发送终止请求', async () => {
  const child = spawn(process.execPath, ['-e', 'process.exit(0)'])
  await once(child, 'exit')
  stopWindows(child)
  stopWindows(child)
  assert.equal(child.exitCode, 0)
  assert.equal(child.killed, false)
  assert(child.stdout.destroyed && child.stderr.destroyed)
})

test(
  'Windows 真实子进程可以异步停止并退出',
  { skip: process.platform !== 'win32', timeout: 8000 },
  async (t) => {
    const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{},10000)'])
    t.after(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill()
    })
    await once(child, 'spawn')
    const closed = once(child, 'close')
    stopWindows(child)
    stopWindows(child)
    await drainStops()
    const [code] = await closed
    assert.notEqual(code, 0)
  },
)

test(
  'Windows 停止时孙进程退出，句柄释放后可重命名整个工作目录',
  { skip: process.platform !== 'win32', timeout: 14000 },
  async (ctx) => {
    const base = path.resolve('.local-data/checks')
    fs.mkdirSync(base, { recursive: true })
    const root = fs.mkdtempSync(path.join(base, 'win-stop-'))
    const dir = path.join(root, '临时 工作目录')
    fs.mkdirSync(dir)
    const script = [
      "const fs=require('node:fs')",
      "fs.openSync('active.txt','w')",
      "fs.writeFileSync('ready.txt',String(process.pid))",
      'setTimeout(()=>{},10000)',
    ].join(';')
    const child = spawn(
      process.execPath,
      [
        '-e',
        "require('node:child_process').spawn(process.execPath,['-e'," +
          JSON.stringify(script) +
          "],{stdio:'inherit',windowsHide:true})",
      ],
      { cwd: dir, windowsHide: true },
    )
    ctx.after(() => {
      if (child.exitCode === null && child.signalCode === null) stopWindows(child)
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    })
    const ready = path.join(dir, 'ready.txt')
    for (let i = 0; i < 120 && !fs.existsSync(ready); i++) await delay(25)
    const pid = Number(fs.readFileSync(ready, 'utf8'))
    assert(pid > 0 && pid !== child.pid)
    assert(process.kill(pid, 0))
    const closed = once(child, 'close')
    stopWindows(child)
    stopWindows(child)
    await closed
    const active = () => {
      try {
        process.kill(pid, 0)
        return true
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ESRCH') return false
        throw e
      }
    }
    for (let i = 0; i < 80 && active(); i++) await delay(25)
    assert(!active(), '孙进程没有随父进程退出')
    assert(child.stdin.destroyed && child.stdout.destroyed && child.stderr.destroyed)
    // Windows can briefly report EBUSY after the PID and pipes are gone.
    // Test actual release, keeping the process assertions above independent.
    const start = performance.now()
    let attempts = 0
    for (;;) {
      try {
        fs.renameSync(dir, path.join(root, 'released'))
        break
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EBUSY') throw err
        attempts++
        await delay(20)
        if (performance.now() - start >= 500) {
          ctx.diagnostic('工作目录仍被占用，EBUSY ' + attempts + ' 次')
          throw err
        }
      }
    }
    if (attempts)
      ctx.diagnostic('EBUSY ' + attempts + ' 次，目录释放耗时 ' + Math.round(performance.now() - start) + ' ms')
  },
)
