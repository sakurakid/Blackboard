// Exercise a real worker and editor on both sides of a late status update.
// Only delay the return path of an IPC read or a local bitmap decode.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

async function delayResponse(app, action = 'get') {
  await app.evaluate(({ ipcMain }, action) => {
    const handler = ipcMain._invokeHandlers.get('desk')
    const gate = new Promise((resolve) => {
      ipcMain.releaseFailure = resolve
    })
    ipcMain.removeHandler('desk')
    ipcMain.handle('desk', async (e, c) => {
      const reject = action === 'reject' && c.action === 'send' && c.value?.includes('延迟拒绝')
      const result = reject ? undefined : await handler(e, c)
      if (
        reject ||
        (c.action === action &&
          (action === 'send'
            ? c.value?.includes('延迟确认')
            : result?.tasks?.[0]?.runs?.at(-1)?.state === '失败'))
      ) {
        ipcMain.removeHandler('desk')
        ipcMain.handle('desk', handler)
        ipcMain.failureReady = true
        await gate
        if (reject) throw Error('未发送，模拟提交前存盘失败')
      }
      return result
    })
  }, action)
}

async function pending(app) {
  const deadline = Date.now() + 6500
  while (!(await app.evaluate(({ ipcMain }) => ipcMain.failureReady))) {
    if (Date.now() > deadline) throw Error('没有等到目标响应')
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

async function resume(app) {
  await app.evaluate(({ ipcMain }) => {
    ipcMain.releaseFailure()
    delete ipcMain.releaseFailure
    delete ipcMain.failureReady
  })
}

module.exports = async function checkInputTiming({ app, p, dir, begin, paste, box, snap }) {
  const release = (key) => fs.writeFileSync(path.join(dir, 'go' + key), '1', { flag: 'wx' })
  const stop = p.locator('.send.stopping')
  const retrieved = p.getByRole('button', { name: '取回提问', exact: true })
  const draft = '请核对会议场地'
  await begin('延迟输入')
  await delayResponse(app)
  release('text')
  await pending(app)
  assert(await stop.isVisible())
  assert.equal(await box.inputValue(), '')
  await box.fill(draft)
  assert.equal((await snap()).tasks[0].draft, draft)
  await resume(app)
  await retrieved.waitFor()
  assert.equal(await box.inputValue(), draft)
  assert.equal(await p.locator('.box .opinion,.box .attachments').count(), 0)
  await box.press('Enter')
  await p.getByText('已核对会议场地', { exact: true }).waitFor()
  const sent = JSON.parse(fs.readFileSync(path.join(dir, 'meeting.json'), 'utf8'))
  assert.equal(sent.image, false)
  assert(sent.body.includes(draft) && sent.body.includes('thread-log.md'))
  assert(!sent.body.includes('用户引用的讨论选段'))
  const last = (await snap()).tasks[0].runs.at(-1)
  assert.equal(last.prompt, draft)
  assert(!last.quote && !last.attachments?.length)

  await begin('延迟图片')
  await p.evaluate(() => {
    const decode = window.createImageBitmap
    window.createImageBitmap = async function (...args) {
      window.createImageBitmap = decode
      await new Promise((resolve) => {
        window.completePaste = resolve
      })
      return decode.apply(window, args)
    }
  })
  await paste()
  await p.waitForFunction(() => !!window.completePaste)
  release('paste')
  await p.waitForFunction(
    async () =>
      (await window.desk.invoke({ action: 'get' })).tasks[0].runs.at(-1)?.state === '失败',
  )
  // The old request must still be in history. Finish reading the new file.
  await p.evaluate(() => {
    window.completePaste()
    delete window.completePaste
  })
  await retrieved.waitFor()
  await p.locator('.attachments img').first().waitFor()
  const t = (await snap()).tasks[0]
  assert.equal(await box.inputValue(), '')
  assert.equal(t.draft, '')
  assert(!t.quote)
  assert.equal(t.attachments.length, 1)
  assert.notEqual(t.attachments[0].src, t.runs.at(-1).attachments[0].src)
  await retrieved.click()
  await p.locator('.held-draft').waitFor()
  assert.equal((await snap()).tasks[0].attachments[0].src, t.runs.at(-1).attachments[0].src)
  await p.getByRole('button', { name: '返回草稿', exact: true }).click()
  await retrieved.waitFor()
  assert.equal((await snap()).tasks[0].attachments[0].src, t.attachments[0].src)
  // Paste immediately after Send, before the renderer gets its first snapshot.
  await delayResponse(app, 'send')
  await begin('延迟确认', true)
  await pending(app)
  await box.fill('我还想核对这张新图')
  await p.evaluate(() => {
    const decode = window.createImageBitmap
    window.createImageBitmap = async function (...args) {
      window.createImageBitmap = decode
      const image = await decode.apply(window, args)
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          window.decoded = true
        }),
      )
      return image
    }
  })
  await paste()
  await p.waitForFunction(() => window.decoded)
  release('ack')
  await p.waitForFunction(
    async () =>
      (await window.desk.invoke({ action: 'get' })).tasks[0].runs.at(-1)?.state === '失败',
  )
  await resume(app)
  await retrieved.waitFor()
  await p.getByTitle('添加附件').first().waitFor()
  const next = (await snap()).tasks[0]
  assert.equal(next.draft, '我还想核对这张新图')
  assert.equal(await box.inputValue(), next.draft)
  assert(!next.quote)
  assert.equal(next.attachments?.length, 1)
  assert.notEqual(next.attachments[0].src, next.runs.at(-1).attachments[0].src)
  // Rejection before the worker accepts a send has no new sequence.
  await delayResponse(app, 'reject')
  await begin('延迟拒绝', true)
  await pending(app)
  const edited = '补充检查一下这两张图'
  await box.fill(edited)
  await paste()
  await resume(app)
  await p.getByTitle('添加附件').first().waitFor()
  await p.locator('.add-attachment:enabled').waitFor()
  const failed = (await snap()).tasks[0]
  assert.equal(failed.runs.length, 1)
  assert.equal(failed.draft, edited)
  assert(failed.quote)
  assert.equal(failed.attachments?.length, 2)
  await p.locator('[role="alert"]').filter({ hasText: '未发送' }).waitFor()
  await p.reload()
  await p.locator('.box .opinion').waitFor()
  assert.equal(await box.inputValue(), edited)
  await box.press('Enter')
  await p.getByText('已核对两张图', { exact: true }).waitFor()
  assert.equal((await snap()).tasks[0].runs.at(-1).attachments?.length, 2)
  console.log(
    'Late failure with in-flight typing and delayed image decode kept only the new inputs',
  )
}
