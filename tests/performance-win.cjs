// Runs only against the local Windows package. Separate profiles and fixture
// CLIs keep app data, network activity and account quota out of the comparison.
require('./test-setup.cjs')
const { _electron } = require('playwright-core')
const { desktopEnv, writeCli } = require('./fixture-cli.cjs')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { setTimeout: wait } = require('node:timers/promises')

if (process.platform !== 'win32') throw Error('仅用于 Windows 打包版')
const executablePath = path.resolve('dist/windows/Blackboard.exe')
const rounds = Number(process.argv[2] || 3)
assert(Number.isInteger(rounds) && rounds >= 1 && rounds <= 15)
const checks = path.resolve('.local-data/checks')
fs.mkdirSync(checks, { recursive: true })
const cli = fs.mkdtempSync(path.join(checks, 'bench-'))
const markdown =
  '**结果**\n\n| 项目 | 价格 |\n| --- | --- |\n| 甲 | $10 |\n| 乙 | $20 |\n\n' +
  '\x60$ignored$\x60'
const short = 'API-v2 已完成，待核验工单 QA-42。'
const formula = '计算 $x^2+1$ 的结果。'
for (const name of ['codex', 'claude', 'agy'])
  writeCli(
    cli,
    name,
    [
      '#!/usr/bin/env node',
      'if(process.argv.includes("--version")){ console.log("fixture"); process.exit() }',
      'const prompt = require("node:fs").readFileSync(0, "utf8")',
      'if(!process.argv.includes("read-only")) process.exit(2)',
      'const text = prompt.includes("简短回复") ? ' +
        JSON.stringify(short) +
        ' : prompt.includes("计算公式") ? ' +
        JSON.stringify(formula) +
        ' : ' +
        JSON.stringify(markdown),
      'console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text}}))',
      'console.log(JSON.stringify({type:"turn.completed"}))',
    ].join('\n'),
  )

async function run() {
  const t = performance.now()
  const app = await _electron.launch({
    executablePath,
    args: [],
    env: desktopEnv(cli),
    timeout: 25000,
  })
  try {
    const p = await app.firstWindow()
    p.setDefaultTimeout(15000)
    const memory = async (idle = 1000) => {
      await wait(idle)
      const processes = await app.evaluate(({ app }) =>
        app.getAppMetrics().map((x) => x.memory.privateBytes),
      )
      assert(processes.every((bytes) => bytes > 0))
      return Math.round((processes.reduce((a, b) => a + b, 0) / 1024) * 10) / 10
    }
    if (process.argv.includes('--startup')) {
      await p.waitForFunction(() => {
        const box = document.querySelector('.welcome textarea')
        return box && !box.readOnly && !box.disabled && document.activeElement === box
      })
      const startupMs = Math.round(performance.now() - t)
      const db = await p.evaluate(() => window.desk.invoke({ action: 'get' }))
      assert.equal(db.tasks.length, 0)
      for (const name of ['codex', 'agy', 'claude']) {
        const tool = db.tools[name === 'agy' ? 'google' : name]
        assert.equal(tool.path, path.join(cli, name + '.cmd'))
        assert.equal(tool.version, 'fixture')
      }
      const idleMiB = await memory(850)
      const workers = await app.evaluate(
        ({ app }) => app.getAppMetrics().filter((x) => x.name === 'Blackboard tasks').length,
      )
      assert.equal(workers, 1)
      return { startupMs, idleMiB, workers }
    }
    // Chromium omits file:// requests from Resource Timing. Capture later imports
    // via Playwright and include the initial entry even if it ran before attach.
    const seen = new Set()
    p.on('request', (req) => {
      if (req.url().endsWith('.js')) seen.add(req.url().split('/').pop())
    })
    const modules = async () => {
      const urls = await p.evaluate(() =>
        Array.from(document.scripts, (s) => s.src).concat(
          Array.from(document.querySelectorAll('link[rel=modulepreload]'), (l) => l.href),
        ),
      )
      for (const url of urls) if (url.endsWith('.js')) seen.add(url.split('/').pop())
      return Array.from(seen).sort()
    }
    // Playwright's visible wait includes its polling interval. Record the
    // renderer clock too, starting at the actual Enter event. This observer is
    // injected by the benchmark only and disconnects on the first match.
    async function measureReply(input, selector) {
      await p.evaluate((selector) => {
        document.addEventListener(
          'keydown',
          () => {
            const start = performance.now()
            window.replyFrame = new Promise((resolve) => {
              const timeout = setTimeout(() => {
                observer.disconnect()
                resolve(null)
              }, 10000)
              const observer = new MutationObserver(() => {
                if (!document.querySelector(selector)) return
                observer.disconnect()
                const inserted = performance.now()
                requestAnimationFrame(() => {
                  clearTimeout(timeout)
                  resolve({
                    dom: Math.round(inserted - start),
                    frame: Math.round(performance.now() - start),
                  })
                })
              })
              observer.observe(document.querySelector('.stream'), {
                childList: true,
                subtree: true,
              })
            })
          },
          { capture: true, once: true },
        )
      }, selector)
      const before = performance.now()
      await input.press('Enter')
      await p.locator(selector).first().waitFor()
      const elapsed = Math.round(performance.now() - before)
      const frame = await p.evaluate(() => window.replyFrame)
      assert(frame && frame.dom >= 0 && frame.frame >= frame.dom)
      return { ...frame, elapsed }
    }
    await p.locator('.open-project').waitFor()
    const startMs = Math.round(performance.now() - t)
    const idleMiB = await memory()
    const boot = await modules()
    assert.equal(
      (await p.evaluate(() => window.desk.invoke({ action: 'get' }))).tools.codex.path,
      path.join(cli, 'codex.cmd'),
    )
    if (process.argv.includes('--short')) {
      await p.locator('.start-choice').first().click()
      const box = p.locator('.compose textarea')
      await box.fill('请简短回复')
      const begin = performance.now()
      await box.press('Enter')
      const line = p.locator('.answer .prose p:not(.raw-reply)')
      await line.waitFor()
      const readyMs = Math.round(performance.now() - begin)
      assert.equal(await line.innerText(), short)
      const answerMiB = await memory()
      const loaded = await modules()
      return {
        idleMiB,
        answerMiB,
        readyMs,
        markdown: loaded.some((f) => f.startsWith('markdown-')),
      }
    }
    const project = performance.now()
    await p.getByText('体验本地示例', { exact: true }).click()
    await p.getByTitle('查看全部改动').click()
    await p.locator('dialog.review-page .diff').waitFor()
    const projectMs = Math.round(performance.now() - project)
    const projectMiB = await memory()
    await p.keyboard.press('Escape')
    await p.locator('aside .talk').click()
    await p.getByText('整理要点', { exact: true }).waitFor()
    const input = p.locator('.compose textarea')
    await input.fill('请列出表格')
    const table = await measureReply(input, '.answer .prose table')
    const gfm = await modules()
    assert.match(await p.locator('.prose table').textContent(), /\$20/)
    await p.getByTitle('发送', { exact: true }).waitFor()
    await input.fill('请计算公式')
    const formula = await measureReply(input, '.answer .prose math')
    const full = await modules()
    assert(!boot.some((f) => /^(math|markdown)-/.test(f)), '首屏不应加载排版模块')
    assert(
      gfm.some((f) => f.startsWith('markdown-')),
      '表格加载 Markdown',
    )
    assert(!gfm.some((f) => f.startsWith('math-')), '价格与代码不应加载公式模块')
    assert(
      full.some((f) => f.startsWith('math-')),
      '公式代码应推迟到首次需要时',
    )
    assert(await input.evaluate((el) => document.activeElement === el))
    const usedMiB = await memory()
    return {
      startMs,
      idleMiB,
      projectMs,
      projectMiB,
      tableMs: table.elapsed,
      tableDomMs: table.dom,
      tableFrameMs: table.frame,
      formulaMs: formula.elapsed,
      formulaDomMs: formula.dom,
      formulaFrameMs: formula.frame,
      usedMiB,
      boot,
      gfm,
      full,
    }
  } finally {
    await app.close()
  }
}
async function fallback() {
  const app = await _electron.launch({
    executablePath,
    args: [],
    env: desktopEnv(cli),
    timeout: 25000,
  })
  try {
    const p = await app.firstWindow()
    p.setDefaultTimeout(10000)
    await p.locator('.start-choice').first().click()
    const box = p.locator('.compose textarea')
    await box.waitFor()
    await app.evaluate(({ session }) => {
      session.defaultSession.webRequest.onBeforeRequest((details, done) => {
        done({ cancel: details.url.includes('/markdown-') && details.url.endsWith('.js') })
      })
    })
    await box.fill('请列出表格')
    await box.press('Enter')
    const button = p.getByText('排版不可用，重新加载窗口')
    await button.waitFor()
    assert.equal(await p.locator('.raw-reply').textContent(), markdown)
    await box.fill('草稿不能丢')
    await app.evaluate(({ session }) => session.defaultSession.webRequest.onBeforeRequest(null))
    await Promise.all([p.waitForEvent('load'), button.click()])
    await p.locator('.answer .prose table').waitFor()
    assert.equal(await box.inputValue(), '草稿不能丢')
    console.log('Missing Markdown, raw fallback and retry OK')
    await require('./window-entry-win.cjs')(app, p)
  } finally {
    await app.close()
  }
}
;(async () => {
  if (process.argv.includes('--fallback')) return fallback()
  const first = await run()
  console.log(JSON.stringify({ first }))
  const samples = []
  for (let i = 0; i < rounds; i++) {
    const row = await run()
    samples.push(row)
    console.log(JSON.stringify({ sample: i + 1, ...row }))
  }
  const summary = {}
  for (const [key, value] of Object.entries(first))
    if (typeof value === 'number') {
      const values = samples.map((x) => x[key]).sort((a, b) => a - b)
      const m = Math.floor(values.length / 2)
      summary[key] = {
        median: (values[m] + values[values.length - 1 - m]) / 2,
        min: values[0],
        max: values.at(-1),
      }
    }
  console.log(JSON.stringify({ summary }))
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
