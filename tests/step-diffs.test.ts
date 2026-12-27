import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import type { Run } from '../src/shared'
import { inspectStepDiffs, saveStepDiffs, verifiedStepDiffs } from '../src/main/step-diffs'

function fixture(ctx: TestContext) {
  const root = fs.mkdtempSync(path.resolve('.local-data/checks/step-'))
  ctx.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const task = 'local'
  const changes = [
    { path: 'notes/手册.md', diff: 'diff --git a/手册.md b/手册.md\n+示例' },
    { path: 'core.ts', diff: 'diff --git a/core.ts b/core.ts\n+const v = 1' },
  ]
  const run = { id: 'write', files: changes.map((f) => f.path) } as Run
  saveStepDiffs(root, task, run, changes)
  const record = path.join(root, 'tasks', task, 'runs', run.id, 'diffs.json')
  const view = () => inspectStepDiffs(root, task, run.id, run)
  const verified = () => verifiedStepDiffs(root, task, run.id, run)
  const rejected = (reason: RegExp) => {
    const result = view()
    assert.match(result.notice || '', reason)
    assert.deepEqual(result.changes, [])
    assert.throws(verified, reason)
  }
  return { task, root, run, changes, record, view, verified, rejected }
}

test('任务、步骤、路径顺序和差异正文必须全部匹配，核验后再读也能发现替换', (ctx) => {
  const { task, root, run, changes, record, view, verified, rejected } = fixture(ctx)
  assert.match(run.diffKey!, /^[0-9a-f]{64}$/)
  assert.deepEqual(verified(), changes)
  assert(!view().notice)
  for (const [other, id] of [
    ['elsewhere', run.id],
    [task, 'another'],
  ]) {
    const copy = { ...run, id }
    saveStepDiffs(root, other, copy, changes)
    assert.notEqual(copy.diffKey, run.diffKey)
    assert.throws(() => verifiedStepDiffs(root, other, id, run), /变化/)
  }
  const original = run.diffKey
  run.diffKey = ''
  rejected(/变化/)
  run.diffKey = original
  run.files!.reverse()
  rejected(/损坏/)
  run.files!.reverse()
  const bytes = fs.readFileSync(record, 'utf8')
  fs.writeFileSync(record, bytes.replace('v = 1', 'v = 2'))
  rejected(/变化/)
  fs.writeFileSync(record, bytes.slice(0, -1))
  rejected(/损坏/)
  fs.writeFileSync(record, bytes)
  assert.deepEqual(verified(), changes)
})

test('旧记录可脱敏回看，缺少校验值不可直接送审，异常结构和越界文件不可读', (ctx) => {
  const { run, changes, record, view, verified, rejected } = fixture(ctx)
  delete run.diffKey
  const write = (a: unknown) => fs.writeFileSync(record, JSON.stringify(a))
  write([{ ...changes[0], diff: 'token=old-credential', extra: 'old-credential' }, changes[1]])
  const result = view()
  assert.match(result.notice || '', /旧记录.*未核验/)
  assert.equal(result.changes[0].diff, 'token=[已隐藏]')
  assert(!JSON.stringify(result).includes('old-credential'))
  assert.throws(verified, /旧记录/)
  for (const invalid of [
    [],
    {},
    [null, changes[1]],
    [{ ...changes[0], diff: 8 }, changes[1]],
    [...changes].reverse(),
  ]) {
    write(invalid)
    rejected(/损坏/)
  }
  fs.writeFileSync(record, Buffer.from([255, 0, 254]))
  rejected(/损坏/)
  run.files![0] = '../outside'
  write([{ ...changes[0], path: run.files![0] }, changes[1]])
  rejected(/损坏/)
  run.files![0] = changes[1].path
  write([changes[1], changes[1]])
  rejected(/损坏/)
})

test('差异缺失、超限、目录或多链接文件只提供原因，不泄露本地路径', (ctx) => {
  const { record, view, rejected } = fixture(ctx)
  fs.truncateSync(record, 16 * 1024 * 1024 + 1)
  rejected(/过大/)
  fs.linkSync(record, record + '.alias')
  rejected(/不可用/)
  fs.unlinkSync(record)
  rejected(/缺失/)
  fs.mkdirSync(record)
  rejected(/不可用/)
  assert(!view().notice?.includes(record))
})
