import { type Direct, type Provider, type Task, type Detail } from './shared'

export const reviewPrompt =
  '只读，审阅当前改动，按严重程度列出问题、文件位置、复现方法和缺失的测试。'

export function synthesisPrompt(excerpt: boolean) {
  return (
    '只读，请直接综合上轮各家的回答，无需再分工。围绕原问题说明共识、关键分歧和依据不足的地方，给出你的建议和理由。' +
    (excerpt ? '部分内容已摘录，请指出还需要核对哪些原文。' : '')
  )
}

export function matchesComparison(target: Direct, source: Detail['comparison']) {
  return (
    !!source &&
    source.revision === target.revision &&
    target.providers.length === 1 &&
    source.providers.includes(target.providers[0])
  )
}

export function directKey(target?: Direct) {
  if (target?.kind === 'partner')
    return [target.kind, target.model?.id, target.revision].join('/')
  return target && [target.kind, ...target.providers, target.revision].join('/')
}

export function compareLabel(count: number) {
  return count === 2 ? '两家分别回答' : '三家分别回答'
}

// Respect the visible selection even if another CLI becomes available before send.
export function reviewers(t: Task, available: Provider[]) {
  let author = t.provider
  for (let i = t.runs.length - 1; i >= 0; i--) {
    const r = t.runs[i]
    if (r.files?.length && !r.isolated) {
      author = r.provider
      break
    }
  }
  const alternatives = available.filter((p) => p !== author)
  return alternatives.sort((a, b) => Number(b === t.provider) - Number(a === t.provider))
}

// A refresh may offer another participant, but must never enrol one.
// Keep the CLI order stable when a participant is removed then restored.
export function recipientState(target: Direct, available: Provider[]) {
  const selected = target.providers
  const missing = selected.filter((p) => !available.includes(p))
  const compare = target.kind === 'compare'
  const toggles =
    compare && !missing.length && available.length > 2
      ? available.map((provider) => {
          const chosen = selected.includes(provider)
          const next = available.filter((p) =>
            p === provider ? !chosen : selected.includes(p),
          )
          return { provider, chosen, next: next.length >= 2 ? next : undefined }
        })
      : []
  const replacement =
    compare && missing.length && available.length === 2 ? available : undefined
  return { missing, toggles, replacement }
}

export function reviewRevision(t: Task, d?: Detail) {
  if (t.closed || !d || d.warning || !(d.changes.length || d.committed?.length)) return
  return d.version + '/' + (t.commit || '')
}

export function directJobs(target: Direct) {
  return target.providers.map((provider) => ({
    id: 'direct_' + provider,
    provider,
    after: [] as string[],
    readonly: true,
    instruction:
      target.kind === 'review'
        ? '独立审阅当前改动。按用户原始请求聚焦问题，列出证据和文件位置。明确指出只能看到路径、摘要或未能检查的部分，不假定已验证。'
        : target.kind === 'synthesis'
          ? '按用户原始请求综合上轮各家的回答，区分共同结论和分歧。只依据可见资料，注明依据不足之处。'
          : '独立回答用户原始请求，给出结论、理由和不确定之处。不代其他模型回答。',
  }))
}
