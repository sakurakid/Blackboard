const assert = require('node:assert/strict')

async function verifyProjectStart(p, check, resize, state) {
  const box = p.locator('.compose textarea')
  const greeting = p.locator('.project-greeting')
  const header = greeting.locator('h1')
  const view = await state()
  const task = view.tasks.find((t) => t.id === view.current)
  const project = view.projects.find((t) => t.id === task.pid)
  assert.equal(await header.innerText(), project.name)
  assert.equal(await header.getAttribute('title'), project.path)
  assert.match(await greeting.textContent(), /main/)
  assert.equal(await p.locator('main header').getByText(project.name).count(), 0)
  assert.equal(await p.locator('.intro').count(), 0)
  const targets = [
    '.project-greeting h1',
    '.project-greeting p',
    '.project-greeting b',
    '.task.active',
    '.model',
    '.access-select',
    '.starters button',
  ]
  const top = () => box.evaluate((el) => el.getBoundingClientRect().top)
  const editor = await box.elementHandle()
  const offsets = []
  const measure = async () => {
    await p.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve())))
    assert(await editor.evaluate((el) => el.isConnected && el === document.activeElement))
    offsets.push(await top())
  }
  const session = await p.context().newCDPSession(p)
  try {
    for (const narrow of [false, true]) {
      if (narrow) await resize(860, 600)
      await check(narrow ? 'project-small' : 'project-blank', ...targets)
      await box.focus()
      const position = await top()
      const height = await p.evaluate(() => innerHeight)
      assert(position > height * 0.24 && position < height * 0.62)
      for (const text of ['s', 'she', 'sheji', '设计']) {
        await session.send('Input.imeSetComposition', {
          text,
          selectionStart: text.length,
          selectionEnd: text.length,
        })
        await measure()
        assert(Math.abs((await top()) - position) < 2)
      }
      await session.send('Input.insertText', { text: '设计' })
      await measure()
      assert.equal(await box.inputValue(), '设计')
      assert.equal(await p.locator('.starters').count(), 0)
      await box.fill('')
      await p.getByText('讨论方案', { exact: true }).click()
      assert.match(await box.inputValue(), /^先讨论方案/)
      await measure()
      assert(Math.abs((await top()) - position) < 2, 'A starter must not move the editor')
      assert.equal((await state()).tasks.find((row) => row.id === view.current).runs.length, 0)
      if (narrow) {
        await box.fill('检查二十种可能的交互差异。\n'.repeat(60))
        await check('project-long', '.model', '.send', '.project-greeting h1')
        assert(await box.evaluate((el) => el.scrollHeight > el.clientHeight))
      }
      await box.fill('')
    }
  } finally {
    await session.detach()
  }
  console.log('Project editor during IME and first prompt', JSON.stringify(offsets))
  await resize(1380, 880)
}
async function verifyReadOnly(p, app, dir, shot, resize) {
  const fs = require('node:fs')
  const path = require('node:path')
  const name = '交互评审资料-' + '编辑器布局与工作目录的热键验证-'.repeat(3) + '存档'
  const folder = path.join(dir, name)
  fs.mkdirSync(folder)
  const files = Array.from({ length: 8 }, (_, i) => {
    const target = path.join(folder, '版本' + (i + 1) + '-在小窗口核对一段很长的讨论资料.md')
    fs.writeFileSync(target, '只读资料 ' + i)
    return target
  })
  await resize(860, 600)
  await p.getByTitle('展开任务栏').click()
  await app.evaluate(
    ({ dialog }, [folder, files]) => {
      const selections = [[folder], files]
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: selections.shift() })
    },
    [folder, files],
  )
  await p.locator('.open-project').click()
  const modal = p.locator('dialog[open]')
  await modal.getByText('创建任务', { exact: true }).click()
  await modal.waitFor({ state: 'detached' })
  const label = p.locator('.project-greeting h1')
  assert.equal(await label.getAttribute('title'), folder)
  assert.equal(await label.textContent(), name)
  assert.match(await p.locator('.foot').innerText(), /只读目录/)
  assert.equal((await p.locator('main').innerText()).match(/只读/g)?.length, 1)
  assert.equal(await p.locator('main header .lucide-git-branch').count(), 0)
  assert.equal(await p.locator('.branch-link,.access-select').count(), 0)
  assert.equal(await p.getByText('代码评审', { exact: true }).count(), 0)
  await shot('project-readonly')
  const box = p.locator('.compose textarea')
  await p.getByTitle('添加附件').click()
  await p.getByTitle('引用文本文件').click()
  await p.locator('.chip').nth(7).waitFor()
  assert.equal(await p.locator('.starters').count(), 0)
  await box.evaluate((el) => {
    const data = new DataTransfer()
    const canvas = document.createElement('canvas')
    canvas.height = 12
    for (let i = 0; i < 4; i++) {
      canvas.width = 16 + i
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = ['#486799', '#8f79c5', '#735da9', '#5e8bce'][i]
      ctx.fillRect(0, 0, canvas.width, 12)
      const png = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), (c) =>
        c.charCodeAt(0),
      )
      data.items.add(new File([png], i + '.png', { type: 'image/png' }))
    }
    el.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }),
    )
  })
  await p.locator('.attachments button.thumbnail').nth(3).waitFor()
  await box.fill('检查各版本的使用差异。\n'.repeat(60))
  await shot('project-material')
  const bounds = await p.evaluate(() => {
    const read = (s) => document.querySelector(s).getBoundingClientRect()
    return {
      top: read('.project-greeting h1').top,
      head: read('main header').bottom,
      box: read('.box').top,
      bottom: read('.box').bottom,
      end: read('.usage').top,
      width: read('.project-greeting h1').width,
      main: read('main').width,
      text: read('.box textarea').height,
    }
  })
  console.log('Read-only project with four images, eight references and a long draft', bounds)
  assert(
    bounds.width <= bounds.main &&
      bounds.top >= bounds.head - 1 &&
      bounds.bottom <= bounds.end + 1 &&
      bounds.text >= 50,
  )
  await p.locator('.chip').last().click()
  await p.locator('.chip').nth(7).waitFor({ state: 'detached' })
  await p.getByTitle('移除图片').first().click()
  await p.locator('.attachments button.thumbnail').nth(3).waitFor({ state: 'detached' })
  const sent = path.join(dir, 'reviewed')
  assert(!fs.existsSync(sent))
  await p.getByTitle('发送', { exact: true }).click()
  await p.getByText('仅收到七份资料和三张图片。', { exact: true }).waitFor()
  assert.equal(fs.readFileSync(sent, 'utf8'), 'once')
  assert.equal(await p.locator('.project-greeting').count(), 0)
  assert.equal(await box.inputValue(), '')
  assert.equal(await p.locator('main header').getByText(name).count(), 1)
  assert.deepEqual(fs.readdirSync(folder).sort(), files.map((f) => path.basename(f)).sort())
}
module.exports = { verifyProjectStart, verifyReadOnly }
