// A real local package exercises npm resolution without installing from the network.
const { _electron } = require('playwright-core')
const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict')
const { execFileSync, spawn } = require('node:child_process')
const { once } = require('node:events')
const { waitForDesk } = require('./wait-for-desk.cjs')

// Hold only this disposable app's index. Wait for the handle, then close it
// deterministically through stdin. The timeout also covers a broken harness.
async function whileLocked(file, check) {
  assert.equal(path.basename(file), 'state.json')
  assert.match(path.basename(path.dirname(file)), /^smoke-\d+-[a-f0-9]{8}$/)
  assert.equal(fs.realpathSync(file), file)
  assert.equal(fs.lstatSync(file).nlink, 1)
  const holder = spawn(
    path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "$ErrorActionPreference='Stop'; $file=[IO.File]::Open($env:TEST_INDEX,'Open','Read','None'); try { [Console]::WriteLine('ready'); [void][Console]::ReadLine() } finally { $file.Dispose() }",
    ],
    {
      env: { ...process.env, TEST_INDEX: file },
      windowsHide: true,
      timeout: 25000,
      stdio: ['pipe', 'pipe', 'inherit'],
    },
  )
  const exit = once(holder, 'close')
  try {
    const word = await Promise.race([
      once(holder.stdout, 'data').then(([buf]) => buf.toString().trim()),
      exit.then(() => 'closed'),
    ])
    assert.equal(word, 'ready')
    await check()
  } finally {
    holder.stdin.end()
    const [code] = await exit
    assert.equal(code, 0)
  }
}

;(async () => {
  const base = path.resolve('.local-data/checks')
  fs.mkdirSync(base, { recursive: true })
  const evidence = fs.mkdtempSync(path.join(base, 'dependency-ui-'))
  const repo = path.join(evidence, '差异对比 compare-text')
  fs.mkdirSync(repo)
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-C',
        repo,
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'user.name=Local QA',
        '-c',
        'user.email=test@example.invalid',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { stdio: 'pipe' },
    )
  git('init', '-b', 'main')
  const diff = path.resolve(__dirname, '../node_modules/diff')
  const version = JSON.parse(fs.readFileSync(path.join(diff, 'package.json'))).version
  const pkg = {
    name: 'compare-text',
    version: '1.0.0',
    scripts: { test: 'node --test' },
    dependencies: { diff: version },
  }
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify(pkg))
  fs.writeFileSync(
    path.join(repo, 'package-lock.json'),
    JSON.stringify({
      lockfileVersion: 3,
      packages: { '': pkg, 'node_modules/diff': { version } },
    }),
  )
  fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\n.env*\npnpm-lock.yaml\n')
  fs.writeFileSync(
    path.join(repo, 'compare.test.js'),
    [
      "const diff=require('diff'),test=require('node:test')",
      "test('compare',()=>require('node:assert').equal(diff.diffChars('a','ab')[1].value,'b'))",
      "test.skip('远程样本')",
      "test.todo('离线大文件')",
      '',
    ].join('\n'),
  )
  git('add', '.')
  git('commit', '-m', 'initial')
  require('../scripts/copy-tree.cjs').copyTree(diff, path.join(repo, 'node_modules/diff'))
  fs.writeFileSync(path.join(repo, '.env.local'), 'EXAMPLE=fake')
  let stateFile
  const dpi = process.argv.find((flag) => /^--(100|125|150|175|200)$/.test(flag))
  const app = await _electron.launch({
    args: [
      ...(process.env.DESK_APP ? [] : ['.']),
      ...(dpi ? ['--force-device-scale-factor=' + Number(dpi.slice(2)) / 100] : []),
    ],
    executablePath: process.env.DESK_APP,
    env: { ...process.env, DESK_TEST: '1' },
  })
  try {
    const page = await app.firstWindow()
    page.setDefaultTimeout(12000)
    if (dpi)
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].setSize(860, 600),
      )
    const dialog = page.locator('dialog[open]')
    const state = () => page.evaluate(() => window.desk.invoke({ action: 'get' }))
    await app.evaluate(({ dialog }, repo) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [repo] })
    }, repo)
    await page.locator('.open-project').click()
    await dialog.locator('input').first().fill('验证文本差异对比')
    await dialog.getByText('创建任务', { exact: true }).click()
    await dialog.waitFor({ state: 'detached' })
    const task = (await state()).tasks[0]
    stateFile = path.resolve(task.dir, '../../../state.json')
    await page.locator('.test-link').click()
    // An ignored root lock changes the plan but never the Git revision.
    const extra = path.join(task.dir, 'pnpm-lock.yaml')
    const initial = await state()
    const start = dialog.getByRole('button', { name: '开始测试' })
    await start.click({ trial: true })
    fs.writeFileSync(extra, 'lockfileVersion: 9.0\n', { flag: 'wx' })
    await start.click()
    await dialog
      .getByRole('alert')
      .getByText(/未启动测试/)
      .waitFor()
    await dialog.getByText(/包管理器配置冲突/).waitFor()
    assert.equal(await dialog.locator('.borrow-test, .primary').count(), 0)
    const rejected = await state()
    assert.equal(initial.detail.version, rejected.detail.version)
    assert.equal(rejected.tasks[0].test, undefined)
    assert.deepEqual(rejected.tasks[0].events, initial.tasks[0].events)
    await page.screenshot({ path: path.join(evidence, 'dependency-changed.png'), scale: 'css' })
    const again = dialog.getByRole('button', { name: '重新检测' })
    const oldTarget = await again.boundingBox()
    await again.click()
    await dialog
      .getByRole('status')
      .filter({ hasText: /已检测 .{2}:.{2}:.{2}/ })
      .waitFor()
    assert.equal(await dialog.locator('.primary').count(), 0)
    fs.unlinkSync(extra)
    // A broken manifest must not make an unrelated .test.js selectable.
    const manifest = path.join(task.dir, 'package.json')
    const original = fs.readFileSync(manifest)
    fs.writeFileSync(manifest, '{"scripts":{"test":"fixture-private-value"')
    await again.click()
    await dialog.getByText(/无法读取或解析.*package.json/).waitFor()
    assert(!(await dialog.innerText()).includes('fixture-private-value'))
    assert.equal(await dialog.getByText('项目测试', { exact: true }).count(), 1)
    assert.equal(await dialog.locator('.test-command').count(), 0)
    assert.equal(await dialog.locator('.borrow-test, .primary').count(), 0)
    assert.equal((await state()).tasks[0].test, undefined)
    await page.screenshot({
      path: path.join(evidence, 'dependency-manifest.png'),
      scale: 'css',
    })
    fs.writeFileSync(manifest, original)
    await again.click()
    await start.waitFor()
    const newTarget = await start.boundingBox()
    assert(oldTarget && newTarget && oldTarget.x + oldTarget.width < newTarget.x)
    assert.equal(await dialog.getByRole('alert').count(), 0)
    assert.equal((await state()).tasks[0].test, undefined)
    await start.click()
    await dialog.waitFor({ state: 'detached' })
    await page
      .getByText(/测试失败|未运行 · 缺少依赖/)
      .first()
      .waitFor()
    const failed = (await state()).tasks[0].test
    assert.match(failed.output, /缺少 diff|Cannot find module/)
    const checkHint = async (result) => {
      const bar = page.locator('.triage-bar')
      if (!result.missingDependency) {
        assert.equal(result.state, '失败')
        assert.equal(result.exitCode, 1)
        assert.equal(await bar.locator('.triage-badge').innerText(), '测试失败')
        assert.equal(await bar.locator('.triage-summary').innerText(), '缺少 diff')
        assert.equal(await page.getByText('带日志修复', { exact: true }).count(), 0)
        await page.screenshot({
          path: path.join(evidence, 'dependency-hint.png'),
          scale: 'css',
        })
      }
      await bar.locator('.triage-action[data-action="test"]').click()
      await dialog.getByText('用本地依赖测试').waitFor()
      if (!result.missingDependency) {
        assert.equal(await dialog.locator('.primary').innerText(), '用本地依赖测试')
        assert.equal(await dialog.getByText('不复制依赖重测').count(), 1)
        assert.equal(await dialog.getByText('带日志修复', { exact: true }).count(), 1)
        assert.match(
          await dialog.locator('pre.document').innerText(),
          /Cannot find module 'diff'[\s\S]+退出码 1/,
        )
        assert.match(await dialog.locator('.borrow-test').innerText(), /diff.*临时复制.*清理/)
        assert.equal((await state()).tasks[0].test.output, result.output)
        console.log(
          'Node failure shows a local dependency hint while retaining the command log and draft option',
        )
      }
    }
    await checkHint(failed)
    await page.screenshot({ path: path.join(evidence, 'dependency.png'), scale: 'css' })
    if (process.platform === 'win32' && process.env.DESK_APP && process.env.DESK_TEST === '1') {
      const data = path.dirname(await app.evaluate(({ app }) => app.getPath('userData')))
      assert.equal(stateFile, path.join(data, 'state.json'))
      await whileLocked(stateFile, async () => {
        await dialog.getByText('用本地依赖测试').click()
        await dialog
          .locator('.error')
          .getByText(/未开始测试/)
          .waitFor()
        const current = (await state()).tasks[0]
        assert.deepEqual(current.test, failed)
        assert(!fs.existsSync(path.join(task.dir, 'node_modules')))
        assert(!fs.readdirSync(data).some((name) => name.startsWith('test-deps-')))
      })
      assert.deepEqual(
        JSON.parse(fs.readFileSync(stateFile)).tasks[0].test,
        JSON.parse(JSON.stringify(failed)),
      )
      console.log(
        'Exclusive Windows index lock preserved previous test and skipped dependency setup',
      )
    }
    await dialog.getByText('用本地依赖测试').click()
    await dialog.waitFor({ state: 'detached' })
    await page
      .getByText(/测试通过/)
      .first()
      .waitFor()
    const result = await state()
    assert.equal(result.tasks[0].test.state, '通过')
    assert.match(result.detail.context, /通过 1\/3 · 跳过 1 · 待办 1/)
    assert.doesNotMatch(result.detail.context, /测试输出（最近/)
    const checkTotals = async (merged = false) => {
      const link = page.locator('.test-link').first()
      const text = merged ? '提交前 · 测试通过 · 1/3' : '测试通过 · 1/3'
      assert.equal((await link.innerText()).replace(/\s+/g, ' ').trim(), text)
      assert.equal(await link.getAttribute('title'), 'npm test')
      assert.equal(
        await link.locator('.test-total').getAttribute('title'),
        '1/3 · 跳过 1 · 待办 1',
      )
      const name = text + ' · 跳过 1 · 待办 1'
      assert.equal(await page.getByRole('button', { name, exact: true }).count(), 1)
    }
    await checkTotals()
    await page.locator('.test-link').first().click()
    assert.equal(await dialog.locator('.test-breakdown').innerText(), '跳过 1 · 待办 1')
    assert.match(await dialog.locator('.test-command').innerText(), /通过 · 1\/3/)
    await page.screenshot({
      path: path.join(evidence, 'dependency-counts.png'),
      scale: 'css',
      animations: 'disabled',
    })
    const againWithCopy = dialog.getByRole('button', { name: '用本地依赖重测' })
    const plain = dialog.getByRole('button', { name: '不复制依赖重测' })
    assert.equal(await dialog.locator('.primary').innerText(), '用本地依赖重测')
    assert.equal(await plain.count(), 1)
    for (const element of [againWithCopy, plain]) {
      assert(
        await element.evaluate((el) => {
          const b = el.getBoundingClientRect()
          return (
            b.top >= 0 &&
            b.bottom <= innerHeight &&
            b.left >= 0 &&
            b.right <= innerWidth &&
            el.scrollWidth <= el.clientWidth + 1 &&
            el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2))
          )
        }),
      )
    }
    const retest = async (button, expected) => {
      await button.click()
      await dialog.waitFor({ state: 'detached' })
      const finished = await waitForDesk(
        page,
        '等待重测完成',
        (db) => db.tasks[0].test?.state === expected,
      )
      assert(!fs.existsSync(path.join(task.dir, 'node_modules')))
      assert(!fs.readdirSync(path.dirname(stateFile)).some((x) => x.startsWith('test-deps-')))
      return finished.tasks[0].test
    }
    assert((await retest(againWithCopy, '通过')).localDependencies)
    await page.reload()
    await page.locator('.test-link').first().click()
    assert.equal(await dialog.locator('.primary').innerText(), '用本地依赖重测')
    const noCopy = await retest(plain, '失败')
    assert(!noCopy.localDependencies)
    const failedAction = page.locator('.triage-action[data-action="test"]')
    await failedAction.waitFor()
    assert.doesNotMatch(await failedAction.ariaSnapshot(), /跳过|待办/)
    await checkHint(noCopy)
    assert.equal(await againWithCopy.count(), 0)
    const borrowed = await retest(dialog.getByText('用本地依赖测试'), '通过')
    assert(borrowed.localDependencies)
    await page.locator('.test-link').first().click()

    // Changing the source lock while the dialog is open invalidates the
    // explicit copy request. Do not start a different command in its place.
    const lock = path.join(repo, 'package-lock.json')
    const savedLock = fs.readFileSync(lock)
    await againWithCopy.click({ trial: true })
    fs.appendFileSync(lock, '\n')
    await againWithCopy.click()
    await dialog
      .getByRole('alert')
      .getByText(/未启动测试/)
      .waitFor()
    assert.equal(await againWithCopy.count(), 0)
    assert.equal(await dialog.locator('.primary').innerText(), '不复制依赖重测')
    assert.deepEqual((await state()).tasks[0].test, borrowed)
    assert(!fs.existsSync(path.join(task.dir, 'node_modules')))
    fs.writeFileSync(lock, savedLock)
    await dialog.getByRole('button', { name: '关闭', exact: true }).last().click()
    console.log('Explicit retry with and without a copy, reload and rejected lock change OK')
    assert(!fs.existsSync(path.join(task.dir, 'node_modules')))
    assert(!fs.existsSync(path.join(task.dir, '.env.local')))
    assert.equal(git('status', '--porcelain').length, 0)
    // Changing managers in this checkout must invalidate npm results even
    // though the source project still has a reusable dependency tree.
    fs.writeFileSync(
      path.join(task.dir, 'package.json'),
      JSON.stringify({ ...pkg, packageManager: 'pnpm@10.33.0' }),
    )
    await page.reload()
    const blocked = page.locator('.test-link').filter({ hasText: '测试未运行' }).first()
    await blocked.waitFor()
    assert.doesNotMatch(await blocked.ariaSnapshot(), /跳过|待办/)
    assert.equal(await blocked.locator('.test-total').count(), 0)
    await blocked.click()
    await dialog.getByText(/包管理器配置冲突/).waitFor()
    assert.equal(await dialog.locator('.borrow-test, .primary').count(), 0)
    assert.equal((await state()).tasks[0].test.state, '已过期')
    assert.equal(await dialog.locator('.test-breakdown').count(), 0)
    assert.doesNotMatch((await state()).detail.context, /跳过 1 · 待办 1/)
    await dialog.getByRole('button', { name: '关闭', exact: true }).last().click()
    fs.renameSync(
      path.join(task.dir, 'package-lock.json'),
      path.join(task.dir, 'pnpm-lock.yaml'),
    )
    await page.reload()
    await page.locator('.test-link').first().click()
    const pending = dialog.locator('.test-command')
    await pending.getByText('pnpm test', { exact: true }).waitFor()
    assert.doesNotMatch(await pending.innerText(), /npm test 通过|需重测|\d+ s/)
    const history = dialog.locator('.previous-test')
    assert.match(await dialog.innerText(), /删除 package-lock.json/)
    assert.match(await history.locator('summary').innerText(), /npm test/)
    assert.equal(await history.locator('pre').isVisible(), false)
    await history.locator('summary').click()
    await history.locator('pre').waitFor()
    assert.match(await history.innerText(), /上次.*依赖/)
    await history.locator('summary').click()
    await page.screenshot({
      path: path.join(evidence, 'dependency-switched.png'),
      scale: 'css',
    })
    assert.equal(await dialog.locator('.borrow-test').count(), 0)
    await dialog.getByRole('button', { name: '重新测试' }).click()
    await page.locator('.triage-action[data-action="test"]').click()
    await dialog.getByText(/不会自动安装/).waitFor()
    assert.equal(await dialog.locator('.borrow-test, .fix-tests').count(), 0)
    await dialog.getByRole('button', { name: '关闭', exact: true }).last().click()
    assert((await state()).tasks[0].test.missingDependency)
    assert(!fs.existsSync(path.join(task.dir, 'node_modules')))
    assert.equal(git('status', '--porcelain').length, 0)
    console.log('Manager switch, stale result, lock conflict and isolated pnpm dependencies OK')
    // Restore the original disposable npm project and commit one local file.
    fs.writeFileSync(manifest, original)
    fs.renameSync(
      path.join(task.dir, 'pnpm-lock.yaml'),
      path.join(task.dir, 'package-lock.json'),
    )
    fs.writeFileSync(path.join(task.dir, '验证.md'), '仅在临时仓库测试。\n', { flag: 'wx' })
    await page.reload()
    await page.locator('.test-link').first().click()
    assert.equal(await againWithCopy.count(), 0)
    assert((await retest(dialog.getByText('用本地依赖测试'), '通过')).localDependencies)
    await page.getByText('提交到分支', { exact: true }).first().click()
    await dialog.getByText('确认提交', { exact: true }).click()
    await page.locator('.receipt .summary-link').waitFor()
    const merge = page.locator('.merge-trigger')
    if (!(await merge.isVisible())) await page.getByTitle('任务详情').click()
    await merge.click()
    const confirmation = page.locator('.merge-prompt')
    await confirmation.getByText(/再次.*复制.*依赖.*清理/).waitFor()
    assert(
      await confirmation.evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight),
    )
    await page.screenshot({
      path: path.join(evidence, 'dependency-merge.png'),
      scale: 'css',
      animations: 'disabled',
    })
    await confirmation.getByText('确认合并', { exact: true }).click()
    await page.locator('.merge-status .green').first().waitFor()
    await checkTotals(true)
    const merged = (await state()).tasks[0]
    const job = merged.integration
    assert.equal(job.state, '已合并')
    assert.match(job.test, /npm test · 通过 1\/3/)
    assert(!fs.readdirSync(path.dirname(stateFile)).some((x) => x.startsWith('test-deps-')))
    assert.equal(git('status', '--porcelain').length, 0)
    assert.deepEqual(job.testBreakdown, { skipped: 1, todo: 1 })
    await require('./delivery-summary-win.cjs').summary({
      p: page,
      expected: [
        '本地提交 ' + merged.commit.slice(0, 8) + ' · 1 个文件',
        '提交前 · npm test 通过 1/3 · 跳过 1 · 待办 1',
        '本地合并 ' + job.commit.slice(0, 8) + ' · npm test 通过 1/3 · 跳过 1 · 待办 1',
      ].join('\n'),
      shot: (name) =>
        page.screenshot({
          path: path.join(evidence, name + '.png'),
          scale: 'css',
          animations: 'disabled',
        }),
      name: 'dependency-summary',
    })
    console.log('Merge after an explicit copy announced, verified and cleaned up')
    await page.locator('.compose textarea').fill('退出时仍然保留这份草稿')
  } catch (e) {
    console.error(repo)
    await app
      .windows()[0]
      .screenshot({ path: path.join(evidence, 'failure.png'), scale: 'css' })
    throw e
  } finally {
    await app.close()
  }
  assert.equal(JSON.parse(fs.readFileSync(stateFile)).tasks[0].draft, '退出时仍然保留这份草稿')
  console.log('Isolated npm dependency test and draft flush on quit passed', repo)
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
