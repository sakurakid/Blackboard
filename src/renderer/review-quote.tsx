import React, { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, Quote, X } from 'lucide-react'
import type { Detail, MessageQuote } from '../shared'
import './review-quote.css'

export type ChooseQuote = (step: string, text: string) => void
export const Quoting = React.createContext<ChooseQuote | 'held' | undefined>(undefined)

export function selectedOpinion(discussion = false) {
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return
  const range = selection.getRangeAt(0)
  const node = range.commonAncestorContainer
  const prose = (node instanceof Element ? node : node.parentElement)?.closest('.answer .prose')
  const message = prose?.closest<HTMLElement>('.stream .message')
  const id = discussion ? message?.dataset.discussion : message?.dataset.review
  if (!id || !prose || prose.closest('.excerpt')) return
  for (const control of prose.querySelectorAll('button:not(.output-link), input, math')) {
    if (range.intersectsNode(control)) return
  }
  const text = selection.toString().trim()
  if (text) return { id, text, range, prose }
}

export function QuoteButton({ id }: { id: string }) {
  const choose = React.useContext(Quoting)
  if (!choose) return null
  return (
    <button
      title={choose === 'held' ? '先移除输入框中的引用' : '引用这条意见 · 也可选中文字按 R'}
      className="quote-opinion"
      aria-label="引用这条意见"
      disabled={choose === 'held'}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        if (choose === 'held') return
        const part = selectedOpinion()
        const prose = e.currentTarget
          .closest('.message')
          ?.querySelector<HTMLElement>('.answer .prose')
        if (part?.id === id) choose(id, part.text)
        else if (prose) choose(id, prose.innerText)
      }}
    >
      <Quote />
      引用
    </button>
  )
}

// One listener for the active conversation. The user's native selection and
// clipboard shortcuts remain untouched until they explicitly choose Quote.
export function QuoteSelection({
  choose,
  discussion,
  replace,
}: {
  choose: ChooseQuote
  discussion?: boolean
  replace?: boolean
}) {
  const [spot, setSpot] = useState<{ left: number; top: number }>()
  useEffect(() => {
    let frame = 0
    let dragging = false
    let tracking = false
    function hide() {
      cancelAnimationFrame(frame)
      tracking = false
      setSpot(undefined)
    }
    function position() {
      if (!tracking) return
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const part = selectedOpinion(discussion)
        if (!part) return hide()
        const bounds = part.prose.closest('.stream')!.getBoundingClientRect()
        const rect = part.range.getBoundingClientRect()
        if (!rect.height || rect.bottom <= bounds.top || rect.top >= bounds.bottom) {
          setSpot(undefined)
          return
        }
        const width = replace ? 112 : 80
        const left = Math.min(
          bounds.right - width - 8,
          Math.max(bounds.left + 6, rect.left + (rect.width - width) / 2),
        )
        const top =
          rect.top - 39 >= bounds.top
            ? rect.top - 39
            : Math.min(bounds.bottom - 37, rect.bottom + 6)
        setSpot({ left, top })
      })
    }
    function move() {
      if (dragging || window.getSelection()?.isCollapsed) return hide()
      tracking = true
      position()
    }
    function down(e: PointerEvent) {
      if ((e.target as Element)?.closest?.('.quote-selected')) return
      dragging = true
      hide()
    }
    function up() {
      dragging = false
      move()
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') hide()
    }
    document.addEventListener('selectionchange', move)
    window.addEventListener('pointerdown', down)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    window.addEventListener('scroll', position, true)
    window.addEventListener('resize', position)
    window.addEventListener('keydown', escape)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('selectionchange', move)
      window.removeEventListener('pointerdown', down)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      window.removeEventListener('scroll', position, true)
      window.removeEventListener('resize', position)
      window.removeEventListener('keydown', escape)
    }
  }, [discussion, replace])
  return (
    spot &&
    createPortal(
      <button
        className="quote-selected"
        style={spot}
        title={replace ? '用选中文字替换引用 · R' : '引用选中文字 · R'}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          const part = selectedOpinion(discussion)
          setSpot(undefined)
          if (part) choose(part.id, part.text)
        }}
      >
        <Quote />
        {replace ? '替换引用' : '引用'}
        <kbd>R</kbd>
      </button>,
      document.body,
    )
  )
}

export function Opinion({
  quote,
  status,
  remove,
}: {
  quote: MessageQuote
  status?: Detail['quoteStatus']
  remove?: () => void
}) {
  const [open, setOpen] = useState(false)
  const state = remove ? status : quote.stale ? 'stale' : 'current'
  const warning =
    state === 'current'
      ? ''
      : state === 'stale'
        ? '旧版'
        : quote.discussion
          ? '来源未确认'
          : '版本未确认'
  return (
    <div className={'opinion' + (open ? ' open' : '')}>
      <div className="row">
        <button
          type="button"
          className="grow opinion-preview"
          aria-expanded={open}
          title={(open ? '收起引用' : '展开引用全文') + ' · ' + quote.label}
          onClick={() => setOpen(!open)}
        >
          <Quote aria-hidden="true" />
          <span className="opinion-label ellipsis">{quote.label}</span>
          {warning && <span className="gold">{warning}</span>}
          <span className="ellipsis grow">{open ? '' : quote.text.replace(/\s+/g, ' ')}</span>
          <ChevronDown />
        </button>
        {remove && (
          <button
            type="button"
            className="remove-opinion"
            aria-label="移除引用"
            title="移除引用"
            onClick={remove}
          >
            <X />
          </button>
        )}
      </div>
      {open && (
        <div className="opinion-text" tabIndex={0}>
          {quote.text}
        </div>
      )}
    </div>
  )
}
