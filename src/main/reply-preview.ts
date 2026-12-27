import { redact } from '../redact'
import type { Run } from '../shared'

const limit = 48000

// Keep internal handoff instructions, patches and embedded image bytes out of previews.
function displayable(text: string) {
  return (
    text.length <= limit &&
    text.trim() &&
    !/^\s*(?:[{\x60]|\*\*\* Begin Patch|diff --git\b|--- [ab]\/)/.test(text) &&
    !text.includes('data:image/')
  )
}

// The last token can be incomplete when the CLI pauses between frames.
function redactPreview(text: string) {
  return redact(text).replace(/\b(?:sk-|ghp_|github_pat_)[a-zA-Z0-9_-]*/g, '[已隐藏]')
}

export type PreviewSink = (text: string, interrupted?: boolean) => void

// The CLI may report a final message seconds before it exits. Only the caller
// can confirm success after checking the exit status and the working tree.
export function replyPreview(run: Run, emit?: PreviewSink) {
  let draft = ''
  let shown = ''
  let lastFrame = 0
  let pending: NodeJS.Timeout | undefined

  function publish(text: string, interrupted?: boolean) {
    if (!emit || shown === text) return
    shown = text
    emit(text, interrupted)
  }
  function close() {
    clearTimeout(pending)
    emit = undefined
  }
  function withdraw(interrupted = false) {
    publish('', interrupted)
    close()
  }
  function delta(text: unknown) {
    if (!emit || typeof text !== 'string' || pending) return
    if (draft.length + text.length > limit) return withdraw()
    draft += text
    if (Date.now() - lastFrame < 200) {
      // Only check the new bytes and marker overlap between display frames.
      if (shown && draft.includes('data:image/', draft.length - text.length - 10)) withdraw()
      return
    }
    if (!displayable(draft)) {
      if (shown) withdraw()
      return
    }
    lastFrame = Date.now()
    publish(redactPreview(draft))
  }
  function completed() {
    if (!emit || pending || run.native || run.mode === '修改' || run.attachments?.length) return
    const answer = run.answer
    if (
      !displayable(answer) ||
      run.images?.length ||
      (draft && !answer.startsWith(redact(draft).trim()))
    )
      return withdraw()
    if (shown === answer) return
    pending = setTimeout(() => {
      if (run.answer === answer) publish(redactPreview(answer))
    }, 180)
  }
  return { delta, completed, withdraw, close }
}

// Some tool events have no displayable path or command and produce no activity row.
export function usedTool(item: any) {
  return (
    (item.item?.type && !['agent_message', 'reasoning'].includes(item.item.type)) ||
    item.step_update?.tool_info ||
    item.event?.content_block?.type === 'tool_use' ||
    (Array.isArray(item.message?.content) &&
      item.message.content.some(
        (b: any) => b?.type === 'tool_use' || b?.type === 'tool_result',
      ))
  )
}

// Only the inspector can retrieve these. History evicts Run objects when tasks
// are switched, so keep IDs and a small text copy, never a reference to a Run.
export class InterruptedReplies {
  private readonly recent = new Map<string, { step: string; text: string }>()

  clear(task: string) {
    this.recent.delete(task)
  }

  keep(task: string, run: Run, shown: string) {
    if (
      run.state !== '已中断' ||
      run.native ||
      run.dispatch ||
      run.mode === '修改' ||
      run.actions?.length ||
      run.images?.length ||
      run.attachments?.length ||
      !displayable(shown) ||
      /"dispatch"\s*:|"inquiry"\s*:|^\s*(?:\*\*\* Begin Patch|diff --git\b)/m.test(shown)
    )
      return
    // Redact before truncation. Retain the premise at the start, and don't cut
    // through a UTF-8 sequence or keep a slice backed by the whole reply.
    const clean = redactPreview(shown).replace(/\b[A-Za-z0-9_+-]{28,}/g, (s) =>
      /[a-z]/.test(s) && /[A-Z]/.test(s) && /\d/.test(s) ? '[已隐藏]' : s,
    )
    const max = 16 * 1024
    const suffix = '\n…（仅保留开头）'
    let text = clean
    if (Buffer.byteLength(clean) > max) {
      const bytes = Buffer.alloc(max - Buffer.byteLength(suffix))
      const written = bytes.write(clean)
      text = bytes.toString('utf8', 0, written) + suffix
    }
    this.clear(task)
    if (this.recent.size >= 24) this.clear(this.recent.keys().next().value!)
    this.recent.set(task, { step: run.id, text })
  }

  get(task: string, run: Run) {
    const note = this.recent.get(task)
    return run.state === '已中断' && note?.step === run.id ? note.text : undefined
  }
}
