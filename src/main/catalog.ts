import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { levels, aliases, partnerId, type Model } from '../shared'

function unique(items: Model[]) {
  const ids = new Set<string>(),
    labels = new Set<string>()
  return items.filter(({ id, label }) => {
    if (
      !/^[a-z0-9][a-z0-9_.:-]{0,99}$/i.test(id) ||
      !label ||
      label.length > 100 ||
      /[\x00-\x1f]/.test(label) ||
      ids.has(id) ||
      labels.has(label)
    )
      return false
    ids.add(id)
    labels.add(label)
    return true
  })
}
// Preserve Codex's capability order, including new families unknown to this build.
export function codexModels(data: unknown): Model[] {
  if (!Array.isArray(data)) return []
  return unique(
    data.flatMap((item) => {
      const id = item?.model || item?.id
      if (item?.hidden || typeof id !== 'string') return []
      const m: Model = { id, label: typeof item.displayName === 'string' ? item.displayName : id }
      if (Array.isArray(item.supportedReasoningEfforts)) {
        m.efforts = item.supportedReasoningEfforts
          .map((x: any) => x?.reasoningEffort)
          .filter((x: unknown) => typeof x === 'string' && Object.hasOwn(levels, x))
        if (m.efforts?.includes(item.defaultReasoningEffort))
          m.defaultEffort = item.defaultReasoningEffort
      }
      if (
        item.serviceTiers?.some?.((x: any) => x.id === 'priority') ||
        item.additionalSpeedTiers?.includes?.('fast')
      )
        m.fast = true
      return [m]
    }),
  )
}
export function googleModels(stdout: string): Model[] {
  return agyModels(stdout, false)
}
// Partners are one-off choices only. Never mix them into the default catalog.
export function partnerModels(stdout: string): Model[] {
  return agyModels(stdout, true).map((m) => ({ ...m, partner: true }))
}
function agyModels(stdout: string, partner: boolean) {
  // Preserve the family order from agy, ranking reasoning levels within each family.
  const groups = new Map<string, Model[]>()
  const levels = ['xhigh', 'high', 'medium', 'low']
  const rank = (id: string) => levels.indexOf(id.split('-').at(-1)!)
  for (const line of stdout.split(/\r?\n/)) {
    const match = /^([\w.-]+)\s+(.+)$/.exec(line.trim())
    if (!match) continue
    const [, id, label] = match
    if (partner ? !partnerId(id) : !/^gemini-[\w.-]+$/.test(id)) continue
    const family = id.replace(/-(xhigh|high|medium|low)$/, '')
    if (!groups.has(family)) groups.set(family, [])
    groups.get(family)!.push({ id, label })
  }
  return unique([...groups.values()].flatMap((group) => group.sort((a, b) => rank(a.id) - rank(b.id))))
}
export function claudeModels() {
  let cfg: any = {}
  try {
    const dir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
    cfg = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'))
  } catch {}
  const env = { ...cfg?.env, ...process.env }
  const ids = [
    cfg?.model,
    env.ANTHROPIC_MODEL,
    ...aliases.map((a) => env['ANTHROPIC_DEFAULT_' + a.id.toUpperCase() + '_MODEL']),
  ]
  const options = ids
    .filter(
      (id): id is string => typeof id === 'string' && /^claude-(opus|sonnet|haiku)-[\d.-]+$/.test(id),
    )
    .map((id) => ({
      id,
      label: id.replace(
        /^claude-(\w+)-(\d+)-(\d+)/,
        (_, family, major, minor) =>
          family[0].toUpperCase() + family.slice(1) + ' ' + major + '.' + minor,
      ),
    }))
  return unique(
    aliases.flatMap((a) => [...options.filter((m) => m.id.startsWith('claude-' + a.id + '-')), a]),
  ).map((m) =>
    /^(claude-)?(opus|sonnet)/.test(m.id)
      ? { ...m, efforts: ['low', 'medium', 'high', ...(m.id.includes('opus') ? ['xhigh', 'max'] : [])] }
      : m,
  )
}
