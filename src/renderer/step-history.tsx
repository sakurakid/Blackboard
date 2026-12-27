import React, { useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, FileDiff } from 'lucide-react'
import { sender } from '../partner'
import type { Run, StepDiffPreview } from '../shared'
import './step-history.css'

// A single expanded list per conversation. Opening or closing a file does not
// rerender all older turns, and a switch unmounts any outstanding preview.
export function useStepHistory(
  task: string,
  retain: (anchor?: HTMLElement, top?: number) => void,
) {
  const visible = useRef<((open: boolean) => void) | null>(null)
  return React.useMemo(() => ({ task, retain, visible }), [task, retain])
}
export type StepHistory = ReturnType<typeof useStepHistory>
type Choice = { step: string; file: string; data?: StepDiffPreview }

function lineStyle(line: string) {
  if (line.startsWith('+')) return 'plus'
  if (line.startsWith('-')) return 'minus'
  if (line.startsWith('@@')) return 'location'
  if (line === '\\ No newline at end of file') return 'boundary'
}

function Preview({ file, data }: Choice) {
  return (
    <div className="step-preview" aria-busy={!data}>
      {!data && <small>读取当时的记录…</small>}
      {data?.notice && (
        <small className="gold" role="status">
          {data.notice}
        </small>
      )}
      {data?.text ? (
        <pre aria-label={file + ' 的历史差异'}>
          {data.text
            .replace(/\n$/, '')
            .split('\n')
            .map((line, index) => {
              const style = lineStyle(line)
              return (
                <div key={index} className={style}>
                  {style === 'boundary' ? '末尾无换行' : line || ' '}
                </div>
              )
            })}
        </pre>
      ) : (
        data && !data.notice && <small>当时没有可预览的文本差异</small>
      )}
    </div>
  )
}

function StepList({
  runs,
  history,
  close,
}: {
  runs: Run[]
  history: StepHistory
  close: () => void
}) {
  const [selected, select] = useState<Choice>()
  const active = useRef<HTMLButtonElement>(null)
  function toggle(button: HTMLButtonElement, step: string, file: string) {
    if (selected?.step === step && selected.file === file) return select(undefined)
    active.current = button
    const request = { step, file }
    select(request)
    // A → B → A must wait for the second read of A.
    const accept = (data: StepDiffPreview) =>
      select((current) => (current === request ? { ...request, data } : current))
    window.desk
      .stepDiff(history.task, step, file)
      .then(accept, () => accept({ text: '', notice: '记录暂时不可用，请重新打开' }))
  }
  useLayoutEffect(() => {
    const anchor = active.current
    // Only a deliberate toggle can change the reading position. A late
    // response must respect a subsequent scroll, including a return to the end.
    if (anchor && !selected?.data)
      history.retain(selected && anchor === document.activeElement ? anchor : undefined)
  }, [history, selected])
  return (
    <div
      className="step-body"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
        e.preventDefault()
        e.stopPropagation()
        if (selected) {
          active.current?.focus()
          select(undefined)
        } else close()
      }}
    >
      {runs.map((r, i) => (
        <div className="step-group" key={r.id}>
          {runs.length > 1 && (
            <div className="step-heading">
              <span className="ellipsis">
                {i + 1} · {sender(r)}
              </span>
              <small>{r.files!.length} 个文件</small>
              {r.isolated && <small className="gold">未合入</small>}
            </div>
          )}
          {r.files!.map((file) => {
            const expanded = selected?.step === r.id && selected.file === file
            return (
              <React.Fragment key={file}>
                <button
                  className="step-file"
                  aria-expanded={expanded}
                  data-reading-anchor={expanded || undefined}
                  onClick={(e) => toggle(e.currentTarget, r.id, file)}
                  title={file}
                >
                  <ChevronRight aria-hidden="true" />
                  <span dir="auto">{file}</span>
                  {expanded && selected.data?.clipped && <small>仅显示部分</small>}
                </button>
                {expanded && <Preview {...selected} />}
              </React.Fragment>
            )
          })}
        </div>
      ))}
    </div>
  )
}

export function StepChanges({
  runs,
  history,
  grouped,
}: {
  runs: Run[]
  history: StepHistory
  grouped: boolean
}) {
  const [open, display] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const position = useRef<number | undefined>(undefined)
  const { visible, retain } = history
  const first = runs[0]
  const isolated = runs.some((r) => r.isolated)
  const single = runs.length === 1
  const close = () => {
    display(false)
    button.current?.focus()
  }
  useLayoutEffect(() => {
    if (open) retain(button.current ?? undefined, position.current)
    else if (position.current !== undefined) {
      retain()
      position.current = undefined
    }
    return () => {
      if (open && visible.current === display) visible.current = null
    }
  }, [open, visible, retain])
  return (
    <div className="step-history">
      <button
        className="step-toggle"
        ref={button}
        aria-expanded={open}
        onClick={(e) => {
          if (open) return display(false)
          position.current = e.currentTarget.getBoundingClientRect().top
          visible.current?.(false)
          visible.current = display
          display(true)
        }}
        onKeyDown={(event) => {
          if (open && event.key === 'Escape' && !event.nativeEvent.isComposing) {
            event.preventDefault()
            event.stopPropagation()
            close()
          }
        }}
      >
        <FileDiff aria-hidden="true" />
        <span className="ellipsis">
          当时改动 ·{' '}
          {single
            ? (grouped ? sender(first) + ' · ' : '') + first.files!.length + ' 个文件'
            : runs.length + ' 步'}
        </span>
        {isolated && (
          <span className="gold">
            {runs.every((r) => r.isolated) ? '独立步骤 · 未合入' : '含未合入'}
          </span>
        )}
        <ChevronDown aria-hidden="true" />
        {open && <small title="只读记录，可能省略部分内容">脱敏快照</small>}
      </button>
      {open && <StepList runs={runs} history={history} close={close} />}
    </div>
  )
}
