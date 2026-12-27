// go test -json interleaves packages and reports a parent pass even when every
// child was skipped. Count completed leaf tests, never package banners or logs.
type Running = { owner?: Running; pending: number; paused: boolean; parent: boolean }
type Batch = {
  active: Map<string, Running>
  passed: number
  total: number
}

export class GoReport {
  private line = ''
  private packages = new Map<string, Batch>()
  private passed = 0
  private total = 0
  private skippedPackage = ''
  private activeNames = 0
  private failed = false
  private invalid = false

  constructor(private readonly write: (output: string) => void) {}

  append(chunk: string) {
    if (this.invalid) return
    const lines = (this.line + chunk).split('\n')
    this.line = lines.pop()!
    try {
      for (const line of lines) {
        if (line.length > 65536 || !this.event(JSON.parse(line))) {
          this.invalid = true
          break
        }
      }
    } catch {
      this.invalid = true
    }
    if (this.line.length > 65536) this.invalid = true
    if (this.invalid) this.line = ''
  }

  private event({
    Action: action,
    Package: pkg,
    Test: name,
    Output: output,
  }: Record<string, unknown>) {
    if (action === 'fail' || action === 'build-fail') this.failed = true
    if (action === 'build-fail') return true
    if (action === 'build-output' || action === 'output') {
      if (typeof output !== 'string') return false
      if (action === 'output' && (typeof pkg !== 'string' || !this.packages.has(pkg)))
        return false
      this.write(output)
      return true
    }
    if (typeof pkg !== 'string' || !pkg || pkg.length > 2048) return false
    if (action === 'start') {
      if (name !== undefined || this.packages.has(pkg) || this.packages.size >= 2048)
        return false
      this.packages.set(pkg, { active: new Map(), passed: 0, total: 0 })
      return true
    }
    const batch = this.packages.get(pkg)
    if (!batch) return false
    const { active } = batch
    const done = action === 'pass' || action === 'skip' || action === 'fail'
    if (name === undefined) {
      if (!done || active.size || (action === 'skip' && batch.passed)) return false
      this.packages.delete(pkg)
      this.total += batch.total
      this.passed += batch.passed
      // A package without test files has no run events. A package which ran
      // tests but skipped them all cannot be covered by a passing sibling.
      if (!batch.passed && (action === 'pass' || (action === 'skip' && batch.total)))
        this.skippedPackage ||= pkg
      return true
    }
    if (typeof name !== 'string' || !name || name.length > 4096) return false
    if (action === 'run') {
      this.activeNames += name.length + 64
      if (active.has(name) || this.activeNames > 2_000_000) return false
      const test: Running = { pending: 0, paused: false, parent: false }
      // A slash may belong to the display name. A paused sibling cannot
      // have launched this child even if its name is a prefix.
      if (name.includes('/')) {
        for (let i = name.lastIndexOf('/'); i > 0; i = name.lastIndexOf('/', i - 1)) {
          const owner = active.get(name.slice(0, i))
          if (!owner || owner.paused) continue
          test.owner = owner
          owner.pending++
          owner.parent = true
          break
        }
        if (!test.owner) return false
      }
      active.set(name, test)
      return true
    }
    const test = active.get(name)
    if (!test) return false
    if (action === 'pause' || action === 'cont') {
      if (test.paused === (action === 'pause')) return false
      test.paused = action === 'pause'
      return true
    }
    if (!done || test.pending || test.paused) return false
    if (test.owner) test.owner.pending--
    this.activeNames -= name.length + 64
    active.delete(name)
    if (!test.parent) {
      batch.total++
      if (action === 'pass') batch.passed++
    }
    return true
  }

  finish(success = true) {
    if (this.line) this.append('\n')
    const incomplete = this.invalid || this.packages.size > 0
    if (incomplete) this.write('\nGo 测试报告不完整，无法核对测试结果。\n')
    if (!success || incomplete || this.failed) return { state: 'failed' as const }
    if (this.skippedPackage) this.write('\n未执行有效用例的包 · ' + this.skippedPackage + '\n')
    const counts = this.total ? this.passed + '/' + this.total : undefined
    if (!this.passed || this.skippedPackage) {
      const empty = this.passed ? ('partial' as const) : ('all' as const)
      return { state: 'empty' as const, counts: this.passed ? undefined : counts, empty }
    }
    return { state: 'passed' as const, counts }
  }
}
