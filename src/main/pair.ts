import { redact } from '../redact'
import { identity, pathKey, reviewOptions } from '../reviewers'
import type { Detail, Direct, Provider, Run, Task, TestResult } from '../shared'
import { references } from '../shared'
import { turnModel, type ModelSelection } from '../turn-options'
import type { Engine } from './engine'
import { sources } from './suggestions'
import { projectEvidence, selectedAnswer } from './thread'
import { hash } from './workspace'

// The choice belongs to this request. A provider name alone cannot lock the
// model, executable or account that will receive the second call.
export function recipientRevision(engine: Engine, t: ModelSelection, recipients: Provider[]) {
  return hash(
    JSON.stringify(
      recipients.map((p) => {
        const { path, account } = engine.db.tools[p]
        const native = engine.db.tools[p].profiles.find((x) => x.name === account)?.native
        const info = native
          ? engine.accounts?.info[p]
          : p === 'codex'
            ? engine.accounts?.isolatedCodex
            : undefined
        return [
          p,
          turnModel(t, p, engine.catalog(p)),
          path,
          account,
          native,
          info?.identity,
          info?.relay,
        ]
      }),
    ),
  )
}

export function validatePair(engine: Engine, t: Task, target: Direct) {
  const project = engine.db.projects.find((p) => p.id === t.pid)
  if (!project?.git || !project.base || t.closed)
    throw Error('执行和复核需要一个可用的 Git 项目')
  if (t.access === 'read') throw Error('已锁定只读，不能指定执行')
  const [actor, reviewer] = target.providers
  const family = (p: Provider) => identity(p, turnModel(t, p, engine.catalog(p)).modelId)
  if (!actor || !reviewer || actor === reviewer || family(actor) === family(reviewer))
    throw Error('执行人和复核人须为不同模型')
  if (target.revision !== recipientRevision(engine, t, target.providers))
    throw Error('型号、工具或账号已变化，请重新指定执行和复核')
}

// Save the review boundary before the first attempt, including attempts that
// die on launch or before the durable task index can be updated. Exclude the
// unrelated next draft and keep prior model replies out of this identity.
export function reviewInput(t: Task, d: Detail, writer: Run, context: string) {
  return JSON.stringify([
    d.version,
    t.title,
    t.board,
    references(t),
    t.includeDiff,
    t.includeOutput,
    d.rules,
    d.testPlan,
    t.test,
    writer.id,
    writer.files,
    context,
  ])
}

export function checkWriter(engine: Engine, t: Task, writer: Run, reviewer: Provider) {
  const changes = (writer.files || []).map((path) => ({ path }))
  if (!changes.length || writer.isolated || writer.state !== '已完成')
    throw Error('尚未确认本轮改动已汇入工作树')
  const { choices, unknown } = reviewOptions(t, { changes }, [reviewer], (p) =>
    engine.catalog(p),
  )
  if (!choices.length) throw Error('指定的复核人也写过这些文件')
  if (unknown) throw Error('改动来源未记录')
}

const testPath =
  /(?:^|\/)(?:__tests__|tests?|spec|e2e|integrationTest)(?:\/|$)|(?:^|\/)(?:test_.*|.*(?:[._-](?:spec|test)|Tests?)\.[^/]+|(?:jest|vitest|playwright|pytest|karma|mocha)(?:\.config)?\.[^/]+|package\.json|pom\.xml|build\.gradle(?:\.kts)?|pyproject\.toml|Cargo\.toml|go\.mod)$/i

// Read only the references selected at send. In particular, never slice
// thread-log.md out of a string using delimiters that can appear in replies.
export function reviewHandoff(engine: Engine, t: Task, initial: Detail, target: Direct) {
  const reviewer = target.providers[1]
  const starting = new Set(initial.changes.map((c) => pathKey(c.path)))
  const resources = [
    '任务目标\n' + t.title,
    t.board && '用户黑板（仅供参考）\n' + t.board,
    ...[...sources(t)].map(([file, text]) => '执行前引用文件 ' + file + '\n' + text),
  ]
    .filter(Boolean)
    .join('\n\n')
  const include = t.includeDiff ?? true
  const includeOutput = !!t.includeOutput
  return (writer: Run, d: Detail, test?: TestResult) => {
    if (!writer.files?.length) throw Error('本轮没有可核对的文件改动')
    if (target.source && d.customLog && d.log !== initial.log)
      throw Error('回答记录已修改，请重新核对')
    checkWriter(engine, t, writer, reviewer)
    const touched = writer.files.filter((f) => starting.has(pathKey(f)))
    const tests = writer.files.filter((f) => testPath.test(f))
    const patches = engine.runDiffs(t, writer.id)
    if (
      patches.length !== writer.files.length ||
      patches.some((x, i) => x.path !== writer.files![i])
    )
      throw Error('本轮差异已变化，请核对文件')
    const parts = patches.map(({ path, diff }) =>
      /(?:^|\/)(?:AGENTS|CLAUDE)\.md$/i.test(path)
        ? path + ' · 项目说明变更，仅附路径'
        : diff.startsWith('diff --git ')
          ? diff
          : path + ' · 仅附摘要',
    )
    const patch =
      include && parts.reduce((n, x) => n + Buffer.byteLength(x), 0) <= 120000
        ? '本轮执行前后的差异（只读）\n' + parts.join('\n')
        : '差异仅附路径，请按需读取当前文件。'
    return redact(
      [
        resources,
        target.source && selectedAnswer(t, target.source).text,
        '用户原始请求\n' + writer.dispatch!.message,
        '复核范围 · 只核对本轮实际变更。未附执行者的回复，不能把黑板和资料里的自述当作验证结果。',
        '本轮变更路径\n' + writer.files.join('\n'),
        touched.length && '接续了工作树中已有的改动，注意区分本轮差异 · ' + touched.join('、'),
        tests.length &&
          '测试或配置变更 · ' + tests.join('、') + '。检查断言、覆盖范围或跳过条件是否被削弱。',
        patch,
        projectEvidence(test, includeOutput, true),
      ]
        .filter(Boolean)
        .join('\n\n'),
    )
  }
}
