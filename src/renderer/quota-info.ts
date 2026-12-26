import {
  displayModel,
  names,
  providers,
  type Profile,
  type Provider,
  type Snapshot,
  type Tool,
} from '../shared'
import { partnerLabel } from '../partner'
import { active, available, current } from './provider-settings'

export const quotaName = (p: Provider) => (p === 'google' ? 'Gemini' : names[p])

export function quotaModels(tool: Tool) {
  return [...new Set(tool.catalog?.filter((model) => model.id).map(displayModel))]
}

type Reading = {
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

export function minimum(windows: Profile['windows']) {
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
    if (refreshing) return status('读取中')
    if (a.windows.length) return status('待刷新', '额度已过期，请刷新')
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
    return status(refreshing ? '刷新中' : '待刷新', '上次读取已超过 5 分钟')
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

// Deliberately independent of the open task, its recipients and running steps.
export function quotaEntries(db: Pick<Snapshot, 'tools' | 'refreshing'>, now = Date.now()) {
  const rows: (Reading & { provider: Provider | 'partner'; name: string })[] = providers
    .filter((p) => available(db, p))
    .map((p) => ({
      provider: p,
      name: quotaName(p),
      ...quotaReading(current(db, p), !!db.refreshing, now),
    }))
  const partner = partnerProfile(db)
  if (partner)
    rows.push({
      provider: 'partner',
      name: partner.name,
      ...quotaReading(partner.profile, !!db.refreshing, now),
    })
  return rows
}
