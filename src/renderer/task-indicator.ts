// Unread is independent from the outcome. A new result must never hide an error.
export function taskIndicator(state: string, unread: boolean, draft: boolean) {
  const failed = state === '失败' || state === '测试失败'
  const blocked = failed || state === '待核对' || state === '待写入' || state === '已中断'
  const running = state === '执行中' || state === '测试中'
  const text = blocked || running || unread ? state : draft ? '草稿' : ''
  const tone = failed
    ? 'red'
    : blocked
      ? 'gold'
      : running
        ? 'working-label'
        : unread
          ? 'blue'
          : 'muted'
  return { text, tone, blocked, running }
}
