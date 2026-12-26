import React, { useState } from 'react'
import { Plus, X } from 'lucide-react'

type Line = { index: number; label: string; number: number }
export function Diff({
  diff,
  omitted,
  file,
  append,
}: {
  diff: string
  omitted?: boolean
  file?: string
  append?: (instruction: string) => boolean
}) {
  const [line, setLine] = useState<Line>()
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  function cancel() {
    setLine(undefined)
    setText('')
    setError('')
  }
  function add() {
    if (!file || !line || !text.trim()) return
    if (
      append?.(
        `请修改 ` +
          file +
          ':' +
          line.number +
          (line.label.startsWith('旧版') ? '（旧版已删除行）' : '') +
          '，' +
          text.trim(),
      )
    )
      cancel()
    else setError('草稿过长，请先缩短内容')
  }
  if (omitted)
    return (
      <div className="pad">
        <small>{diff}</small>
      </div>
    )
  let current = 0,
    old = 0,
    inHunk = false
  return (
    <div className={'diff' + (append ? ' can-note' : '')}>
      {diff.split('\n').map((s, i) => {
        const pos = s.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/)
        if (pos) {
          current = Number(pos[2])
          old = Number(pos[1])
          inHunk = true
          return (
            <div key={i} className="hunk">
              {s}
            </div>
          )
        }
        if (
          !s ||
          (!inHunk &&
            /^(new file mode |deleted file mode |diff --git|index |--- |\+\+\+ |Index:|===)/.test(
              s,
            ))
        )
          return null
        if (!inHunk || !/^[-+ ]/.test(s))
          return (
            <div className="diff-meta" key={i}>
              {s}
            </div>
          )
        const del = s[0] === '-',
          added = s[0] === '+'
        const n = del ? old : current
        if (!del) current++
        if (!added) old++
        const label = (del ? '旧版第 ' : '第 ') + n + ' 行' + (del ? '（已删除）' : '')
        const selected = line?.index === i
        return (
          <React.Fragment key={i}>
            <div
              className={
                (del ? 'removed' : added ? 'added' : '') + (selected ? ' selected-line' : '')
              }
            >
              {append ? (
                <button
                  className="line-number"
                  title={'批注' + label}
                  aria-expanded={selected}
                  onClick={() => {
                    if (selected) {
                      if (!text) cancel()
                      return
                    }
                    if (text) {
                      setError('请先加入草稿或取消这条批注')
                      return
                    }
                    setLine({ index: i, label, number: n })
                    setError('')
                  }}
                >
                  <span>{n}</span>
                  <Plus />
                </button>
              ) : (
                <span>{n || ''}</span>
              )}
              <b>{s[0]}</b>
              <code>
                {s
                  .slice(1)
                  .split(
                    /\b(export|function|return|const|let|if|new|class|import|true|false|null|async|await|type)\b/g,
                  )
                  .map((part, j) => (j % 2 ? <em key={j}>{part}</em> : part))}
              </code>
            </div>
            {selected && (
              <section className="line-editor">
                <div className="row">
                  <small className="grow">{label}</small>
                  <button title="取消批注" onClick={cancel}>
                    <X />
                  </button>
                </div>
                <textarea
                  autoFocus
                  aria-label="行批注"
                  placeholder="这里需要怎么改？"
                  rows={2}
                  value={text}
                  maxLength={3000}
                  onChange={(e) => {
                    setText(e.target.value)
                    setError('')
                  }}
                  onKeyDown={(e) => {
                    e.stopPropagation()
                    if (e.nativeEvent.isComposing) return
                    if (e.key === 'Escape') cancel()
                    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                      e.preventDefault()
                      add()
                    }
                  }}
                />
                <div className="row">
                  <small className="grow">{error || '仅追加，不发送'}</small>
                  <button className="primary" disabled={!text.trim()} onClick={add}>
                    加入草稿
                  </button>
                </div>
              </section>
            )}
          </React.Fragment>
        )
      })}
    </div>
  )
}
