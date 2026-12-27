import { stripVTControlCharacters } from 'node:util'
import type { TestBreakdown, TestResult } from '../shared'

// Exit status alone cannot tell a test run from a successful build or an empty
// suite. Recognise common runner summaries, never a loose "1 passed" in a log.
const keys = ['tests', 'suites', 'pass', 'fail', 'cancelled', 'skipped', 'todo']
type Block = { prefix: string; values: number[]; last: number }

function failedLine(line: string) {
  if (
    /^(?:not ok \d+\b|Bail out!|FAIL(?:\s|$)|test result: FAILED\b|FAILURES!!!|!+ Interrupted\b)/i.test(
      line,
    )
  )
    return true
  // Summary counters can appear in any order. Do not scan test names or stack traces.
  return (
    /^(?:=+|Tests?(?: Suites| Files)?:?\s|test result: |\d+ )/i.test(line) &&
    /(?:^|[,;|\s])[1-9]\d* (?:failed|errors?|failing)\b/i.test(line)
  )
}

export class TestReport {
  private tail = ''
  private overlong = false
  private block?: Block
  private failed = false
  private invalid = false
  private empty = false
  private auxiliary = false
  private uncounted = false
  private pass = 0
  private total = 0
  private breakdown?: TestBreakdown = { skipped: 0, todo: 0 }
  private maven?: 'start' | 'running' | 'summary' | 'counted' | 'complete'

  constructor(
    format?: 'maven',
    private readonly onLine?: (line: string) => void,
  ) {
    if (format === 'maven') this.maven = 'start'
  }

  // Keep only the current line and counters. A failure must survive trimming
  // the user-visible log. Never parse the suffix of a discarded long line.
  append(chunk: string) {
    let start = 0
    while (start < chunk.length) {
      const end = chunk.indexOf('\n', start)
      const next = end < 0 ? chunk.length : end
      if (!this.overlong) {
        const limit = start + 4096 - this.tail.length
        this.tail += chunk.slice(start, Math.min(limit, next))
        this.overlong = next > limit
      }
      if (end < 0) break
      this.flush()
      start = end + 1
    }
  }

  private flush() {
    const text = stripVTControlCharacters(this.tail).trim()
    if (this.overlong && failedLine(text)) this.failed = true
    if (this.maven && this.overlong && /(?:Tests run:|:test |BUILD |Results\s*:)/.test(text))
      this.invalid = true
    const line = this.overlong ? '' : text
    this.tail = ''
    this.overlong = false
    if (this.maven) return this.surefire(line)
    this.onLine?.(line)
    const metric = /^([ℹ#]) (tests|suites|pass|fail|cancelled|skipped|todo) (\d+)$/.exec(line)
    if (metric) {
      const [, prefix, name, raw] = metric
      const n = Number(raw)
      if ((name === 'fail' || name === 'cancelled') && n > 0) this.failed = true
      if (name === 'tests') {
        this.closeBlock()
        this.block = { prefix, values: [n], last: 0 }
      } else if (this.block) {
        const i = keys.indexOf(name)
        if (prefix !== this.block.prefix || i <= this.block.last) this.invalid = true
        this.block.values[i] = n
        this.block.last = i
      } else {
        this.breakdown = undefined
        if (name === 'pass' && !n) this.auxiliary = true
      }
      return
    }
    this.closeBlock()
    if (line) this.summary(line)
  }

  private closeBlock() {
    if (!this.block) return
    const { values } = this.block
    const [total, , pass, fail, cancelled = 0, skipped = 0, todo = 0] = values
    this.block = undefined
    if (!total) this.empty = true
    if (pass + fail + cancelled + skipped + todo !== total) this.invalid = true
    else {
      // A missing field may be fine for the existing verdict, but a breakdown
      // requires every Node counter in every batch, including explicit zeroes.
      const complete = keys.every((_, index) => Number.isSafeInteger(values[index]))
      this.count(pass, total, complete ? { skipped, todo } : undefined)
    }
  }

  private count(passed: number, total: number, details?: TestBreakdown) {
    if (details && this.breakdown) {
      this.breakdown.skipped += details.skipped
      this.breakdown.todo += details.todo
    } else this.breakdown = undefined
    if (!passed && !this.failed) this.empty = true
    this.pass += passed
    this.total += total
    if (passed > total || !Number.isSafeInteger(this.total)) this.invalid = true
  }

  // Maven prints a timed line per class and then repeats their totals under
  // Results. Count only the final line once per Surefire execution. Never
  // substitute test-produced TAP, JUnit or other output for a missing batch.
  private surefire(line: string) {
    if (/^\[INFO\] --- (?:maven-surefire-plugin|surefire):[^:\s]+:test\b.* ---$/.test(line)) {
      if (this.maven !== 'start' && this.maven !== 'counted') this.invalid = true
      this.maven = 'running'
      return
    }
    if (/^\[INFO\] BUILD (?:SUCCESS|FAILURE)$/.test(line)) {
      if (line.endsWith('FAILURE')) this.failed = true
      if (this.maven !== 'counted') this.invalid = true
      this.maven = 'complete'
      return
    }
    const text = line.replace(/^\[(?:INFO|WARN(?:ING)?|ERROR)\]\s+/, '')
    if (/^(?:Tests are skipped|No tests to run|No tests were executed)\b/.test(text)) {
      this.empty = true
      this.maven = 'counted'
      return
    }
    if (/^Results\s*:$/.test(text)) {
      if (this.maven !== 'running') this.invalid = true
      this.maven = 'summary'
      return
    }
    if (/^There are test failures\b/.test(text)) this.failed = true
    if (!text.startsWith('Tests run:')) return
    const stats = /^Tests run: (\d+), Failures: (\d+), Errors: (\d+), Skipped: (\d+)(.*)$/.exec(
      text,
    )
    if (!stats) {
      this.invalid = true
      return
    }
    const [, ran, fail, error, skip, suffix] = stats
    const total = Number(ran)
    const failures = Number(fail) + Number(error)
    const pass = total - failures - Number(skip)
    if (failures) this.failed = true
    if (pass < 0 || !Number.isSafeInteger(total)) this.invalid = true
    if (suffix.startsWith(', Time elapsed:')) return
    if (suffix || this.maven !== 'summary' || this.invalid) {
      this.invalid = true
      return
    }
    this.count(pass, total)
    this.maven = 'counted'
  }

  private summary(line: string) {
    if (failedLine(line)) {
      this.failed = true
      return
    }
    if (
      /^(?:1\.\.0\b|No tests found\b|(?:=+\s*)?no tests ran\b|tests?[: ]+0$|0 passing\b)/i.test(
        line,
      )
    ) {
      this.empty = true
      return
    }
    // Go and Cargo frequently print a separate empty package / doc-test
    // result alongside a non-empty main suite.
    if (
      /^(?:running 0 tests$|\?\s+\S+\s+\[no test files\]$|ok\s+\S+\s+.+\[no tests to run\]$)/.test(
        line,
      )
    ) {
      this.auxiliary = true
      return
    }
    const cargo =
      /^test result: ok\. (\d+) passed; 0 failed(?:; \d+ (?:ignored|measured|filtered out))*(?:; finished in \d+(?:\.\d+)?s)?$/.exec(
        line,
      )
    if (cargo) {
      if (Number(cargo[1])) this.uncounted = true
      else this.auxiliary = true
      return
    }
    // A Go package can print "ok" even when every test was skipped.
    if (/^ok\s+\S+\s+(?:\d+(?:\.\d+)?s|\(cached\))$/.test(line)) {
      this.invalid = true
      return
    }
    if (/^[1-9]\d* passing \(\d+(?:\.\d+)?(?:ms|s|m)\)$/.test(line)) {
      this.uncounted = true
      return
    }
    const junit = /^OK \((\d+) tests?\)$/.exec(line)
    if (junit) return this.count(Number(junit[1]), Number(junit[1]))

    // Jest and Vitest include a total. pytest includes an elapsed time.
    const tests =
      /^Tests:\s+(.+), (\d+) total$/.exec(line) || /^Tests\s+(.+) \((\d+)\)$/.exec(line)
    const pytest = /^(?:=+\s*)?(\d+ .+) in \d+(?:\.\d+)?s(?: \([\d:]+\))?(?:\s*=+)?$/.exec(line)
    const fields = tests?.[1] || pytest?.[1]
    if (!fields) return
    let pass = 0,
      sum = 0
    const seen = new Set<string>()
    for (const field of fields.split(/, |\s+\|\s+/)) {
      const part =
        /^(\d+) (passed|skipped|todo|pending|deselected|xfailed|xpassed|warnings?)$/.exec(field)
      if (!part || seen.has(part[2])) {
        this.invalid = true
        return
      }
      seen.add(part[2])
      const n = Number(part[1])
      if (part[2] === 'passed') pass = n
      if (!part[2].startsWith('warning')) sum += n
    }
    if (tests && Number(tests[2]) !== sum) this.invalid = true
    else this.count(pass, sum)
  }

  private verdict() {
    if (this.failed) return 'failed'
    if (this.empty) return 'empty'
    if (this.invalid) return 'unknown'
    if (this.pass || this.uncounted) return 'passed'
    return this.auxiliary ? 'empty' : 'unknown'
  }

  finish() {
    this.flush()
    this.closeBlock()
    if (this.maven && this.maven !== 'complete') this.invalid = true
    const state = this.verdict()
    const counts =
      this.total &&
      !this.invalid &&
      !this.uncounted &&
      !(this.empty && this.pass) &&
      (!this.failed || this.pass !== this.total)
        ? this.pass + '/' + this.total
        : undefined
    const { breakdown } = this
    if (
      state === 'passed' &&
      counts &&
      !this.auxiliary &&
      breakdown &&
      (breakdown.skipped || breakdown.todo)
    )
      return { state, counts, breakdown }
    const empty = this.pass || this.uncounted ? ('partial' as const) : ('all' as const)
    return state === 'empty' ? { state, counts, empty } : { state, counts }
  }
}

function report(log: string) {
  const result = new TestReport()
  result.append(log)
  return result.finish()
}

export const testEvidence = (log: string) => report(log).state

// Older versions kept only the last 16k characters. A truncated tail may
// conceal an earlier failure. Keep the log and any existing commit intact.
export function recheckTest(test?: TestResult) {
  if (test?.state !== '通过') return
  if (test.command === 'go test ./...') {
    test.state = '已过期'
    return
  }
  if (test.evidence?.version === 1) return
  if (test.exitCode === 0 && typeof test.output === 'string' && test.output.length < 16000) {
    const prior = report(test.output)
    if (prior.state === 'passed') {
      test.evidence = { version: 1, counts: prior.counts }
      return
    }
  }
  test.state = '已过期'
}
