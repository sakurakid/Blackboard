import { useLayoutEffect, useRef, useState, type RefObject } from 'react'

// Store offsets only, never DOM nodes or full messages. An absent offset means
// the reader was following the latest response and should keep following it.
export function useReadingPosition(stream: RefObject<HTMLDivElement | null>, id?: string) {
  const offsets = useRef(new Map<string, number>())
  const atEnd = useRef(true)
  const [paused, setPaused] = useState(false)
  const resume = useRef<() => void>(() => {})

  useLayoutEffect(() => {
    const el = stream.current
    if (!el || !id) return
    const saved = offsets.current.get(id)
    let pinnedAt = -1
    let restoring = saved !== undefined
    const follow = (tail: boolean) => {
      atEnd.current = tail
      el.style.overflowAnchor = tail ? 'none' : ''
      setPaused(!tail)
    }
    const place = () => {
      if (!restoring && !atEnd.current) return
      el.scrollTop = restoring ? saved! : el.scrollHeight
      pinnedAt = el.scrollTop
      if (restoring && Math.abs(pinnedAt - saved!) < 1) restoring = false
    }
    const track = () => {
      // A delayed scroll event from pinning must not cancel auto-follow when
      // another model grows the conversation before that event is delivered.
      if (el.scrollTop === pinnedAt) return
      pinnedAt = el.scrollTop
      restoring = false
      const tail = el.scrollHeight - el.clientHeight - el.scrollTop < 32
      follow(tail)
      if (tail) offsets.current.delete(id)
      else offsets.current.set(id, el.scrollTop)
    }
    resume.current = () => {
      offsets.current.delete(id)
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
    return () => {
      el.removeEventListener('scroll', track)
      observer.disconnect()
      resume.current = () => {}
    }
  }, [id, stream])

  return { paused, atEnd, latest: () => resume.current() }
}
