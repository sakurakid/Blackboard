const assert = require('node:assert/strict')

const titleBox = (row) =>
  row.locator('.task-title').evaluate((el) => {
    const { x, width } = el.getBoundingClientRect()
    const task = el.closest('.task')
    return { x, width, height: task.getBoundingClientRect().height }
  })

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
  assert(parseFloat(active.marker) >= 2)
  await screenshot('sidebar-distinct')
}

module.exports = { titleBox, inspectTitles }
