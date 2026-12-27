import React, { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowLeft,
  Check,
  CircleAlert,
  Copy,
  FolderOpen,
  Package,
  RefreshCw,
  X,
} from 'lucide-react'
import type { OutputResult } from '../shared'
import type { Components } from 'react-markdown'
import { PackagePreview } from './package-preview'
import { lineOf, lineRange, relativeOutput } from './output-links'
import { mayHaveMath, optionalModule, plainReply } from './formatting'
import './outputs.css'

const markdown = optionalModule(() => import('./markdown'))
const formulas = optionalModule(() => import('./math'))

export function CopyText({
  title,
  text,
  showLabel,
}: {
  title: string
  text: string | (() => string)
  showLabel?: boolean
}) {
  const [status, set] = useState<'已复制' | '复制失败' | ''>('')
  React.useEffect(() => {
    if (!status) return
    const timer = window.setTimeout(() => set(''), status === '已复制' ? 1600 : 4000)
    return () => window.clearTimeout(timer)
  }, [status])
  const label = status === '复制失败' ? '复制失败，请选中文字后手动复制' : status || title
  return (
    <button
      type="button"
      className={status === '复制失败' && !showLabel ? 'copy-failed' : undefined}
      title={label}
      aria-label={label}
      aria-live="polite"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(typeof text === 'string' ? text : text())
          set('已复制')
        } catch {
          set('复制失败')
        }
      }}
    >
      {status === '已复制' ? <Check /> : <Copy />}
      {showLabel && label}
    </button>
  )
}

export function PreviewImage({ src: key, name }: { src: string; name: string }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [src, setSrc] = useState('')
  const [failed, fail] = useState(false)
  React.useEffect(() => {
    let active = true
    if (key.startsWith('data:image/')) setSrc(key)
    else
      window.desk
        .image(key)
        .then((data) => {
          if (active) setSrc(data)
        })
        .catch(() => {
          if (active) fail(true)
        })
    return () => {
      active = false
    }
  }, [key])
  if (failed) return <small>无法显示图片 · {name}</small>
  if (!src) return <div className="loading-image" />
  return (
    <>
      <button
        className="thumbnail"
        title={'放大查看 ' + name}
        onClick={() => ref.current?.showModal()}
      >
        <img alt={name} src={src} onError={() => fail(true)} />
      </button>
      <dialog className="lightbox" ref={ref} onClick={() => ref.current?.close()}>
        <img alt={name} src={src} />
        <button aria-label="关闭图片">
          <X />
        </button>
      </dialog>
    </>
  )
}

function Snippet({ children }: { children: React.ReactNode }) {
  const ref = React.useRef<HTMLPreElement>(null)
  return (
    <div className="code-block">
      <CopyText title="复制代码" text={() => ref.current?.textContent || ''} />
      <pre ref={ref}>{children}</pre>
    </div>
  )
}
export const Rich = React.memo(function Rich({
  task,
  text,
  runId,
  navigate,
}: {
  task?: string
  text: string
  runId: string
  navigate?: (href: string, from: HTMLButtonElement) => void
}) {
  const components = React.useMemo<Components>(
    () => ({
      a: ({ children, href }) =>
        !href ? (
          <span>{children}</span>
        ) : navigate ? (
          <button
            type="button"
            className="output-link"
            title={href}
            onClick={(event) => navigate(href, event.currentTarget)}
          >
            {children || href}
          </button>
        ) : (
          <OutputLink id={runId} value={href}>
            {children || href}
          </OutputLink>
        ),
      // A linked thumbnail takes the outer destination. Never load a remote image.
      img: ({ alt }) => <span>{alt || '图片'}</span>,
      pre: ({ children }) => <Snippet>{children}</Snippet>,
    }),
    [runId, navigate],
  )
  const plain = plainReply(text)
  const math = !plain && mayHaveMath(text)
  const [failed, setFailed] = useState(false)
  const [, repaint] = React.useReducer((i) => i + 1, 0)
  const Formatted = markdown.current()?.Formatted
  const ready = plain || (!!Formatted && (!math || !!formulas.current()))
  React.useEffect(() => {
    if (ready) return
    let active = true
    setFailed(false)
    Promise.all([markdown.get(), math ? formulas.get() : undefined]).then(
      () => {
        if (active) repaint()
      },
      () => {
        if (active) setFailed(true)
      },
    )
    return () => {
      active = false
    }
  }, [ready, math])
  return (
    <div className="prose">
      {plain ? (
        <p>{text}</p>
      ) : ready && Formatted ? (
        <Formatted
          text={text}
          recent={task ? { task, run: runId } : undefined}
          components={components}
          formula={math ? formulas.current() : undefined}
        />
      ) : (
        <>
          <p className="raw-reply">{text}</p>
          {/* Chromium caches a rejected module URL for this document. Reload only
              the renderer, leaving drafts and active tasks in the worker. */}
          {failed && (
            <button onClick={() => window.desk.reloadView()}>排版不可用，重新加载窗口</button>
          )}
        </>
      )}
    </div>
  )
})

type Props = {
  id: string
  value: string
  intent?: 'open' | 'reveal' | 'preview' | 'info'
  children: React.ReactNode
  title?: string
  className?: string
}
type Preview = Extract<OutputResult, { name: string }>

function failure(e: unknown) {
  return (
    (e instanceof Error ? e.message : '').split('Error: ').at(-1)?.slice(0, 160) ||
    '无法打开，请检查地址'
  )
}

function TextPreview({ text, range }: { text: string; range?: ReturnType<typeof lineRange> }) {
  const mark = useRef<HTMLElement>(null)
  React.useEffect(() => {
    mark.current?.scrollIntoView({ block: 'center' })
  }, [range, text])
  return (
    <pre tabIndex={0}>
      {range ? (
        <>
          {text.slice(0, range.start)}
          <mark ref={mark}>{text.slice(range.start, range.end)}</mark>
          {text.slice(range.end)}
        </>
      ) : (
        text
      )}
    </pre>
  )
}

// Only a rendered Markdown document can have outgoing preview links. Keep
// its location, not a stack of document bodies that may already be obsolete.
type Place = { value: string; relative: string; version: string; top: number; link: number }
type Page = {
  value: string
  file: Preview | { kind: 'unavailable'; relative: string; name: string }
}
const notCopied = '内容已变，未复制。请核对新版后重试。'

function FilePreview({
  id,
  value: initialTarget,
  file: initialFile,
  close,
}: {
  id: string
  value: string
  file: Preview
  close: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const [error, fail] = useState('')
  const [notice, inform] = useState('')
  const [copied, setCopied] = useState(false)
  const [size, resize] = useState('')
  const [{ file, value }, setPage] = useState<Page>({ file: initialFile, value: initialTarget })
  const [history, setHistory] = useState<Place[]>([])
  const [source, setSource] = useState(!!lineOf(initialTarget))
  const markdown = file.kind === 'text' && /\.(md|markdown|mdx)$/i.test(file.name)
  const reading = useRef(false)
  const restore = useRef<Place | undefined>(undefined)
  const navigate = React.useCallback(
    async (href: string, from: HTMLButtonElement) => {
      if (reading.current || file.kind !== 'text') return
      reading.current = true
      fail('')
      try {
        const next = relativeOutput(href, file.relative)
        const target = await window.desk.output(id, next)
        const parent = from.closest<HTMLElement>('.prose')
        if (parent && ref.current?.open && 'name' in target) {
          const link = Array.from(parent.querySelectorAll('.output-link')).indexOf(from)
          const place = {
            value,
            relative: file.relative,
            version: file.version,
            top: parent.scrollTop,
            link,
          }
          setHistory((prev) => [...prev.slice(-8), place])
          setPage({ file: target, value: next })
          setSource(!!lineOf(next))
          setCopied(false)
          resize('')
          inform('')
        }
      } catch (error) {
        fail(failure(error))
      } finally {
        reading.current = false
      }
    },
    [id, value, file],
  )
  React.useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  React.useLayoutEffect(() => {
    const place = restore.current
    restore.current = undefined
    const doc = ref.current?.querySelector<HTMLElement>(':scope > .prose')
    if (!doc || !place) return
    doc.scrollTop = place.top
    doc
      .querySelectorAll<HTMLButtonElement>('.output-link')
      [place.link]?.focus({ preventScroll: true })
  }, [file, value])
  React.useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [copied])

  async function reread(action: 'copy' | 'refresh' | 'back') {
    if (reading.current) return
    const place = action === 'back' ? history.at(-1) : undefined
    const path = place?.value ?? value
    const relative = place?.relative ?? file.relative
    const version = place?.version ?? (file.kind !== 'unavailable' ? file.version : undefined)
    reading.current = true
    setCopied(false)
    fail('')
    inform('')
    try {
      const next = await window.desk.output(id, path, 'preview')
      if (!ref.current?.open) return
      if ((next.kind !== 'text' && next.kind !== 'image') || next.relative !== relative)
        throw Error('文件路径已变化，请重新打开')
      const changed = version !== next.version
      if (place || changed) {
        if (place && !changed) restore.current = place
        setPage({ file: next, value: path })
        resize('')
        if (place) setSource(false)
        if (version && changed) inform(action === 'copy' ? notCopied : '内容已变，已显示新版')
      } else if (action === 'copy' && next.kind === 'text') {
        try {
          await navigator.clipboard.writeText(next.content)
          setCopied(true)
        } catch {
          fail('未复制，请选中文字后手动复制')
        }
      } else if (action === 'refresh') inform('内容未变')
    } catch (e) {
      if (!ref.current?.open) return
      if (place) setSource(false)
      setPage({
        value: path,
        file: { kind: 'unavailable', relative, name: relative.split('/').at(-1)! },
      })
      resize('')
      fail((action === 'copy' ? '未复制。' : '') + failure(e))
    } finally {
      if (place) setHistory((prev) => prev.slice(0, -1))
      reading.current = false
    }
  }

  const line = file.kind === 'text' && source ? lineOf(value) : undefined
  const text = file.kind === 'text' ? file.content : ''
  const range = React.useMemo(() => (line ? lineRange(text, line) : undefined), [text, line])
  const directory = file.relative.slice(0, -file.name.length)
  const hint = line && text && !range ? '找不到第 ' + line + ' 行，已显示全文' : ''
  const message =
    notice === notCopied ? [notice, hint].filter(Boolean).join(' ') : hint || notice
  return (
    <dialog
      ref={ref}
      className={'output-preview' + (file.kind === 'package' ? ' package-preview' : '')}
      aria-label={file.name}
      onCancel={close}
      onKeyDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation()
        if (e.target === e.currentTarget) close()
      }}
    >
      <header className="row">
        {!!history.length && (
          <button
            type="button"
            className="preview-back"
            title="返回上一份文件"
            onClick={() => void reread('back')}
          >
            <ArrowLeft />
          </button>
        )}
        {file.kind === 'package' ? (
          <>
            <Package aria-hidden="true" />
            <b className="ellipsis grow" title={file.name}>
              本地文件
            </b>
          </>
        ) : (
          <div className="preview-location grow" title={file.relative}>
            {directory && (
              <span className="ellipsis">
                <bdi dir="ltr">{directory}</bdi>
              </span>
            )}
            <b className="ellipsis">{file.name}</b>
          </div>
        )}
        {line && range && <small>第 {line} 行</small>}
        {size && <small>{size}</small>}
        {markdown && (
          <button
            type="button"
            title={source ? '预览文档' : '查看原文'}
            onClick={() => setSource((v) => !v)}
          >
            {source ? '预览' : '原文'}
          </button>
        )}
        {file.kind === 'text' && (
          <button
            type="button"
            title={copied ? '已复制' : markdown ? '复制 Markdown 原文' : '复制内容'}
            className={notice === notCopied ? 'retry-copy' : undefined}
            disabled={!text}
            onClick={() => void reread('copy')}
          >
            {copied ? <Check /> : <Copy />}
          </button>
        )}
        {file.kind !== 'package' && (
          <button type="button" title="刷新预览" onClick={() => void reread('refresh')}>
            <RefreshCw />
          </button>
        )}
        {file.kind !== 'package' && file.kind !== 'unavailable' && (
          <button
            type="button"
            title="在文件夹中显示"
            onClick={() =>
              window.desk.output(id, value, 'reveal').catch((e) => fail(failure(e)))
            }
          >
            <FolderOpen />
          </button>
        )}
        <button type="button" title="关闭预览" onClick={close}>
          <X />
        </button>
      </header>
      {error ? (
        <div className="output-error" role="alert">
          {error}
        </div>
      ) : (
        message && (
          <div
            className={'preview-notice row' + (notice === notCopied ? ' warn' : '')}
            role="status"
          >
            {notice === notCopied && <CircleAlert />}
            {message}
          </div>
        )
      )}
      {file.kind === 'package' ? (
        <PackagePreview key={value} id={id} value={value} initial={file} />
      ) : file.kind === 'image' ? (
        <img
          key={file.version}
          alt={file.name}
          src={file.content}
          onError={() => fail('无法显示这张图片')}
          onLoad={({ currentTarget }) =>
            resize(currentTarget.naturalWidth + ' × ' + currentTarget.naturalHeight)
          }
        />
      ) : file.kind === 'unavailable' ? null : !text ? (
        <div className="preview-notice">文件为空</div>
      ) : markdown && !source ? (
        <Rich key={file.version} text={text} runId={id} navigate={navigate} />
      ) : (
        <TextPreview key={file.version} text={text} range={range} />
      )}
    </dialog>
  )
}

export function OutputLink({ id, value, intent = 'open', title, className, children }: Props) {
  const [file, preview] = useState<Preview>()
  const [error, fail] = useState<{ message: string; root: Element }>()
  const busy = useRef(false)
  React.useEffect(() => {
    if (!error) return
    const clear = () => fail(undefined)
    const timer = setTimeout(clear, 4000)
    document.addEventListener('pointerdown', clear, true)
    document.addEventListener('keydown', clear, true)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('pointerdown', clear, true)
      document.removeEventListener('keydown', clear, true)
    }
  }, [error])
  const open = async (event: React.MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    if (busy.current) return
    busy.current = true
    const root = event.currentTarget.closest('dialog') || document.body
    fail(undefined)
    try {
      const result = await window.desk.output(id, value, intent)
      if ('name' in result) preview(result)
    } catch (e) {
      fail({ message: failure(e), root })
    } finally {
      busy.current = false
    }
  }
  return (
    <>
      <button
        type="button"
        className={['output-link', className].filter(Boolean).join(' ')}
        title={title || value}
        onClick={open}
      >
        {children}
      </button>
      {file &&
        createPortal(
          <FilePreview id={id} value={value} file={file} close={() => preview(undefined)} />,
          document.body,
        )}
      {error &&
        createPortal(
          <div role="alert" className="output-error">
            {error.message}
          </div>,
          error.root,
        )}
    </>
  )
}
