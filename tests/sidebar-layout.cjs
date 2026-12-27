const assert = require('node:assert/strict')

const titleBox = (row) =>
  row.locator('.task-title').evaluate((el) => {
    const { x, width } = el.getBoundingClientRect()
    const task = el.closest('.task')
    return { x, width, height: task.getBoundingClientRect().height }
  })

// Keep the same real header while probing both sides of the panel breakpoint.
// Long project and branch names must give way before they hide the task.
async function checkTrail(p) {
  const results = await p.locator('main').evaluate((main) => {
    const header = main.querySelector('header')
    const project = header.querySelector('.project-path button span')
    const title = header.querySelector('.tab-title .ellipsis')
    const branch = header.querySelector('.branch-name .ellipsis')
    const nodes = [project, title, branch]
    const saved = nodes.map((el) => el.firstChild.nodeValue)
    const original = main.style.cssText
    const values = []
    try {
      for (const el of nodes) el.firstChild.nodeValue = el.textContent.repeat(15)
      for (const w of [391, 534, 535, 600, 676, 810]) {
        main.style.flex = '0 0 ' + w + 'px'
        const regions = nodes.map((el) => el.getBoundingClientRect())
        const [folder, task, git] = regions
        const combined =
          Math.abs(folder.top + folder.height / 2 - task.top - task.height / 2) < 2
        const fits =
          header.scrollWidth <= header.clientWidth + 1 &&
          regions.every(
            (r) => r.width >= 24 && r.bottom <= header.getBoundingClientRect().bottom + 1,
          )
        values.push({
          w,
          fits,
          combined,
          ordered: combined
            ? folder.right <= task.left && task.right <= git.left
            : task.bottom <= folder.top + 1 && folder.right <= git.left,
          widths: regions.map((r) => Math.round(r.width)),
        })
      }
      return values
    } finally {
      nodes.forEach((el, i) => (el.firstChild.nodeValue = saved[i]))
      main.style.cssText = original
    }
  })
  console.log('Project, task, branch widths', JSON.stringify(results))
  for (const row of results) {
    assert.equal(row.combined, row.w >= 535, JSON.stringify(row))
    assert(row.fits && row.ordered && row.widths[1] >= 80, JSON.stringify(row))
  }
}

async function projectActions(p, expectedProject) {
  await checkTrail(p)
  const open = p.locator('aside header [aria-label="打开项目"]')
  const collapse = p.getByTitle('收起任务栏')
  const area = await open.boundingBox()
  // Fractional DPI may convert an exact 32 CSS px to 31.999996.
  console.log('Open project target', area.width, area.height)
  assert(Math.min(area.width, area.height) >= 31.999, JSON.stringify(area))
  assert((await collapse.boundingBox()).x >= area.x + area.width + 6)
  const actions = p.locator('.sidebar-actions button')
  assert.deepEqual(await actions.allTextContents(), ['新建讨论', '新建任务'])
  const add = p.locator('.tree .project button[title$="中新建任务"]').first()
  const heading = add.locator('..')
  const close = async () => {
    const form = p.locator('dialog[open]')
    await form.waitFor()
    assert.equal(await form.locator('select').first().inputValue(), expectedProject)
    await p.keyboard.press('Escape')
    await form.waitFor({ state: 'detached' })
  }
  const opacity = () => add.evaluate((el) => getComputedStyle(el).opacity)
  await p.mouse.move(3, 3)
  const mouse = await p.evaluate(() => matchMedia('(hover: hover) and (pointer: fine)').matches)
  if (mouse) assert.equal(await opacity(), '0')
  await heading.hover()
  assert.equal(await opacity(), '1')
  await p.mouse.move(3, 3)
  await heading.locator('button.grow').focus()
  await p.keyboard.press('Tab')
  assert(await add.evaluate((el) => el === document.activeElement))
  assert.equal(await opacity(), '1')
  await p.keyboard.press('Enter')
  await close()

  // The project shortcut has to remain visible without hover.
  await p.locator('.compose textarea').focus()
  const cdp = await p.context().newCDPSession(p)
  try {
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
    await p.waitForFunction(() => matchMedia('(pointer: coarse)').matches)
    assert.equal(await opacity(), '1')
    const r = await add.boundingBox()
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: r.x + r.width / 2, y: r.y + r.height / 2 }],
    })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await close()
  } finally {
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false })
    await cdp.detach()
  }
  console.log('Project shortcut via keyboard and emulated touch, mouse hover', mouse)
}

async function inspectTitles(p, screenshot, sample, running) {
  const prefix = '整理订单提交流程和回归清单'
  const titles = [prefix + ' · 安卓端', prefix + ' · 网页端']
  const ids = await p.evaluate(
    async ({ sample, titles }) => {
      const state = await window.desk.invoke({ action: 'get' })
      const id = state.tasks.find((item) => item.id === sample).pid
      const ids = []
      for (const value of titles) {
        const result = await window.desk.invoke({ action: 'new', id, value })
        ids.push(result.current)
      }
      await window.desk.invoke({ action: 'select', id: sample })
      return ids
    },
    { sample, titles },
  )
  await p.reload()
  const search = p.locator('.find input')
  await p.locator('#task-' + sample + '.active').waitFor()
  const normal = await titleBox(p.locator('#task-' + sample))
  const rows = ids.map((id) => p.locator('#task-' + id))
  await search.fill(prefix)
  await rows[1].waitFor()
  const similar = await titleBox(rows[1])
  console.log(
    'Title geometry',
    JSON.stringify({
      scale: await p.evaluate(() => devicePixelRatio),
      normal,
      running,
      similar,
    }),
  )
  assert(normal.width >= 155 && running.width >= 155)
  assert(Math.abs(normal.width - running.width) < 1)
  for (const item of [running, similar]) {
    assert(Math.abs(item.x - normal.x) < 1 && Math.abs(item.height - normal.height) < 1)
  }
  assert(await p.locator('.tree .project .grow').first().isDisabled())
  await p.mouse.move(260, 100)
  const target = await rows[1].evaluate((el) => {
    const field = document.querySelector('.find')
    const current = document.querySelector('.find input')
    return {
      fits: field.scrollWidth <= field.clientWidth + 1,
      width: current.clientWidth,
      background: getComputedStyle(el).backgroundColor,
    }
  })
  assert(target.fits && target.width >= 128)
  await screenshot('sidebar-titles')
  for (const [i, row] of rows.entries()) {
    assert.equal(await row.locator('.task-title').textContent(), titles[i])
    assert((await row.getAttribute('title')).includes(titles[i]))
    assert((await row.getAttribute('aria-label')).includes(titles[i]))
    const tail = row.locator('.task-tail')
    assert.equal(await tail.textContent(), titles[i].slice(-3))
    const initial = await tail.boundingBox()
    await row.hover()
    const menu = row.locator('..').locator('.task-more')
    assert.equal(await menu.evaluate((el) => getComputedStyle(el).opacity), '1')
    assert.deepEqual(await tail.boundingBox(), initial)
    assert(initial.x + initial.width <= (await menu.boundingBox()).x - 1)
    assert(await tail.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  }
  await screenshot('sidebar-titles-hover')
  await search.fill('网页端')
  await rows[0].waitFor({ state: 'detached' })
  assert.equal(await search.getAttribute('aria-activedescendant'), 'task-' + ids[1])
  assert.equal(await rows[1].locator('.task-tail').textContent(), '网页端')
  await search.press('Enter')
  await p.locator('#task-' + ids[1] + '.active').waitFor()
  await p.mouse.move(260, 100)
  const active = await rows[1].evaluate((el) => ({
    marker: getComputedStyle(el, '::before').width,
    color: getComputedStyle(el).backgroundColor,
  }))
  assert.notEqual(active.color, target.background)
  assert.equal(active.marker, 'auto')
  // While arrowing through search results, the open row and the Enter
  // target must be distinguishable, including in a high-contrast theme.
  await search.fill(prefix)
  await search.press('ArrowDown')
  const selected = p.locator('.tree .task.active')
  assert(
    await selected.evaluate((el) => parseFloat(getComputedStyle(el, '::before').width) >= 2),
  )
  await p.emulateMedia({ forcedColors: 'active' })
  assert(await selected.evaluate((el) => getComputedStyle(el).outlineStyle !== 'none'))
  await p.emulateMedia({ forcedColors: 'none' })
  await search.press('Escape')
  await screenshot('sidebar-distinct')
}

module.exports = { titleBox, inspectTitles, projectActions }
