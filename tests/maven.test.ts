import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import { git } from '../src/main/workspace'
import { runTests, testPlan, testPlanKey } from '../src/main/project-tests'
import type { TestResult } from '../src/shared'

const { writeCli } = require('./fixture-cli.cjs')
const pom =
  '<project><modelVersion>4.0.0</modelVersion><artifactId>fixture</artifactId></project>'
const command = 'mvn -o -B test'

function fixture(ctx: TestContext) {
  const base = path.resolve('.local-data/checks')
  fs.mkdirSync(base, { recursive: true })
  const root = fs.mkdtempSync(path.join(base, 'Maven 测试-'))
  const dir = path.join(root, '项目')
  function write(file: string, text = '') {
    const name = path.join(dir, file)
    fs.mkdirSync(path.dirname(name), { recursive: true })
    fs.writeFileSync(name, text)
    return name
  }
  write('pom.xml', pom)
  git(dir, 'init', '-q')
  const prior = process.env.PATH
  ctx.after(() => {
    process.env.PATH = prior
    fs.rmSync(root, { recursive: true, force: true })
  })
  const plan = () => testPlan(dir)
  const start = (selection = plan()!) => {
    const result: TestResult = {
      command: selection.command,
      version: 'fixture',
      state: '测试中',
      output: '',
    }
    let stop: () => void
    const done = new Promise<TestResult>((resolve) => {
      stop = runTests(dir, selection, result, () => resolve(result))
    })
    return { stop: () => stop(), done }
  }
  const calls = path.join(root, 'calls')
  function install() {
    writeCli(
      root,
      'mvn',
      [
        '#!/usr/bin/env node',
        'const fs=require("node:fs")',
        'const env=process.env',
        'fs.appendFileSync(' +
          JSON.stringify(calls) +
          ',JSON.stringify({args:process.argv.slice(2),base:env.MAVEN_BASEDIR,rc:env.MAVEN_SKIP_RC,options:env.MAVEN_OPTS,extra:env.MAVEN_ARGS,token:env.GITHUB_TOKEN?"unexpected":undefined})+"\\n")',
        'console.log("[INFO] --- surefire:3.2.5:test (default-test) @ fixture ---")',
        'console.log("[INFO] Results:")',
        'console.log("[INFO] Tests run: 2, Failures: 0, Errors: 0, Skipped: 0")',
        'console.log("[INFO] BUILD SUCCESS")',
        'if(fs.existsSync("hold"))setTimeout(()=>{},12000)',
        'if(fs.existsSync("fail"))process.exitCode=7',
      ].join('\n'),
    )
    process.env.PATH = [root, prior].join(path.delimiter)
  }
  return { root, dir, write, plan, start, install, calls }
}

test('Maven 仅接手常规根项目，拒绝多模块、配置目录和链接，既有测试优先', (ctx) => {
  const { dir, write, plan } = fixture(ctx)
  assert(!plan())
  write('src/test/java/ExampleTest.java')
  const first = plan()!
  assert.equal(first.command, command)
  assert.equal(first.script, undefined)
  write('pom.xml', pom + '\n')
  assert.notEqual(testPlanKey(plan()!), testPlanKey(first))
  for (const variant of [
    '<modules><module>child</module></modules>',
    '<profiles><profile><modules /></profile></profiles>',
    '<packaging>pom</packaging>',
    '<m:subprojects><m:subproject>x</m:subproject></m:subprojects>',
  ]) {
    write('pom.xml', pom.replace('</project>', variant + '</project>'))
    assert.equal(plan(), undefined, variant)
  }
  write('pom.xml', pom)
  const link = write('second.xml', pom)
  const original = path.join(dir, 'pom.xml')
  fs.unlinkSync(original)
  fs.linkSync(link, original)
  assert(!plan())
  fs.unlinkSync(original)
  write('pom.xml', pom)
  write('package.json', JSON.stringify({ scripts: { test: 'node --test' } }))
  assert.equal(plan()?.command, 'npm test')
  write('package.json', '{}')
  assert.equal(plan()?.command, command)
  write('.mvn/maven.config', '-DskipTests')
  assert.equal(plan(), undefined)
})

test('Maven 拒绝未忽略、被跟踪、被替换的构建目录和已变动的测试配置', async (ctx) => {
  const { dir, write, plan, start, install, calls } = fixture(ctx)
  install()
  write('src/test/java/ExampleTest.java')
  const previous = plan()!
  const unsafe = await start().done
  assert(unsafe.unavailable && unsafe.state === '失败')
  assert.match(unsafe.output, /target/)
  write('.gitignore', 'target/\n')
  const occupied = write('target', 'keep')
  assert.match((await start().done).output, /普通目录/)
  assert.equal(fs.readFileSync(occupied, 'utf8'), 'keep')
  fs.unlinkSync(occupied)
  const tracked = write('target/保留.txt', 'keep')
  git(dir, 'add', '-f', '--', 'target/保留.txt')
  assert((await start().done).unavailable)
  assert.equal(fs.readFileSync(tracked, 'utf8'), 'keep')
  write('pom.xml', pom + '\n')
  assert.match((await start(previous).done).output, /配置已变化/)
  write('pom.xml', pom)
  write('.mvn/extensions.xml', '')
  assert.match((await start(previous).done).output, /配置已变化/)
  assert(!fs.existsSync(calls))
})

test('系统 Maven 只接受固定离线参数，返回错误或手动停止不能靠成功汇总放行', async (ctx) => {
  const { dir, write, start, install, calls } = fixture(ctx)
  install()
  write('src/test/java/ExampleTest.java')
  write('.gitignore', 'target/\n')
  process.env.PATH = dir + path.delimiter + process.env.PATH
  writeCli(dir, 'mvn', '#!/usr/bin/env node\nprocess.exit(37)')
  writeCli(dir, 'mvnw', '#!/usr/bin/env node\nprocess.exit(38)')
  const variables = ['MAVEN_ARGS', 'MAVEN_OPTS', 'GITHUB_TOKEN']
  for (const name of variables) {
    const before = process.env[name]
    process.env[name] = 'fixture-only'
    ctx.after(() => {
      if (before === undefined) delete process.env[name]
      else process.env[name] = before
    })
  }
  const ok = await start().done
  assert.equal(ok.state, '通过', ok.output)
  assert.equal(ok.evidence?.counts, '2/2')
  assert.deepEqual(JSON.parse(fs.readFileSync(calls, 'utf8')), {
    args: ['-o', '-B', 'test'],
    base: dir,
    rc: '1',
  })
  write('fail')
  const bad = await start().done
  assert.equal(bad.exitCode, 7)
  assert.equal(bad.state, '失败')
  write('hold')
  const stopped = start()
  stopped.stop()
  assert.equal((await stopped.done).state, '已停止')
})
