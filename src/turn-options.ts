import { reviewPrompt } from './direct'
import { canWrite, restrictEdits } from './intent'
import { redact } from './redact'
import type { Direct, Model, Project, Provider, Task } from './shared'

// The preview and the worker resolve the same preferences. Only the worker
// validates live availability, consent, filesystem scope and the send itself.
export function turnModel(t: Task, provider: Provider, catalog: Model[], partner?: Model) {
  if (partner && provider === 'google')
    return { model: partner.label, modelId: partner.id, effort: undefined, fast: false }
  const saved = t.preferences?.[provider]
  const first = catalog[0]
  const { model, modelId, effort, fast } =
    provider === t.provider
      ? t
      : saved && catalog.some((m) => m.id === saved.modelId)
        ? saved
        : {
            model: first?.label || '默认模型',
            modelId: first?.id,
            effort: undefined,
            fast: false,
          }
  return { model, modelId, effort, fast }
}

export function firstTitle(draft: string, direct?: Direct) {
  return Array.from(
    redact(draft.trim()).split('\n')[0] ||
      (direct?.kind === 'review' ? '审阅当前改动' : '图片讨论'),
  )
    .slice(0, 36)
    .join('')
}

export function turnMessage(draft: string, direct?: Direct) {
  return redact(draft.trim() || (direct?.kind === 'review' ? reviewPrompt : '请描述所附图片'))
}

export function turnScope(
  t: Task,
  project: Project | undefined,
  message: string,
  direct: Direct | undefined,
  retryWriting?: boolean,
) {
  const allowed =
    !direct &&
    (retryWriting === undefined
      ? canWrite(message, t.access)
      : retryWriting && t.access !== 'read' && !restrictEdits(message))
  const managed = !!(project?.git && project.base)
  return {
    checkout: allowed && !t.branch && managed,
    writing: allowed && !!t.branch,
    readable: !!t.branch || (managed && t.dir === project?.path),
  }
}
