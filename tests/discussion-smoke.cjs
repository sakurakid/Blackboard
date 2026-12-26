// Verify the boundary between a casual chat and two independent repositories.
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { _electron } = require('playwright-core')
const fs = require('node:fs')
const path = require('node:path')
const { writeCli, desktopEnv } = require('./fixture-cli.cjs')

;(async () => {
  const base = path.resolve('.local-data/checks')
  fs.mkdirSync(base, { recursive: true })
  const root = fs.mkdtempSync(path.join(base, 'discussion-'))
  const screenshot = path.resolve('.local-data/screens')
  fs.mkdirSync(screenshot, { recursive: true })
  const bin = writeCli(
    root,
    'codex',
    `#!/usr/bin/env node
if(process.argv.includes('--version')){console.log('fixture');process.exit()}
const fs=require('node:fs')
const prompt=fs.readFileSync(0,'utf8')
fs.writeFileSync(require('node:path').join(__dirname,'received.txt'),prompt)
if(!process.argv.includes('read-only') || !process.argv.includes('--image') ||
!prompt.includes('本周读书计划') || prompt.includes('rotation.ts'))process.exit(2)
console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'先选两本书，再安排阅读时间。'}}))
console.log(JSON.stringify({type:'turn.completed'}))
`,
  )
  const quotes = require('./discussion-quote-win.cjs')
  const claude = writeCli(root, 'claude', quotes.receiver)
  const repos = [
    'server-data/团队甲/客户端/frontend',
    'server',
    'server-data/团队乙/客户端/frontend',
  ].map((name) => {
    const dir = path.join(root, name)
    fs.mkdirSync(dir, { recursive: true })
    const git = (...args) =>
      execFileSync('git', ['-C', dir, '-c', 'core.hooksPath=/dev/null', ...args], {
        stdio: 'pipe',
      })
    git('init', '-b', 'main')
    git(
      '-c',
      'user.name=Desktop QA',
      '-c',
      'user.email=local@example.invalid',
      'commit',
      '--no-gpg-sign',
      '--allow-empty',
      '-m',
      'init',
    )
    return dir
  })
  const env = desktopEnv(root)
  const dpi = process.argv.find((flag) => /^--(100|125|150|175|200)$/.test(flag))
  const app = await _electron.launch({
    executablePath: env.DESK_APP,
    args: [
      ...(env.DESK_APP ? [] : ['.']),
      ...(dpi ? ['--force-device-scale-factor=' + Number(dpi.slice(2)) / 100] : []),
    ],
    env,
    timeout: 25000,
  })
  const p = await app.firstWindow()
  try {
    const errors = []
    p.on('pageerror', (e) => errors.push(e))
    p.setDefaultTimeout(14000)
    const box = p.locator('.compose textarea')
    const search = p.locator('.find input')
    const snapshot = () => p.evaluate(() => window.desk.invoke({ action: 'get' }))
    const focusBox = () => p.locator('.compose textarea:focus').waitFor()
    const shot = (name) =>
      p.screenshot({ path: path.join(screenshot, name + '.png'), scale: 'css' })
    const key = process.platform === 'darwin' ? 'Meta' : 'Control'
    await p.locator('.start-choice').first().waitFor()
    assert.equal((await snapshot()).tools.codex.path, bin)
    await p.keyboard.press(key + '+n')
    await focusBox()
    assert.equal(
      await p.locator('.side, .access-select, .branch-link, main header .lucide-git-branch').count(),
      0,
    )
    await p.keyboard.press('Control+Tab')
    await focusBox()
    assert.equal(await p.locator('.switch-backdrop').count(), 0)
    await p.getByTitle('添加附件', { exact: true }).click()
    assert.equal(await p.getByTitle('引用文本文件').count(), 0)
    await p.keyboard.press('Escape')
    await p.getByText('整理要点', { exact: true }).click()
    assert.match(await box.inputValue(), /梳理/)
    assert.equal((await snapshot()).tasks[0].runs.length, 0)
    await box.fill('本周读书计划')
    await box.evaluate((el) => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 16
      const data = new DataTransfer()
      const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), (c) =>
        c.charCodeAt(0),
      )
      data.items.add(new File([bytes], 'test.png', { type: 'image/png' }))
      el.dispatchEvent(
        new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }),
      )
    })
    await p.locator('.attachments img').first().waitFor()
    const context = p.getByTitle('查看下轮上下文')
    assert.equal(await context.textContent(), '上下文')
    await context.focus()
    await context.press('Enter')
    const panel = p.locator('.context-panel')
    await panel.getByText(/1 张图片/).waitFor()
    assert.equal(await panel.locator('.context-access').textContent(), '只读')
    await shot('context-discussion')
    assert(await panel.locator('summary').evaluate((el) => document.activeElement === el))
    await p.keyboard.press('Enter')
    const material = await panel.locator('.context-text').innerText()
    assert(material.startsWith('任务目标\n本周读书计划\n'))
    assert(!material.includes('data:image'))
    await shot('context-text')
    await p.keyboard.press('Tab')
    assert(await panel.locator('.context-text').evaluate((el) => document.activeElement === el))
    await p.keyboard.press('Escape')
    assert.equal((await snapshot()).tasks[0].runs.length, 0)
    assert(await context.evaluate((el) => document.activeElement === el))
    await box.press('Enter')
    await p.getByText('先选两本书，再安排阅读时间。', { exact: true }).waitFor()
    assert(fs.readFileSync(path.join(root, 'received.txt'), 'utf8').includes(material))
    await box.fill('保留读书草稿')
    await shot('talk')
    assert.equal((await snapshot()).tools.claude.path, claude)
    await quotes.check({ p, box, shot, snapshot, root, context, panel })
    await app.evaluate(({ dialog }, folders) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folders.shift()] })
    }, repos)
    for (const title of ['修改界面', '评审接口']) {
      await p.locator('.open-project').click()
      const modal = p.locator('dialog[open]')
      await modal.locator('input').first().fill(title)
      await modal.getByText('创建任务', { exact: true }).click()
      await modal.waitFor({ state: 'detached' })
      await p.locator('.tab').getByText(title, { exact: true }).waitFor()
      assert.equal(await p.locator('.side').count(), 0)
      assert.equal(await p.getByTitle('改动与黑板').count(), 1)
      await p.getByText('代码评审', { exact: true }).click()
      assert.match(await box.inputValue(), /^只读/)
      await box.fill('保留' + title)
    }
    const jump = async (term) => {
      await p.keyboard.press(key + '+k')
      await p.locator('.find input:focus').waitFor()
      await search.fill(term)
      await p.locator('.task.highlight').waitFor()
      await search.press('Enter')
      await focusBox()
      assert.equal(await search.inputValue(), '')
    }
    await jump('frontend 界面')
    assert.equal(await box.inputValue(), '保留修改界面')
    await p.keyboard.press(key + '+k')
    await p.locator('.find input:focus').waitFor()
    await search.fill('读书')
    await search.press('Escape')
    await focusBox()
    assert.equal(await box.inputValue(), '保留修改界面')
    await p.keyboard.press(key + '+k')
    await p.locator('.find input:focus').waitFor()
    await search.fill('task/')
    await p.locator('.task.highlight').waitFor()
    const first = await p.locator('.task.highlight').getAttribute('id')
    await search.press('ArrowDown')
    assert.notEqual(await p.locator('.task.highlight').getAttribute('id'), first)
    assert.match(await p.locator('.task.highlight .task-hint').textContent(), /^task\//)
    await shot('switch')
    await search.press('ArrowUp')
    assert.equal(await p.locator('.task.highlight').getAttribute('id'), first)
    await search.press('Escape')
    await jump('评审接口')
    assert.equal(await box.inputValue(), '保留评审接口')
    await p.keyboard.press(key + '+n')
    await p.locator('.tab').getByText('新对话').waitFor()
    assert.equal(await box.inputValue(), '')
    await p.locator('.open-project').click()
    const create = p.locator('dialog[open]')
    await create.locator('input').first().fill('修改界面')
    await p.keyboard.press('Control+Tab')
    assert.equal(await create.locator('input').first().inputValue(), '修改界面')
    const select = create.locator('select').first()
    assert.deepEqual(await select.locator('option').allTextContents(), [
      '团队甲/客户端/frontend',
      'server',
      '团队乙/客户端/frontend',
    ])
    const selected = await select.inputValue()
    await create.getByText('创建任务', { exact: true }).click()
    await create.waitFor({ state: 'detached' })
    await p.locator('.project-greeting h1').getByText('团队乙/客户端/frontend').waitFor()
    assert.deepEqual(await p.locator('.project-identity small').allTextContents(), [
      '团队甲/客户端',
      '团队乙/客户端',
    ])
    await box.fill('团队乙的草稿')
    await jump('server')
    const preferred = await snapshot()
    assert.equal(
      preferred.tasks.find((t) => t.id === preferred.current).pid,
      preferred.projects.find((p) => p.name === 'server').id,
    )
    await jump('团队甲\\客户端 修改界面')
    assert.equal(await box.inputValue(), '保留修改界面')
    await p.locator('.project-greeting h1').getByText('团队甲/客户端/frontend').waitFor()
    await jump('团队乙/客户端/FrontEnd 界面')
    assert.equal(await box.inputValue(), '团队乙的草稿')
    const current = await snapshot()
    assert.equal(current.tasks.find((t) => t.id === current.current).pid, selected)
    assert.equal(current.projects.find((p) => p.id === selected).name, 'frontend')
    assert(!current.detail.context.includes('团队乙/客户端/frontend'))
    assert.equal(await p.locator('.task .task-hint').count(), 0)
    assert.equal(await p.locator('.task img').count(), 0)
    await shot('same-projects')
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setSize(860, 600),
    )
    await p.waitForFunction(() => innerWidth < 900 && !document.querySelector('.side'))
    await shot('same-narrow')
    assert(
      await p
        .locator('.project-greeting h1')
        .getByText('团队乙/客户端/frontend')
        .evaluate((el) => el.clientWidth >= 50 && el.scrollWidth <= el.clientWidth + 1),
    )
    assert(
      await p
        .locator('.project-identity small')
        .evaluateAll(
          (items) => items.length === 2 && items.every((el) => el.clientWidth >= 50),
        ),
    )
    // Two repositories share both the task and directory name. Preview is
    // local and should not change the current task or read the other draft.
    const preview = p.locator('.task-switcher')
    const option = preview.locator('[aria-selected=true]')
    const previous = current.tasks.find((x) => x.title === '修改界面' && x.pid !== selected)
    const waitTask = async (id, text) => {
      await p.locator('#task-' + id + '.active').waitFor()
      await focusBox()
      assert.equal(await box.inputValue(), text)
      assert.equal((await snapshot()).current, id)
    }
    const hold = async () => {
      await p.keyboard.down('Control')
      await p.keyboard.press('Tab')
      await preview.waitFor({ timeout: 2800 })
    }
    const release = async () => {
      await p.keyboard.up('Control')
      await preview.waitFor({ state: 'detached' })
    }
    await hold()
    assert.match(await option.innerText(), /团队甲\/客户端\/frontend/)
    const labels = await preview.locator('.switch-project').allTextContents()
    assert.equal(labels.length, 5)
    assert.equal(labels.at(-1), '团队乙/客户端/frontend')
    const sizes = await preview.locator('.switch-row').evaluateAll((nodes) =>
      nodes.map((node) => {
        const r = node.getBoundingClientRect()
        return [
          r.height,
          r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight,
          node.scrollWidth <= node.clientWidth,
        ]
      }),
    )
    assert(sizes.every(([height, fits, width]) => height === sizes[0][0] && fits && width))
    await shot('recent-switch')
    await p.keyboard.press('Tab')
    assert.match(await option.innerText(), /server/)
    await p.keyboard.press('Shift+Tab')
    assert.match(await option.innerText(), /团队甲/)
    assert.deepEqual(await preview.locator('.switch-project').allTextContents(), labels)
    assert.equal((await snapshot()).current, current.current)
    await p.keyboard.press('Escape')
    await release()
    await waitTask(current.current, '团队乙的草稿')
    await hold()
    await p.evaluate(() => window.dispatchEvent(new Event('blur')))
    await release()
    await waitTask(current.current, '团队乙的草稿')
    await p.evaluate(() => {
      const el = document.activeElement
      for (const key of ['k', 'Tab'])
        el.dispatchEvent(
          new KeyboardEvent('keydown', {
            bubbles: true,
            cancelable: true,
            key,
            isComposing: true,
            ctrlKey: true,
          }),
        )
      el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Control' }))
    })
    await waitTask(current.current, '团队乙的草稿')
    await p.keyboard.press('Control+k')
    await p.locator('.recent-tasks .highlight').waitFor()
    assert.equal(await p.locator('.task.highlight').getAttribute('id'), 'task-' + previous.id)
    assert.equal(await search.getAttribute('aria-activedescendant'), 'task-' + previous.id)
    await search.press('ArrowUp')
    await p.locator('#task-' + current.current + '.highlight').waitFor()
    assert(
      await p.locator('.task.highlight').evaluate((el) => {
        const bounds = el.closest('.tree').getBoundingClientRect()
        const row = el.getBoundingClientRect()
        return row.top >= bounds.top - 1 && row.bottom <= bounds.bottom + 1
      }),
    )
    await search.press('ArrowDown')
    assert.equal(await p.locator('.tree').evaluate((el) => el.scrollTop), 0)
    await shot('recent-search')
    await search.press('Enter')
    await waitTask(previous.id, '保留修改界面')
    await box.fill('刚输入，立刻切走')
    await p.evaluate(() => {
      window.shown = 0
      window.switchObserver = new MutationObserver((entries) => {
        for (const entry of entries)
          for (const node of entry.addedNodes) {
            if (node.classList?.contains('switch-backdrop')) window.shown++
          }
      })
      window.switchObserver.observe(document.querySelector('.app'), { childList: true })
    })
    await p.keyboard.press('Control+Tab')
    await waitTask(current.current, '团队乙的草稿')
    await p.keyboard.press('Control+Tab')
    await waitTask(previous.id, '刚输入，立刻切走')
    assert.equal(
      await p.evaluate(() => {
        window.switchObserver.disconnect()
        return window.shown
      }),
      0,
      'Quick toggle flashed the switcher',
    )
    if (process.argv.includes('--timing')) {
      // Start at the actual key release. A locator wait would include its
      // polling interval and can make a quick switch look considerably slower.
      const times = []
      for (let i = 0; i < 10; i++) {
        const id = i % 2 ? previous.id : current.current
        const draft = i % 2 ? '刚输入，立刻切走' : '团队乙的草稿'
        await p.evaluate(
          ({ id, draft }) => {
            window.readyMs = null
            const start = (e) => {
              if (e.key !== 'Control') return
              window.removeEventListener('keyup', start, true)
              const from = performance.now()
              const check = () => {
                if (
                  document.getElementById('task-' + id)?.classList.contains('active') &&
                  document.querySelector('.compose textarea:focus')?.value === draft
                ) {
                  window.readyMs = Math.round(performance.now() - from)
                } else if (performance.now() - from < 10000) requestAnimationFrame(check)
              }
              requestAnimationFrame(check)
            }
            window.addEventListener('keyup', start, true)
          },
          { id, draft },
        )
        await p.keyboard.press('Control+Tab')
        await p.waitForFunction(() => window.readyMs !== null)
        times.push(await p.evaluate(() => window.readyMs))
      }
      console.log(
        'Ctrl+Tab across Git projects, release to focused draft (ms)',
        JSON.stringify(times),
      )
    }
    await hold()
    await p.keyboard.press('Tab')
    const nextTitle = await option.locator('.grow').innerText()
    assert.match(await option.innerText(), /server/)
    await release()
    await p.locator('.tab').getByText(nextTitle, { exact: true }).waitFor()
    await focusBox()
    const after = await snapshot()
    assert.equal(
      after.tasks.find((x) => x.id === after.current).pid,
      after.projects.find((x) => x.name === 'server').id,
    )
    await p.keyboard.press('Control+k')
    await p.locator('#task-' + previous.id + '.highlight').click()
    await waitTask(previous.id, '刚输入，立刻切走')
    console.log(
      'Quick toggle, held navigation, cancellation, MRU, identity and immediate draft restore OK',
    )
    await jump('读书')
    assert.equal(await box.inputValue(), '保留读书草稿')
    assert(!/界面|评审接口/.test((await snapshot()).detail.context))
    await p.getByTitle('黑板与进展').click()
    await p.locator('.side header').getByText('黑板').waitFor()
    assert(!/改动/.test(await p.locator('.side header').textContent()))
    assert.deepEqual(errors, [])
    console.log(
      'Standalone discussion, pasted image, shortcuts, duplicate project names and isolated drafts OK',
    )
  } catch (e) {
    console.error(
      await p.evaluate(() => ({
        focus: document.activeElement?.tagName,
        active: document.hasFocus(),
        alert: document.querySelector('.error')?.textContent,
      })),
    )
    await p
      .screenshot({ scale: 'css', path: path.join(screenshot, 'discussion-failure.png') })
      .catch(() => {})
    throw e
  } finally {
    await app.close()
  }
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
