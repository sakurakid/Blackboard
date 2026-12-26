import React from 'react'
import type { attentionSummary, nextAttention } from './attention'

export function AttentionBar({
  plan,
  counts,
  blocked,
  advance,
  reset,
}: {
  plan: ReturnType<typeof nextAttention>
  counts: ReturnType<typeof attentionSummary>
  blocked: boolean
  advance: () => void
  reset: () => void
}) {
  const info = !counts.total
    ? '查看全部'
    : !plan.next
      ? '仅当前任务'
      : plan.restart
        ? '已到最后一条'
        : plan.round.visited.size
          ? '本轮还剩 ' + plan.remaining + ' 条'
          : '逐条查看'
  const progress = counts.exact + '。' + info
  const label = plan.restart ? '再看一轮' : '下一条'
  return (
    <div className="next-task row">
      <small
        role="status"
        aria-atomic="true"
        aria-label={progress}
        title={progress + '。本轮每个任务只跳转一次。查看过但仍需处理的任务会留在列表里。'}
      >
        {counts.text}
      </small>
      <span className="advance-slot grow">
        {plan.next ? (
          <button
            type="button"
            disabled={blocked}
            aria-keyshortcuts="F8"
            title={label + ' · F8，先看失败和待确认，再看新结果'}
            onClick={advance}
          >
            {label}
            {!plan.restart && <kbd aria-hidden="true">F8</kbd>}
          </button>
        ) : (
          <button type="button" onClick={reset}>
            查看全部
          </button>
        )}
      </span>
    </div>
  )
}
