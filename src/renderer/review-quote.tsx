import React, { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, Quote, X } from 'lucide-react'
import type { Detail, MessageQuote } from '../shared'
import './review-quote.css'

export type ChooseQuote = (step: string, text: string) => void
export const Quoting = React.createContext<
  { choose: ChooseQuote; quote?: MessageQuote } | undefined
>(undefined)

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

function replyText(button: HTMLButtonElement | null) {
  return button?.closest('.message')?.querySelector<HTMLElement>('.answer .prose')?.innerText
}

export function QuoteButton({ id }: { id: string }) {
  const actions = React.useContext(Quoting)
  const button = React.useRef<HTMLButtonElement>(null)
  const [whole, setWhole] = useState(false)
  const selected = actions?.quote?.id === id ? actions.quote.text : undefined
  // Compare only the selected reply and only when the excerpt changes.
  // The visible text can differ from the Markdown stored with the run.
  React.useLayoutEffect(() => {
    if (selected) setWhole(replyText(button.current)?.trim() === selected)
  }, [selected])
  if (!actions) return null
  const replacing = !!actions.quote
  const used = !!selected && whole
  const partial = !!selected && !whole
  const label = used ? '已引用整条意见' : replacing ? '改引整条意见' : '引用这条意见'
  return (
    <>
      {partial && (
        <span className="row quoted-part">
          <Check aria-hidden="true" />
          已引片段
        </span>
      )}
      <button
        ref={button}
        title={
          used
            ? '已引用整条意见，选中文字可改引其中一段'
            : replacing
              ? '用这条完整意见替换当前引用，保留草稿'
              : '引用这条意见 · 也可选中文字按 R'
        }
        className="quote-opinion"
        aria-label={label}
        data-replace={replacing || undefined}
        disabled={used}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          const part = !replacing && selectedOpinion()
          const text = part && part.id === id ? part.text : replyText(e.currentTarget)
          if (text) actions.choose(id, text)
        }}
      >
        {used ? <Check aria-hidden="true" /> : !partial && <Quote aria-hidden="true" />}
        {used ? '已引用' : replacing ? '改引整条' : '引用'}
      </button>
    </>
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
  const state = remove
    ? status
    : quote.beforeCommit
      ? 'before'
      : quote.stale
        ? 'stale'
        : 'current'
  const warning =
    state === 'current'
      ? ''
      : state === 'before'
        ? '提交前'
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
          {warning && <span className={state === 'before' ? 'muted' : 'gold'}>{warning}</span>}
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
