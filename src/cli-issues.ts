// The worker and the status strip share this small set of known diagnostics.
// Keep the full text in history. A changed or extended message must not be
// reinterpreted as one of these categories.
export const cliIssues = {
  incomplete: {
    text: 'CLI 未发出完成事件，回答可能不完整，请重试。',
    label: '未确认完成',
  },
  workspace: {
    text: 'CLI 未发出完成事件，请先核对工作目录，再重试。',
    label: '未确认完成',
  },
  empty: {
    text: '未收到有效回答，请检查本地登录、版本和模型权限',
    label: '未收到有效回复',
  },
  login: {
    text: '登录已失效，请先在本机 CLI 登录，再回到这里重试。',
    label: '登录失效',
  },
  permission: {
    text: 'CLI 未获准执行本轮操作，请指定项目内测试文件或使用项目测试命令',
    label: '需要授权',
  },
  googlePermission: {
    text: 'Google 请求的操作需要授权。可在消息中写明项目内的文件路径，或换模型重试。',
    label: '需要授权',
  },
}

export const unsupportedOption = (flag: string) =>
  '本机 CLI 不支持参数 ' + flag + '，请更新 CLI 或在设置里切换程序后重试。'

export function cliIssueLabel(text: string) {
  const issue = Object.values(cliIssues).find((item) => item.text === text)
  if (issue) return issue.label
  const flag = text.match(/--[a-z][a-z0-9-]*/i)?.[0]
  if (flag && text === unsupportedOption(flag)) return '不支持该参数'
}
