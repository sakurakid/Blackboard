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

// The CLI may report a final message seconds before it exits. Only the caller
// can confirm success after checking the exit status and the working tree.
export function replyPreview(run: Run, emit?: (text: string) => void) {
  let draft = ''
  let shown = ''
  let lastFrame = 0
  let pending: NodeJS.Timeout | undefined

  function publish(text: string) {
    if (!emit || shown === text) return
    shown = text
    emit(text)
  }
  function close() {
    clearTimeout(pending)
    emit = undefined
  }
  function withdraw() {
    publish('')
    close()
  }
  function delta(text: unknown) {
    if (!emit || typeof text !== 'string' || pending) return
    if (draft.length + text.length > limit) return withdraw()
    draft += text
    if (Date.now() - lastFrame < 200 || !displayable(draft)) return
    lastFrame = Date.now()
    publish(redact(draft))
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
      if (run.answer === answer) publish(answer)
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
