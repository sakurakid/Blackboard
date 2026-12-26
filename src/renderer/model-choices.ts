import { partnerProblem } from '../partner'
import { refreshingFor } from './quota-info'
import { current } from './provider-settings'
import { family, names, providers, type Model, type Provider, type Snapshot } from '../shared'

export type Choice = { provider: Provider; model: Model; disabled: boolean; key: string }

const aliases: Record<Provider, string> = {
  codex: 'OpenAI',
  google: 'Gemini Antigravity 谷歌 反重力 agy',
  claude: 'Anthropic',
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
