// Verify the "离开半小时再回来" (return & triage) flow on isolated Windows desktops.
// Uses only local fixture CLIs, local git repos, and a real stored zip + sha256.
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { setTimeout: delay } = require('node:timers/promises')
const { _electron } = require('playwright-core')
const { desktopEnv, writeCli } = require('./fixture-cli.cjs')

const script = String.raw`#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const args = process.argv.slice(2)
if (args.includes('--version')) { console.log('fixture'); process.exit() }
const raw = fs.readFileSync(0, 'utf8')
fs.appendFileSync(__dirname + '/calls', raw.slice(0, 80).replace(/\s+/g, ' ') + '\n')

function zipSingle(name, data) {
  const n = Buffer.from(name, 'utf8')
  const crc = crc32(data)
  const lh = Buffer.alloc(30 + n.length)
  lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0, 6); lh.writeUInt16LE(0, 8)
  lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22)
  lh.writeUInt16LE(n.length, 26); n.copy(lh, 30)
  const ch = Buffer.alloc(46 + n.length)
  ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0, 8)
  ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24)
  ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(0, 42); n.copy(ch, 46)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10)
  eocd.writeUInt32LE(ch.length, 12); eocd.writeUInt32LE(lh.length + data.length, 16)
  return Buffer.concat([lh, data, ch, eocd])
}
function crc32(buf) {
  let c = 0xffffffff
  for (const b of buf) {
    c ^= b
    for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return (c ^ 0xffffffff) >>> 0
}

const send = (text) => {
  console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text } }))
  console.log(JSON.stringify({ type: 'turn.completed' }))
}

if (raw.includes('T1_SEED')) {
  if (args.includes('read-only')) process.exit(12)
  const idx = process.cwd()
  fs.writeFileSync(path.join(idx, 'index.js'), 'exports.sum = (a, b) => a - b\n')
  const pad = Array.from({ length: 14 }, (_, i) => '第 ' + (i + 1) + ' 行说明：保留本地配置，核对求和边界。').join('\n\n')
  send('已完成修改，请运行测试核对。\n\n' + pad)
} else if (raw.includes('T2_FAIL')) {
  process.exit(2)
} else if (raw.includes('T3_PACK')) {
  if (args.includes('read-only')) process.exit(12)
  const cwd = process.cwd()
  fs.mkdirSync(path.join(cwd, 'dist'), { recursive: true })
  fs.writeFileSync(path.join(cwd, '升级说明.md'), '# 升级说明\n\n升级前请备份用户配置。\n')
  const zip = zipSingle('README.txt', Buffer.from('Blackboard 0.11.3 fixture package\n'))
  const zipPath = path.join(cwd, 'dist', 'release-0.11.3.zip')
  fs.writeFileSync(zipPath, zip)
  const sha = crypto.createHash('sha256').update(zip).digest('hex')
  fs.writeFileSync(zipPath + '.sha256', sha + '  release-0.11.3.zip\n')
  fs.writeFileSync(path.join(__dirname, 'T3.sha256'), sha)
  fs.writeFileSync(path.join(__dirname, 'T3.ready'), '1')
  console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '已生成 dist/release-0.11.3.zip 和 dist/release-0.11.3.zip.sha256，说明见 升级说明.md。' } }))
  setTimeout(() => process.exit(1), 60000)
} else if (raw.includes('T6_QUOTA')) {
  if (args.includes('read-only')) process.exit(12)
  fs.writeFileSync('长文件名-等待核对的当前版本和升级资料.zip', 'incomplete')
  fs.writeFileSync('从演示版到正式发布之前的准备工作说明.md', '未完成')
  console.log(JSON.stringify({type:'turn.failed', error:{code:'usage_limit_reached', message:'Usage limit reached'}}))
} else if (raw.includes('T4_HOLD')) {
  fs.writeFileSync(path.join(__dirname, 'T4.started'), '1')
  const end = Date.now() + 60000
  const wait = () => {
    if (Date.now() > end) process.exit(3)
    if (!fs.existsSync(path.join(__dirname, 'T4.release'))) return setTimeout(wait, 50)
    send('后台任务已完成。')
  }
  wait()
} else if (raw.includes('T5_UNREAD')) {
  fs.writeFileSync(path.join(__dirname, 'T5.started'), '1')
  const end = Date.now() + 60000
  const wait = () => {
    if (Date.now() > end) process.exit(3)
    if (!fs.existsSync(path.join(__dirname, 'T5.release'))) return setTimeout(wait, 50)
    send('这是仅未读的讨论答复，没有本地改动。')
  }
  wait()
} else {
  process.exit(2)
}
`

function initRepo(dir, pkg) {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg, null, 2))
  fs.writeFileSync(path.join(dir, 'index.js'), 'exports.sum = (a, b) => a + b\n')
  fs.writeFileSync(
    path.join(dir, 'index.test.js'),
    "const test = require('node:test'); const assert = require('node:assert/strict'); const { sum } = require('./index.js'); test('sum', () => assert.equal(sum(2, 3), 5));\n",
  )
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir })
  execFileSync('git', ['config', 'user.email', 'test@local'], { cwd: dir })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir })
  execFileSync('git', ['add', '.'], { cwd: dir })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir })
}

async function waitFor(fn, label, timeout = 15000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await fn()) return
    await delay(50)
  }
  throw Error('Timed out waiting for: ' + label)
}

async function checkTriageVisual(p, label) {
  const info = await p.evaluate(() => {
    const bar = document.querySelector('.triage-bar')
    if (!bar) return null
    const parse = (c) => {
      const m = c.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/)
      return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])] : [0, 0, 0, 1]
    }
    const lum = ([r, g, b]) => {
      const f = (v) => {
        const s = v / 255
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
      }
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
    }
    const ratio = (fg, bg) => {
      const l1 = lum(fg), l2 = lum(bg)
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
    }
    const bgOf = (el) => {
      let cur = el
      while (cur) {
        const c = parse(getComputedStyle(cur).backgroundColor)
        if (c[3] >= 0.95) return c
        cur = cur.parentElement
      }
      return [19, 19, 21, 1]
    }
    const barRect = bar.getBoundingClientRect()
    const checks = []
    for (const sel of ['.triage-badge', '.triage-summary', '.triage-evidence', '.triage-action']) {
      for (const el of bar.querySelectorAll(sel)) {
        const cs = getComputedStyle(el)
        const r = el.getBoundingClientRect()
        checks.push({
          sel,
          text: el.textContent.trim().slice(0, 24),
          contrast: ratio(parse(cs.color), bgOf(el)),
          h: r.height,
          bounds: [r.left, r.right, r.top, r.bottom],
          rightOk: r.right <= barRect.right + 1.5,
        })
      }
    }
    return {
      height: barRect.height,
      overflow: bar.scrollWidth > bar.clientWidth + 1,
      checks,
      hasTestLink: !!bar.querySelector('.test-link'),
    }
  })
  assert(info, 'Missing .triage-bar for ' + label)
  assert.equal(info.hasTestLink, false, '.triage-bar must not use .test-link class')
  assert.equal(info.overflow, false, '.triage-bar overflows horizontally at ' + label)
  assert(info.height <= 75, label + ' toolbar too tall: ' + info.height)
  for (const [i,c] of info.checks.entries()) {
    const [left, right, top, bottom] = c.bounds
    for (const other of info.checks.slice(i+1)) {
      const [l,r,t,b] = other.bounds
      const overlap = Math.min(right,r)-Math.max(left,l) > 0.5 && Math.min(bottom,b)-Math.max(top,t) > 0.5
      assert(!overlap, [label,c.text,other.text,c.bounds,other.bounds].join(' / '))
    }
    assert(c.contrast >= 4.5, `${label} low contrast ${c.contrast.toFixed(2)} on ${c.sel} (${c.text})`)
    assert(c.rightOk, `${label} clipped right edge on ${c.sel} (${c.text})`)
    if (c.sel === '.triage-action')
      assert(c.h >= 31, `${label} button height ${c.h.toFixed(1)} < 31 on ${c.text}`)
  }
}

async function run() {
  const base = path.resolve('.local-data/checks')
  const screens = path.resolve('.local-data/screens')
  fs.mkdirSync(base, { recursive: true })
  fs.mkdirSync(screens, { recursive: true })
  const dir = fs.mkdtempSync(path.join(base, 'return-triage-'))
  for (const name of ['codex', 'agy', 'claude']) writeCli(dir, name, script)
  const factor = ['100', '125', '150', '175', '200'].find((x) =>
    process.argv.includes('--' + x),
  )
  const env = desktopEnv(dir)
  assert(env.DESK_APP)
  const app = await _electron.launch({
    executablePath: env.DESK_APP,
    env,
    args: factor ? ['--force-device-scale-factor=' + Number(factor) / 100] : [],
    timeout: 25000,
  })
  const p = await app.firstWindow()
  p.setDefaultTimeout(10000)
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  const invoke = (action, options = {}) =>
    p.evaluate((c) => window.desk.invoke(c), { action, ...options })
  const state = () => invoke('get')
  const startTest = async (id) => {
    const current = await state()
    assert.equal(current.current, id)
    const { version, testKey } = current.detail
    assert(testKey)
    return invoke('test', { id, version, testKey })
  }
  const taskState = (db, id) => {
    const row = db.tasks.find((x) => x.id === id)
    if (!row) return ''
    if (row.summary) return row.summary.status
    if (row.runs.some((r) => r.state === '执行中')) return '执行中'
    if (row.test?.state === '测试中') return '测试中'
    if (row.test?.state === '仅命令成功') return '待核对'
    if (row.test?.state === '已中断') return '已中断'
    if (row.test?.state === '失败') return '测试失败'
    const last = row.runs.at(-1)
    if (last && last.state !== '已完成') return last.state
    if (db.detail?.changes?.length || row.changeCount) return row.test?.state === '通过' ? '测试通过' : '有改动'
    return last ? '已回复' : '待开始'
  }
  const shot = (name) =>
    p.screenshot({
      path: path.join(screens, 'return-triage-' + name + '.png'),
      scale: 'css',
      animations: 'disabled',
    })
  const callCount = () => {
    const f = path.join(dir, 'calls')
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).length : 0
  }

  try {
    await p.locator('.start-choice').first().waitFor()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 860))
    if (factor) assert.equal(await p.evaluate(() => devicePixelRatio), Number(factor) / 100)

    const p1Dir = path.join(dir, '接口服务')
    const p2Dir = path.join(dir, '发布包')
    initRepo(p1Dir, { name: 'api', scripts: { test: 'node --test index.test.js' } })
    initRepo(p2Dir, { name: 'release', scripts: { test: 'node -e "process.exit(0)"' } })
    await app.evaluate(({ dialog }, folders) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folders.shift()] })
    }, [p1Dir, p2Dir])

    const p1 = (await invoke('folder')).projects.at(-1)
    const p2 = (await invoke('folder')).projects.at(-1)

    // T1: multi-turn code task with edits + failing node:test (Blackboard auto-runs npm test after edits)
    const t1 = (await invoke('new', { id: p1.id, value: '求和修复', base: p1.base, branch: 'fix/sum' })).current
    await invoke('single', { id: t1, value: 'yes' })
    await invoke('draft', { id: t1, value: '修改 index.js，标识 T1_SEED' })
    await invoke('send', { id: t1, value: '修改 index.js，标识 T1_SEED', version: (await state()).detail.contextKey })
    await waitFor(async () => ['有改动', '测试失败'].includes(taskState(await state(), t1)), 'T1 finished')
    if (taskState(await state(), t1) === '有改动') {
      await startTest(t1)
      await waitFor(async () => taskState(await state(), t1) === '测试失败', 'T1 test failed')
    }

    // T2: earlier run error + command-only test result (no edits) -> verifies sidebar detail & Bug Fix #1 visibility
    const t2 = (await invoke('new', { id: p2.id, value: '命令核对', base: p2.base, branch: 'check/cmd' })).current
    await invoke('single', { id: t2, value: 'yes' })
    await invoke('draft', { id: t2, value: '只读核对脚本，标识 T2_FAIL' })
    await invoke('send', { id: t2, value: '只读核对脚本，标识 T2_FAIL', version: (await state()).detail.contextKey })
    await waitFor(async () => taskState(await state(), t2) === '失败', 'T2 run failed')
    await startTest(t2)
    await waitFor(async () => taskState(await state(), t2) === '待核对', 'T2 cmd-only')

    // T3: interrupted packaging task with 升级说明.md + real zip + matching sha256
    const t3 = (await invoke('new', { id: p2.id, value: '打包发布', base: p2.base, branch: 'release/pack' })).current
    await invoke('single', { id: t3, value: 'yes' })
    const checkout = (await state()).tasks.find((x) => x.id === t3).dir
    fs.writeFileSync(path.join(checkout, '000-old.zip'), 'older file')
    fs.writeFileSync(path.join(checkout, '000-old.md'), 'older note')
    await invoke('draft', { id: t3, value: '打包发布并更新升级说明，标识 T3_PACK' })
    await invoke('send', { id: t3, value: '打包发布并更新升级说明，标识 T3_PACK', version: (await state()).detail.contextKey })
    await waitFor(() => fs.existsSync(path.join(dir, 'T3.ready')), 'T3 ready')
    await delay(400)
    await invoke('stop', { id: t3 })
    await waitFor(async () => taskState(await state(), t3) === '已中断', 'T3 interrupted')
    const expectedSha = fs.readFileSync(path.join(dir, 'T3.sha256'), 'utf8').trim()

    // T4: active running task (never jumped by F8)
    const t4 = (await invoke('new', { id: p1.id, value: '后台核查', base: p1.base, branch: 'check/hold' })).current
    await invoke('single', { id: t4, value: 'yes' })
    await invoke('draft', { id: t4, value: '只读等待，标识 T4_HOLD' })
    await invoke('send', { id: t4, value: '只读等待，标识 T4_HOLD', version: (await state()).detail.contextKey })
    await waitFor(() => fs.existsSync(path.join(dir, 'T4.started')), 'T4 started')

    // T5: unread-only standalone discussion (complete in background while T4 is active)
    const t5 = (await invoke('talk')).current
    await invoke('single', { id: t5, value: 'yes' })
    await invoke('draft', { id: t5, value: '仅讨论，标识 T5_UNREAD' })
    await invoke('send', { id: t5, value: '仅讨论，标识 T5_UNREAD', version: (await state()).detail.contextKey })
    await waitFor(() => fs.existsSync(path.join(dir, 'T5.started')), 'T5 started')
    await invoke('select', { id: t4 })
    fs.writeFileSync(path.join(dir, 'T5.release'), 'go')
    await waitFor(async () => {
      const db = await state()
      const row = db.tasks.find((x) => x.id === t5)
      return taskState(db, t5) === '已回复' && !!row.unread
    }, 'T5 unread replied')
    const callsBeforeF8 = callCount()

    // Sidebar assertions for distinct blocker details
    await p.locator('.filters button').filter({ hasText: '待查看' }).click()
    const t1Row = p.locator('#task-' + t1)
    const t2Row = p.locator('#task-' + t2)
    const t3Row = p.locator('#task-' + t3)
    const t5Row = p.locator('#task-' + t5)
    await t1Row.waitFor()
    await t2Row.waitFor()
    await t3Row.waitFor()
    await t5Row.waitFor()
    const t2Title = await t2Row.getAttribute('title')
    const t3Title = await t3Row.getAttribute('title')
    assert(t2Title.includes('仅命令退出 0'), 'T2 sidebar tooltip missing detail: ' + t2Title)
    assert(t3Title.includes('执行已中断'), 'T3 sidebar tooltip missing detail: ' + t3Title)

    // F8 triage pass: must visit blocked tasks (T1, T2, T3) BEFORE unread (T5), never T4 (running), 0 extra model calls
    const visited = []
    for (let i = 0; i < 4; i++) {
      await p.keyboard.press('F8')
      await waitFor(async () => {
        const cur = (await state()).current
        return cur !== t4 && !visited.includes(cur)
      }, 'F8 step ' + i)
      const cur = (await state()).current
      assert.notEqual(cur, t4, 'F8 must never jump to running task T4')
      visited.push(cur)
    }
    assert.deepEqual(new Set(visited.slice(0, 3)), new Set([t1, t2, t3]), 'Blocked tasks must precede unread: ' + visited.join(','))
    assert.equal(visited[3], t5, 'Unread-only discussion should be visited last: ' + visited.join(','))
    assert.equal(callCount(), callsBeforeF8, 'F8 triage must make zero extra model calls')

    // Inspect T1: scroll to top, verify pinned .triage-bar + actions
    await p.locator('#task-' + t1).click()
    await p.locator('.triage-bar').waitFor()
    await p.evaluate(() => {
      const s = document.querySelector('.stream')
      if (s) s.scrollTop = 0
    })
    await p.locator('.triage-bar').waitFor()
    await checkTriageVisual(p, 'T1-1280')
    const log = p.locator('.triage-action[data-action="test"]')
    const changes = p.locator('.compose .change-count')
    assert.equal(await log.innerText(), '测试日志')
    assert.equal(await p.locator('.test-link').count(), 0)
    assert.equal(await p.locator('.triage-action[data-action="diff"]').count(), 0)
    assert.equal(await p.locator('.triage-summary').innerText(), '0/1')
    assert.equal(await changes.count(), 1)
    assert.equal(await p.locator('.compose .fix-tests').innerText(), '带日志修复')
    await shot('test')

    // Keyboard users can reach the log and retest from the single pinned action.
    await log.focus()
    await p.keyboard.press('Shift+Tab')
    await p.keyboard.press('Tab')
    assert(await log.evaluate((el) => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle !== 'none'))
    await p.keyboard.press('Enter')
    const retest = p.locator('dialog[open]').getByRole('button', { name: '重新测试' })
    await retest.waitFor()
    await p.keyboard.press('Escape')
    await waitFor(async () => !(await p.locator('dialog[open]').count()), 'test dialog closed')

    // The file count near the draft opens the same diff, including after collapsing.
    if ((await changes.getAttribute('aria-expanded')) === 'true') await changes.click()
    assert.match(await changes.innerText(), /1 个文件/)
    await changes.click()
    await p.locator('dialog.review-page .diff').waitFor()
    await p.keyboard.press('Escape')
    await p.locator('dialog.review-page').waitFor({ state: 'detached' })

    // Compact layout 834x503 check on T1
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(834, 503))
    await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
    await checkTriageVisual(p, 'T1-834x503')
    await shot('compact')

    // An earlier run error cannot hide the subsequent command-only result or its retest.
    await p.locator('#task-' + t2).click()
    await p.locator('.triage-bar[data-tone="gold"]').waitFor()
    await checkTriageVisual(p, 'T2-834x503')
    assert(await p.locator('.triage-bar .triage-badge', { hasText: '待核对' }).isVisible())
    assert(await p.locator('.triage-bar .triage-action', { hasText: '测试日志' }).isVisible())
    assert.equal(await p.locator('.actions .test-link').count(), 0)
    assert.match(await p.locator('.triage-summary').innerText(), /退出码 0.*未证实/)
    await log.click()
    await retest.waitFor()
    await p.keyboard.press('Escape')
    await p.locator('dialog[open]').waitFor({ state: 'hidden' })

    // Inspect T3: interrupted packaging task with real zip + 升级说明.md
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 860))
    await p.locator('#task-' + t3).click()
    await p.locator('.triage-bar[data-tone="gold"]').waitFor()
    await checkTriageVisual(p, 'T3-1280')
    await shot('interrupted')

    // Verify T3 artifact shortcuts strictly exist and verify real SHA-256
    const zipBtn = p.locator('.triage-bar .triage-artifact', { hasText: 'release-0.11.3.zip' })
    const mdBtn = p.locator('.triage-bar .triage-artifact', { hasText: '升级说明.md' })
    await zipBtn.waitFor()
    await mdBtn.waitFor()
    assert.match(await p.locator('.triage-evidence').innerText(), /文件待核对/)
    assert.equal(await p.locator('.triage-artifact').count(), 2)
    assert.doesNotMatch(await p.locator('.triage-bar').innerText(), /000-old/)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(834, 503))
    await checkTriageVisual(p, 'T3-834x503')
    await shot('interrupted-compact')
    assert.equal(await p.locator('.stream .issue, .stream .turn-note').count(), 0)
    assert.equal(await p.locator('.triage-action[data-action="step"]').innerText(), '步骤详情')
    const meta = p.locator('.compact-stop')
    assert.match(await meta.innerText(), /Codex/)
    assert((await meta.boundingBox()).height < 40)
    assert.match(await meta.innerText(), /当时改动 · 3 个文件/)
    assert.match(await changes.innerText(), /5 个文件/)
    assert.equal(await p.locator('.triage-bar').getAttribute('data-pending-files'), 'true')
    await meta.getByRole('button', { name: '提问资料' }).click()
    await p.locator('dialog[open]').waitFor()
    await p.keyboard.press('Escape')
    const box = p.locator('.compose textarea')
    assert.match(await box.inputValue(), /T3_PACK/)
    await box.fill('保留新想法')
    await meta.getByRole('button', { name: '取回提问' }).waitFor()
    assert.equal(callCount(), callsBeforeF8)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 860))
    await zipBtn.click()
    const dlg = p.locator('dialog[open]')
    await dlg.waitFor()
    const hashBtn = dlg.getByRole('button', { name: /校验|计算 SHA-256|核对/ })
    if (await hashBtn.count()) await hashBtn.first().click()
    await waitFor(async () => (await dlg.innerText()).includes(expectedSha.slice(0, 12)), 'real SHA-256 verified', 10000)
    await shot('package')
    await p.keyboard.press('Escape')
    await waitFor(async () => !(await p.locator('dialog[open]').count()), 'package dialog closed')
    await mdBtn.click()
    await p.locator('dialog[open]').waitFor()
    assert((await p.locator('dialog[open]').innerText()).includes('升级前请备份用户配置'))
    await p.keyboard.press('Escape')
    await waitFor(async () => !(await p.locator('dialog[open]').count()), 'md dialog closed')

    // Inspect T5: normal completed discussion has ZERO .triage-bar
    await p.locator('.filters button').filter({ hasText: '全部' }).click()
    await p.locator('#task-' + t5).click()
    await p.locator('#task-' + t5 + '.active').waitFor()
    assert.equal(await p.locator('.triage-bar').count(), 0, 'Normal/unread-only discussion must not show .triage-bar')
    await shot('unread')

    // Cleanup T4 so app exits cleanly
    fs.writeFileSync(path.join(dir, 'T4.release'), 'go')
    await waitFor(async () => taskState(await state(), t4) === '已回复', 'T4 finished')
    // A rejected request can leave unfinished outputs. Test all four actions together.
    const t6 = (await invoke('new', { id:p2.id, value:'额度与产物', base:p2.base, branch:'check/quota' })).current
    const prompt = '写入本轮说明和测试压缩包，标识 T6_QUOTA'
    await invoke('single', { id:t6, value:'yes' })
    await invoke('draft', { id:t6, value:prompt })
    await invoke('send', { id:t6, value:prompt, version:(await state()).detail.contextKey })
    await waitFor(async () => taskState(await state(),t6) === '失败','T6 quota')
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(860,550))
    await p.reload()
    await p.locator('.triage-action[data-action="model"]').waitFor()
    assert.equal(await p.locator('.triage-badge').innerText(), 'Codex 额度已用尽')
    assert.equal(await p.locator('.triage-evidence').innerText(), '文件待核对')
    assert.equal(await p.locator('.triage-artifact').count(),2)
    assert.equal(await p.locator('.triage-action').count(),4)
    await shot('quota-compact')
    await checkTriageVisual(p,'T6-quota')
    // The narrowest size wraps safely. Check the transition to one line as well.
    for (let width = 866; width <= 974; width += 12) {
      await app.evaluate(({BrowserWindow}, w)=>BrowserWindow.getAllWindows()[0].setSize(w,550), width)
      await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
      await checkTriageVisual(p,'T6-' + width)
    }
    assert.deepEqual(errors, [])
  } finally {
    await app.close().catch(() => {})
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

run().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
