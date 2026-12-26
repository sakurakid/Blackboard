// Interpret test-runner summaries, never the npm command banner or exit code alone.
// An unknown runner is still usable via explicit, version-bound acknowledgement.
export function testEvidence(log: string) {
  const text = log.replace(/\r/g, '').trim()
  const failed =
    /^(?:(?:ℹ|#) (?:fail|cancelled) [1-9]\d*|not ok \d+\b|FAIL(?:\s|$)|test result: FAILED\b|FAILURES!!!)/m.test(
      text,
    ) ||
    /^(?:=+\s*|\s*Tests?:?\s+|Test Suites:\s+|\s*|test result: .*?)(?:.*?[,;]\s*)?[1-9]\d* (?:failed|errors?|failing)\b/im.test(
      text,
    )
  if (failed) return 'failed'
  const pass =
    /^(?:ℹ|#) pass [1-9]\d*\s*$/m.test(text) ||
    /^ok\s+\S+\s+(?:\d+(?:\.\d+)?s|\(cached\))\s*$/m.test(text) ||
    /^test result: ok\. [1-9]\d* passed; 0 failed/m.test(text) ||
    /^\s*(?:=+\s*|Tests?:?\s+)?(?:\d+ (?:skipped|deselected|warnings?),\s*)*[1-9]\d* passed\b/im.test(
      text,
    ) ||
    /^\s*[1-9]\d* passing \(\d+[^)]*\)\s*$/m.test(text) ||
    /^OK \([1-9]\d* tests?\)$/m.test(text)
  if (pass) return 'passed'
  if (
    /^(?:(?:ℹ |# )?(?:tests?|pass)[: ]+0\s*$|1\.\.0\b|running 0 tests|test result: ok\. 0 passed|.*\[no test files\]|No tests found\b|(?:=+\s*)?(?:no tests ran|(?:\d+ skipped|\d+ deselected).* in \d)|\s*Tests?:?\s+.*\d+ skipped)/im.test(
      text,
    )
  )
    return 'empty'
  return 'unknown'
}
