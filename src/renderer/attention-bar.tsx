import React from 'react'
import type { nextAttention } from './attention'

export function AttentionBar({
  plan,
  count,
  blocked,
  advance,
  reset,
}: {
  plan: ReturnType<typeof nextAttention>
  count: number
  blocked: boolean
  advance: () => void
  reset: () => void
}) {
  const info = !count
    ? '暂无待处理'
    : !plan.next
      ? '仅当前任务'
      : plan.restart
        ? '已到最后一条'
        : plan.round.visited.size
          ? '本轮还剩 ' + plan.remaining + ' 条'
          : '逐条查看'
  const label = plan.restart ? '再看一轮' : '下一条'
  return (
    <div className="next-task row">
      <small
        role="status"
        aria-atomic="true"
        className="grow"
        title="本轮每个任务只跳转一次。查看后仍需处理的任务会留在列表里。"
      >
        {info}
      </small>
      {plan.next ? (
        <button
          type="button"
          disabled={blocked}
          aria-keyshortcuts="F8"
          title={label + ' · F8，先看失败和待确认，再看新结果'}
          onClick={advance}
        >
          {label}
          <kbd aria-hidden="true">F8</kbd>
        </button>
      ) : (
        <button type="button" onClick={reset}>
          查看全部
        </button>
      )}
    </div>
  )
}
