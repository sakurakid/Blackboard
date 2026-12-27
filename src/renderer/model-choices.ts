import { partnerProblem } from '../partner'
import { quotaReading, refreshingFor } from './quota-info'
import { current } from './provider-settings'
import {
  family,
  levels,
  names,
  providers,
  tuning,
  type Model,
  type Profile,
  type Provider,
  type Snapshot,
  type Task,
} from '../shared'

export type Choice = { provider: Provider; model: Model; disabled: boolean; key: string }
export type QuotaTone = 'exhausted' | 'low' | 'muted'
export type QuickChoiceCommon = {
  provider: Provider
  accountBadge?: string
  quotaText: string
  quotaTone?: QuotaTone
  quotaTitle: string
  modelCount: number
  partnerCount: number
}
export type QuickChoiceState = QuickChoiceCommon &
  (
    | {
        kind: 'direct'
        active: boolean
        origin: 'current' | 'preference' | 'single'
        choice: Choice
        subtitle?: string
      }
    | {
        kind: 'expand'
        reason:
          | 'choose'
          | 'unavailable-preference'
          | 'unavailable-current'
          | 'account-changed'
        label: string
        detail?: string
      }
    | {
        kind: 'blocked'
        reason: 'missing' | 'failed' | 'signed-out' | 'refreshing' | 'empty'
        status: string
        action?: 'settings' | 'login'
      }
  )

const aliases: Record<Provider, string> = {
  codex: 'OpenAI',
  google: 'Gemini Antigravity 谷歌 反重力 agy',
  claude: 'Anthropic',
}

function compactAccount(a: Profile) {
  if (!a.native) return a.name
  if (a.info?.relay) return '中转站'
  return a.info?.plan || '本机 CLI'
}

export function browseCatalog(
  db: Pick<Snapshot, 'tools'>,
  provider: Provider,
  selectedModelId?: string,
): Model[] {
  const items = db.tools[provider].catalog || []
  if (provider !== 'google') return items
  const groups = new Map<string, Model>()
  for (const m of items)
    if (!groups.has(family(m)) || selectedModelId === m.id) groups.set(family(m), m)
  return [...groups.values()]
}

function partnerFamilies(
  db: Pick<Snapshot, 'tools'>,
  provider: Provider,
): Model[] {
  if (provider === 'codex') return []
  const sourceInfo = current(db, 'google')
  const pool =
    sourceInfo?.native && db.tools.google.version && !sourceInfo.info?.signedOut
      ? sourceInfo.info?.partner?.models || []
      : []
  const seen = new Set<string>()
  return pool.filter((m) => {
    if (provider === 'claude' && !m.id.startsWith('claude-')) return false
    const key = family(m)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function modelSubtitle(
  provider: Provider,
  rawCatalog: Model[],
  model: Model,
  effort?: string,
  fast?: boolean,
) {
  if (!model.id) return '沿用 ' + names[provider] + ' CLI 配置'
  const parts: string[] = []
  if (provider === 'google' && family(model) !== model.id) {
    const tier = model.id.split('-').at(-1) || ''
    if (tier) parts.push(levels[tier] || tier)
  } else {
    const cfg = tuning({ provider, modelId: model.id, effort, fast } as Task, rawCatalog)
    if (cfg.efforts.length && cfg.effort) parts.push(levels[cfg.effort] || cfg.effort)
    if (cfg.fast && fast) parts.push('快速')
  }
  return parts.length ? parts.join(' · ') : undefined
}

export function providerQuickChoice(
  db: Pick<Snapshot, 'tools' | 'refreshing' | 'refreshingProviders'>,
  task: Pick<Task, 'provider' | 'model' | 'modelId' | 'effort' | 'fast' | 'preferences'>,
  provider: Provider,
  options?: { reviewers?: readonly Provider[]; now?: number },
): QuickChoiceState {
  const now = options?.now ?? Date.now()
  const tool = db.tools[provider]
  const account = current(db, provider)
  const rawCatalog = tool.catalog || []
  const browse = browseCatalog(db, provider, task.provider === provider ? task.modelId : undefined)
  const modelCount = browse.filter((m) => m.id).length
  const partnerCount = options?.reviewers ? 0 : partnerFamilies(db, provider).length
  const accountBadge =
    provider !== 'google' && account && (tool.profiles.length > 1 || !account.native)
      ? compactAccount(account)
      : undefined
  const reading = account
    ? quotaReading(account, refreshingFor(db, provider), now)
    : { source: '未知', description: '暂无额度数据' }
  const exhausted = reading.value === 0 && !reading.belowOne
  const quotaText =
    reading.value !== undefined
      ? [
          reading.source,
          reading.window,
          reading.belowOne ? '<1%' : reading.value + '%',
          exhausted ? '· 用尽' : '',
        ]
          .filter(Boolean)
          .join(' ')
      : reading.source
  const quotaTone: QuotaTone | undefined = exhausted
    ? 'exhausted'
    : reading.value !== undefined
      ? reading.belowOne || reading.value <= 20
        ? 'low'
        : undefined
      : 'muted'
  const common: QuickChoiceCommon = {
    provider,
    ...(accountBadge ? { accountBadge } : {}),
    quotaText,
    ...(quotaTone ? { quotaTone } : {}),
    quotaTitle: reading.description,
    modelCount,
    partnerCount,
  }

  if (!tool.path)
    return { ...common, kind: 'blocked', reason: 'missing', status: '未找到', action: 'settings' }
  if (!tool.version)
    return { ...common, kind: 'blocked', reason: 'failed', status: '检测失败', action: 'settings' }
  if (account?.info?.signedOut)
    return { ...common, kind: 'blocked', reason: 'signed-out', status: '未登录', action: 'login' }
  if (refreshingFor(db, provider) && !rawCatalog.some((m) => m.id))
    return { ...common, kind: 'blocked', reason: 'refreshing', status: '正在读取型号…' }
  if (!rawCatalog.length)
    return { ...common, kind: 'blocked', reason: 'empty', status: '未获取到型号' }

  if (provider === task.provider) {
    const savedCurrent = task.preferences?.[provider]
    const currentAccountChanged =
      !!savedCurrent &&
      ((savedCurrent.account !== undefined && savedCurrent.account !== tool.account) ||
        (savedCurrent.identity !== undefined &&
          account?.info?.identity !== undefined &&
          savedCurrent.identity !== account.info.identity))
    if (currentAccountChanged)
      return {
        ...common,
        kind: 'expand',
        reason: 'account-changed',
        label: '账号已切换，请重选',
        detail: account ? compactAccount(account) : undefined,
      }
    const matched = rawCatalog.find((m) =>
      task.modelId === undefined ? m.label === task.model : m.id === task.modelId,
    )
    if (!matched)
      return {
        ...common,
        kind: 'expand',
        reason: 'unavailable-current',
        label: task.modelId ? '当前型号暂不可用' : '请选择型号',
        ...(task.modelId ? { detail: task.model } : {}),
      }
    const subtitle = modelSubtitle(provider, rawCatalog, matched, task.effort, task.fast)
    return {
      ...common,
      kind: 'direct',
      active: true,
      origin: 'current',
      choice: { provider, model: matched, disabled: false, key: provider + ':' + matched.id },
      ...(subtitle ? { subtitle } : {}),
    }
  }

  const saved = task.preferences?.[provider]
  if (saved) {
    const accountChanged =
      (saved.account !== undefined && saved.account !== tool.account) ||
      (saved.identity !== undefined &&
        account?.info?.identity !== undefined &&
        saved.identity !== account.info.identity)
    if (accountChanged)
      return {
        ...common,
        kind: 'expand',
        reason: 'account-changed',
        label: '账号已切换，请重选',
        detail: account ? compactAccount(account) : undefined,
      }
    const matched = rawCatalog.find((m) =>
      saved.modelId === undefined
        ? m.label === saved.model
        : m.id === saved.modelId && (provider !== 'google' || m.id !== ''),
    )
    if (!matched)
      return {
        ...common,
        kind: 'expand',
        reason: 'unavailable-preference',
        label: '原偏好已不可用',
        detail: saved.model,
      }
    const subtitle = modelSubtitle(provider, rawCatalog, matched, saved.effort, saved.fast)
    return {
      ...common,
      kind: 'direct',
      active: false,
      origin: 'preference',
      choice: { provider, model: matched, disabled: false, key: provider + ':' + matched.id },
      ...(subtitle ? { subtitle } : {}),
    }
  }

  if (browse.length === 1) {
    const only = browse[0]
    const subtitle = modelSubtitle(provider, rawCatalog, only)
    return {
      ...common,
      kind: 'direct',
      active: false,
      origin: 'single',
      choice: { provider, model: only, disabled: false, key: provider + ':' + only.id },
      ...(subtitle ? { subtitle } : {}),
    }
  }

  return {
    ...common,
    kind: 'expand',
    reason: 'choose',
    label: '选择型号',
    detail: modelCount ? modelCount + ' 个型号' : browse.length + ' 项',
  }
}

export function namedProvider(query: string) {
  const name = query.trim().toLowerCase()
  return providers.find((p) =>
    (names[p] + ' ' + aliases[p]).toLowerCase().split(' ').includes(name),
  )
}

function words(value: string) {
  return value.trim().toLowerCase().split(/\s+/).filter(Boolean)
}

// Browsing keeps the CLI's family order intact. A search includes all effort
// variants and gives exact identifiers priority over substrings.
export function modelChoices(
  db: Pick<Snapshot, 'tools' | 'refreshing' | 'refreshingProviders'>,
  provider: Provider,
  query: string,
  browse: Model[],
): Choice[] {
  const terms = words(query)
  const exact = terms.join(' ')
  const result: (Choice & { rank: number })[] = []
  for (const p of terms.length ? providers : [provider]) {
    const tool = db.tools[p]
    const items = terms.length ? tool.catalog || [] : browse
    const account = current(db, p)
    const sourceInfo =
      p === 'google' || (!terms.length && p === 'claude') ? current(db, 'google') : undefined
    // The same route is discoverable under its CLI and its actual model
    // family. Full-text search lists it only once, under Antigravity.
    const pool =
      sourceInfo?.native && db.tools.google.version && !sourceInfo.info?.signedOut
        ? sourceInfo.info?.partner?.models || []
        : []
    const families = new Set<string>()
    const extra = terms.length
      ? pool
      : pool.filter((m) => {
          if (p === 'claude' && !m.id.startsWith('claude-')) return false
          const key = family(m)
          if (families.has(key)) return false
          families.add(key)
          return true
        })
    const catalog =
      p === 'claude' && extra.length && (!tool.version || account?.info?.signedOut)
        ? extra
        : [...items, ...extra]
    const source = (names[p] + ' ' + aliases[p]).toLowerCase()
    for (const model of catalog) {
      if (!model.id && refreshingFor(db, p) && catalog.length <= 1) continue
      let rank = 0
      if (terms.length) {
        const label = model.label.toLowerCase()
        const id = model.id.toLowerCase()
        const text =
          (model.partner ? 'antigravity 反重力 agy' : source) + ' ' + label + ' ' + id
        if (!terms.every((term) => text.includes(term))) continue
        rank =
          id === exact
            ? 0
            : label === exact
              ? 1
              : label.startsWith(exact) || id.startsWith(exact)
                ? 2
                : 3
      }
      result.push({
        provider: model.partner ? 'google' : p,
        model,
        disabled: model.partner
          ? !!partnerProblem(sourceInfo?.info, model.id)
          : !tool.version || !!account?.info?.signedOut,
        key: (model.partner ? 'partner' : p) + ':' + model.id,
        rank,
      })
    }
  }
  if (terms.length) result.sort((a, b) => a.rank - b.rank)
  return result
}

// Retain an explicit keyboard target by key across catalog refreshes. If a
// selected row disappears, Enter must not pick the row that shifted into it.
export function activeChoice(rows: Choice[], cursor: string | undefined, query: string) {
  if (cursor !== undefined) return rows.find((row) => row.key === cursor && !row.disabled)
  if (query.trim() && !rows[0]?.disabled) return rows[0]
}
export function moveChoice(rows: Choice[], from: Choice | undefined, direction: 1 | -1) {
  const n = rows.length
  const start = from ? rows.indexOf(from) : direction === 1 ? -1 : 0
  for (let i = 1; i <= n; i++) {
    const item = rows[(start + i * direction + n) % n]
    if (!item.disabled) return item
  }
}
