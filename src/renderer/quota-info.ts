import {
  family,
  type Model,
  names,
  providers,
  type Profile,
  type Provider,
  type Snapshot,
} from '../shared'
import { partnerLabel } from '../partner'
import { active, available, current } from './provider-settings'

const quotaName = (p: Provider) => (p === 'google' ? 'Gemini' : names[p])

type Reading = {
  stale?: true
  value?: number
  belowOne?: true
  window?: string
  source: string
  description: string
}

function shortWindow(label: string) {
  const match = /^(\d{1,5})\s*(小时|天|分钟)$/.exec(label)
  if (!match) return '最低'
  const units: Record<string, string> = { 小时: 'h', 天: 'd', 分钟: 'm' }
  return match[1] + units[match[2]]
}

export function quotaPercent(
  window: Pick<Profile['windows'][number], 'remaining' | 'belowOne'>,
) {
  return window.belowOne ? '<1%' : window.remaining + '%'
}

function minimum(windows: Profile['windows']) {
  const value = (w: (typeof windows)[number]) => (w.belowOne ? 0.5 : w.remaining)
  return windows.reduce((a, b) => (value(a) <= value(b) ? a : b))
}

export function quotaReading(a: Profile, refreshing: boolean, now: number): Reading {
  const { info, updated } = a
  const status = (source: string, description = source) => ({ source, description })
  if (info?.signedOut) return status('未登录')
  if (info?.relay) return status('中转', '中转站未提供额度')
  const windows = active(a, now)
  if (!windows.length) {
    if (a.windows.length)
      return { ...status(refreshing ? '刷新中' : '待刷新', '额度已过期，请刷新'), stale: true }
    if (refreshing) return status('读取中')
    return status('未知', info?.note || '暂无额度数据')
  }
  if (
    !updated ||
    !Number.isFinite(updated) ||
    updated > now ||
    (a.native && !info) ||
    windows.some(
      ({ remaining }) => !Number.isFinite(remaining) || remaining < 0 || remaining > 100,
    )
  )
    return status('未知', '没有有效的额度数据')
  const isRecord = !!a.manual && !info?.windows.length
  if (!info?.cached && !isRecord && now - updated >= 300000)
    return { ...status(refreshing ? '刷新中' : '待刷新', '上次读取已超过 5 分钟'), stale: true }
  // Display one actual limit, never an average across windows or accounts.
  const tightest = minimum(windows)
  const source = info?.cached ? '缓存' : isRecord ? '记录' : ''
  const recorded = source
    ? source + ' · ' + new Date(updated).toLocaleTimeString('zh-CN') + ' · '
    : ''
  return {
    value: tightest.remaining,
    ...(tightest.belowOne ? { belowOne: true as const } : {}),
    window: shortWindow(tightest.label),
    source,
    description: recorded + tightest.label + '剩余 ' + quotaPercent(tightest),
  }
}

export function partnerProfile(db: Pick<Snapshot, 'tools'>) {
  const a = current(db, 'google')
  const pool = a?.info?.partner
  if (!a?.native || !pool?.models.length || !db.tools.google.version || a.info?.signedOut)
    return
  const name = partnerLabel(pool.models) + ' · 反重力'
  const updated = a.info!.updated
  const profile: Profile = {
    name,
    native: true,
    windows: pool.windows,
    updated,
    info: {
      note: '暂无共享额度数据',
      windows: pool.windows,
      updated,
    },
  }
  return { name, profile, models: pool.models }
}

type ReadingState = Pick<Snapshot, 'refreshing' | 'refreshingProviders'>
export function refreshingFor(db: ReadingState, provider: Provider | 'partner') {
  return (
    db.refreshingProviders?.includes(provider === 'partner' ? 'google' : provider) ??
    !!db.refreshing
  )
}
type QuotaDB = Pick<Snapshot, 'tools'> & ReadingState & Partial<Pick<Snapshot, 'current'>>
export type QuotaGroup = {
  provider: Provider | 'partner'
  name: string
  profile: Profile
  models: Model[]
  selectable: boolean
  reading: Reading
}
export function quotaGroups(db: QuotaDB, now = Date.now()): QuotaGroup[] {
  const result: QuotaGroup[] = []
  const partner = partnerProfile(db)
  for (const provider of providers) {
    const profile = current(db, provider)
    if (!profile) continue
    result.push({
      provider,
      profile,
      name: partner && provider === 'claude' ? 'Claude Code' : quotaName(provider),
      selectable: available(db, provider),
      models: db.tools[provider].catalog || [],
      reading: quotaReading(profile, refreshingFor(db, provider), now),
    })
  }
  if (partner)
    result.push({
      ...partner,
      provider: 'partner',
      selectable: true,
      reading: quotaReading(partner.profile, refreshingFor(db, 'google'), now),
    })
  return result
}

// Deliberately independent of the open task, its recipients and running steps.
export function quotaEntries(db: QuotaDB, now = Date.now()) {
  return quotaGroups(db, now)
    .filter((g) => g.selectable)
    .map(({ provider, name, reading }) => ({ provider, name, ...reading }))
}

export function quotaFamilies(models: Model[], selected?: string) {
  const groups = new Map<string, { model: Model; count: number; current?: true }>()
  for (const model of models) {
    if (!model.id) continue
    const id = family(model)
    const entry = groups.get(id) ?? { model, count: 0 }
    entry.count++
    if (model.id === selected) entry.current = true
    groups.set(id, entry)
  }
  const rows = [...groups.values()]
  const index = rows.findIndex((row) => row.current)
  if (index > 0) rows.unshift(...rows.splice(index, 1))
  return rows
}

export function canLocate(g: QuotaGroup) {
  return (
    g.selectable &&
    !g.reading.stale &&
    !(g.provider === 'partner' && g.reading.value === 0 && !g.reading.belowOne)
  )
}

// The preview may survive several account or catalog updates. Invalidate it
// instead of selecting a similarly named model from a different route.
export function quotaTarget(db: QuotaDB, group: QuotaGroup, model: Model) {
  const provider = group.provider === 'partner' ? 'google' : group.provider
  const tool = db.tools[provider]
  const id = family(model)
  const scope = JSON.stringify([
    db.current,
    tool.path,
    tool.account,
    current(db, provider)?.info?.identity,
    group.models.filter((m) => family(m) === id).map((m) => [m.id, m.label]),
  ])
  return { provider, group: group.provider, name: group.name, model, id, scope }
}
export type QuotaTarget = ReturnType<typeof quotaTarget>
export function currentTarget(db: QuotaDB, target: QuotaTarget, now = Date.now()) {
  const group = quotaGroups(db, now).find((g) => g.provider === target.group)
  return (
    !!group && canLocate(group) && quotaTarget(db, group, target.model).scope === target.scope
  )
}
