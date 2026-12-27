import type { Change, Model, Provider, Run, Task } from './shared'
import { turnModel } from './turn-options'

// A different account, effort level or CLI route is not an independent author.
// Only recognise an explicit family from the chosen ID, never infer a model's
// identity from prose in its answer. Local relay aliases may still be opaque.
export function identity(provider: Provider, id?: string): Provider {
  if (/^claude-/i.test(id || '')) return 'claude'
  if (/^gemini-/i.test(id || '')) return 'google'
  if (/^(?:gpt|codex)-/i.test(id || '')) return 'codex'
  return provider
}

// Git uses slash-separated paths and reports renames as delete + add. Keep a
// conservative boundary for Windows worktrees and case-only renames.
export const pathKey = (name: string) => name.normalize('NFC').toLowerCase()

// Retry replaces failed attempts, including stopped and interrupted ones.
// Keep only their file attribution. Never retain prompts, prior replies or a
// detached patch that was not actually applied to this workspace.
export function preserveWriters(task: Task, replaced: Run[]) {
  const prior = task.earlierWrites?.slice() || []
  for (const run of replaced) {
    if (run.state === '已完成' || run.isolated || !run.files?.length) continue
    const { provider, modelId } = run
    const i = prior.findIndex(
      (entry) =>
        entry.provider === provider &&
        identity(provider, entry.modelId) === identity(provider, modelId),
    )
    const files = [...new Set([...(prior[i]?.files || []), ...run.files])]
    prior[i < 0 ? prior.length : i] = { provider, modelId, files }
  }
  if (prior.length) task.earlierWrites = prior
}

export function pairOptions(
  task: Task,
  available: Provider[],
  catalog: (p: Provider) => Model[],
) {
  const family = (p: Provider) => identity(p, turnModel(task, p, catalog(p)).modelId)
  const actors = available
    .slice()
    .sort((a, b) => Number(b === task.provider) - Number(a === task.provider))
  return actors.flatMap((actor) =>
    available
      .filter((p) => actor !== p && family(actor) !== family(p))
      .map((reviewer) => [actor, reviewer]),
  )
}

// Keep the user's current model first when eligible. Order is not a role:
// Codex + Gemini and Gemini + Codex represent the same two independent reads.
export function reviewPairs(
  task: Task,
  eligible: readonly Provider[],
  catalog: (p: Provider) => Model[],
) {
  const family = (p: Provider) => identity(p, turnModel(task, p, catalog(p)).modelId)
  return eligible.flatMap((a, i) =>
    eligible
      .slice(i + 1)
      .filter((b) => family(a) !== family(b))
      .map((b) => [a, b]),
  )
}

export function reviewOptions(
  task: Task,
  detail: { changes: Pick<Change, 'path'>[]; committed?: Change[] } | undefined,
  available: readonly Provider[],
  catalog: (p: Provider) => Model[],
) {
  const changes = detail?.changes.length ? detail.changes : detail?.committed || []
  const paths = new Set(changes.map((c) => pathKey(c.path)))
  const written = new Set<string>()
  const authors = new Set<Provider>()
  const families = new Set<Provider>()
  if (paths.size) {
    // Keep every recorded contributor, including earlier authors and failed
    // commands with real writes. Ignore work which never reached this tree.
    const record = (run: Pick<Run, 'files' | 'modelId' | 'provider'>) => {
      for (const file of run.files || []) {
        const key = pathKey(file)
        if (!paths.has(key)) continue
        written.add(key)
        authors.add(run.provider)
        families.add(identity(run.provider, run.modelId))
      }
    }
    task.earlierWrites?.forEach(record)
    for (const run of task.runs) if (!run.isolated && run.files?.length) record(run)
  }
  const choices = available.filter(
    (p) =>
      !authors.has(p) && !families.has(identity(p, turnModel(task, p, catalog(p)).modelId)),
  )
  choices.sort((a, b) => Number(b === task.provider) - Number(a === task.provider))
  return { choices, authors: [...authors], unknown: written.size < paths.size }
}
