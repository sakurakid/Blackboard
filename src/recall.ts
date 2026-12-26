import { references, type Draft, type Run, type Task } from './shared'

// A multi-step job already has its own version-bound "retry unfinished" action.
export function unanswered(t: Task) {
  const r = t.runs.at(-1)
  if (!r || r.dispatch || t.direct || t.proposal || t.closed || t.heldDraft) return
  if (r.state === '失败' || r.state === '已中断') return r
}

// A draft can consist of just newly selected files. Never add an old
// question to that selection on failure, stop or startup recovery.
export function canRestoreQuestion(t: Task, run: Run) {
  const files = run.questionRefs
  return (
    !t.draft &&
    !t.quote &&
    !t.attachments?.length &&
    !t.direct &&
    (!files || references(t).every((file) => files.includes(file)))
  )
}

// Reuse only still-selected paths. A newly chosen document belongs to the
// other draft and a path removed since the request must stay removed.
export function retainedRefs(draft: Draft, run: Run) {
  return references(draft).filter((path) => run.questionRefs?.includes(path))
}

export function sameQuestion(t: Task, draft: string, run?: Run) {
  return (
    !!run &&
    draft === run.prompt &&
    t.quote?.revision === run.quote?.revision &&
    (!t.heldDraft ||
      JSON.stringify(references(t)) === JSON.stringify(retainedRefs(t.heldDraft, run))) &&
    (t.attachments?.length ?? 0) === (run.attachments?.length ?? 0) &&
    !t.attachments?.some((a, i) => a.src !== run.attachments?.[i].src)
  )
}

// The main process checks the editor text separately. Include images and
// selection so a pending click can't replace a more recent paste or quote.
export function draftKey(t: Task) {
  return JSON.stringify([
    t.heldDraft?.step,
    references(t),
    t.attachments?.map((i) => i.src),
    t.quote?.revision,
    t.single,
    t.access,
  ])
}

export function lockedRead(t: Task) {
  return !!t.heldDraft && (t.runs.at(-1)?.mode !== '修改' || t.heldDraft.access === 'read')
}
