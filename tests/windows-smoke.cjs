// Exercise a byte-verified Windows build. All model calls use local fixtures.
const { runWindows } = require('./windows-path-smoke.cjs')

const scenarios = [
  ['smoke'],
  ['appearance-win', ...(process.argv.includes('--capture') ? ['--capture'] : [])],
  ['start-win'],
  ['discussion-smoke'],
  ['recall-win'],
  ['saving-win'],
  ['recovery-win'],
  ['sidebar-win'],
  ['sidebar-win', '--projects'],
  ['attention-win'],
  ['quota-win'],
  ['account-refresh-win'],
  ['partner-win'],
  ['reading-smoke'],
  ['switch-edit-win'],
  ['direct-smoke'],
  ['workflow-smoke'],
  ['review-win', '--smoke'],
  ['review-win', '--smoke', '--files'],
  ['inspector-smoke'],
  ['progress-smoke'],
  ['outputs-smoke'],
  ['collaboration-smoke'],
  ['pair-win'],
  ['step-history-win'],
  ['pair-win', '--focus'],
  ['quick-review-win'],
  ['quick-review-win', '--dual'],
  ['quick-review-win', '--focus'],
  ['return-triage-win'],
  ['dependencies-smoke'],
  ['performance-win', '1', '--fallback'],
]

const args = process.argv.slice(2)
const single = args[0] === '--only'
if (
  single ? !scenarios.some(([name]) => name === args[1]) : args.some((x) => x !== '--capture')
)
  throw Error('Usage: npm run smoke:win -- [--only <scenario> [arguments]] [--capture]')

runWindows(single ? [args.slice(1)] : scenarios).catch((error) => {
  console.error(error)
  process.exitCode = 1
})
