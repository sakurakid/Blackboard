import React, { useState, useRef, useEffect } from 'react'
import type { OfflineText } from '../shared'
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

export function Reconnect({
  text,
  projects,
  reload,
}: {
  text: string
  projects?: string[]
  reload: () => Promise<void>
}) {
  const pending = useRef(false)
  const [loading, setLoading] = useState(false)
  const [failed, fail] = useState(false)
  const [saved, setSaved] = useState<OfflineText>()
  const view = useRef(0)
  async function load(id?: string) {
    const seq = ++view.current
    const item = await window.desk.savedText(id).catch(() => undefined)
    if (seq === view.current) setSaved(item)
  }
  useEffect(() => {
    void load()
    return () => {
      view.current++
    }
  }, [])
  async function retry() {
    if (pending.current) return
    pending.current = true
    setLoading(true)
    fail(false)
    try {
      await reload()
    } catch {
      await load(saved?.current)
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
          {saved ? '后台保护未就绪' : '工作进程已断开'}
        </h1>
        <p>
          {saved
            ? saved.reason + '已暂停命令。'
            : '上次操作的结果还不能确认，请先核对已写入的文件或其他操作。'}
        </p>
        {!!projects?.length && (
          <div className="offline-projects">
            断开前的「进行中」　<span>{projects.join('、')}</span>
          </div>
        )}
        {text && !saved?.text.includes(text) && (
          <div className="offline-copy">
            <div className="row">
              <strong className="grow">断开前的文字</strong>
              <CopyText text={text} />
            </div>
            <pre tabIndex={0}>{text}</pre>
          </div>
        )}
        {saved && (!!saved.items.length || !!saved.text) && (
          <div className="offline-copy saved-text">
            <div className="row">
              <strong>已保存 · 只读</strong>
              {!!saved.items.length && (
                <select
                  aria-label="查看已保存的任务"
                  disabled={loading}
                  className="grow"
                  value={saved.current}
                  onChange={(e) => void load(e.currentTarget.value)}
                >
                  {saved.items.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </select>
              )}
              {!!saved.text && <CopyText key={saved.current} text={saved.text} />}
            </div>
            <pre key={saved.current} tabIndex={0}>
              {saved.text || '没有已保存的文字'}
            </pre>
          </div>
        )}
        {failed && !saved && (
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
