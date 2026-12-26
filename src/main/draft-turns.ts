import type { Task } from '../shared'
import { attach } from './images'

// One input sequence per task, for this live window/worker session only.
// Revision advances once per accepted send, never per child or per keystroke.
type InputState = {
  turn: number
  restored?: Pick<Task, 'draft' | 'attachments' | 'quote' | 'direct'> & {
    previousSingle?: boolean
  }
  edited?: boolean
}

export class DraftTurns {
  private tasks = new WeakMap<Task, InputState>()

  current(t: Task) {
    return this.tasks.get(t)?.turn ?? 0
  }

  next(t: Task, expected?: number) {
    const next = this.current(t) + 1
    if (expected !== undefined && expected !== next)
      throw Error('发送轮次已变化，请核对后重新发送')
    return next
  }

  begin(t: Task, turn: number) {
    this.tasks.set(t, { turn })
  }

  restored(t: Task, previousSingle?: boolean) {
    const state = this.tasks.get(t)
    if (state) {
      const { draft, attachments, quote, direct } = t
      state.restored = { draft, attachments, quote, direct, previousSingle }
    }
  }

  // A keystroke or paste that started in the still-running UI owns the next
  // draft. Displace only *our own* untouched restoration of that same turn.
  edit(t: Task, turn?: number, paste?: { root: string; value: string }) {
    const state = this.tasks.get(t)
    const auto = state?.restored
    const pending = turn !== undefined
    if (
      pending &&
      (!state ||
        state.turn !== turn ||
        state.edited ||
        (auto &&
          (t.draft !== auto.draft ||
            t.attachments !== auto.attachments ||
            t.quote !== auto.quote ||
            t.direct !== auto.direct)))
    )
      throw Error('提问或草稿已变化，请核对后重新输入')
    if (paste && !(pending && auto) && (t.attachments?.length || 0) >= 4)
      throw Error('每次最多附 4 张图片')
    // Validate and persist the new paste before touching the restored inputs.
    const picture = paste && attach(paste.root, paste.value)
    if (state && auto) {
      if (pending) {
        t.draft = ''
        t.attachments = []
        delete t.direct
        delete t.quote
        t.single = auto.previousSingle
      } else state.edited = true
      delete state.restored
    }
    if (picture) t.attachments = [...(t.attachments ?? []), picture]
    return pending && !!auto
  }
}
