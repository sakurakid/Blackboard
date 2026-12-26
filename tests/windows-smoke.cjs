// Exercise a byte-verified Windows build. All model calls use local fixtures.
const { runWindows } = require('./windows-path-smoke.cjs')

runWindows([
  ['smoke'],
  ['appearance-win', ...(process.argv.includes('--capture') ? ['--capture'] : [])],
  ['discussion-smoke'],
  ['saving-win'],
  ['sidebar-win'],
  ['quota-win'],
  ['account-refresh-win'],
  ['partner-win'],
  ['reading-smoke'],
  ['direct-smoke'],
  ['workflow-smoke'],
  ['review-win', '--smoke'],
  ['review-win', '--smoke', '--files'],
  ['inspector-smoke'],
  ['progress-smoke'],
  ['outputs-smoke'],
  ['collaboration-smoke'],
  ['dependencies-smoke'],
  ['performance-win', '1', '--fallback'],
]).catch((error) => {
  console.error(error)
  process.exitCode = 1
})
