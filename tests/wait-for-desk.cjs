const { setTimeout: delay } = require('node:timers/promises')

// waitForFunction checks whether the predicate returned a truthy value before
// resolving it. An async predicate can therefore finish on its first false.
// Only read here. Never replay the action or overlap two snapshot requests.
async function waitForDesk(page, reason, check, timeout = 12000) {
  let timer, last
  let active = true
  const poll = async () => {
    while (active) {
      const db = await page.evaluate(() => window.desk.invoke({ action: 'get' }))
      if (!active) return
      last = db
      if (await check(db)) return db
      await delay(100)
    }
  }
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const task = last?.tasks?.find((t) => t.id === last.current)
      const state = task?.runs?.at(-1)?.state || (task ? '无步骤' : '无当前任务')
      const detail = last ? state + (last.refreshing ? '，账号刷新中' : '') : '无响应'
      reject(Error('等待超时 · ' + reason + ' · ' + detail))
    }, timeout)
  })
  try {
    return await Promise.race([poll(), limit])
  } finally {
    active = false
    clearTimeout(timer)
  }
}

module.exports = { waitForDesk }
