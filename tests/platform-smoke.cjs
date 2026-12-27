// Use isolated project directories, the packaged desktop UI and the actual four test tools.
const { _electron } = require('playwright-core')
const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict'),
  { execFileSync } = require('node:child_process')
const base = path.resolve('.local-data/checks')
fs.mkdirSync(base, { recursive: true })
const dir = fs.mkdtempSync(path.join(base, 'platform-'))
const cases = [
  [
    'python3 -m pytest',
    { 'pytest.ini': '[pytest]\n', 'tests/test_sum.py': 'def test_total():\n    assert 1+1 == 3\n' },
  ],
  [
    'go test -json -count=1 ./...',
    {
      'go.mod': 'module example.test/foo\n\ngo 1.21\n',
      'sum_test.go':
        'package sum\nimport "testing"\nfunc TestAdd(t *testing.T){if 1+1 != 3 { t.Fatal("bad total") }}\n',
    },
  ],
  [
    'cargo test',
    {
      'Cargo.toml': '[package]\nname="sum"\nversion="0.1.0"\nedition="2021"\n',
      'Cargo.lock': 'version = 4\n\n[[package]]\nname = "sum"\nversion = "0.1.0"\n',
      'src/lib.rs': '#[test]\nfn total(){assert_eq!(1+1, 3);}\n',
    },
  ],
  [
    'node --test',
    { 'sum.test.js': "require('node:test')('sum',()=>require('node:assert').equal(1+1, 3))\n" },
  ],
]
;(async () => {
  const app = await _electron.launch({
    executablePath: process.env.DESK_APP,
    args: [],
    env: { ...process.env, DESK_TEST: '1', PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
    timeout: 25000,
  })
  try {
    const p = await app.firstWindow()
    const state = () => p.evaluate(() => window.desk.invoke({ action: 'get' }))
    const dialog = p.locator('dialog[open]')
    for (const [command, files] of cases) {
      const repo = path.join(dir, command.split(' ')[0])
      for (const [file, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true })
        fs.writeFileSync(path.join(repo, file), content)
      }
      const git = (...args) =>
        execFileSync(
          'git',
          [
            '-C',
            repo,
            '-c',
            'user.name=Test',
            '-c',
            'user.email=test@localhost',
            '-c',
            'core.hooksPath=/dev/null',
            '-c',
            'commit.gpgsign=false',
            ...args,
          ],
          { stdio: 'pipe' },
        )
          .toString()
          .trim()
      git('init', '-b', 'main')
      git('add', '.')
      git('commit', '-m', 'fixture')
      await app.evaluate(({ dialog }, repo) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [repo] })
      }, repo)
      await p.locator('.open-project').click()
      await dialog.locator('input').first().fill(command)
      assert.equal(await dialog.locator('.seg').count(), 0)
      await dialog.getByText('创建任务', { exact: true }).click()
      await dialog.waitFor({ state: 'detached' })
      const t = (await state()).tasks[0]
      const run = async (expected) => {
        assert.equal((await state()).detail.testPlan?.command, command)
        await p.locator('.test-link, .triage-action[data-action="test"]').click()
        await dialog.locator('.primary').click()
        await dialog.waitFor({ state: 'detached' })
        // Test status remains visible while a command runs. Wait for its terminal state.
        await p
          .locator('.test-link, .triage-badge')
          .filter({ hasText: /失败|通过|需重测|已停止|已中断/ })
          .waitFor({ timeout: 95000 })
        const { tasks, detail } = await state(),
          r = tasks[0].test
        console.log(
          command,
          r.state,
          r.exitCode,
          r.duration,
          detail.changes.map((x) => x.path),
        )
        if (command === 'cargo test' && r.state === '已过期' && expected === '失败') {
          assert.equal(r.exitCode, 101)
          assert.deepEqual(
            detail.changes.map((x) => x.path),
            ['Cargo.lock'],
          )
          await run(expected)
          return
        }
        if (r.state !== expected || (!r.exitCode && expected === '失败')) {
          console.log(r.output.slice(-520))
          throw Error(command)
        }
        if (expected === '通过')
          assert.equal(detail.changes.length, command === 'cargo test' ? 2 : 1)
      }
      await run('失败')
      const [file, text] = Object.entries(files).at(-1)
      fs.writeFileSync(path.join(t.dir, file), text.replace(' 3', ' 2'))
      if (!(await p.locator('.side').count())) await p.getByTitle('改动与黑板').click()
      await p.locator('.side').getByTitle(/刷新/).first().click()
      await run('通过')
      assert(!git('status', '--porcelain'))
    }
  } finally {
    await app.close()
  }
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
