import { spawn } from 'node:child_process'
import { once } from 'node:events'
import test from 'node:test'
import assert from 'node:assert/strict'
import { executables, stopWindows, windowsEnvironment } from '../src/main/commands'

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
    const [code] = await closed
    assert.notEqual(code, 0)
  },
)
