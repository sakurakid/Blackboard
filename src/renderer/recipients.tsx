import React, { useState } from 'react'
import { ArrowLeftRight, ArrowRight, ChevronDown, Quote, Check, Plus, X } from 'lucide-react'
import type { recipientState } from '../direct'
import {
  names,
  type Detail,
  type Model,
  type Direct,
  type Provider,
  type Task,
  type Snapshot,
} from '../shared'
import { turnModel } from '../turn-options'
import { Logo, accountName } from './quota'
import { current } from './provider-settings'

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

export function FollowBar({
  target,
  choices,
  issue,
  busy,
  choose,
  assign,
  cancel,
}: {
  target: Direct
  choices: Provider[]
  issue: string
  busy: boolean
  choose: (provider: Provider) => void
  assign?: () => void
  cancel: () => void
}) {
  const actor = target.providers[0]
  return (
    <div className="direct-recipients follow-recipients">
      <div className="row">
        <b>
          <Quote />
          {names[target.source!.provider]} 的回答
        </b>
        <label>
          交给
          <select
            aria-label="追问对象"
            value={actor}
            disabled={busy}
            onChange={(e) => choose(e.target.value as Provider)}
          >
            {!choices.includes(actor) && (
              <option value={actor} disabled>
                {names[actor]}
              </option>
            )}
            {choices.map((p) => (
              <option value={p} key={p}>
                {names[p]}
              </option>
            ))}
          </select>
        </label>
        {assign && (
          <button
            className="follow-mode"
            type="button"
            title="先选择执行人和复核人，确认后再发送"
            disabled={busy}
            onClick={assign}
          >
            按此执行
            <ArrowRight />
          </button>
        )}
        <button
          className="cancel-recipients"
          type="button"
          title="取消引用，保留草稿"
          aria-label="取消引用回答"
          disabled={busy}
          onClick={cancel}
        >
          <X />
        </button>
      </div>
      {issue && (
        <div role="status" className="recipient-warning">
          {issue}
        </div>
      )}
    </div>
  )
}

export function PairBar({
  target,
  pairs,
  ask,
  issue,
  busy,
  choose,
  cancel,
}: {
  target: Direct
  pairs: Provider[][]
  ask?: () => void
  issue: string
  busy: boolean
  choose: (next: Provider[]) => void
  cancel: () => void
}) {
  const [actor, reviewer] = target.providers
  const swap = pairs.find(([a, b]) => a === reviewer && b === actor)
  function selector(index: number, title: string) {
    const current = target.providers[index]
    const options = pairs.filter((pair) => pair[1 - index] === target.providers[1 - index])
    return (
      <select
        aria-label={title}
        title={title}
        disabled={busy}
        value={current}
        onChange={(event) => {
          const next = options.find((pair) => pair[index] === event.target.value)
          if (next) choose(next)
          else if (swap && event.target.value === swap[index]) choose(swap)
        }}
      >
        {!options.some((pair) => pair[index] === current) && (
          <option value={current} disabled>
            {names[current]}
          </option>
        )}
        {options.map((pair) => (
          <option key={pair[index]} value={pair[index]}>
            {names[pair[index]]}
          </option>
        ))}
        {swap && <option value={swap[index]}>{names[swap[index]]}（互换）</option>}
      </select>
    )
  }
  return (
    <div className="direct-recipients pair-recipients">
      {target.source && (
        <div className="row pair-source">
          <b>
            <Quote />
            {names[target.source.provider]} 的回答
          </b>
          {ask && (
            <button
              className="follow-mode"
              type="button"
              disabled={busy}
              title="撤去分工，只向当前执行人提问"
              onClick={ask}
            >
              改为追问
            </button>
          )}
        </div>
      )}
      <div className="row">
        <label>
          <span>执行</span>
          {selector(0, '执行人')}
        </label>
        <button
          type="button"
          className="swap-pair"
          title="互换执行人和复核人"
          aria-label="互换执行人和复核人"
          disabled={!swap || busy}
          onClick={() => swap && choose(swap)}
        >
          <ArrowLeftRight />
        </button>
        <label>
          <span>复核</span>
          {selector(1, '复核人')}
        </label>
        <button
          type="button"
          className="cancel-recipients"
          title={target.source ? '取消分工和引用，保留草稿' : '取消分工，保留草稿'}
          aria-label="取消分工"
          disabled={busy}
          onClick={cancel}
        >
          <X />
        </button>
      </div>
      {issue && (
        <div role="status" className="recipient-warning">
          {issue}
        </div>
      )}
    </div>
  )
}

export function DualReviewBar({
  task,
  target,
  db,
  pairs,
  issue,
  busy,
  choose,
  cancel,
}: {
  task: Task
  target: Direct
  db: Snapshot
  pairs: Provider[][]
  issue: string
  busy: boolean
  choose: (next: Provider[]) => void
  cancel: () => void
}) {
  const label = (p: Provider) => {
    const tool = db.tools[p]
    const profile = current(db, p)
    const { model } = turnModel(task, p, tool.catalog || [])
    const name = !model || model === '默认模型' ? names[p] : model
    const alias =
      profile && (!profile.native || tool.profiles.length > 1) ? accountName(profile, true) : ''
    return alias ? name + ' · ' + alias : name
  }
  const description = target.providers
    .map((p) => {
      const profile = current(db, p)
      const selected = turnModel(task, p, db.tools[p].catalog || [])
      return [names[p], selected.model, profile && accountName(profile)]
        .filter(Boolean)
        .join(' · ')
    })
    .join('\n')
  const multiple = pairs.length > 1 && !issue
  const value = target.providers.join('/')
  return (
    <div className="direct-recipients dual-review">
      <div className="row">
        <b>独立审查</b>
        <div
          className={'row review-names' + (multiple ? ' selectable' : '')}
          title={description}
        >
          {target.providers.map((p, i) => (
            <React.Fragment key={p}>
              {!!i && <Plus aria-hidden="true" />}
              <span className="row review-person">
                <Logo p={p} />
                <span className="ellipsis">{label(p)}</span>
              </span>
            </React.Fragment>
          ))}
          {multiple && (
            <>
              <ChevronDown aria-hidden="true" />
              <select
                aria-label="审查组合"
                value={value}
                disabled={busy}
                onChange={(e) => {
                  const pair = pairs.find((pair) => pair.join('/') === e.target.value)
                  if (pair) choose(pair)
                }}
              >
                {pairs.map((pair) => (
                  <option key={pair.join('/')} value={pair.join('/')}>
                    {pair.map(label).join(' + ')}
                  </option>
                ))}
              </select>
            </>
          )}
        </div>
        <button
          type="button"
          className="cancel-recipients"
          aria-label="取消本轮指定"
          title="取消独立审查，保留草稿"
          disabled={busy}
          onClick={cancel}
        >
          <X />
        </button>
      </div>
      {issue && (
        <div role="status" className="recipient-warning">
          {issue}
        </div>
      )}
    </div>
  )
}

export function DualReviewSource({
  detail,
  unknown,
  attribution,
}: {
  detail: Detail
  unknown: boolean
  attribution: string
}) {
  const basis = detail.reviewBasis
  const note = unknown
    ? basis?.count
      ? '部分来源未知'
      : '缺来源与要求'
    : !basis?.count
      ? '未附原始要求'
      : basis.clipped || basis.partial
        ? '要求不全'
        : ''
  const summary = detail.diffSummary
  const title = [
    attribution,
    !basis?.count
      ? '未附原始要求'
      : basis.clipped || basis.partial
        ? '部分原始要求缺失或有省略'
        : '',
    detail.diffNote || summary,
    '只读审查 ' + detail.diffCount + ' 个文件',
  ]
    .filter(Boolean)
    .join('\n')
  return (
    <span className="dual-source ellipsis" title={title}>
      只读
      {note && <span className="gold"> · {note}</span>}
      {summary && (
        <span className={summary === '已附差异' ? undefined : 'gold'}> · {summary}</span>
      )}
      {!note && !!detail.diffCount && ' · ' + detail.diffCount + ' 个文件'}
    </span>
  )
}

export function RecipientBar({
  target,
  alternatives,
  attribution,
  comparison,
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
  comparison?: Detail['comparison']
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
  const source = summary && comparison && !stale && '来自 ' + list(comparison.providers)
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
        {source && (
          <small className="summary-source row">
            <span className="ellipsis" title={source}>
              {source}
            </span>
            {comparison?.excerpt && <span>已摘录</span>}
          </small>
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
