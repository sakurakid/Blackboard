import React, { useState, useRef } from 'react'
import { CircleAlert, RefreshCw, Copy } from 'lucide-react'
import './reconnect.css'

function CopyText({ text }: { text: string }) {
  const [label, set] = useState('复制文字')
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      set('已复制')
    } catch {
      set('请手动选择文字')
    }
  }
  return (
    <button onClick={copy}>
      <Copy />
      {label}
    </button>
  )
}

export function Reconnect({ text, reload }: { text: string; reload: () => Promise<void> }) {
  const pending = useRef(false)
  const [loading, setLoading] = useState(false)
  const [failed, fail] = useState(false)
  async function retry() {
    if (pending.current) return
    pending.current = true
    setLoading(true)
    fail(false)
    try {
      await reload()
    } catch {
      fail(true)
    } finally {
      setLoading(false)
      pending.current = false
    }
  }
  return (
    <div className="offline">
      <section>
        <h1>
          <CircleAlert className="gold" />
          工作进程已断开
        </h1>
        <p>上次操作的结果还不能确认。旧命令可能仍在运行，请先核对现场。</p>
        {text && (
          <div className="offline-copy">
            <div className="row">
              <strong className="grow">断开前的文字</strong>
              <CopyText text={text} />
            </div>
            <pre tabIndex={0}>{text}</pre>
          </div>
        )}
        {failed && (
          <p className="red" role="alert">
            载入失败。请检查记录文件和磁盘权限，再试一次。
          </p>
        )}
        <div className="row">
          <button className="primary reconnect" disabled={loading} onClick={retry}>
            <RefreshCw className={loading ? 'spin' : ''} />
            {loading ? '正在载入…' : '重新载入记录'}
          </button>
          <small>只恢复已保存的记录，不会重发或重试。</small>
        </div>
      </section>
    </div>
  )
}

export function RecoveredText({ text, dismiss }: { text: string; dismiss: () => void }) {
  return (
    <details className="recovered">
      <summary>查看断开前未恢复的文字 · 仅保留到窗口关闭</summary>
      <pre tabIndex={0}>{text}</pre>
      <div className="row">
        <CopyText text={text} />
        <button onClick={dismiss}>清除这份副本</button>
      </div>
    </details>
  )
}
