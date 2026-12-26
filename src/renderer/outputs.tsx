import React, { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, Check, Copy, FolderOpen, Package, X } from 'lucide-react'
import type { OutputResult } from '../shared'
import type { Components } from 'react-markdown'
import { PackagePreview } from './package-preview'
import { lineOf, relativeOutput } from './output-links'
import { mayHaveMath, optionalModule, plainReply } from './formatting'
import './outputs.css'

const markdown = optionalModule(() => import('./markdown'))
const formulas = optionalModule(() => import('./math'))

export function CopyText({ title, text }: { title: string; text: string | (() => string) }) {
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
      className={status === '复制失败' ? 'copy-failed' : undefined}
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
    </button>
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
  text,
  runId,
  navigate,
}: {
  text: string
  runId: string
  navigate?: (href: string) => void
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
            onClick={() => navigate(href)}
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
  intent?: 'open' | 'reveal'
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

function TextPreview({ text, line }: { text: string; line?: number }) {
  const mark = useRef<HTMLElement>(null)
  React.useEffect(() => {
    mark.current?.scrollIntoView({ block: 'center' })
  }, [line])
  if (!line) return <pre tabIndex={0}>{text}</pre>
  const lines = text.split('\n')
  if (line > lines.length) return <pre tabIndex={0}>{text}</pre>
  return (
    <pre tabIndex={0}>
      {lines.slice(0, line - 1).join('\n')}
      {line > 1 && '\n'}
      <mark ref={mark}>{lines[line - 1] || ' '}</mark>
      {line < lines.length && '\n'}
      {lines.slice(line).join('\n')}
    </pre>
  )
}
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
  const [copied, setCopied] = useState(false)
  const [size, resize] = useState('')
  const [history, setHistory] = useState([{ file: initialFile, value: initialTarget }])
  const { file, value } = history.at(-1)!
  const [source, setSource] = useState(!!lineOf(initialTarget))
  const markdown = file.kind === 'text' && /\.(md|markdown|mdx)$/i.test(file.name)
  const navigating = useRef(false)
  const navigate = React.useCallback(
    async (href: string) => {
      if (navigating.current) return
      navigating.current = true
      fail('')
      try {
        const next = relativeOutput(href, file.relative)
        const target = await window.desk.output(id, next)
        if ('name' in target) {
          setCopied(false)
          setSource(!!lineOf(next))
          setHistory((prev) => [...prev.slice(-9), { file: target, value: next }])
        }
      } catch (error) {
        fail(failure(error))
      } finally {
        navigating.current = false
      }
    },
    [id, file.relative],
  )
  React.useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  const image = file.kind === 'image'
  const line = !image ? lineOf(value) : undefined
  const copy = async () => {
    if (file.kind !== 'text') return
    try {
      await navigator.clipboard.writeText(file.content)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      fail('无法复制，请选中内容后手动复制')
    }
  }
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
        {history.length > 1 && (
          <button
            type="button"
            title="返回上一份文件"
            onClick={() => {
              if (navigating.current) return
              setHistory((prev) => prev.slice(0, -1))
              setSource(false)
              setCopied(false)
              resize('')
              fail('')
            }}
          >
            <ArrowLeft />
          </button>
        )}
        {file.kind === 'package' && <Package aria-hidden="true" />}
        <b className="ellipsis grow" title={file.name}>
          {file.kind === 'package' ? '本地文件' : file.name}
        </b>
        {line && source && <small>第 {line} 行</small>}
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
          <button type="button" title={copied ? '已复制' : '复制内容'} onClick={copy}>
            {copied ? <Check /> : <Copy />}
          </button>
        )}
        {file.kind !== 'package' && (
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
      {error && (
        <div className="output-error" role="alert">
          {error}
        </div>
      )}
      {file.kind === 'package' ? (
        <PackagePreview key={value} id={id} value={value} initial={file} />
      ) : image ? (
        <img
          alt={file.name}
          src={file.content}
          onError={() => fail('无法显示这张图片')}
          onLoad={({ currentTarget }) =>
            resize(currentTarget.naturalWidth + ' × ' + currentTarget.naturalHeight)
          }
        />
      ) : markdown && !source ? (
        <Rich key={value} text={file.content} runId={id} navigate={navigate} />
      ) : (
        <TextPreview key={value} text={file.content} line={line} />
      )}
    </dialog>
  )
}

export function OutputLink({ id, value, intent = 'open', title, className, children }: Props) {
  const [file, preview] = useState<Preview>()
  const [error, fail] = useState('')
  const busy = useRef(false)
  React.useEffect(() => {
    if (!error) return
    const clear = () => fail('')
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
    fail('')
    try {
      const result = await window.desk.output(id, value, intent)
      if ('name' in result) preview(result)
    } catch (e) {
      fail(failure(e))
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
            {error}
          </div>,
          document.body,
        )}
    </>
  )
}
