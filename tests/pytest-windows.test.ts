import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import { runTests, testPlan, testPlanKey } from '../src/main/project-tests'
import type { TestResult } from '../src/shared'
import { pytestIssue } from '../src/main/pytest-windows'

const windows = process.platform === 'win32' ? test : test.skip
function fixture(ctx: TestContext) {
  const base = path.resolve('.local-data/checks')
  fs.mkdirSync(base, { recursive: true })
  const root = fs.mkdtempSync(path.join(base, 'Python 验证-'))
  const dir = path.join(root, '工程')
  const original = process.env.PATH
  ctx.after(() => {
    process.env.PATH = original
    fs.rmSync(root, { recursive: true, force: true })
  })
  function write(name: string, content = 'fixture') {
    const dest = path.join(root, name)
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.writeFileSync(dest, content)
    return dest
  }
  const dirs = (...folders: string[]) => {
    process.env.PATH = folders.map((f) => path.join(root, f)).join(path.delimiter)
  }
  write('工程/tests/test_one.py', 'def test_one(): assert 1')
  write('工程/pytest.ini', '[pytest]\n')
  return { write, dirs, dir, plan: () => testPlan(dir)! }
}

windows('Windows 优先前面的虚拟环境，排除工作树、别名、空文件与命令包装器', (ctx) => {
  const { write, dirs, plan } = fixture(ctx)
  dirs('工程/venv', 'WindowsApps', '空', '外部环境/Scripts', '通用')
  write('工程/venv/python.exe')
  write('WindowsApps/python3.exe')
  write('空/python.exe', '')
  write('空/python3.cmd')
  write('空/py.exe')
  assert.match(plan().blocked ?? '', /Python/)
  write('通用/python3.exe')
  assert.equal(plan().command, 'python3 -m pytest')
  write('外部环境/Scripts/python.exe')
  const first = plan()
  assert.equal(first.command, 'python -m pytest')
  assert(!JSON.stringify(first).includes('Python 验证-'))
  assert.match(first.script ?? '', /工作树内/)
  write('外部环境/Scripts/python3.exe')
  assert.equal(plan().command, 'python3 -m pytest')
  assert.notEqual(testPlanKey(plan()), testPlanKey(first))
})

windows('Windows pytest 确认绑定解释器位置和配置原文，变化后不会启动', async (ctx) => {
  const { write, dirs, dir, plan } = fixture(ctx)
  write('一/python.exe')
  write('二/python.exe')
  dirs('一')
  const first = plan()
  dirs('二')
  const next = plan()
  assert.equal(next.command, first.command)
  assert.notEqual(testPlanKey(first), testPlanKey(next))
  const config = write('工程/pytest.ini', '[pytest]\naddopts=-q')
  const before = plan()
  const stat = fs.statSync(config)
  write('工程/pytest.ini', '[pytest]\naddopts=-v')
  fs.utimesSync(config, stat.atime, stat.mtime)
  assert.notEqual(testPlanKey(before), testPlanKey(plan()))
  for (const selection of [first, before]) {
    const result: TestResult = {
      state: '测试中',
      command: selection.command,
      version: 'v',
      output: '',
    }
    await new Promise<void>((done) => runTests(dir, selection, result, done))
    assert(result.unavailable)
    assert.match(result.output, /变化/)
    assert.equal(result.exitCode, undefined)
  }
  const last = plan()
  write('工程/.pytest.toml', '# secret config')
  assert.notEqual(testPlanKey(last), testPlanKey(plan()))
  assert(!JSON.stringify(plan()).includes('secret'))
})

windows('Windows pytest 不把项目同名模块当成已安装的测试程序', (ctx) => {
  const { write, dirs, plan } = fixture(ctx)
  dirs('外部环境')
  write('外部环境/python.exe')
  const file = write('工程/pytest.py', 'print("1 passed in 0.01s")')
  assert.match(plan().blocked ?? '', /pytest/)
  fs.unlinkSync(file)
  write('工程/pytest/__init__.py')
  assert.match(plan().blocked ?? '', /pytest/)
})

test('pytest 预检只接受成功且明确的结果', () => {
  assert.equal(pytestIssue(0, 'pytest'), '')
  assert.match(pytestIssue(0, 'missing'), /没有 pytest/)
  for (const [code, output] of [
    [2, 'pytest'],
    [null, 'pytest'],
    [0, 'not pytest'],
  ] as const)
    assert.match(pytestIssue(code, output), /无法确认/)
})
