const inspector = location.hash.startsWith('#run=')
const ready = inspector ? import('./run-window') : import('./src')

// A missing local chunk must be recoverable before React or the view's
// stylesheet has mounted. Reload only this window via the existing bridge.
void ready.catch(() => {
  const root = document.getElementById('root')!
  const message = document.createElement('p')
  message.role = 'alert'
  message.textContent = (inspector ? '步骤详情' : '小黑板') + '加载失败，请检查本地程序文件。'
  const retry = document.createElement('button')
  retry.type = 'button'
  retry.textContent = '重新加载'
  retry.onclick = () => window.desk.reloadView()
  root.style.cssText = 'padding:32px;color:#eeeef3;font:14px system-ui'
  retry.style.cssText =
    'background:#b9afff;color:#201636;border:none;border-radius:8px;padding:8px 14px;cursor:pointer'
  root.replaceChildren(message, retry)
})
