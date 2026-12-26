import { useEffect, useState } from 'react'
import { CircleAlert, Copy, RefreshCw } from 'lucide-react'
import type { Act } from './pickers'

export function SaveNotice({
  reason,
  busy,
  act,
  restored,
}: {
  reason: string
  busy: boolean
  act: Act
  restored: () => void
}) {
  const [attempted, setAttempted] = useState(false)
  const [feedback, setFeedback] = useState('')
  useEffect(() => {
    if (!feedback) return
    const timer = setTimeout(() => setFeedback(''), 3200)
    return () => clearTimeout(timer)
  }, [feedback])
  async function copy() {
    try {
      const text = await window.desk.pendingText()
      if (!text) return setFeedback('暂无可复制的文字')
      await navigator.clipboard.writeText(text)
      setFeedback('已复制')
    } catch {
      setFeedback('复制失败，请手动选择文字')
    }
  }
  async function retry() {
    const next = await act({ action: 'retrySave' })
    if (!next) return
    if (next.saveIssue) setAttempted(true)
    else restored()
  }
  return (
    <div className="save-notice">
      <div role="alert">
        <CircleAlert />
        <div>
          <b>{attempted ? '记录仍未保存' : '有记录尚未保存'}</b>
          <span>{reason}</span>
        </div>
      </div>
      <div className="save-actions">
        <button
          onClick={copy}
          title="复制待保存任务的本轮文字和草稿，不含图片和文件"
          aria-label="复制待存文本"
        >
          <Copy />
          <span aria-live="polite">{feedback || '复制文本'}</span>
        </button>
        <button onClick={retry} disabled={busy} title="只保存本地记录，不重新调用模型">
          <RefreshCw />
          重试保存
        </button>
      </div>
    </div>
  )
}
