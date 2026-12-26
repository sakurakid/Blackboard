import React, { useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, ArrowDown, Search, X } from 'lucide-react'

const limit = 1000
const scope =
  '.turn .question > div:not(.sent-images), .turn .answer .prose, .turn .answer .issue'

// Join inline formatting but never match across two unrelated paragraphs.
// The ranges only live while the reader has the find bar open.
function matches(stream: HTMLElement, query: string) {
  const result: Range[] = []
  if (!query.trim()) return result
  const literal = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu')
  for (const root of stream.querySelectorAll(scope)) {
    if (root.closest('details:not([open]), .excerpt, [hidden]')) continue
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let block: Element | null = null
    let text = ''
    const parts: { node: Text; start: number }[] = []
    function collect() {
      let i = 0
      for (const match of text.matchAll(literal)) {
        const from = match.index
        const end = from + match[0].length
        while (i + 1 < parts.length && parts[i + 1].start <= from) i++
        const r = new Range()
        r.setStart(parts[i].node, from - parts[i].start)
        while (i + 1 < parts.length && parts[i + 1].start < end) i++
        r.setEnd(parts[i].node, end - parts[i].start)
        result.push(r)
        if (result.length > limit) break
      }
      parts.length = 0
      text = ''
    }
    for (
      let node = walker.nextNode() as Text | null;
      node;
      node = walker.nextNode() as Text | null
    ) {
      if (!node.length) continue
      const parent = node.parentElement!
      const next = parent.closest('p,pre,li,h1,h2,h3,h4,h5,h6,td,th,blockquote') || root
      if (next !== block) {
        collect()
        if (result.length > limit) return result
        block = next
      }
      parts.push({ node, start: text.length })
      text += node.data
    }
    collect()
    if (result.length > limit) break
  }
  return result
}

export type FindHandle = { open: () => void }

export function ThreadFind({
  ref,
  stream,
}: {
  ref: React.Ref<FindHandle>
  stream: React.RefObject<HTMLDivElement | null>
}) {
  const [open, setOpen] = useState(false)
  const [label, setLabel] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const prior = useRef<HTMLElement | null>(null)
  const move = useRef<(direction: number) => void>(() => {})
  useImperativeHandle(
    ref,
    () => ({
      open() {
        if (!open) {
          prior.current = document.activeElement as HTMLElement
          setOpen(true)
        } else {
          input.current?.focus()
          input.current?.select()
        }
      },
    }),
    [open],
  )
  useLayoutEffect(() => {
    const area = stream.current
    const field = input.current
    if (!open || !area || !field) return
    field.focus()
    let hits: Range[] = []
    let index = 0
    let extra = false
    let dirty = false
    let timer = 0
    const highlight = (jump: boolean) => {
      const active = hits[index]
      if (active) {
        const mark = new Highlight(active)
        mark.priority = 1
        CSS.highlights.set('thread-current', mark)
        if (jump) {
          const rect = active.getBoundingClientRect()
          const bounds = area.getBoundingClientRect()
          area.scrollTop += rect.top - bounds.top - bounds.height * 0.42
        }
      } else CSS.highlights.delete('thread-current')
      setLabel(
        !field.value.trim()
          ? ''
          : active
            ? index + 1 + ' / ' + hits.length + (extra ? '+' : '')
            : '无匹配',
      )
    }
    const refresh = (jump: boolean) => {
      clearTimeout(timer)
      dirty = false
      hits = matches(area, field.value)
      extra = hits.length > limit
      if (extra) hits.pop()
      index = jump ? 0 : Math.max(0, Math.min(index, hits.length - 1))
      CSS.highlights.set('thread-results', new Highlight(...hits))
      highlight(jump)
    }
    let typing = false
    move.current = (direction) => {
      if (dirty) {
        const pending = typing
        typing = false
        if (pending) index = 0
        refresh(false)
        if (pending && direction > 0) return highlight(true)
      }
      if (!hits.length) return
      index = (index + hits.length + direction) % hits.length
      highlight(true)
    }
    const schedule = (user: boolean) => {
      clearTimeout(timer)
      dirty = true
      typing ||= user
      timer = window.setTimeout(
        () => {
          refresh(typing)
          typing = false
        },
        user ? 65 : 200,
      )
    }
    const change = () => schedule(true)
    field.addEventListener('input', change)
    // Coalesce streaming updates. A new result never takes over scrolling.
    const watcher = new MutationObserver(() => {
      if (field.value && !typing) schedule(false)
    })
    watcher.observe(area, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['open', 'class', 'hidden'],
    })
    return () => {
      clearTimeout(timer)
      watcher.disconnect()
      field.removeEventListener('input', change)
      move.current = () => {}
      CSS.highlights.delete('thread-results')
      CSS.highlights.delete('thread-current')
    }
  }, [open, stream])
  if (!open) return null
  const close = () => {
    setOpen(false)
    setLabel('')
    prior.current?.focus({ preventScroll: true })
    prior.current = null
  }
  return (
    <div
      className="thread-find row"
      role="search"
      aria-label="查找对话内容"
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Escape') {
          e.preventDefault()
          close()
        } else if (e.key === 'Enter' && e.target === input.current) {
          e.preventDefault()
          move.current(e.shiftKey ? -1 : 1)
        }
      }}
    >
      <Search />
      <input
        maxLength={1000}
        ref={input}
        aria-label="查找当前对话"
        placeholder="查找已展开的问题和回复"
      />
      <small role="status" title="最多标出前 1000 处">
        {label}
      </small>
      <button title="上一个 (Shift+Enter)" onClick={() => move.current(-1)}>
        <ArrowUp />
      </button>
      <button title="下一个 (Enter)" onClick={() => move.current(1)}>
        <ArrowDown />
      </button>
      <button title="关闭查找 (Esc)" onClick={close}>
        <X />
      </button>
    </div>
  )
}
