import React, { useState } from 'react'
import {
  ArrowLeft,
  Check,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  CornerDownLeft,
  FileCode2,
  FileImage,
  FileJson,
  FileText,
  RefreshCw,
  Search,
  X,
} from 'lucide-react'
import type { Change } from '../shared'
import { CopyText } from './outputs'
import { patchLayout, type PatchRow } from './patch-lines'
import {
  diffOrder,
  lineLabel,
  lastIndex,
  span,
  noteLength,
  noteLimit,
  type Note,
  type Line,
  type ReviewNotes,
} from './review-notes'

export function FileLabel({ path }: { path: string }) {
  const split = path.lastIndexOf('/')
  return (
    <span className="grow file-label" title={path}>
      <span className="ellipsis">{path.slice(split + 1)}</span>
      {split > 0 && <small className="ellipsis">{path.slice(0, split)}</small>}
    </span>
  )
}

// The current filename doubles as the menu button in both review surfaces.
// Native popover dismissal also works inside the full-page review dialog.
export function FileMenu({
  path,
  copy,
  reveal,
}: {
  path: string
  copy: string
  reveal?: React.ReactNode
}) {
  const id = React.useId()
  return (
    <>
      <button
        className="row grow file-menu"
        popoverTarget={id}
        title="文件操作"
        aria-label={'文件操作 · ' + path}
      >
        <FileLabel path={path} />
        <ChevronDown />
      </button>
      <div id={id} className="file-commands" popover="auto" role="group" aria-label="文件操作">
        <div className="file-location">{path}</div>
        <CopyText title={path === copy ? '复制相对路径' : '复制路径'} text={copy} showLabel />
        {reveal}
      </div>
    </>
  )
}

export function FileNote() {
  return (
    <span
      className="file-note-dot"
      role="img"
      aria-label="有未加入草稿的批注"
      title="有未加入草稿的批注"
    />
  )
}

export const changeNames = { A: '新增', M: '修改', D: '删除', '?': '待核对' }

const prose =
  /(?:\.(?:mdx?|markdown|txt|rst)|(?:^|\/)(?:readme|changelog|license|使用说明|说明))$/i
const picture = /\.(?:png|jpe?g|webp|gif)$/i

function FileIcon({ file, className }: { file: Change; className: string }) {
  const Icon = picture.test(file.path)
    ? FileImage
    : prose.test(file.path)
      ? FileText
      : /\.(?:jsonc?|ya?ml|toml)$/i.test(file.path)
        ? FileJson
        : FileCode2
  return <Icon className={className} />
}

export function ChangeKind({ file, compact }: { file: Change; compact?: boolean }) {
  const kind = file.kind
  const label = changeNames[kind]
  const color = { A: 'green', M: 'muted', D: 'red', '?': 'gold' }[kind]
  return compact && kind !== '?' ? (
    <small className={'file-kind ' + color} role="img" title={label} aria-label={label}>
      {kind}
    </small>
  ) : (
    <small className={color}>{label}</small>
  )
}

export function ChangeStats({ plus, minus }: Pick<Change, 'plus' | 'minus'>) {
  if (!plus && !minus) return null
  return (
    <span className="stats">
      {plus > 0 && <span className="green">+{plus}</span>}
      {minus > 0 && <span className="red">−{minus}</span>}
    </span>
  )
}

// A single native dialog keeps the conversation mounted and inert. Reuse
// the same list selection and notebook as the compact preview.
export function ReviewPage({
  file,
  label,
  navigation,
  index,
  tools,
  children,
  close,
  step,
}: {
  file?: Change
  label: React.ReactNode
  navigation: React.ReactNode
  index?: React.ReactNode
  tools?: React.ReactNode
  children: React.ReactNode
  close: () => void
  step: (offset: number) => void
}) {
  const ref = React.useRef<HTMLDialogElement>(null)
  React.useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    // Children run their layout effects while the dialog is still hidden.
    dialog.querySelector('.file.active')?.scrollIntoView({ block: 'nearest' })
    return () => dialog.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className="review-page"
      aria-label="审阅改动"
      onCancel={(e) => {
        if (e.target === e.currentTarget) close()
      }}
      onKeyDown={(e) => {
        if (
          !e.currentTarget.contains(e.target as Node) ||
          e.currentTarget.querySelector('.file-commands:popover-open') ||
          e.defaultPrevented ||
          e.nativeEvent.isComposing ||
          e.metaKey ||
          e.ctrlKey ||
          e.shiftKey ||
          e.altKey ||
          (e.target as HTMLElement).closest('input,textarea,select')
        )
          return
        if (e.key === '/' && index) {
          const search = ref.current?.querySelector<HTMLButtonElement>('.find-file')
          if (search) {
            e.preventDefault()
            search.click()
          }
        }
        if ((e.target as HTMLElement).closest('.change-list,.diff')) return
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault()
          step(e.key === 'ArrowDown' ? 1 : -1)
        }
      }}
    >
      <section className="patch-view">
        <div className="row patch-bar">
          <button className="back-to-thread" title="返回对话 (Esc)" onClick={close}>
            <ArrowLeft /> 返回对话
          </button>
          {file && (
            <>
              <FileIcon file={file} className="patch-icon" />
              {label}
              <ChangeKind file={file} />
              {!file.omitted && file.kind !== '?' && (
                <ChangeStats plus={file.plus} minus={file.minus} />
              )}
            </>
          )}
          <div className="row patch-actions">{navigation}</div>
        </div>
        {children}
        {tools}
      </section>
      {index && (
        <section className="review-index" aria-label="审阅文件列表">
          {index}
        </section>
      )}
    </dialog>
  )
}

type FilesProps = {
  files: Change[]
  active: string
  seen?: string[]
  notes?: readonly Note[]
  select: (path: string) => void
}

// A path lookup jumps to one file. Keep the actual selection, notes, review
// state and delivery scope on the full list until the user chooses a result.
export function ChangeBrowser({
  heading,
  refresh,
  children,
  files,
  active,
  select,
  ...marks
}: FilesProps & {
  heading: React.ReactNode
  refresh: () => void
  children: React.ReactNode
}) {
  const id = React.useId()
  const toggle = React.useRef<HTMLButtonElement>(null)
  const [find, setFind] = useState<{ text: string; path?: string }>()
  const canFind = files.length > 5
  const search = canFind ? find : undefined
  const query = search?.text.trim().replaceAll('\\', '/').toLowerCase()
  const rows = query ? files.filter((f) => f.path.toLowerCase().includes(query)) : files
  const cursor = Math.max(
    0,
    rows.findIndex((f) => f.path === search?.path),
  )
  const focus = React.useRef<'toggle' | 'row'>(undefined)
  React.useLayoutEffect(() => {
    if (!canFind) setFind(undefined)
    if (search || !focus.current) return
    const target =
      focus.current === 'toggle'
        ? toggle.current
        : document.getElementById(id)?.querySelector<HTMLButtonElement>('.file.active')
    focus.current = undefined
    target?.focus({ preventScroll: true })
  }, [canFind, search, id])
  function close(path?: string) {
    if (path) select(path)
    focus.current = path ? 'row' : 'toggle'
    setFind(undefined)
  }
  return (
    <>
      <div className="row path">
        {search ? (
          <>
            <Search className="search-icon" />
            <input
              autoFocus
              className="grow find-change"
              role="combobox"
              aria-label="查找改动文件"
              aria-controls={id}
              aria-expanded="true"
              aria-autocomplete="list"
              aria-activedescendant={rows.length ? id + '-' + cursor : undefined}
              placeholder="文件名或路径"
              value={search.text}
              onChange={(e) => setFind({ text: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === 'Escape') e.stopPropagation()
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                if (e.key === 'Enter' || e.key === 'Escape') {
                  e.preventDefault()
                  if (e.key === 'Escape') close()
                  else if (!e.repeat && rows.length) close(rows[cursor].path)
                } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && rows.length) {
                  e.preventDefault()
                  const next =
                    (cursor + (e.key === 'ArrowUp' ? -1 : 1) + rows.length) % rows.length
                  setFind({ ...search, path: rows[next].path })
                }
              }}
            />
            <small role="status" title="只查找文件，不改变提交范围">
              {rows.length}/{files.length}
            </small>
            <button title="关闭文件查找 (Esc)" onClick={() => close()}>
              <X />
            </button>
          </>
        ) : (
          <>
            {heading}
            {canFind && (
              <button
                className="find-file"
                aria-keyshortcuts="/"
                ref={toggle}
                title="查找改动文件"
                onClick={() => setFind({ text: '', path: active })}
              >
                <Search />
              </button>
            )}
          </>
        )}
        <button onClick={refresh} title="刷新改动">
          <RefreshCw />
        </button>
      </div>
      {children}
      {files.length > 1 && (
        <ChangeList
          {...marks}
          id={id}
          cursor={search ? cursor : undefined}
          files={rows}
          active={active}
          select={search ? close : select}
        />
      )}
    </>
  )
}

const ChangeList = React.memo(function ChangeList({
  files,
  active,
  seen,
  notes,
  select,
  id,
  cursor,
}: FilesProps & { id: string; cursor?: number }) {
  const picking = cursor !== undefined
  const list = React.useRef<HTMLDivElement>(null)
  const reviewed = new Set(seen)
  const noted = new Set(notes?.map((note) => note.file))
  const current = cursor ?? files.findIndex((x) => x.path === active)
  React.useLayoutEffect(() => {
    const node = list.current?.querySelector<HTMLElement>('.file.active')
    if (!node) return
    const reveal = () => node.scrollIntoView({ block: 'nearest' })
    reveal()
    window.addEventListener('resize', reveal)
    return () => window.removeEventListener('resize', reveal)
  }, [active, current, picking])
  return (
    <div
      id={id}
      ref={list}
      className="change-list"
      role={picking ? 'listbox' : 'group'}
      aria-label="变更文件"
      onKeyDown={(e) => {
        if (
          picking ||
          e.altKey ||
          e.ctrlKey ||
          e.metaKey ||
          e.shiftKey ||
          e.nativeEvent.isComposing
        )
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
      {!files.length && <p className="no-file-match">没有匹配的文件</p>}
      {files.map((x, i) => (
        <button
          className={'file ' + (i === current ? 'active' : '')}
          key={x.path}
          id={picking ? id + '-' + i : undefined}
          role={picking ? 'option' : undefined}
          aria-selected={picking ? i === current : undefined}
          aria-current={x.path === active ? 'true' : undefined}
          tabIndex={!picking && i === current ? 0 : -1}
          onClick={() => select(x.path)}
        >
          {reviewed.has(x.key) ? (
            <Check className="green" role="img" aria-label="已看" />
          ) : (
            <FileIcon file={x} className="blue" />
          )}
          <FileLabel path={x.path} />
          {noted.has(x.path) && <FileNote />}
          {x.omitted ? (
            <small>大文件</small>
          ) : picture.test(x.path) ? (
            <small>图片</small>
          ) : (
            <>
              {x.plus > 0 && <span className="stats green">+{x.plus}</span>}
              {x.minus > 0 && <span className="stats red">−{x.minus}</span>}
            </>
          )}
          <ChangeKind file={x} compact />
          {picking && i === current && <CornerDownLeft className="open-match" />}
        </button>
      ))}
    </div>
  )
})

export type Append = (notes: readonly Note[], unchanged: () => boolean) => Promise<string>
type Props = {
  diff: string
  omitted?: boolean
  wide?: boolean
  file?: string
  append?: Append
  multiple?: boolean
  book?: ReviewNotes
  task?: string
  version?: string
}

// The composer changes on every keystroke. Its latest append handler must
// remain current even when the file and all rendered rows stay the same.
export function Diff({ append, ...props }: Props) {
  const { task, file, version } = props
  const entries = props.book?.snapshot()
  const saved = React.useMemo(
    () =>
      (entries || [])
        .filter((n) => n.task === task && n.file === file && n.version === version)
        .sort(diffOrder),
    [entries, task, file, version],
  )
  const latest = React.useRef(append)
  React.useLayoutEffect(() => {
    latest.current = append
  }, [append])
  const appendCurrent = React.useCallback<Append>(
    (message, unchanged) =>
      latest.current?.(message, unchanged) ?? Promise.resolve('暂时无法加入草稿'),
    [],
  )
  return (
    <DiffLines
      key={append ? 'editable' : 'readonly'}
      {...props}
      saved={saved}
      append={append ? appendCurrent : undefined}
    />
  )
}

export function AddNotes({
  notes,
  append,
  notify,
}: {
  notes: readonly Note[]
  append: Append
  notify: (message: string) => void
}) {
  const [checking, setChecking] = useState(false)
  return (
    <button
      className="add-notes"
      aria-label={'将 ' + notes.length + ' 条批注加入草稿'}
      title="按文件和行号顺序追加到当前草稿，保留旧批注，不会发送"
      disabled={checking}
      onClick={async (e) => {
        const button = e.currentTarget
        if (checking) return
        setChecking(true)
        try {
          const message = await append(notes, () => button.isConnected)
          if (message) notify(message)
        } finally {
          setChecking(false)
        }
      }}
    >
      {checking ? '核对中…' : notes.length + ' 条批注加入草稿'}
    </button>
  )
}

// A changed or missing file is never re-anchored using only its line number.
export function OlderNotes({ notes, book }: { notes: readonly Note[]; book: ReviewNotes }) {
  const [copied, setCopied] = useState<Note>()
  const [error, setError] = useState<Note>()
  if (!notes.length) return null
  const copy = async (note: Note) => {
    try {
      await navigator.clipboard.writeText(book.read(note))
      setCopied(note)
      setError(undefined)
    } catch {
      setError(note)
    }
  }
  return (
    <details className="older-notes">
      <summary>文件已变化 · 查看 {notes.length} 条旧批注</summary>
      {notes.map((note) => (
        <section key={JSON.stringify([note.file, note.version, note.line.index])}>
          <div className="row">
            <span className="ellipsis grow" title={note.file}>
              {note.file}
            </span>
            <small>{lineLabel(note.line)}</small>
          </div>
          <textarea readOnly rows={2} value={book.read(note)} aria-label="旧批注内容" />
          <div className="row">
            <small className="grow">
              {error === note ? '可选中文字手动复制' : '未加入草稿 · 仅本次窗口'}
            </small>
            <button onClick={() => void copy(note)}>
              {copied === note ? '已复制' : '复制'}
            </button>
            <button title="放弃旧批注" onClick={() => book.discard(note)}>
              放弃
            </button>
          </div>
        </section>
      ))}
    </details>
  )
}

function LineEditor({
  note,
  jump,
  multiple,
  book,
  append,
  input,
  error,
  setError,
  close,
}: {
  note: Note
  jump?: React.ReactNode
  multiple?: boolean
  book: ReviewNotes
  append: Append
  input: React.RefObject<HTMLTextAreaElement | null>
  error: string
  setError: (message: string) => void
  close: () => void
}) {
  const { line } = note
  const [text, setText] = useState(() => book.read(note))
  React.useLayoutEffect(() => {
    input.current
      ?.closest('.line-editor')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [input, multiple])
  function discard() {
    book.discard(note)
    close()
  }
  const [checking, setChecking] = useState(false)
  const edits = React.useRef(0)
  async function add() {
    const field = input.current
    if (!field || checking || !text.trim() || book.read(note) !== text) return
    const revision = edits.current
    const unchanged = () =>
      field.isConnected &&
      field === input.current &&
      edits.current === revision &&
      book.read(note) === text
    setChecking(true)
    try {
      const message = await append([note], unchanged)
      if (!message) close()
      else if (unchanged()) setError(message)
    } finally {
      setChecking(false)
    }
  }
  return (
    <section className="line-editor">
      <div className="row">
        <small className="grow">{lineLabel(line)}</small>
        {jump}
        <button title="收起批注 · Esc" onClick={close}>
          <ChevronUp />
        </button>
        <button title="取消批注" onClick={discard}>
          {text.trim() ? '放弃' : <X />}
        </button>
      </div>
      <textarea
        ref={input}
        aria-label="行批注"
        placeholder="这里需要怎么改？"
        rows={2}
        value={text}
        maxLength={noteLength}
        onChange={(e) => {
          edits.current++
          if (!book.write(note, e.target.value)) {
            setError('批注未保存，请先处理其他批注')
            return
          }
          setText(e.target.value)
          if (error) setError('')
        }}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
          if (e.key === 'Escape') {
            e.preventDefault()
            close()
          }
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault()
            if (!e.repeat) void add()
          }
        }}
      />
      <div className="row">
        <small className="grow" role="status">
          {error ||
            (text.trim() ? '关窗前请加入草稿 · 不会发送' : '按住 Shift 点另一行可选多行')}
        </small>
        <button className="primary" disabled={!text.trim() || checking} onClick={add}>
          {checking ? '核对中…' : multiple ? '本条加入草稿' : '加入草稿'}
        </button>
      </div>
    </section>
  )
}

function keywords(text: string) {
  return text
    .split(
      /\b(export|function|return|const|let|if|new|class|import|true|false|null|async|await|type)\b/g,
    )
    .map((part, j) => (j % 2 ? <em key={j}>{part}</em> : part))
}

function code(row: PatchRow) {
  const text = row.text.slice(1)
  if (!row.highlight) return keywords(text)
  const [start, end] = row.highlight
  return (
    <>
      {keywords(text.slice(0, start))}
      <mark>{text.slice(start, end)}</mark>
      {keywords(text.slice(end))}
    </>
  )
}

const DiffLines = React.memo(function DiffLines({
  diff,
  wide,
  omitted,
  file,
  append,
  multiple,
  book,
  task,
  version,
  saved,
}: Props & { saved: Note[] }) {
  const { rows, digits } = React.useMemo(
    () => patchLayout(omitted ? '' : diff),
    [diff, omitted],
  )
  const restore = task && file && version ? book?.latest(task, file, version) : undefined
  const [note, setNote] = useState<Note | undefined>(() => (append ? restore : undefined))
  const line = note?.line
  const at = note ? saved.indexOf(note) : -1
  const anchor = React.useRef(restore?.line)
  const noted = React.useMemo(() => {
    const map = new Map<number, Note>()
    for (const item of saved)
      for (let i = item.line.index; i <= lastIndex(item.line); i++) map.set(i, item)
    return map
  }, [saved])
  const [error, setError] = useState('')
  const input = React.useRef<HTMLTextAreaElement>(null)
  function close() {
    setNote(undefined)
    setError('')
  }
  // An external batch can consume this editor while it is open. A user
  // clearing the field, however, should be able to keep typing on this line.
  React.useLayoutEffect(() => {
    if (note && !saved.includes(note) && input.current?.value.trim()) close()
  }, [saved, note])
  function open(target: Line, extend = false) {
    if (!book || !task || !file || !version) return
    if (extend && note) {
      const line = span(diff, anchor.current ?? note.line, target)
      const next = typeof line === 'string' ? undefined : book.resize(note, line)
      if (!next) {
        setError(typeof line === 'string' ? line : '范围内已有其他批注，请分开选择')
        input.current?.focus()
        return
      }
      setNote(next)
    } else {
      const pending = noted.get(target.index)
      if (!pending && book.snapshot().length >= noteLimit) {
        setError('已暂存 ' + noteLimit + ' 条批注，请先加入草稿或放弃一条')
        return
      }
      anchor.current = pending?.line ?? target
      setNote(pending ?? { task, file, version, line: target })
    }
    setError('')
    requestAnimationFrame(() => input.current?.focus())
  }
  if (omitted)
    return (
      <div className="pad">
        <small>{diff}</small>
      </div>
    )
  return (
    <>
      {!note && restore && append && (
        <button className="resume-note" onClick={() => open(restore.line)}>
          继续批注 · {lineLabel(restore.line)}
        </button>
      )}
      {!note && error && (
        <small role="status" className="note-limit">
          {error}
        </small>
      )}
      <div
        className={
          'diff' + (append ? ' can-note' : '') + (file && prose.test(file) ? ' wrap-prose' : '')
        }
      >
        {rows.map((row) => {
          const { text: s, index: i, before, after, hunk } = row
          if (hunk !== undefined)
            return (
              <div key={i} className="hunk" title={s}>
                {hunk}
              </div>
            )
          if (before === undefined && after === undefined)
            return (
              <div className="diff-meta" key={i}>
                {s}
              </div>
            )
          const del = after === undefined,
            added = before === undefined
          const n = after ?? before!
          const numbers = wide
            ? String(before ?? '').padStart(digits) +
              '  ' +
              String(after ?? '').padStart(digits)
            : String(n).padStart(digits)
          const target = { index: i, number: n, deleted: del }
          const owner = noted.get(i)
          const selected = !!line && i >= line.index && i <= lastIndex(line)
          const action = owner
            ? '编辑批注 · ' + lineLabel(owner.line)
            : '批注' + lineLabel(target)
          return (
            <React.Fragment key={i}>
              <div
                className={
                  'patch-line' +
                  (del ? ' removed' : added ? ' added' : '') +
                  (selected ? ' selected-line' : '') +
                  (owner ? (owner.line.index === i ? ' noted-line' : ' noted-range') : '')
                }
              >
                {append ? (
                  <button
                    className="line-number gutter"
                    title={action + ' · 按住 Shift 点另一行，选择连续多行'}
                    aria-label={action}
                    aria-expanded={selected}
                    onClick={(e) => {
                      if (!e.shiftKey && selected && !line?.end && !input.current?.value)
                        close()
                      else open(target, e.shiftKey)
                    }}
                    onKeyDown={(e) => {
                      if (e.shiftKey && e.key === 'Enter' && !e.nativeEvent.isComposing) {
                        e.preventDefault()
                        if (!e.repeat) open(target, true)
                      }
                    }}
                  >
                    {numbers}
                  </button>
                ) : (
                  <span className="gutter">{numbers}</span>
                )}
                <b>{s[0]}</b>
                <code>{code(row)}</code>
              </div>
              {note && lastIndex(note.line) === i && append && book && (
                <LineEditor
                  input={input}
                  note={note}
                  jump={
                    saved.length > 1 &&
                    at >= 0 && (
                      <button
                        className="note-jump"
                        title="下一条批注"
                        aria-label={
                          '下一条批注，当前第 ' + (at + 1) + ' 条，共 ' + saved.length + ' 条'
                        }
                        onClick={() => open(saved[(at + 1) % saved.length].line)}
                      >
                        {at + 1}/{saved.length} <ChevronRight />
                      </button>
                    )
                  }
                  multiple={multiple}
                  book={book}
                  append={append}
                  error={error}
                  setError={setError}
                  close={close}
                />
              )}
            </React.Fragment>
          )
        })}
      </div>
    </>
  )
})
