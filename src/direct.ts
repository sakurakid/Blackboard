import { type Direct, type Provider, type Task, type Detail } from './shared'

export const reviewPrompt =
  '只读，审阅当前改动，按严重程度列出问题、文件位置、复现方法和缺失的测试。'

export function directKey(target?: Direct) {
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
        : '独立回答用户原始请求，给出结论、理由和不确定之处。不代其他模型回答。',
  }))
}
