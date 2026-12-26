import React from 'react'
import type { Task, UndoEffect } from '../shared'

const effects: Record<UndoEffect, { label: string; title: string }> = {
  remove: { label: '移除新文件', title: '移除这个新文件？' },
  restore: { label: '恢复文件', title: '恢复这个已删除的文件？' },
  revert: { label: '改回原内容', title: '改回这次写入前的内容？' },
}

export function UndoPrompt({
  record,
  file,
  project,
  path,
  retest,
  busy,
  cancel,
  confirm,
}: {
  record: Task['undo']
  file?: string
  project: string
  path: string
  retest: boolean
  busy: boolean
  cancel: () => void
  confirm: () => void
}) {
  const rows = (record?.files ?? [])
    .map((name, i) => ({ name, effect: record?.effects?.[i] }))
    .filter((row) => !file || row.name === file)
    .sort((a, b) => Number(b.effect === 'remove') - Number(a.effect === 'remove'))
  const legacy = record?.effects === undefined
  const stale =
    !rows.length || (!legacy && rows.some((row) => !row.effect || !effects[row.effect]))
  const single = rows.length === 1 && rows[0].effect ? effects[rows[0].effect] : undefined
  const removed = rows.filter((row) => row.effect === 'remove').length
  const label = single ? single.label : '撤回 ' + rows.length + ' 项改动'
  return (
    <div className="undo-box">
      <p className="project-check" title={path}>
        项目 · {project}
      </p>
      {stale ? (
        <p role="alert">撤回记录已变化，请重新打开。</p>
      ) : (
        <>
          <b>{single?.title || '撤回最近一次写入？'}</b>
          <ul aria-label="撤回范围" tabIndex={rows.length > 4 ? 0 : undefined}>
            {rows.map(({ name, effect }) => (
              <li key={name}>
                {!single && effect && <span data-effect={effect}>{effects[effect].label}</span>}
                <code>{name}</code>
              </li>
            ))}
          </ul>
          <p>
            {legacy && '旧记录未标明文件类型，撤回会移除这次新建的文件。'}
            {!single && removed > 0 && <span className="red">将移除 {removed} 个新文件。</span>}
            保留对话和更早的改动。{retest && '撤回后需重测。'}
          </p>
        </>
      )}
      <div className="row">
        <span className="grow" />
        <button type="button" autoFocus onClick={cancel}>
          取消
        </button>
        {!stale && (
          <button type="button" className="confirm-undo" disabled={busy} onClick={confirm}>
            {label}
          </button>
        )}
      </div>
    </div>
  )
}
