// Logs, skips and final totals cannot extend the wait. These signals are
// used only for the timeout, never for the verdict or the test count.
function nodeTestProgress(advance: () => void) {
  let previous = ''
  let subtest = ''
  let result = ''
  let waitingForTime = false
  function complete(key: string) {
    // Limit a stream replaying the same result without retaining a full run.
    if (key !== previous) advance()
    previous = key
  }
  return (line: string) => {
    const spec = /^[✔✖] (.+) \(\d+(?:\.\d+)?ms\)$/.exec(line)
    if (spec) complete(spec[1])
    // In Node's TAP reporter a result follows its named subtest. Require
    // timing metadata as well, so an isolated "ok" log is not a heartbeat.
    if (waitingForTime && /^duration_ms: \d+(?:\.\d+)?$/.test(line)) complete(result)
    waitingForTime = !!result && line === '---'
    if (!waitingForTime) {
      const tap = subtest && /^(?:not )?ok [1-9]\d* - (.+)$/.exec(line)
      result = tap && tap[1] === subtest ? line : ''
    }
    subtest = line.startsWith('# Subtest: ') ? line.slice(11) : ''
  }
}

const idle = 5 * 60_000

// One monotonic timer. Completed cases move the deadline without allocating
// another timer for each line. A late event cannot revive an expired test.
export function watchTests(
  stop: (reason: string) => void,
  node: boolean,
  now = () => performance.now(),
) {
  const start = now()
  const limit = start + 2 * idle
  let due = start + idle
  let timer: NodeJS.Timeout | undefined = setTimeout(check, idle)
  function close() {
    clearTimeout(timer)
    timer = undefined
  }
  function expired(at: number) {
    if (!timer) return true
    if (at < due) return false
    close()
    stop(
      !node
        ? '超时，已停止（5 分钟）'
        : due === limit
          ? '测试超时，已达 10 分钟上限'
          : '测试超时，连续 5 分钟未识别到用例进展',
    )
    return true
  }
  function check() {
    const at = now()
    if (!expired(at)) timer = setTimeout(check, Math.ceil(due - at))
  }
  function progress() {
    const at = now()
    if (!expired(at)) due = Math.min(limit, at + idle)
  }
  return { line: node ? nodeTestProgress(progress) : undefined, close }
}
