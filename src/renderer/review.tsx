import React, { useState } from 'react'
import { Check, FileCode2, X } from 'lucide-react'
import type { Change } from '../shared'

export function FileLabel({ path }: { path: string }) {
  const split = path.lastIndexOf('/')
  return (
    <span className="grow file-label" title={path}>
      <span className="ellipsis">{path.slice(split + 1)}</span>
      {split > 0 && <small className="ellipsis">{path.slice(0, split)}</small>}
    </span>
  )
}

export const ChangeList = React.memo(function ChangeList({
  files,
  active,
  seen,
  select,
}: {
  files: Change[]
  active: string
  seen?: string[]
  select: (path: string) => void
}) {
  const list = React.useRef<HTMLDivElement>(null)
  const reviewed = new Set(seen)
  const current = files.findIndex((x) => x.path === active)
  React.useLayoutEffect(() => {
    const node = list.current?.querySelector<HTMLElement>('.file.active')
    if (!node) return
    const reveal = () => node.scrollIntoView({ block: 'nearest' })
    reveal()
    window.addEventListener('resize', reveal)
    return () => window.removeEventListener('resize', reveal)
  }, [active, current])
  return (
    <div
      ref={list}
      className="change-list"
      role="group"
      aria-label="变更文件"
      onKeyDown={(e) => {
        if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.nativeEvent.isComposing)
          return
        const row = (
          {
            ArrowUp: (current + files.length - 1) % files.length,
            ArrowDown: (current + 1) % files.length,
            Home: 0,
            End: files.length - 1,
          } as Record<string, number>
        )[e.key]
        if (typeof row !== 'number') return
        e.preventDefault()
        select(files[row].path)
        e.currentTarget
          .querySelectorAll<HTMLButtonElement>('.file')
          [row]?.focus({ preventScroll: true })
      }}
    >
      {files.map((x, i) => (
        <button
          className={'file ' + (i === current ? 'active' : '')}
          key={x.path}
          aria-current={i === current ? 'true' : undefined}
          tabIndex={i === current ? 0 : -1}
          onClick={() => select(x.path)}
        >
          {reviewed.has(x.key) ? (
            <Check className="green" role="img" aria-label="已看" />
          ) : (
            <FileCode2 className="blue" />
          )}
          <FileLabel path={x.path} />
          {x.omitted ? (
            <small>大文件</small>
          ) : /\.(?:png|jpe?g|webp|gif)$/i.test(x.path) ? (
            <small>图片</small>
          ) : (
            <>
              <span className="stats green">+{x.plus}</span>
              <span className="stats red">−{x.minus}</span>
            </>
          )}
          <small className={x.kind === 'A' ? 'green' : 'gold'}>
            {{ A: '新增', M: '修改', D: '删除', '?': '待核对' }[x.kind]}
          </small>
        </button>
      ))}
    </div>
  )
})

type Line = { index: number; label: string; number: number }
type Append = (instruction: string) => boolean
type Props = {
  diff: string
  omitted?: boolean
  file?: string
  append?: Append
}

// The composer changes on every keystroke. Its latest append handler must
// remain current even when the file and all rendered rows stay the same.
export function Diff({ append, ...props }: Props) {
  const latest = React.useRef(append)
  React.useLayoutEffect(() => {
    latest.current = append
  }, [append])
  const appendCurrent = React.useCallback<Append>(
    (message) => latest.current?.(message) ?? false,
    [],
  )
  return (
    <DiffLines
      key={append ? 'editable' : 'readonly'}
      {...props}
      append={append ? appendCurrent : undefined}
    />
  )
}

function LineEditor({
  line,
  file,
  append,
  input,
  error,
  setError,
  cancel,
}: {
  line: Line
  file: string
  append: Append
  input: React.RefObject<HTMLTextAreaElement | null>
  error: string
  setError: (message: string) => void
  cancel: () => void
}) {
  const { label } = line
  const [text, setText] = useState('')
  function add() {
    if (!text.trim()) return
    if (
      append(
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
  return (
    <section className="line-editor">
      <div className="row">
        <small className="grow">{label}</small>
        <button title="取消批注" onClick={cancel}>
          <X />
        </button>
      </div>
      <textarea
        ref={input}
        autoFocus
        aria-label="行批注"
        placeholder="这里需要怎么改？"
        rows={2}
        value={text}
        maxLength={3000}
        onChange={(e) => {
          setText(e.target.value)
          if (error) setError('')
        }}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
          if (e.key === 'Escape') {
            e.preventDefault()
            cancel()
          }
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
  )
}

const DiffLines = React.memo(function DiffLines({ diff, omitted, file, append }: Props) {
  const [line, setLine] = useState<Line>()
  const [error, setError] = useState('')
  const input = React.useRef<HTMLTextAreaElement>(null)
  function cancel() {
    setLine(undefined)
    setError('')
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
                  aria-label={'批注' + label}
                  aria-expanded={selected}
                  onClick={() => {
                    if (selected) {
                      if (!input.current?.value) cancel()
                      return
                    }
                    if (input.current?.value) {
                      setError('请先加入草稿或取消这条批注')
                      return
                    }
                    setLine({ index: i, label, number: n })
                    setError('')
                  }}
                >
                  {n}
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
            {selected && append && file && (
              <LineEditor
                input={input}
                line={line}
                file={file}
                append={append}
                error={error}
                setError={setError}
                cancel={cancel}
              />
            )}
          </React.Fragment>
        )
      })}
    </div>
  )
})
