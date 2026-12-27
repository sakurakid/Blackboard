import React, { useLayoutEffect, useRef } from 'react'
import { ChevronRight, ChevronUp, Gauge, RefreshCw } from 'lucide-react'
import {
  displayModel,
  family,
  names,
  type Profile,
  type Provider,
  type Snapshot,
} from '../shared'
import codex from './codex.svg'
import claude from './claude.svg'
import agy from './antigravity.svg'
import { active, providerStatus } from './provider-settings'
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

export function Logo({ p }: { p: Provider }) {
  return <img width={16} height={16} src={{ codex, claude, google: agy }[p]} alt={names[p]} />
}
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
  const info = entries.map((entry) => entry.name + ' ' + entry.description)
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
        const low = value !== undefined && value <= 20
        return (
          <span
            key={provider}
            className="quota-item"
            data-provider={provider}
            title={name + ' · ' + description}
          >
            {value !== undefined && !source && (
              <svg
                className="quota-ring"
                aria-hidden="true"
                viewBox="0 0 16 16"
                fill="none"
                strokeWidth={2.4}
              >
                <circle cx="8" cy="8" r="6" stroke="var(--stroke)" />
                <circle
                  cx="8"
                  cy="8"
                  r="6"
                  stroke="currentColor"
                  pathLength="100"
                  strokeDasharray={`${belowOne ? 0.5 : value} 100`}
                />
              </svg>
            )}
            <span className="quota-name">{name}</span>
            {!shared && source && <span className="quota-source">{source}</span>}
            {value !== undefined && (
              <>
                <span className="quota-window">{window}</span>
                <span className={'quota-value' + (low ? ' low' : '')}>
                  {low && (
                    <span aria-label="额度偏低" role="img">
                      !
                    </span>
                  )}
                  {belowOne ? '<1%' : value + '%'}
                </span>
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
}: {
  account: Profile
  now?: number
  refreshing?: boolean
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
  const when = a.updated
    ? new Date(a.updated).toLocaleString('zh-CN', {
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : ''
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
          <span>
            {w.reset
              ? new Date(w.reset).toLocaleString('zh-CN', {
                  month: 'numeric',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                }) + ' 重置'
              : '未提供重置时间'}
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
  const rows = quotaFamilies(group.models)
  const list = useRef<HTMLDetailsElement>(null)
  const returning = restore?.group === group.provider
  useLayoutEffect(() => {
    const panel = list.current
    if (!returning || !panel) return
    panel.open = true
    const item = [...panel.querySelectorAll('button')].find(
      (b) => b.dataset.family === restore.id,
    )
    const target = item || panel.querySelector('summary')
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: 'nearest' })
  }, [])
  if (!rows.length) return null
  const labels = rows.map(({ model }) => displayModel(model))
  const preview = labels.slice(0, 2).join(' · ') + (labels.length > 2 ? ' …' : '')
  return (
    <details className="quota-models" ref={list}>
      <summary title="展开查看可用型号">
        <ChevronRight />
        <span>{rows.length} 个型号</span>
        <span className="ellipsis" title={preview}>
          {preview}
        </span>
      </summary>
      {locate && canLocate(group) ? (
        <div className="quota-families">
          {rows.map(({ model, count }) => (
            <button
              key={family(model)}
              data-family={family(model)}
              title={'查看 ' + group.name + ' · ' + displayModel(model) + '，不会自动切换'}
              onClick={() => locate(quotaTarget(db, group, model))}
            >
              <span className="grow">{displayModel(model)}</span>
              {count > 1 && <small>{count} 档</small>}
              <ChevronRight />
            </button>
          ))}
        </div>
      ) : (
        <p>{labels.join(' · ')}</p>
      )}
    </details>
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
  const ready = groups.filter((g) => g.selectable || g.profile.manual)
  const other = groups.filter((g) => !g.selectable && !g.profile.manual)
  return (
    <div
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
                {partner ? '共享额度' : k === 'google' ? 'Antigravity' : a.info?.plan}
              </small>
              {partner ? (
                <small>本轮只读</small>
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
              <Catalog
                db={db}
                group={group}
                restore={restore}
                locate={partner && !allowPartner ? undefined : locate}
              />
            )}
            <Meters account={a} now={now} refreshing={refreshingFor(db, k)} />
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
        <small className="grow">底栏显示各组最低剩余比例</small>
        <button onClick={() => settings()}>额度设置</button>
      </div>
    </div>
  )
}
