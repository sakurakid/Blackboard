import type { Provider } from '../shared'

const minute = 60_000
const toolWait = 10 * minute
const noResult = 12 * minute
const exitWait = 20_000

export const cliLimit = (editing: boolean) => (editing ? 30 : 15) * minute

// One monotonic clock per CLI call. Text deltas only move the deadline.
// A timer is rearmed early only if a transition shortens the wait.
export function watchCli(
  provider: Provider,
  editing: boolean,
  stop: (reason: string) => void,
  now = () => performance.now(),
) {
  const start = now()
  const total = cliLimit(editing)
  const idle = (provider === 'google' ? 8 : 5) * minute
  const tools = new Set<string | number>()
  let signal = start
  let result = start
  let toolStart = start
  let exitBy = 0
  let closed = false
  let timer: NodeJS.Timeout | undefined
  let scheduled = Infinity

  function close() {
    closed = true
    clearTimeout(timer)
    tools.clear()
  }

  function deadline() {
    const next =
      exitBy || (tools.size ? toolStart + toolWait : Math.min(signal + idle, result + noResult))
    return Math.min(next, start + total)
  }

  function check(at: number) {
    const due = deadline()
    if (at >= due) {
      const reason =
        due === start + total
          ? '本步骤已达 ' + total / minute + ' 分钟上限'
          : exitBy
            ? 'CLI 已返回结束事件，20 秒内未退出，结果未确认'
            : tools.size
              ? '工具运行超过 10 分钟，已停止'
              : due === result + noResult
                ? '连续 12 分钟没有正文或成功的工具结果，已停止'
                : '连续 ' + idle / minute + ' 分钟没有收到有效进展，已停止'
      close()
      stop(reason)
      return false
    }
    if (due < scheduled) {
      clearTimeout(timer)
      scheduled = due
      timer = setTimeout(
        () => {
          scheduled = Infinity
          if (!closed) check(now())
        },
        Math.ceil(due - at),
      )
    }
    return true
  }
  check(start)

  // Ignore late data even when the event loop is still draining buffered lines.
  function pulse(
    kind: 'text' | 'thought' | 'begin' | 'end' | 'failed' | 'terminal',
    id?: unknown,
  ) {
    if (closed || exitBy) return
    const at = now()
    if (at >= scheduled && !check(at)) return
    if (kind === 'text' || kind === 'thought') {
      signal = at
      if (kind === 'text') result = at
      return
    }
    if (kind === 'terminal') exitBy = at + exitWait
    else {
      if (!(typeof id === 'string' && id && id.length <= 256) && typeof id !== 'number') return
      if (kind === 'begin') {
        // One fixed window for overlapping tools. Neither duplicate starts
        // nor the first returning sibling changes the remaining tools' limit.
        if (!tools.size) toolStart = at
        tools.add(id)
      } else {
        if (!tools.delete(id)) return
        if (kind === 'end') result = signal = at
      }
    }
    check(at)
  }

  const hasText = (x: unknown) => typeof x === 'string' && /\S/.test(x)
  // Only the fact of progress is used. Do not retain reasoning, arguments,
  // results, diagnostics or unrecognized protocol messages.
  function event(e: any) {
    if (!e || closed || exitBy) return
    if (provider === 'codex') {
      if (e.type === 'response.output_text.delta' && hasText(e.delta)) pulse('text')
      const item = e.item
      if (!item) return
      if (e.type === 'item.completed' && item.type === 'agent_message' && hasText(item.text))
        pulse('text')
      if (e.type === 'item.completed' && item.type === 'reasoning' && hasText(item.text))
        pulse('thought')
      if (item.type !== 'command_execution' && item.type !== 'file_change') return
      if (e.type === 'item.started') pulse('begin', item.id)
      if (e.type === 'item.completed') {
        const ok =
          item.type === 'command_execution' ? item.exit_code === 0 : item.status === 'completed'
        pulse(ok ? 'end' : 'failed', item.id)
      }
    } else if (provider === 'claude') {
      if (e.type === 'stream_event' && e.event?.type === 'content_block_delta') {
        const d = e.event.delta
        if (d?.type === 'text_delta' && hasText(d.text)) pulse('text')
        if (d?.type === 'thinking_delta' && hasText(d.thinking)) pulse('thought')
      }
      if (!Array.isArray(e.message?.content)) return
      for (const block of e.message.content) {
        if (e.type === 'assistant') {
          if (block?.type === 'text' && hasText(block.text)) pulse('text')
          if (block?.type === 'tool_use') pulse('begin', block.id)
        } else if (e.type === 'user' && block?.type === 'tool_result')
          pulse(block.is_error ? 'failed' : 'end', block.tool_use_id)
      }
    } else {
      const step = e.step_update
      if (e.event !== 'step_update' || !step) return
      if (hasText(step.text_delta)) pulse('text')
      if (!step.tool_info?.name) return
      if (step.state === 'ACTIVE') pulse('begin', step.step_index)
      else if (['DONE', 'ERROR', 'FAILED', 'CANCELLED'].includes(step.state)) {
        const ok =
          step.state === 'DONE' &&
          !step.tool_info.error &&
          (step.tool_info.name !== 'run_command' ||
            /^Command exited with code 0\./.test(step.tool_info.output || ''))
        pulse(ok ? 'end' : 'failed', step.step_index)
      }
    }
  }

  // googleVision has already checked the active ACP session.
  function vision(u: any) {
    if (u?.content?.type === 'text' && hasText(u.content.text)) {
      if (u.sessionUpdate === 'agent_message_chunk') pulse('text')
      if (u.sessionUpdate === 'agent_thought_chunk') pulse('thought')
    }
    if (u?.sessionUpdate === 'tool_call') pulse('begin', u.toolCallId)
    if (
      u?.sessionUpdate === 'tool_call_update' &&
      (u.status === 'completed' || u.status === 'failed')
    )
      pulse(u.status === 'completed' ? 'end' : 'failed', u.toolCallId)
  }

  return { event, vision, terminal: () => pulse('terminal'), close }
}
