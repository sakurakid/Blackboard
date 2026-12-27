const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

function fillChanges(dir) {
  for (let i = 1; i <= 78; i++) {
    const part = path.join(dir, 'module-' + String(i).padStart(2, '0'))
    fs.mkdirSync(part)
    fs.writeFileSync(
      path.join(part, 'index.ts'),
      Array.from(
        { length: 70 },
        (_, j) => 'export const price' + j + ' = ' + (i * 100 + j) + '\n',
      ).join(''),
    )
  }
}
async function checkFiles(app, p, task) {
  const shot = async (name) => {
    const dir = path.resolve('.local-data/screens')
    fs.mkdirSync(dir, { recursive: true })
    await p.screenshot({ path: path.join(dir, name + '.png'), scale: 'css' })
  }
  const active = p.locator('.side .file.active')
  const preview = p.locator('.side .diff')
  const box = p.locator('.compose textarea')
  const file = (n) => p.locator('.side .file').filter({ hasText: 'module-' + n })
  const metrics = () =>
    p.evaluate(() => {
      const view = document.querySelector('.side .diff')
      const rect = view.getBoundingClientRect()
      const focus = document.querySelector('.side .file.active').getBoundingClientRect()
      const first = view.querySelector('.added').getBoundingClientRect()
      return {
        files: document.querySelectorAll('.side .file').length,
        width: innerWidth,
        height: innerHeight,
        overflow: ['.path', '.filetitle'].some((name) => {
          const node = document.querySelector('.side ' + name)
          return node.scrollWidth > node.clientWidth + 1
        }),
        label: document.querySelector('.side .filetitle .file-label').getBoundingClientRect()
          .width,
        chrome:
          view.parentElement.clientHeight -
          document.querySelector('.side .change-list').getBoundingClientRect().height -
          rect.height,
        start: Math.round(rect.top),
        visible: Math.round(Math.max(0, Math.min(innerHeight, rect.bottom) - rect.top)),
        firstRow: Math.round(first.top),
        current: Math.round(focus.top),
      }
    })
  await p.waitForFunction(() => document.querySelectorAll('.side .file').length === 80)
  await preview.waitFor()
  assert.match(await active.innerText(), /module-01/, '首开时不要跳到上一轮的文件')
  await box.fill('保留前台草稿')
  const initial = await metrics()
  console.log('80 files', JSON.stringify(initial))
  await shot('review-list')
  async function checkReviewPage(minimum) {
    const page = p.getByRole('dialog', { name: '审阅改动' })
    const patch = page.locator('.diff')
    const rows = page.locator('.change-list')
    await patch.waitFor()
    const result = await page.evaluate((el) => {
      const list = el.querySelector('.change-list')
      const diff = el.querySelector('.diff')
      const bounds = list.getBoundingClientRect()
      const outside = [
        el,
        list,
        el.querySelector('.patch-bar'),
        el.querySelector('.patch-footer'),
        ...el.querySelectorAll('.file'),
      ].filter((n) => n.scrollWidth > n.clientWidth + 1).length
      const whole = [...list.querySelectorAll('.file')].filter((n) => {
        const r = n.getBoundingClientRect()
        return r.top >= bounds.top - 1 && r.bottom <= bounds.bottom + 1
      }).length
      return {
        outside,
        whole,
        width: innerWidth,
        height: innerHeight,
        visible: diff.clientHeight,
        code: diff.clientWidth,
      }
    })
    console.log('Review layout', JSON.stringify(result))
    assert.equal(result.outside, 0)
    assert(result.whole >= minimum)
    assert(result.visible >= result.height - 125)
    assert(result.code >= result.width * 0.63)
    assert.equal(await rows.locator('.file').count(), 80)
    assert(
      await rows.locator('.file.active').evaluate((row) => {
        const item = row.getBoundingClientRect()
        const list = row.parentElement.getBoundingClientRect()
        return item.top >= list.top - 1 && item.bottom <= list.bottom + 1
      }),
      '展开时应直接看到当前文件',
    )
    assert.equal(await p.locator('.diff').count(), 1)
    return page
  }
  await p.getByTitle('宽屏查看').click()
  const expanded = await checkReviewPage(initial.height > 680 ? 16 : 10)
  await shot('review-wide')
  await expanded.getByTitle('下一个文件').click()
  await expanded.locator('.patch-bar .file-label').getByText('module-02').waitFor()
  await expanded.getByTitle('上一个文件').click()
  await p.keyboard.press('Escape')
  await expanded.waitFor({ state: 'detached' })
  await preview.waitFor()
  assert.equal(await box.inputValue(), '保留前台草稿')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(860, 600))
  await p.waitForFunction(() => innerWidth < 900)
  // At high DPI the initial window may already be compact with the review open.
  const restore = p.getByTitle('改动与黑板')
  if (initial.width >= 1100) await restore.waitFor()
  if (!(await preview.isVisible())) await restore.click()
  await preview.waitFor()
  const small = await metrics()
  console.log('860x600', JSON.stringify(small))
  await shot('review-list-small')
  assert(
    initial.visible >= 240 &&
      initial.chrome <= 78 &&
      small.visible >= 240 &&
      small.chrome <= 78 &&
      small.firstRow < small.height - 36,
    '文件清单遮住了代码',
  )
  const list = p.getByRole('group', { name: '变更文件' })
  const rowsVisible = () =>
    list.evaluate((el) => {
      const b = el.getBoundingClientRect()
      return [...el.querySelectorAll('.file')].filter((row) => {
        const r = row.getBoundingClientRect()
        return r.top >= b.top - 1 && r.bottom <= b.bottom + 1
      }).length
    })
  assert((await rowsVisible()) >= 3, '小窗口也至少保留三行完整文件名')
  for (const sample of [initial, small]) {
    assert(!sample.overflow && sample.label >= 70, JSON.stringify(sample))
  }
  if (small.height <= 550) {
    for (const target of [594, 597, 720, 723, small.height]) {
      await app.evaluate(
        ({ BrowserWindow }, height) => BrowserWindow.getAllWindows()[0].setSize(860, height),
        600 + target - small.height,
      )
      await p.waitForFunction((h) => Math.abs(innerHeight - h) <= 1, target)
      const current = await metrics()
      const rows = await rowsVisible()
      console.log(
        'Review at',
        current.height,
        'visible diff',
        current.visible,
        'complete rows',
        rows,
      )
      assert(current.visible >= 240 && current.chrome <= 78, JSON.stringify(current))
      assert.equal(rows, current.height <= 595 ? 3 : current.height <= 720 ? 4 : 5)
    }
  }
  const inView = async () => {
    const [row, bounds] = await Promise.all([active.boundingBox(), list.boundingBox()])
    assert(
      row.y >= bounds.y - 1 && row.y + row.height <= bounds.y + bounds.height + 1,
      '选中项滚出文件清单',
    )
  }
  const check = async (num) => {
    const group = 'module-' + num
    await active.filter({ hasText: group }).waitFor()
    await p.locator('.filetitle').filter({ hasText: group }).waitFor()
    await inView()
  }
  await check('01')
  await active.focus()
  await p.keyboard.press('End')
  await p.locator('.file.active').filter({ hasText: '辅助.ts' }).waitFor()
  await inView()
  await p.keyboard.press('Home')
  await check('01')
  await p.keyboard.press('ArrowDown')
  await check('02')
  assert(await active.evaluate((el) => el === document.activeElement))
  await file('73').click()
  await check('73')
  await p.getByTitle('收起右栏').click()
  const open = p.getByTitle('查看全部改动')
  await open.click()
  const full = await checkReviewPage(10)
  const currentFile = full.locator('.file[aria-current=true]')
  await currentFile.filter({ hasText: 'module-73' }).waitFor()
  await shot('review-wide-small')
  const commands = full.getByTitle('文件操作')
  const menu = full.getByRole('group', { name: '文件操作' })
  await commands.press('Enter')
  await menu.waitFor()
  assert.equal(await menu.locator('.file-location').innerText(), 'module-73/index.ts')
  assert(
    await menu.evaluate((el) => {
      const rect = el.getBoundingClientRect()
      const button = el.previousElementSibling.getBoundingClientRect()
      return (
        rect.right <= innerWidth &&
        rect.left >= 0 &&
        rect.bottom <= innerHeight &&
        Math.abs(rect.left - button.left) < 2 &&
        Math.abs(rect.top - button.bottom) < 10
      )
    }),
    '文件操作菜单应贴在当前文件名下方',
  )
  await p.keyboard.press('ArrowUp')
  await menu.waitFor()
  await p.keyboard.press('Tab')
  assert(await menu.getByTitle('复制路径').evaluate((el) => el === document.activeElement))
  await p.evaluate(() => {
    Object.defineProperty(navigator.clipboard, 'writeText', {
      value: async (text) => {
        window.copiedPath = text
      },
    })
  })
  await p.keyboard.press('Enter')
  await menu.getByTitle('已复制').waitFor()
  assert.equal(
    await p.evaluate(() => window.copiedPath),
    path.join(task.dir, 'module-73', 'index.ts'),
  )
  await p.keyboard.press('Escape')
  await menu.waitFor({ state: 'hidden' })
  assert(await full.isVisible())
  assert(await commands.evaluate((el) => el === document.activeElement))
  await currentFile.filter({ hasText: 'module-73' }).waitFor()
  await full.getByTitle('查找改动文件').click()
  const query = full.getByRole('combobox', { name: '查找改动文件' })
  await query.fill('module-42')
  assert.equal(await full.getByRole('option').count(), 1)
  await query.press('Escape')
  await currentFile.filter({ hasText: 'module-73' }).waitFor()
  await currentFile.focus()
  await p.keyboard.press('/')
  await query.fill('module-42')
  await query.press('Enter')
  await currentFile.filter({ hasText: 'module-42' }).waitFor()
  await full.locator('.diff').getByText('export const price1 = 4201').waitFor()
  const mark = full.locator('.mark-file')
  await mark.click()
  await currentFile.getByRole('img', { name: '已看' }).waitFor()
  await full.getByText('已看 1/80').waitFor()
  await mark.click()
  await full.getByText('已看 0/80').waitFor()
  await full.getByRole('button', { name: '批注第 3 行', exact: true }).click()
  await full.getByLabel('行批注').fill('核对 42 号文件')
  await full.getByTitle('下一个文件').click()
  await currentFile.filter({ hasText: 'module-43' }).waitFor()
  assert.equal(await full.getByLabel('行批注').count(), 0)
  await full.getByTitle('上一个文件').click()
  assert.equal(await full.getByLabel('行批注').inputValue(), '核对 42 号文件')
  await full.getByTitle('取消批注').click()
  await full.locator('.file').filter({ hasText: 'module-73' }).click()
  await full.getByTitle('返回对话 (Esc)').click()
  await full.waitFor({ state: 'detached' })
  assert.equal(await p.locator('.side').count(), 0)
  assert.equal(await box.inputValue(), '保留前台草稿')
  assert(await open.evaluate((el) => el === document.activeElement))
  await restore.click()
  await check('73')
  await preview.evaluate((el) => {
    el.scrollTop = 525
  })
  assert((await preview.evaluate((el) => el.scrollTop)) > 400)
  await p.getByTitle('下一个文件').click()
  await check('74')
  assert.equal(await preview.evaluate((el) => el.scrollTop), 0)
  await p.getByTitle('上一个文件').click()
  await check('73')
  const line = preview.getByRole('button', { name: '批注第 3 行', exact: true })
  await p.mouse.move(3, 3)
  const x = await line.boundingBox()
  await line.focus()
  const plus = () => line.evaluate((el) => getComputedStyle(el, '::after').content)
  assert.match(await plus(), /\+/)
  assert.deepEqual(await line.boundingBox(), x)
  await line.hover()
  assert(
    await line.evaluate((el) => {
      const button = getComputedStyle(el)
      const plus = getComputedStyle(el, '::after')
      return (
        button.color !== 'rgba(0, 0, 0, 0)' &&
        parseFloat(plus.left) + parseFloat(plus.width) <= parseFloat(button.paddingLeft)
      )
    }),
    '批注按钮不能遮住行号',
  )
  assert.match(await plus(), /\+/)
  assert.deepEqual(await line.boundingBox(), x)
  await line.click()
  const note = preview.getByLabel('行批注')
  await note.fill('这一条属于第 73 份文件')
  const toggle = p.getByRole('button', { name: '已看', exact: true })
  const marked = (pressed) => p.getByRole('button', { name: '已看', exact: true, pressed })
  const count = async (n) => {
    if (n) await p.getByText('已看 ' + n, { exact: true }).waitFor()
    else await p.locator('.review-count').waitFor({ state: 'detached' })
    assert.equal(await list.getByRole('img', { name: '已看' }).count(), n)
  }
  await count(0)
  await marked(false).press('Space')
  await marked(true).waitFor()
  await count(1)
  assert(await toggle.evaluate((el) => el === document.activeElement))
  assert.equal(await note.inputValue(), '这一条属于第 73 份文件')
  await check('73')
  await active.getByLabel('新增', { exact: true }).waitFor()
  assert.equal(await active.locator('.stats.red').count(), 0)
  await toggle.press('Enter')
  await marked(false).waitFor()
  await count(0)
  await toggle.click()
  await marked(true).waitFor()
  await count(1)
  assert.equal((await metrics()).visible, small.visible)
  const measured = await note.evaluate((n) => {
    const el = n.closest('.diff'),
      editor = n.closest('.line-editor')
    const overflow = () => el.scrollWidth - el.clientWidth
    const width = overflow()
    const fit = editor.offsetWidth - el.clientWidth
    const bottom =
      editor.getBoundingClientRect().bottom - el.getBoundingClientRect().top - el.clientHeight
    return { width, fit, bottom }
  })
  console.log('Review editor', JSON.stringify(measured))
  assert(
    measured.width <= 1 && Math.abs(measured.fit) <= 1 && measured.bottom <= 2,
    '短行批注不能产生横向滚动条或藏住底部操作',
  )
  await shot('review-mark')
  const find = p.getByTitle('查找改动文件', { exact: true })
  const lookup = p.getByRole('combobox', { name: '查找改动文件' })
  const results = p.getByRole('listbox', { name: '变更文件' })
  const selected = results.getByRole('option', { selected: true })
  const meter = p.locator('.path [role=status]')
  const focused = (item) => item.evaluate((el) => el === document.activeElement)
  // Searching is local to the list. Never redirect the note or submit a draft.
  const top = (await preview.boundingBox()).y
  await find.click()
  assert(await focused(lookup))
  await lookup.fill('no such path')
  await meter.filter({ hasText: /^0\/80$/ }).waitFor()
  await lookup.press('Control+Enter')
  assert(await focused(lookup))
  assert.equal(await results.getByRole('option').count(), 0)
  assert.equal(await box.inputValue(), '保留前台草稿')
  assert(Math.abs((await preview.boundingBox()).y - top) < 1)
  await lookup.fill('辅助')
  await selected.filter({ hasText: '辅助.ts' }).waitFor()
  await lookup.evaluate((el) => {
    for (const key of ['Enter', 'Escape']) {
      el.dispatchEvent(new KeyboardEvent('keydown', { key, isComposing: true, bubbles: true }))
    }
  })
  assert(await focused(lookup))
  await lookup.fill('MODULE-7')
  await meter.filter({ hasText: /^9\/80$/ }).waitFor()
  await lookup.press('ArrowUp')
  await selected.filter({ hasText: 'module-78' }).waitFor()
  await lookup.press('ArrowDown')
  await selected.filter({ hasText: 'module-70' }).waitFor()
  await selected.locator('.open-match').waitFor()
  await results.locator('[aria-current=true]').filter({ hasText: 'module-73' }).waitFor()
  assert.equal(
    await lookup.getAttribute('aria-activedescendant'),
    await selected.getAttribute('id'),
  )
  assert.equal(await note.inputValue(), '这一条属于第 73 份文件')
  assert(await marked(true).isVisible())
  await lookup.press('Escape')
  await check('73')
  assert(await focused(find))
  await find.click()
  await lookup.fill('MODULE-42\\index.ts')
  await meter.filter({ hasText: /^1\/80$/ }).waitFor()
  assert.equal(await results.getByRole('option').count(), 1)
  await shot('review-find')
  await lookup.press('Enter')
  await check('42')
  assert(await focused(active))
  assert.equal(await note.count(), 0)
  await find.click()
  await lookup.fill('module-73')
  await selected.click()
  await check('73')
  await count(1)
  assert.equal(await note.inputValue(), '这一条属于第 73 份文件')
  assert.equal(await box.inputValue(), '保留前台草稿')
  console.log('Path search, IME, keyboard, counts, note and draft OK')
  const batch = p.locator('.add-notes')
  const activeY = (await list.boundingBox()).y
  await file('74').click()
  await line.click()
  await note.fill('同名文件的第二条意见')
  await batch.waitFor()
  const local = preview.getByRole('button', { name: '本条加入草稿', exact: true })
  await local.waitFor()
  assert(
    await local.evaluate(
      (el) =>
        el.scrollWidth <= el.clientWidth + 1 &&
        el.parentElement.scrollWidth <= el.parentElement.clientWidth + 1,
    ),
  )
  const caption = await batch.evaluate((el) => {
    const row = el.closest('.caption')
    const rect = el.getBoundingClientRect()
    return {
      top: rect.top,
      height: rect.height,
      width: rect.width,
      overflow: row.scrollWidth - row.clientWidth,
      clipped: el.scrollWidth - el.clientWidth,
      label: el.innerText,
      reviewed: document.querySelector('.side .path .review-count')?.textContent,
    }
  })
  assert.equal(caption.reviewed, '已看 1')
  assert(caption.overflow <= 1 && caption.clipped <= 1 && caption.height >= 24)
  assert(Math.abs((await list.boundingBox()).y - activeY) < 1, '批注按钮不能挤动文件列表')
  await shot('review-collect-small')
  console.log('Compact batch action', JSON.stringify(caption))
  await preview.getByTitle('取消批注').click()
  await batch.waitFor({ state: 'detached' })
  assert(Math.abs((await list.boundingBox()).y - activeY) < 1)

  assert.equal(await note.count(), 0)
  await file('73').click()
  assert.equal(await note.inputValue(), '这一条属于第 73 份文件')
  assert.equal(await note.evaluate((el) => document.activeElement === el), false)
  assert(
    await note.evaluate((el) => {
      const b = el.getBoundingClientRect(),
        parent = el.closest('.diff').getBoundingClientRect()
      return b.top >= parent.top - 1 && b.bottom <= parent.bottom + 1
    }),
  )
  const rename = (a, b) =>
    fs.renameSync(path.join(task.dir, 'module-' + a), path.join(task.dir, 'module-' + b))
  // Move a test-only directory earlier in the sort. The selected path and
  // editor still exist, so both must survive an unrelated file changing.
  await find.click()
  await lookup.fill('module-77')
  await selected.filter({ hasText: 'module-77' }).waitFor()
  rename('77', '00')
  await p.getByTitle('刷新改动').click()
  await meter.filter({ hasText: /^0\/80$/ }).waitFor()
  await p.getByTitle('关闭文件查找 (Esc)').click()
  await file('00').waitFor()
  await check('73')
  await count(1)
  assert.equal(await note.inputValue(), '这一条属于第 73 份文件')
  await note.press('Control+Enter')
  await note.waitFor({ state: 'detached' })
  const expected = '保留前台草稿\n请修改 module-73/index.ts:3，这一条属于第 73 份文件'
  assert.equal(await box.inputValue(), expected)
  await line.click()
  await note.fill('文件改名后仍能找回')
  rename('73', '79')
  await p.getByTitle('刷新改动').click()
  await file('79').waitFor()
  await check('00')
  const older = p.locator('.older-notes')
  await older.locator('summary').click()
  assert.equal(await older.locator('textarea').inputValue(), '文件改名后仍能找回')
  await older.getByText('module-73/index.ts', { exact: true }).waitFor()
  await shot('renamed-note')
  await older.getByTitle('放弃旧批注').click()
  await older.waitFor({ state: 'detached' })
  assert.equal(await note.count(), 0)
  assert.equal(await box.inputValue(), expected)
  await p.locator('.filetitle').getByText('1/80', { exact: true }).waitFor()
  assert(await p.locator('.sidebody').evaluate((el) => el.scrollHeight <= el.clientHeight + 1))
  assert(await p.locator('.filetitle').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await count(0)
  await marked(false).click()
  await marked(true).waitFor()
  await file('01').click()
  await marked(false).click()
  await marked(true).waitFor()
  await count(2)
  const checkedFile = (n) => file(n).getByRole('img', { name: '已看' }).waitFor()
  const change = (n) =>
    fs.appendFileSync(
      path.join(task.dir, 'module-' + n, 'index.ts'),
      'export const updated' + n + ' = true\n',
    )
  change('00')
  await p.getByTitle('刷新改动').click()
  await count(1)
  await checkedFile('01')
  await marked(true).waitFor()
  await check('01')
  await file('02').click()
  change('02')
  await marked(false).click()
  await p
    .getByText(/改动已变化，请刷新后再试/)
    .first()
    .waitFor()
  await preview.getByText(/updated02/).waitFor()
  await count(1)
  await checkedFile('01')
  await marked(false).waitFor()
  await check('02')
  assert.equal(await box.inputValue(), expected)
  await find.click()
  await lookup.fill('module-50')
  await p.getByTitle('在当前项目新建对话').click()
  await p.locator('.tab').getByText('新对话').waitFor()
  assert.equal(await toggle.count(), 0)
  assert.equal(await box.inputValue(), '')
  await p.keyboard.press('Control+k')
  const search = p.locator('.find input')
  await search.fill('评审改动')
  await p.locator('#task-' + task.id + '.highlight').waitFor()
  await search.press('Enter')
  await p.locator('.tab').getByText('评审改动').waitFor()
  if (!(await list.isVisible())) await p.getByTitle('改动与黑板').click()
  await find.waitFor()
  assert.equal(await lookup.count(), 0)
  await p.reload()
  await p.locator('.tab').getByText('评审改动').waitFor()
  if (!(await list.isVisible())) await p.getByTitle('改动与黑板').click()
  await count(1)
  await checkedFile('01')
  assert.equal(await box.inputValue(), expected)
  assert.equal((await metrics()).visible, small.visible)
  console.log('Review marks follow file content, not list index, task or stale snapshots')
  await checkDocument(p, task, expected)
  console.log('80 changes: navigation, focus, preview, refresh, fallback and annotation OK')
}

async function checkDocument(p, task, original) {
  const text = '同步遇到临时错误时，每次等待的时间翻倍。取消后不会再发送请求。'.repeat(4)
  const url = 'https://example.invalid/' + 'offline-notes-'.repeat(12)
  // Reuse a file in this fixture so the set stays within the 80-file limit.
  const name = '同步说明.MD'
  fs.renameSync(path.join(task.dir, 'module-78', 'index.ts'), path.join(task.dir, name))
  fs.writeFileSync(path.join(task.dir, name), [text, url, '保留本机草稿。', ''].join('\n'))
  await p.getByTitle('刷新改动').click()
  const side = p.locator('.side')
  await side.locator('.file').filter({ hasText: name }).click()
  const check = async (scope) => {
    const diff = scope.locator('.diff')
    const lines = diff.locator('.patch-line code')
    await lines.filter({ hasText: '保留本机草稿。' }).waitFor()
    assert.deepEqual(await lines.allTextContents(), [text, url, '保留本机草稿。'])
    const metrics = await diff.evaluate((el) => {
      const rows = [...el.querySelectorAll('.patch-line')]
      return {
        overflow: el.scrollWidth - el.clientWidth,
        heights: rows.map((row) => row.clientHeight),
        line: parseFloat(getComputedStyle(el).lineHeight),
        aligned: rows.every(
          (row) =>
            Math.abs(
              row.getBoundingClientRect().top -
                row.querySelector('.line-number').getBoundingClientRect().top,
            ) < 1,
        ),
      }
    })
    assert(metrics.overflow <= 1 && metrics.aligned)
    assert(metrics.heights.slice(0, 2).every((h) => h > metrics.line * 1.5))
    console.log('Document diff', JSON.stringify(metrics))
  }
  await check(side)
  await side.locator('.diff .line-number').first().click()
  await side.getByLabel('行批注').fill('复核等待时间与链接')
  await p.getByTitle('宽屏查看').click()
  const full = p.getByRole('dialog', { name: '审阅改动' })
  await check(full)
  const editor = full.getByLabel('行批注')
  assert.equal(await editor.inputValue(), '复核等待时间与链接')
  await full.locator('.diff .line-number').nth(1).press('Shift+Enter')
  await editor.press('Control+Enter')
  await editor.waitFor({ state: 'detached' })
  await p.keyboard.press('Escape')
  await full.waitFor({ state: 'hidden' })
  assert.equal(
    await p.locator('.compose textarea').inputValue(),
    original + '\n请修改 ' + name + ':1-2，复核等待时间与链接',
  )
}

module.exports = { fillChanges, checkFiles }
