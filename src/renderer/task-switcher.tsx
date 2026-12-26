import React, { useLayoutEffect, useState } from 'react'
import { Folder, MessagesSquare } from 'lucide-react'
import { stepIndex } from './recent'

export interface SwitchItem {
  id: string
  title: string
  project: string
  discussion: boolean
  unread: boolean
  text: string
  tone: string
}

export function hasPendingNote() {
  return !!document.querySelector<HTMLTextAreaElement>('.line-editor textarea')?.value
}

type Cycle = { items: SwitchItem[]; selected: number }
export function TaskSwitcher({
  items,
  choose,
}: {
  items: () => SwitchItem[]
  choose: (id: string) => void
}) {
  const [preview, setPreview] = useState<Cycle>()
  const recent = React.useEffectEvent(items)
  const select = React.useEffectEvent(choose)
  // The parent unmounts this component on a task change, menu or blocking
  // action. Only the key release can select a task. Preview never requests IPC.
  useLayoutEffect(() => {
    let cycle: Cycle | undefined
    let reveal: number | undefined, expiry: number | undefined
    function clear() {
      window.clearTimeout(reveal)
      window.clearTimeout(expiry)
      cycle = undefined
    }
    function cancel() {
      if (!cycle) return
      clear()
      setPreview(undefined)
    }
    function blocked() {
      return (
        document.hidden || !!document.querySelector('dialog[open],.float') || hasPendingNote()
      )
    }
    function down(e: KeyboardEvent) {
      if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) return cancel()
      if (cycle && ['Control', 'Shift'].includes(e.key)) return
      if (e.key !== 'Tab' || !e.ctrlKey || e.metaKey || e.altKey) {
        if (cycle && (e.key === 'Escape' || e.ctrlKey)) {
          e.preventDefault()
          e.stopPropagation()
        }
        return cancel()
      }
      if (blocked()) return cancel()
      e.preventDefault()
      if (e.repeat) return
      const items = cycle?.items ?? recent()
      if (items.length < 2) return
      const selected = stepIndex(cycle?.selected ?? items.length - 1, items.length, e.shiftKey)
      const again = !!cycle
      cycle = { items, selected }
      window.clearTimeout(reveal)
      window.clearTimeout(expiry)
      if (again) setPreview(cycle)
      else reveal = window.setTimeout(() => setPreview(cycle), 180)
      expiry = window.setTimeout(cancel, 8000)
    }
    function up(e: KeyboardEvent) {
      if (!cycle || e.key !== 'Control' || e.ctrlKey) return
      const id = cycle.items[cycle.selected].id
      cancel()
      if (!e.isComposing && !e.altKey && !e.metaKey && !blocked()) select(id)
    }
    window.addEventListener('keydown', down, true)
    window.addEventListener('keyup', up, true)
    window.addEventListener('blur', cancel)
    window.addEventListener('pointerdown', cancel, true)
    window.addEventListener('compositionstart', cancel, true)
    document.addEventListener('visibilitychange', cancel)
    return () => {
      clear()
      window.removeEventListener('keydown', down, true)
      window.removeEventListener('keyup', up, true)
      window.removeEventListener('blur', cancel)
      window.removeEventListener('pointerdown', cancel, true)
      window.removeEventListener('compositionstart', cancel, true)
      document.removeEventListener('visibilitychange', cancel)
    }
  }, [])
  if (!preview) return null
  return (
    <div className="switch-backdrop">
      <div className="task-switcher">
        <div className="row switch-heading">
          <b className="grow">最近任务</b>
          <small>松开 Ctrl 切换</small>
          <kbd>Esc 取消</kbd>
        </div>
        <div role="listbox" aria-label="切换任务" aria-live="polite">
          {preview.items.map((item, i) => (
            <div
              role="option"
              key={item.id}
              aria-selected={preview.selected === i}
              className="switch-row row"
            >
              {item.discussion ? <MessagesSquare /> : <Folder />}
              <span className="grow ellipsis">{item.title}</span>
              {item.unread && <span className="unread-dot" aria-label="有新结果" />}
              {item.text && <small className={item.tone}>{item.text}</small>}
              <small className="switch-project ellipsis">{item.project}</small>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
