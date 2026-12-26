import { names, type Profile, type Task } from '../shared'
import { active } from './provider-settings'
import { searchText } from './project-labels'

// The next explicit recipient takes precedence over the previous reply.
export function taskAgent(task: Task) {
  const last = task.runs.at(-1)
  const compared = task.direct
    ? task.direct.kind === 'compare'
    : task.summary?.compared || last?.dispatch?.direct?.kind === 'compare'
  const provider =
    task.direct?.providers[0] ||
    task.summary?.provider ||
    last?.dispatch?.planner?.provider ||
    last?.provider ||
    task.provider
  return { provider, compared }
}

// Keep equal names distinct even when live filtering removes one of them.
// Normal rows need neither a second line nor a provider badge.
export function taskHints(tasks: readonly Task[]) {
  const groups = new Map<string, Task[]>()
  const hints = new Map<string, string>()
  for (const task of tasks) {
    const key = [task.pid, !!task.archived, searchText(task.title)].join('\0')
    const group = groups.get(key)
    if (group) group.push(task)
    else groups.set(key, [task])
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const counts = new Map<string, number>()
    for (const task of group) {
      const { compared, provider } = taskAgent(task)
      const hint = task.branch || (compared ? '分别回答' : names[provider])
      hints.set(task.id, hint)
      counts.set(hint, (counts.get(hint) ?? 0) + 1)
    }
    for (const task of group) {
      const hint = hints.get(task.id)!
      if (counts.get(hint)! > 1) hints.set(task.id, hint + ' · ' + task.id.slice(0, 4))
    }
  }
  return hints
}

// The composer clears its recipient list on send. Use the frozen plan while
// its steps run, even if only one of several providers is still responding.
export function quotaTarget(task?: Task) {
  const running = task?.runs.find((r) => r.state === '执行中')
  if (!running) return { providers: task?.direct?.providers ?? (task ? [task.provider] : []) }
  const plan = running.dispatch
  const providers = plan?.direct?.providers ?? [
    ...new Set([
      running.provider,
      ...(plan?.steps.map((step) => step.provider) ?? []),
      ...(plan?.planner ? [plan.planner.provider] : []),
    ]),
  ]
  return { providers, account: running.account }
}

// The footer must never present stale, unavailable or cached data as live.
// The detailed panel still explains where a cached/manual reading came from.
export function freshQuota(account: Profile, now = Date.now()) {
  const { info, updated } = account
  if (
    !updated ||
    updated > now ||
    now - updated >= 300000 ||
    info?.signedOut ||
    info?.cached ||
    info?.relay ||
    (account.native && !info)
  )
    return
  const windows = active(account, now)
  if (
    !windows.length ||
    windows.some(
      ({ remaining }) => !Number.isFinite(remaining) || remaining < 0 || remaining > 100,
    )
  )
    return
  return Math.min(...windows.map((w) => w.remaining))
}
