import React, { useState } from 'react'
import { Check, Plus, X } from 'lucide-react'
import type { recipientState } from '../direct'
import { names, type Model, type Direct, type Provider } from '../shared'

const list = (providers: Provider[]) => providers.map((p) => names[p]).join(' · ')

export function PartnerBar({
  target,
  models,
  issue,
  confirm,
  busy,
  refreshing,
  choose,
  refresh,
  cancel,
}: {
  target: Direct
  models: Model[]
  issue: string
  confirm: boolean
  busy: boolean
  refreshing: boolean
  choose: (id: string) => void
  refresh: () => void
  cancel: () => void
}) {
  const id = target.model?.id || ''
  const found = models.some((m) => m.id === id)
  return (
    <div className="direct-recipients partner-recipients">
      <div className="row">
        <b>反重力 · 仅本轮</b>
        <select
          aria-label="反重力本轮型号"
          title={id}
          value={id}
          disabled={busy || !models.length}
          onChange={(e) => choose(e.target.value)}
        >
          {!found && (
            <option disabled value={id}>
              {target.model?.label || '型号不可用'}
            </option>
          )}
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="cancel-recipients"
          title="取消本轮指定，保留草稿"
          aria-label="取消本轮指定"
          disabled={busy}
          onClick={cancel}
        >
          <X />
        </button>
      </div>
      {issue ? (
        <div role="status" className="row recipient-warning">
          <span>{issue}</span>
          <button type="button" disabled={busy || refreshing} onClick={refresh}>
            {refreshing ? '刷新中' : '刷新'}
          </button>
        </div>
      ) : (
        confirm && (
          <div role="status" className="row recipient-warning">
            <span>草稿已保留，请确认本轮型号</span>
            <button type="button" disabled={busy} onClick={() => choose(id)}>
              确认型号
            </button>
          </div>
        )
      )}
    </div>
  )
}

export function RecipientBar({
  target,
  alternatives,
  attribution,
  authorSelected,
  state,
  stale,
  busy,
  choose,
  cancel,
}: {
  target: Direct
  alternatives: Provider[]
  attribution: string
  authorSelected: boolean
  state: ReturnType<typeof recipientState>
  stale: boolean
  busy: boolean
  choose: (recipients: Provider[]) => void
  cancel: () => void
}) {
  const [minimum, showMinimum] = useState(false)
  const { missing, toggles, replacement } = state
  const review = target.kind === 'review'
  const summary = target.kind === 'synthesis'
  const switchOne =
    !stale &&
    (review || summary) &&
    (alternatives.length > 1 || (!!missing.length && !!alternatives.length))
  return (
    <div className="direct-recipients">
      <div className="row">
        <b>{review ? '复核人' : summary ? '综合意见' : '分别回答'}</b>
        {switchOne ? (
          <select
            aria-label={review ? '审阅模型' : '综合模型'}
            disabled={busy}
            value={target.providers[0]}
            onChange={(event) => choose([event.target.value as Provider])}
          >
            {!!missing.length && (
              <option disabled value={missing[0]}>
                {names[missing[0]]}
              </option>
            )}
            {alternatives.map((p) => (
              <option key={p} value={p}>
                {names[p]}
              </option>
            ))}
          </select>
        ) : toggles.length ? (
          <div role="group" aria-label="本轮接收者，至少选两家" className="row recipients-list">
            {toggles.map(({ provider, chosen, next }) => (
              <button
                type="button"
                key={provider}
                disabled={busy}
                aria-pressed={chosen}
                title={
                  next
                    ? (chosen ? '本轮不问 ' : '本轮加入 ') + names[provider]
                    : '至少选两家，可先加入另一家'
                }
                onBlur={() => showMinimum(false)}
                onKeyDown={(e) => {
                  if (
                    (e.key === 'Enter' || e.key === ' ') &&
                    (e.repeat || e.nativeEvent.isComposing || e.keyCode === 229)
                  )
                    e.preventDefault()
                }}
                onClick={() => (next ? choose(next) : showMinimum(true))}
              >
                {chosen ? <Check /> : <Plus />}
                {names[provider]}
              </button>
            ))}
          </div>
        ) : (
          <span className={review ? 'review-name' : undefined}>{list(target.providers)}</span>
        )}
        {review && !stale && !missing.length && (
          <small className="review-source ellipsis" title={attribution}>
            {attribution}
          </small>
        )}
        <button
          type="button"
          className="cancel-recipients"
          title={summary ? '取消综合，保留手动编辑的内容' : '取消本轮指定'}
          aria-label={summary ? '取消综合' : '取消本轮指定'}
          disabled={busy}
          onClick={cancel}
        >
          <X />
        </button>
      </div>
      {stale ? (
        <div role="status" className="recipient-warning">
          {review ? '改动已变化，请取消后重新选择审阅' : '上轮回答已变化，请取消综合后重新核对'}
        </div>
      ) : !!missing.length ? (
        <div role="status" className="row recipient-warning">
          <span>
            {list(missing)} {authorSelected ? '参与写入，' : '暂不可用，'}
            {replacement || switchOne
              ? '请换人或取消'
              : authorSelected
                ? '请取消本轮指定'
                : '请恢复后再发或取消指定'}
          </span>
          {replacement && (
            <button type="button" disabled={busy} onClick={() => choose(replacement)}>
              改为 {list(replacement)}
            </button>
          )}
        </div>
      ) : (
        minimum &&
        toggles.length > 0 && (
          <div role="status" className="recipient-tip">
            至少选两家，可先加入另一家
          </div>
        )
      )}
    </div>
  )
}
