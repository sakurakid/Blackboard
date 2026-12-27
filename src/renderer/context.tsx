import React, { useMemo, useRef } from 'react'
import { ChevronRight, X } from 'lucide-react'
import {
  dualReview,
  type Direct,
  type Snapshot,
  type Task,
  type ReviewPreview,
} from '../shared'
import { reviewContext, takesFocus } from '../review-focus'
import { FocusMaterial, type FocusChoice } from './review-focus'
import { reviewRevision } from '../direct'
import { contextInfo, previewText } from './context-info'
import { Logo } from './quota'
import type { Act } from './pickers'
import './context.css'

// Keep the exact outgoing text in one scroll area. Jump links do not change the payload.
export function ContextPreview({ text }: { text: string }) {
  const area = useRef<HTMLPreElement>(null)
  const anchors = [
    ['要求', '复核依据 · '],
    ['重点', '项目审查重点（只读核对'],
    ['引用', '引用文件 '],
    ['差异', '本轮前的'],
    ['测试', '项目测试 '],
    ['本轮', '本轮要求\n'],
  ]
    .flatMap(([label, key]) => {
      const offset = text.indexOf('\n\n' + key)
      return offset < 0 ? [] : [{ label, offset: offset + 2 }]
    })
    .sort((a, b) => a.offset - b.offset)
  const jump = (pos: number) => {
    const pre = area.current
    if (!pre) return
    pre.scrollTop = pos < 0 ? 0 : (pre.children[pos] as HTMLElement).offsetTop
  }
  return (
    <>
      {anchors.length > 1 && (
        <div className="row jump-links">
          <button onClick={() => jump(-1)}>开头</button>
          {anchors.map(({ label }, i) => (
            <button key={label} onClick={() => jump(i)}>
              {label}
            </button>
          ))}
        </div>
      )}
      <pre className="document context-text" ref={area} tabIndex={0} aria-label="资料原文">
        {text.slice(0, anchors[0]?.offset)}
        {anchors.map(({ offset, label }, i) => (
          <span key={label}>{text.slice(offset, anchors[i + 1]?.offset)}</span>
        ))}
      </pre>
    </>
  )
}

type Props = {
  focusChoice: FocusChoice
  editFocus: () => void
  canReview?: boolean
  db: Snapshot
  t: Task
  draft: string
  act: Act
  close: () => void
  pending: boolean
}

// Switching this preview never changes the draft, the next Enter key or
// the current model. Only fetch the alternate text while someone reads it.
export function NextContext(props: Props) {
  const { t, db, canReview } = props
  const [review, choose] = React.useState(false)
  const [result, set] = React.useState<{ key: string; preview?: ReviewPreview }>()
  const id = t.id
  const identity = canReview && review ? db.reviewKey : undefined
  const key = (identity || '') + db.detail?.contextKey
  React.useEffect(() => {
    if (!identity) return
    let current = true
    void window.desk.previewReview(id, identity).then(
      (preview) => {
        if (current) set({ key, preview })
      },
      () => {
        if (current) set({ key })
      },
    )
    return () => {
      current = false
    }
  }, [id, identity, key])
  const toggle = canReview ? () => choose(!review) : undefined
  if (!identity || !db.detail) return <Materials {...props} toggle={toggle} />
  const preview = result?.key === key ? result.preview : undefined
  const direct: Direct = {
    kind: 'review',
    providers: [t.provider],
    revision: reviewRevision(t, db.detail),
  }
  const detail = {
    ...db.detail,
    hasThread: undefined,
    ...preview,
    context: preview?.context || '',
    warning: preview ? '' : result?.key === key ? '审查资料已变化' : '',
  }
  return (
    <Materials
      key="review"
      {...props}
      toggle={toggle}
      t={{ ...t, direct }}
      db={{ ...db, detail }}
      pending={props.pending || result?.key !== key}
    />
  )
}

function Materials({
  db,
  t,
  draft,
  act,
  close,
  pending,
  toggle,
  focusChoice,
  editFocus,
}: Props & { toggle?: () => void }) {
  const info = contextInfo(db, t, draft)
  const initial = useRef(info.route)
  const stale = initial.current !== info.route
  const count = db.detail?.diffCount || 0
  const summaries = db.detail?.diffSummaries || 0
  const included =
    !pending &&
    !stale &&
    t.direct?.kind === 'review' &&
    !focusChoice.needsCheck &&
    !focusChoice.omitted
      ? focusChoice.note?.text
      : undefined
  const text = useMemo(
    () => reviewContext(previewText(t, draft, db.detail?.context || ''), included),
    [db.detail?.context, draft, t, included],
  )
  const size = useMemo(
    () => new TextEncoder().encode(text).length.toLocaleString('zh-CN'),
    [text],
  )
  const unavailable = pending || stale || info.invalid
  const { direct } = t
  const pairing = direct?.kind === 'pair'
  const basis = db.detail?.reviewBasis
  const status = pending
    ? '正在更新接收者…'
    : stale
      ? '预览已过期，请重新打开核对'
      : info.changed
        ? '来源已变化，请重新选择'
        : db.detail?.quoteStatus === 'unknown'
          ? '无法确认引用来源，请移除后重选'
          : db.detail?.warning
            ? '资料暂时不可用'
            : info.invalid
              ? pairing && (!draft.trim() || !info.write)
                ? '请先明确需要修改的内容'
                : '请先核对接收者'
              : ''
  return (
    <div className="usage-panel context-panel">
      <div className="row">
        <b className="grow">本轮上下文</b>
        {toggle && (
          <button className="context-switch" type="button" onClick={toggle}>
            {direct ? '看普通发送' : '看审查资料'}
          </button>
        )}
        <span className="context-mode">
          {direct
            ? {
                pair: '执行和复核',
                follow: '沿回答继续',
                compare: '分别回答',
                review: dualReview(direct)
                  ? '两人独立审查'
                  : info.reviewUnknown
                    ? '只读审查'
                    : '独立审查',
                synthesis: '综合意见',
                partner: '仅本轮',
              }[direct.kind]
            : t.single || t.quote
              ? '仅当前模型'
              : '自动协作'}
        </span>
        <button onClick={close} aria-label="关闭上下文">
          <X />
        </button>
      </div>
      <div className="context-receivers">
        <div className="context-list">
          {info.rows.map((r, index) => (
            <div key={r.provider} data-provider={r.provider} className="context-recipient">
              <Logo p={r.provider} />
              <span className="context-via">{r.name}</span>
              <span className="context-model" title={r.id}>
                {r.label}
                {r.flags.length > 0 && ' · ' + r.flags.join(' · ')}
              </span>
              <span
                className={
                  'context-access' +
                  (unavailable ? ' pending' : info.write && !index ? ' write' : '')
                }
                title={r.issue || undefined}
              >
                {r.issue
                  ? r.issue.length > 7
                    ? '不可用'
                    : r.issue
                  : unavailable
                    ? '待确认'
                    : pairing
                      ? index
                        ? '复核 · 只读'
                        : '执行 · 可写'
                      : info.write
                        ? '可写'
                        : '只读'}
              </span>
            </div>
          ))}
        </div>
        {unavailable ? (
          <div className="context-warning" role="status">
            {status}
          </div>
        ) : (
          <>
            {info.place && <div className="context-place">{info.place}</div>}
            {!direct && !t.single && !t.quote && (
              <div className="context-hint">如有分工，参与模型也会收到消息和资料。</div>
            )}
          </>
        )}
      </div>
      {takesFocus(direct) && !stale && !pending && (
        <FocusMaterial focus={focusChoice} edit={editFocus} pair={pairing} close={close} />
      )}
      <div className="context-sources">
        <div>
          {t.quote?.discussion
            ? info.sources.join(' · ')
            : info.sources.length
              ? '任务标题 · ' + info.sources.join(' · ')
              : '任务标题 · 暂无历史对话'}
          {info.images > 0 && ' · ' + info.images + ' 张图片'}
        </div>
        {t.quote?.discussion && (
          <div className="context-hint">只引用所选文字，不附标题、其他对话和旧图片。</div>
        )}
        {pairing && (
          <div className="context-hint">
            {direct?.source
              ? '复核人也会看到选中的回答、本轮要求和资料，以及新改动与测试状态。不附执行者自评。'
              : '下方是执行人收到的资料。复核人可读本轮要求、黑板、引用、图片、新改动和测试状态，不附历史回复。'}
          </div>
        )}
        {direct?.source && (
          <div className="context-hint">对话只附原问题和选中的回答。上轮图片不会自动附带。</div>
        )}
        {basis && (
          <div className="context-hint">
            {t.quote ? '只附选中的意见。其他回复未附。' : '未附历史回复。'}
            {db.detail?.customLog
              ? '记录已编辑，请在草稿补充要求。'
              : basis.partial
                ? '部分改动缺少原始要求，可在草稿补充。'
                : '引用过往方案时，请补充到草稿或黑板。'}
          </div>
        )}
        {!!db.detail?.rules?.length && (
          <div className="context-hint">项目说明 · {db.detail.rules.join('、')}</div>
        )}
        <div className="context-options">
          {(!!count || pairing) &&
            (db.detail?.diffNote && !pairing ? (
              <small>{db.detail?.diffNote}</small>
            ) : (
              <label>
                <input
                  type="checkbox"
                  checked={t.includeDiff ?? (pairing || !!t.branch)}
                  onChange={(e) =>
                    act({
                      action: 'includeDiff',
                      id: t.id,
                      value: e.target.checked ? 'yes' : 'no',
                    })
                  }
                />
                {pairing
                  ? '附带文件差异'
                  : summaries === count
                    ? '附带文件摘要 · ' + count + ' 个文件'
                    : summaries
                      ? '附带差异 ' + (count - summaries) + ' 份、摘要 ' + summaries + ' 份'
                      : '附带差异 · ' + count + ' 个文件'}
              </label>
            ))}
          {(pairing ||
            (t.test?.output && info.testState !== '已过期' && info.testState !== '测试中')) && (
            <label>
              <input
                type="checkbox"
                checked={!!t.includeOutput}
                onChange={(e) =>
                  act({
                    action: 'includeOutput',
                    id: t.id,
                    value: e.target.checked ? 'yes' : 'no',
                  })
                }
              />
              附测试输出
            </label>
          )}
        </div>
      </div>
      <details className="context-raw">
        <summary>
          <ChevronRight />
          <span className="grow">资料原文</span>
          <span>{size} 字节</span>
        </summary>
        <div className="context-hint">只统计下方文字，消息和图片另计。</div>
        <ContextPreview text={text || '暂无上下文'} />
      </details>
    </div>
  )
}
