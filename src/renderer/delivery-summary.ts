import {
  formatTestBreakdown,
  type Integration,
  type Task,
  type TestBreakdown,
  type TestResult,
} from '../shared'

// A clipboard receipt may leave this computer. Never place prompts, titles,
// repository names, scripts or excerpts from test output here.
const commands = new Set([
  'node --test',
  'npm test',
  'pnpm test',
  'go test -json -count=1 ./...',
  'cargo test',
  'mvn -o -B test',
  'python3 -m pytest',
  'python -m pytest',
  'JVM 单测',
])
const commitId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const unknown = '项目测试未核实'

function passed(command: string, counts?: string, breakdown?: TestBreakdown) {
  if (counts !== undefined) {
    if (typeof counts !== 'string') return unknown
    const match = /^([1-9]\d{0,8})\/([1-9]\d{0,8})$/.exec(counts)
    if (!match || Number(match[1]) > Number(match[2])) return unknown
  }
  const label = commands.has(command) ? command : '项目测试'
  const details = formatTestBreakdown(label, counts, breakdown)
  return label + ' 通过' + (counts ? ' ' + counts : '') + (details ? ' · ' + details : '')
}

function beforeCommit(test?: TestResult) {
  if (!test) return '无项目测试记录'
  if (test.state === '人工确认') return '人工确认，未核实用例通过'
  if (test.state === '仅命令成功') return '仅命令成功，未核实用例通过'
  if (test.state === '已过期') return '测试记录已过期'
  if (
    test.state !== '通过' ||
    test.exitCode !== 0 ||
    test.evidence?.version !== 1 ||
    test.evidence.empty
  )
    return unknown
  return passed(
    test.command.startsWith('JUnit 4 ') ? 'JVM 单测' : test.command,
    test.evidence.counts,
    test.evidence.breakdown,
  )
}

function mergeCheck({ test, testBreakdown }: Integration) {
  if (typeof test !== 'string') return unknown
  if (test === '仅 Git 检查 · 未识别项目测试') return '仅 Git 检查，未运行项目测试'
  // Older receipts have only the formatted result. Recognize the complete
  // known format or omit the claim. Never fall back to the source test.
  const match = /^(.+) · 通过(?: ([0-9]+\/[0-9]+))?$/.exec(test)
  return match && commands.has(match[1]) ? passed(match[1], match[2], testBreakdown) : unknown
}

function merged(job: Integration) {
  if (job.state === '失败' || job.state === '已停止' || job.state === '已中断')
    return '本地合并' + job.state
  if (job.state !== '已合并' || !job.commit || !commitId.test(job.commit)) return
  const short = job.commit.slice(0, 8)
  if (job.before === job.commit) return '本地基准 ' + short + ' 已包含提交，未重新测试'
  return '本地合并 ' + short + ' · ' + mergeCheck(job)
}

export function deliverySummary(task: Task, fileCount: number) {
  const source = task.commit
  if (!source || !commitId.test(source) || !fileCount) return
  const job = task.integration?.source === source ? task.integration : undefined
  const text = [
    '本地提交 ' + source.slice(0, 8) + ' · ' + fileCount + ' 个文件',
    '提交前 · ' + beforeCommit(task.test),
    job && merged(job),
  ]
    .filter(Boolean)
    .join('\n')
  return { key: JSON.stringify([task.id, source, job?.commit, text]), text }
}
