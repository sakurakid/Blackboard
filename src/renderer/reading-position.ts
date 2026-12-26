import { useLayoutEffect, useRef, useState, type RefObject } from 'react'

type Anchor = {
  message: string
  path: number[]
  offset: number
  length: number
  y: number
}
type Position = { top: number; anchor?: Anchor }

function textTop(node: Node, offset: number) {
  if (!(node instanceof Text) || !node.length || offset > node.length) return
  const start = Math.min(offset, node.length - 1)
  const range = document.createRange()
  range.setStart(node, start)
  range.setEnd(node, start + 1)
  return range.getClientRects()[0]?.top
}

// Sample one visible line once scrolling settles. Keep only a short path
// within the answer, never references to DOM nodes, ranges or message text.
function capture(el: HTMLElement): Anchor | undefined {
  const reading = el.firstElementChild
  if (!reading) return
  const top = el.getBoundingClientRect().top
  const x = reading.getBoundingClientRect().left + 54
  const caret = document.caretPositionFromPoint?.(x, top + 19)
  const text = caret?.offsetNode
  if (!(text instanceof Text) || !caret) return
  const message = text.parentElement?.closest<HTMLElement>('.message[id]')
  if (
    !message ||
    !el.contains(message) ||
    !text.parentElement?.closest('.answer:not(.streaming)')
  )
    return
  const y = textTop(text, caret.offset)
  if (y === undefined || y < top - 24 || y > top + 60) return
  const path: number[] = []
  let node: Node = text
  while (node !== message) {
    const parent = node.parentNode
    if (!parent || path.length >= 18) return
    path.push(Array.prototype.indexOf.call(parent.childNodes, node))
    node = parent
  }
  return {
    message: message.id,
    path: path.reverse(),
    offset: caret.offset,
    length: text.length,
    y: y - top,
  }
}

function locate(el: HTMLElement, anchor: Anchor) {
  const message = document.getElementById(anchor.message)
  if (!message || !el.contains(message)) return
  let node: Node = message
  for (const index of anchor.path) {
    const child: ChildNode | undefined = node.childNodes[index]
    if (!child) return
    node = child
  }
  if (!(node instanceof Text) || node.length !== anchor.length) return
  const top = textTop(node, anchor.offset)
  if (top !== undefined) return el.scrollTop + top - el.getBoundingClientRect().top - anchor.y
}

export function useReadingPosition(stream: RefObject<HTMLDivElement | null>, id?: string) {
  const positions = useRef(new Map<string, Position>())
  const atEnd = useRef(true)
  const [paused, setPaused] = useState(false)
  const resume = useRef<() => void>(() => {})
  const remember = useRef<() => void>(() => {})

  useLayoutEffect(() => {
    const el = stream.current
    if (!el || !id) return
    const saved = positions.current
    let pinnedAt = -1
    let restoring = saved.has(id)
    let width = el.clientWidth
    const follow = (tail: boolean) => {
      atEnd.current = tail
      el.style.overflowAnchor = tail ? 'none' : ''
      setPaused(!tail)
    }
    const place = () => {
      const resized = width !== el.clientWidth
      width = el.clientWidth
      if (!restoring && !atEnd.current && !resized) return
      const position = saved.get(id)
      const line = position?.anchor && locate(el, position.anchor)
      const target = line ?? position?.top ?? el.scrollHeight
      el.scrollTop = target
      pinnedAt = el.scrollTop
      if (position && line !== undefined) position.top = pinnedAt
      if (restoring && (line !== undefined || Math.abs(pinnedAt - target) < 1))
        restoring = false
    }
    const track = () => {
      // Scrolling caused by our own restoration must not clear unread state.
      if (el.scrollTop === pinnedAt || el.clientWidth !== width) return
      pinnedAt = el.scrollTop
      restoring = false
      const tail = el.scrollHeight - el.clientHeight - el.scrollTop < 32
      follow(tail)
      if (tail) saved.delete(id)
      else saved.set(id, { top: el.scrollTop })
    }
    const mark = () => {
      const position = saved.get(id)
      if (!position || position.anchor || restoring || el.clientWidth !== width) return
      position.anchor = capture(el)
    }
    remember.current = mark
    resume.current = () => {
      saved.delete(id)
      restoring = false
      follow(true)
      place()
    }
    follow(!restoring)
    place()
    const observer = new ResizeObserver(place)
    observer.observe(el)
    if (el.firstElementChild) observer.observe(el.firstElementChild)
    el.addEventListener('scroll', track, { passive: true })
    el.addEventListener('scrollend', mark, { passive: true })
    return () => {
      el.removeEventListener('scroll', track)
      el.removeEventListener('scrollend', mark)
      observer.disconnect()
      resume.current = remember.current = () => {}
    }
  }, [id, stream])

  return { paused, atEnd, latest: () => resume.current(), remember: () => remember.current() }
}
