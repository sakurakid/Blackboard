import React, { useLayoutEffect, useRef, useState } from 'react'
import {
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Gauge,
  RefreshCw,
  RotateCcw,
} from 'lucide-react'
import {
  displayModel,
  family,
  selectedTask,
  type Profile,
  type Provider,
  type Snapshot,
} from '../shared'
import { Logo } from './provider-logo'
import { active, needsReselection, providerStatus } from './provider-settings'
import {
  quotaReading,
  quotaGroups,
  quotaEntries,
  quotaFamilies,
  canLocate,
  quotaPercent,
  quotaTarget,
  type QuotaGroup,
  type QuotaTarget,
  refreshingFor,
} from './quota-info'

export { Logo }
export function accountName(a: Profile, compact = false) {
  if (!a.native) return a.name
  if (a.info?.relay) return '中转站'
  return compact ? a.info?.plan || '本机 CLI' : a.info?.identity || a.info?.plan || '本机 CLI'
}
export function displayQuota(a: Profile) {
  if (a.info?.signedOut) return '未登录'
  if (a.info?.relay) return '中转'
  if (a.native && !a.info) return '…'
  return quota(a)
}
export function source(a: Profile) {
  if (a.info?.signedOut) return '未登录'
  if (a.native && !a.info) return '正在读取额度…'
  if (a.info?.relay) return '中转站不提供额度'
  const read = quotaReading(a, false, Date.now())
  return read.value === undefined
    ? read.stale
      ? '待刷新'
      : a.info?.note || '额度未知'
    : (read.source ? read.source + ' · ' : '') + '剩余 ' + quota(a)
}
export function quota(a: Profile) {
  const read = quotaReading(a, false, Date.now())
  return read.value === undefined ? '—' : read.belowOne ? '<1%' : read.value + '%'
}
export function Bar({ pct }: { pct: string }) {
  if (pct === '<1%') pct = '1%'
  return (
    <span className="rail">
      <i
        style={{
          width: pct === '—' ? '0' : pct,
          background:
            parseFloat(pct) <= 10
              ? 'var(--red)'
              : parseFloat(pct) <= 25
                ? 'var(--gold)'
                : undefined,
        }}
      />
    </span>
  )
}
export function Usage({
  db,
  open,
  toggle,
}: {
  db: Snapshot
  open: boolean
  toggle: React.MouseEventHandler<HTMLButtonElement>
}) {
  const entries = quotaEntries(db)
  const low = (value?: number) => value !== undefined && value <= 20
  const info = entries.map(
    ({ name, description, value }) =>
      name + ' ' + description + (low(value) ? '，额度偏低' : ''),
  )
  // A shared status can stand in for repeated missing readings, never for
  // equal percentages, cached results or manual records.
  const first = entries[0]?.source
  const shared =
    entries.length > 1 &&
    ['未知', '读取中', '待刷新', '刷新中'].includes(first) &&
    entries.every((entry) => entry.value === undefined && entry.source === first)
  const caption = !entries.length
    ? '模型与额度'
    : shared
      ? '额度' + first
      : entries.some((entry) => entry.value !== undefined)
        ? '剩余'
        : '额度'
  return (
    <button
      title="账号与剩余额度"
      aria-label={['账号与剩余额度', ...info].join('，')}
      aria-haspopup="dialog"
      aria-expanded={open}
      className="quota-entry"
      onClick={toggle}
    >
      {!entries.length && <Gauge />}
      <span className="quota-caption">{caption}</span>
      {entries.map(({ provider, name, value, belowOne, window, source, description }) => {
        return (
          <span
            key={provider}
            className="quota-item"
            data-provider={provider}
            title={name + ' · ' + description + (low(value) ? ' · 额度偏低' : '')}
          >
            <span className="quota-name">{name}</span>
            {!shared && source && <span className="quota-source">{source}</span>}
            {value !== undefined && (
              <>
                <span className={'quota-value' + (low(value) ? ' low' : '')}>
                  {belowOne ? '<1%' : value + '%'}
                </span>
                <span className="quota-window">{window}</span>
              </>
            )}
          </span>
        )
      })}
      <ChevronUp className="quota-toggle" />
    </button>
  )
}

export function Meters({
  account: a,
  now = Date.now(),
  refreshing = false,
  compact = false,
}: {
  account: Profile
  now?: number
  refreshing?: boolean
  compact?: boolean
}) {
  if (a.info?.signedOut) return <p className="gold">{a.info.note}</p>
  if (a.info?.relay) return <p className="muted">中转站未提供额度</p>
  const read = quotaReading(a, refreshing, now)
  const windows = active(a, now)
  if (!windows.length || (read.value === undefined && !read.stale))
    return (
      <p className="muted">
        {a.native && !a.info && refreshing ? '正在读取本机账号…' : read.description}
      </p>
    )
  const format = (date: number | string) =>
    new Date(date).toLocaleString('zh-CN', {
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  const when = a.updated ? format(a.updated) : ''
  return (
    <>
      {read.stale ? (
        <small className="previous-reading">已过期 · 上次读取 {when}</small>
      ) : a.info?.cached ? (
        <small className="gold">
          {a.info.note} · 上次读取 {when}
        </small>
      ) : null}
      {windows.map((w, i) => (
        <div className={'meter' + (read.stale ? ' previous-reading' : '')} key={w.label + i}>
          <span className="ellipsis" title={w.label}>
            {w.label}
          </span>
          <Bar pct={quotaPercent(w)} />
          <b>{quotaPercent(w)}</b>
          <span title={w.reset && compact ? '额度重置时间' : undefined}>
            {!w.reset ? (
              '未提供重置时间'
            ) : compact ? (
              <>
                <RotateCcw aria-label="重置时间" />
                {format(w.reset)}
              </>
            ) : (
              format(w.reset) + ' 重置'
            )}
          </span>
        </div>
      ))}
      {!a.info?.cached && !read.stale && !a.native && (
        <small>
          {a.manual && !a.info?.windows.length ? '手动记录' : '上次读取'} · {when}
        </small>
      )}
    </>
  )
}

type Locate = (target: QuotaTarget) => void

function selectedModel(db: Snapshot, provider: QuotaGroup['provider']) {
  const t = selectedTask(db)
  if (!t) return
  if (provider === 'partner')
    return t.direct?.kind === 'partner' ? t.direct.model?.id : undefined
  if (!t.direct && t.provider === provider && !needsReselection(db, t, provider))
    return t.modelId
}

function Catalog({
  db,
  group,
  locate,
  restore,
}: {
  db: Snapshot
  group: QuotaGroup
  locate?: Locate
  restore?: QuotaTarget
}) {
  const { provider } = group
  const rows = quotaFamilies(group.models, selectedModel(db, provider))
  const labels = rows.slice(0, 3).map((row) => displayModel(row.model))
  const wide = (name: string) =>
    name.length > 18 || (name.length > 8 && /[^\x00-\x7f]/.test(name))
  const long = labels.some(wide)
  const limit = long || labels.join('').length > 32 ? 2 : 3
  const extra = rows.length - limit
  const expandable = extra > 0 || long
  const [open, setOpen] = useState(
    restore?.group === provider &&
      rows.findIndex(({ model }) => family(model) === restore.id) >= limit,
  )
  const expanded = expandable && open
  const list = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = list.current
    if (!expanded || !el?.nextElementSibling?.matches(':focus-visible')) return
    const buttons = el.querySelectorAll('button')
    const next = buttons[limit] ?? buttons[0] ?? el
    next.focus()
  }, [expanded])
  if (!rows.length) return null
  const visible = expanded ? rows : rows.slice(0, limit)
  // Only a visible truncated name should shrink beside a short neighbour.
  const clipped = !expanded && labels.slice(0, limit).some(wide)
  return (
    <div className="quota-models">
      <div
        className="quota-families"
        ref={list}
        tabIndex={expanded && !locate ? 0 : undefined}
        data-expanded={expanded || undefined}
      >
        {visible.map(({ model, count, current }) => {
          const label = displayModel(model)
          const id = family(model)
          // Keep the distinguishing suffix visible even when several long labels share a prefix.
          const glyphs = clipped && wide(label) ? Array.from(label) : undefined
          const className = clipped && !glyphs ? 'quota-fit' : undefined
          const name = !glyphs ? (
            label
          ) : (
            <>
              <span className="ellipsis">{glyphs.slice(0, -4).join('')}</span>
              <span>{glyphs.slice(-4).join('')}</span>
            </>
          )
          const details = (
            <>
              {current && <Check aria-hidden="true" />}
              <span className="grow">{name}</span>
              {count > 1 && <small>{count} 档</small>}
            </>
          )
          return locate ? (
            <button
              key={id}
              className={className}
              data-family={id}
              aria-current={current}
              aria-label={label + (count > 1 ? '，' + count + ' 档' : '')}
              title={'预览 ' + group.name + ' · ' + label + '，确认后才切换'}
              onClick={() => locate(quotaTarget(db, group, model))}
            >
              {details}
            </button>
          ) : (
            <span key={id} className={className} aria-current={current} title={label}>
              {details}
            </span>
          )
        })}
      </div>
      {expandable && (
        <button
          className="quota-more"
          aria-expanded={expanded}
          aria-label={
            expanded
              ? '收起' + group.name + '型号'
              : '展开' + group.name + '全部 ' + rows.length + ' 个型号'
          }
          onClick={() => setOpen(!expanded)}
        >
          {expanded ? '收起' : extra > 0 ? '另 ' + extra + ' 个' : '展开'}
          <ChevronDown />
        </button>
      )}
    </div>
  )
}

export function QuotaOverview({
  db,
  refresh,
  settings,
  accounts,
  locate,
  restore,
  allowPartner,
}: {
  db: Snapshot
  refresh: () => void
  settings: (p?: Provider) => void
  accounts: (p: Provider) => void
  locate?: Locate
  restore?: QuotaTarget
  allowPartner: boolean
}) {
  const now = Date.now()
  const groups = quotaGroups(db, now)
  const overview = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const panel = overview.current
    if (!panel || !restore) return
    const item = [
      ...panel.querySelectorAll<HTMLButtonElement>(
        '[data-provider="' + restore.group + '"] button[data-family]',
      ),
    ].find((b) => b.dataset.family === restore.id)
    const target = item || panel.querySelector<HTMLButtonElement>('button:enabled')
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: 'nearest' })
  }, [])
  const ready = groups.filter((g) => g.selectable || g.profile.manual)
  const other = groups.filter((g) => !g.selectable && !g.profile.manual)
  const preview = (g: QuotaGroup) =>
    canLocate(g) && (g.provider !== 'partner' || allowPartner) && g.models.some((m) => m.id)
      ? locate
      : undefined
  return (
    <div
      ref={overview}
      className="usage-panel account-overview"
      data-partner={groups.some((g) => g.provider === 'partner') || undefined}
    >
      <div className="row panel-head">
        <b className="grow">模型与剩余额度</b>
        <button title="刷新本机账号与额度" disabled={db.refreshing} onClick={refresh}>
          <RefreshCw className={db.refreshing ? 'spin' : ''} />
          {db.refreshing ? '刷新中' : '刷新'}
        </button>
      </div>
      {ready.map((group) => {
        const { provider: k, profile: a } = group
        const partner = k === 'partner'
        return (
          <section key={k} data-provider={k}>
            <div className="row quota-head">
              <Logo p={partner ? 'google' : k} />
              <b>{group.name}</b>
              <small className="grow ellipsis">
                {partner ? '组内型号共用' : k === 'google' ? 'Antigravity' : a.info?.plan}
              </small>
              {partner ? (
                <small>仅限只读</small>
              ) : k === 'google' ? (
                <span className="account-id ellipsis">{a.info?.identity}</span>
              ) : (
                <button className="account-id" title="选择账号" onClick={() => accounts(k)}>
                  <span className="ellipsis">{accountName(a)}</span>
                  <ChevronRight />
                </button>
              )}
            </div>
            {group.selectable && (
              <Catalog db={db} group={group} restore={restore} locate={preview(group)} />
            )}
            <Meters account={a} now={now} refreshing={refreshingFor(db, k)} compact />
          </section>
        )
      })}
      {other.map(({ provider: k, profile: a, name }) => {
        if (k === 'partner') return null
        const tool = db.tools[k]
        const status = providerStatus(tool, a)
        const missingModels = k === 'google' && !!tool.version && !a.info?.signedOut
        const switchable = k !== 'google' && tool.version && tool.profiles.length > 1
        return (
          <section key={k} data-provider={k} className="inactive-quota">
            <div className="row unavailable-provider">
              <Logo p={k} />
              <b>{name}</b>
              <small className="grow ellipsis">
                {missingModels ? (refreshingFor(db, k) ? '读取中' : '未获取到型号') : status}
              </small>
              {switchable && <button onClick={() => accounts(k)}>切换账号</button>}
              <button onClick={() => settings(k)}>
                {a.info?.signedOut ? '登录说明' : '检查设置'}
                <ChevronRight />
              </button>
            </div>
          </section>
        )
      })}
      <div className="row border">
        <small className="grow">
          {ready.some(preview) ? '点击型号预览，确认后才切换' : '底栏显示各组最低剩余比例'}
        </small>
        <button onClick={() => settings()}>额度设置</button>
      </div>
    </div>
  )
}
