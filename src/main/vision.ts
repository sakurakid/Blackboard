import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import type { Run } from '../shared'
import { loadImage } from './images'
import { requestLimit } from './cli-error'

export function inputPictures(root: string, r: Run) {
  return (r.attachments || []).map(({ src }) => {
    const data = loadImage(root, src)
    const match = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec(data)
    if (!match) throw Error('图片不可用，请移除后重新添加')
    return { mimeType: match[1], data: match[2] }
  })
}
type Pictures = ReturnType<typeof inputPictures>
export function claudeInput(pictures: Pictures, text: string) {
  return (
    JSON.stringify({
      type: 'user',
      message: {
        role: 'user',
        content: [
          ...pictures.map((p) => ({
            type: 'image',
            source: { type: 'base64', media_type: p.mimeType, data: p.data },
          })),
          { type: 'text', text },
        ],
      },
    }) + '\n'
  )
}

// agy 1.6's print mode rejects image blocks. ACP accepts native image prompts.
// The client supplies neither filesystem nor terminal capabilities.
export function googleVision(
  child: ChildProcessWithoutNullStreams,
  dir: string,
  model: string,
  pictures: Pictures,
  text: string,
  finish: (answer: string, error?: string, limit?: ReturnType<typeof requestLimit>) => void,
  preview?: (text: string) => void,
  checks?: readonly string[],
  activity?: (event: any) => void,
  progress?: (event: any) => void,
) {
  let sessionId = '',
    answer = '',
    ended = false
  const send = (id: number, method: string, params: object) =>
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  const done = (error?: string, limit?: ReturnType<typeof requestLimit>) => {
    if (ended) return
    ended = true
    finish(error ? '' : answer.trim(), error, limit)
  }
  send(1, 'initialize', { protocolVersion: 1, clientCapabilities: {} })
  return (m: any) => {
    if (ended) return
    if (m.method) {
      if (m.id != null) {
        // agy performs workspace edits under accept-edits. Never grant
        // additional file permissions or arbitrary commands on its behalf.
        const request = m.params?.toolCall
        const once =
          checks &&
          sessionId &&
          m.params?.sessionId === sessionId &&
          request?.kind === 'execute' &&
          checks.includes(request.rawInput?.CommandLine) &&
          m.params.options?.find((v: any) => v.kind === 'allow_once')
        const reply =
          m.method === 'session/request_permission'
            ? {
                result: {
                  outcome: once
                    ? { outcome: 'selected', optionId: once.optionId }
                    : { outcome: 'cancelled' },
                },
              }
            : { error: { code: -32601, message: 'Unavailable' } }
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, ...reply }) + '\n')
      }
      if (m.method === 'session/update' && sessionId && m.params?.sessionId === sessionId) {
        const u = m.params.update
        progress?.(u)
        if (u?.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text') {
          answer += u.content.text
          preview?.(u.content.text)
        }
        if (u?.sessionUpdate === 'tool_call' && !checks) done('图片会话不允许使用工具')
        if (checks) activity?.(u)
      }
      return
    }
    if (m.error)
      return done(
        String(m.error.message || '图片会话失败'),
        sessionId && m.id === 4 ? requestLimit(m.error) : undefined,
      )
    if (m.id === 1) {
      if (!m.result?.agentCapabilities?.promptCapabilities?.image)
        return done('当前 agy 不支持看图，请升级或换模型')
      send(2, 'session/new', { cwd: dir, mcpServers: [] })
    } else if (m.id === 2) {
      sessionId = m.result?.sessionId
      if (!sessionId || !m.result.models?.availableModels?.some((v: any) => v.modelId === model))
        return done('图片会话未提供所选反重力型号')
      send(3, 'session/set_model', { sessionId, modelId: model })
    } else if (m.id === 3 && checks) {
      send(5, 'session/set_mode', { sessionId, modeId: 'accept-edits' })
    } else if (m.id === 3 || m.id === 5) {
      send(4, 'session/prompt', {
        sessionId,
        prompt: [...pictures.map((p) => ({ type: 'image', ...p })), { type: 'text', text }],
      })
    } else if (m.id === 4)
      done(
        m.result?.stopReason === 'end_turn' && answer.trim()
          ? undefined
          : '反重力没有完成图片回复',
      )
  }
}
