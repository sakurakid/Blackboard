import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import type { TestResult } from '../src/shared'
import { jvmPlan, runJvmTests } from '../src/main/jvm-tests'

const production = 'core/src/main/java/example/Total.java'
const spec = 'core/src/test/java/example/TotalTest.java'
function project(t: TestContext) {
  const root = path.resolve('.local-data/checks')
  fs.mkdirSync(root, { recursive: true })
  const dir = fs.mkdtempSync(path.join(root, 'jvm-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    fs.writeFileSync(path.join(dir, file), text)
  }
  write('core/build.gradle', "dependencies {\n testImplementation 'junit:junit:4.13.2'\n}")
  write(
    production,
    'package example; public class Total { public static int add(int a,int b){ return a+b; } }',
  )
  write(
    spec,
    'package example; public class TotalTest { @org.junit.Test public void add(){ org.junit.Assert.assertEquals(3,Total.add(1,2)); } }',
  )
  return { dir, write }
}
function execute(dir: string, command: string, cancel = false) {
  const result: TestResult = { state: '测试中', version: 'unit', command, output: '' }
  return new Promise<TestResult>((resolve) => {
    const stop = runJvmTests(dir, result, () => resolve(result))
    if (cancel) stop()
  })
}

test('JUnit 只接受声明的单模块常规文件，拒绝拼入命令的内容、其他模块及未声明版本', async (t) => {
  const { dir, write } = project(t)
  assert.equal(jvmPlan(dir, ['README.md']), undefined)
  for (const bad of [
    spec + ' --help',
    spec + ';echo',
    spec.replace('core', '../core'),
    spec.replace('core', 'core/..'),
    spec.replace('Test', '*Test'),
  ]) {
    assert.equal((await execute(dir, 'JUnit 4 ' + bad)).state, '失败')
  }
  const other = spec.replace('core', 'other')
  write(other, '')
  assert.equal(jvmPlan(dir, [other, spec]), undefined)
  write('core/build.gradle', "// testImplementation 'junit:junit:4.13.2'")
  assert.equal(jvmPlan(dir, [spec]), undefined)
  write('core/build.gradle', "testImplementation 'junit:junit:4.99.99'")
  assert.equal(jvmPlan(dir, [production]), undefined)
})
test('JUnit 实际编译与运行多个测试，拒绝伪成功，支持取消并校验链接替换', async (t) => {
  const { dir, write } = project(t)
  const other = spec.replace('Total', 'More')
  write(other, 'package example; public class MoreTest { @org.junit.Test public void ok() {} }')
  const plan = jvmPlan(dir, [production, spec, other, 'README.md'])
  if (!plan) return t.skip('本机缺少独立 JDK 或 Gradle 缓存 JUnit 4.13.2')
  assert.equal(jvmPlan(dir, [production])?.command, 'JUnit 4 ' + spec)
  assert.equal(plan.command, 'JUnit 4 ' + other + ' ' + spec)
  const ok = await execute(dir, plan.command)
  assert.equal(ok.state, '通过', ok.output)
  assert.equal(ok.evidence?.counts, '2/2')
  assert.match(ok.output, /OK \(2 tests\)/)
  assert.equal((await execute(dir, plan.command, true)).state, '已停止')
  write(
    other,
    'package example; public class MoreTest { @org.junit.Test public void failed(){ org.junit.Assert.fail("token=secret12345678"); } }',
  )
  const fail = await execute(dir, plan.command)
  assert.equal(fail.state, '失败')
  assert.doesNotMatch(fail.output, /secret12345678/)
  write(
    other,
    'package example; @org.junit.Ignore public class MoreTest { @org.junit.Test public void ignored() {} }',
  )
  const empty = await execute(dir, 'JUnit 4 ' + other)
  assert.equal(empty.state, '失败')
  assert.match(empty.output, /没有发现/)
  assert.deepEqual(fs.readdirSync(dir), ['core'])
  const file = path.join(dir, spec)
  fs.renameSync(file, file + '.backup')
  fs.linkSync(file + '.backup', file)
  assert.equal(jvmPlan(dir, [production]), undefined)
  assert.equal((await execute(dir, plan.command)).state, '失败')
})

test('JUnit 执行中可停止，不把运行中状态误报为失败', async (t) => {
  const { dir, write } = project(t)
  write(
    spec,
    'package example; public class TotalTest { @org.junit.Test public void slow() throws Exception { Thread.sleep(30000); } }',
  )
  const plan = jvmPlan(dir, [spec])
  if (!plan) return t.skip('本机缺少独立 JDK 或 Gradle 缓存 JUnit 4.13.2')
  const result: TestResult = { command: plan.command, version: 'unit', output: '', state: '测试中' }
  const wasRunning = await new Promise<boolean>((resolve) => {
    let running = false
    const stop = runJvmTests(dir, result, () => {
      clearTimeout(timer)
      resolve(running)
    })
    const timer = setTimeout(() => {
      running = result.state === '测试中'
      stop()
    }, 650)
  })
  assert(wasRunning)
  assert.equal(result.state, '已停止')
  assert.match(result.output, /手动停止/)
})
