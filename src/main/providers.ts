import { redact } from '../redact'
import { partnerId } from '../shared'
import { capture } from './images'
import { cliLimit, watchCli } from './cli-timeout'
import { requestLimit } from './cli-error'
import { replyPreview, usedTool, type PreviewSink } from './reply-preview'
import { inputPictures, googleVision, claudeInput } from './vision'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {
  spawn,
  installed,
  executables,
  commandOutput,
  runtimeDirs,
  stopWindows,
  windowsEnvironment,
} from './commands'
import { isPlainPath } from './workspace'
import crossSpawn from 'cross-spawn'
import { createInterface } from 'node:readline'
import type { Run, Tool, Provider, Profile } from '../shared'
const win = process.platform === 'win32'
export function locate(provider: Provider) {
  const candidates = [
    ...(process.env.PATH || '').split(path.delimiter),
    path.join(os.homedir(), '.local', 'bin'),
    ...(!win ? ['/opt/homebrew/bin', '/usr/local/bin'] : []),
  ]
  if (win && process.env.APPDATA) candidates.push(path.join(process.env.APPDATA, 'npm'))
  return executables(provider === 'google' ? 'agy' : provider, candidates).filter(installed)
}
function toolInfo(provider: Provider, pin?: string): Tool {
  const paths = locate(provider)
  return {
    paths,
    path: pin || paths[0] || '',
    version: '',
    account: '默认',
    profiles: [{ name: '默认', windows: [] }],
  }
}
export async function probeAsync(provider: Provider, pin?: string) {
  const tool = toolInfo(provider, pin)
  if (tool.path) {
    try {
      tool.version = (await commandOutput(tool.path, ['--version'], { timeout: 5000 })).stdout
        .trim()
        .slice(0, 90)
    } catch {}
  }
  return tool
}
export function probe(provider: Provider, pin?: string): Tool {
  const tool = toolInfo(provider, pin)
  if (tool.path) {
    const result = crossSpawn.sync(tool.path, ['--version'], {
      env: win ? windowsEnvironment(process.env) : undefined,
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    if (result.status === 0) tool.version = result.stdout.trim().slice(0, 90)
  }
  return tool
}
export { redact }
// Grant specific local test entry points, never general shell auto-approval.
export const projectChecks = [
  'node --test',
  'npm test',
  'pnpm test',
  'yarn test',
  'bun test',
  'python3 -m pytest',
  'python -m pytest',
  'pytest',
  'go test ./...',
  'cargo test',
]
// New files need not exist before the turn starts. Only approve exact
// single-file checks named in the request, never a shell prefix or glob.
export function requestedChecks(workspace: string, prompt: string) {
  const checks = new Set(projectChecks)
  const local =
    /\bnode --(?:check|test) ((?:\.\/)?[a-zA-Z0-9_][a-zA-Z0-9_./-]{0,180}\.[cm]?js)(?=$|[\s，。；、！？`"'）)])/gu
  for (const [cmd, file] of prompt.matchAll(local)) {
    if (checks.size >= projectChecks.length + 24) break
    const parts = file.replace(/^\.\//, '').split('/')
    if (!parts.every((p) => /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(p))) continue
    let parent = workspace
    if (
      parts.some((part) => {
        parent = path.join(parent, part)
        return fs.lstatSync(parent, { throwIfNoEntry: false })?.isSymbolicLink()
      })
    )
      continue
    checks.add(cmd)
  }
  return [...checks]
}
function googleModel(r: Run) {
  const direct = r.dispatch?.direct
  if (direct?.kind === 'partner') {
    if (
      !r.modelId ||
      !partnerId(r.modelId) ||
      r.modelId !== direct.model?.id ||
      r.provider !== 'google' ||
      r.native ||
      r.mode === '修改'
    )
      throw Error('请重新选择反重力只读型号')
  } else if (!r.modelId?.startsWith('gemini-')) throw Error('请重新选择 Gemini 型号')
  return r.modelId
}
export function args(r: Run, workspace?: string, dir?: string, allowed = projectChecks) {
  const editable = !!workspace && r.mode === '修改'
  const model =
    r.provider === 'google'
      ? ['--model', googleModel(r)]
      : r.model === '默认模型'
        ? []
        : ['--model', r.modelId || r.model.toLowerCase()]
  if (r.provider === 'google') {
    // agy requires a value for -p even with NDJSON input. Keep all task content off argv.
    return [
      '--no-server',
      '--sandbox',
      ...(editable ? ['--mode', 'accept-edits'] : []),
      '--disable-slash-commands',
      '--settings',
      JSON.stringify({
        permissions: editable
          ? {
              allow: allowed.map((cmd) => 'command(' + cmd + ')'),
              deny: [
                'mcp(*)',
                'read_url(*)',
                'execute_url(*)',
                'command(git *)',
                'command(sudo *)',
              ],
            }
          : {
              deny: [
                'command(*)',
                'mcp(*)',
                ...(!workspace ? ['read_file(*)'] : []),
                'write_file(*)',
                'read_url(*)',
                'execute_url(*)',
              ],
            },
      }),
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--print-timeout',
      // Keep a fallback in agy if this process vanishes. Blackboard owns the earlier limit.
      cliLimit(editable) / 1000 + 10 + 's',
      '--log-file',
      dir ? path.join(dir, 'agy.log') : 'agy.log',
      ...model,
      '-p',
      '',
    ]
  }
  return r.provider === 'codex'
    ? [
        'exec',
        '--json',
        '--sandbox',
        editable ? 'workspace-write' : 'read-only',
        '--ephemeral',
        '--skip-git-repo-check',
        '--ignore-user-config',
        '--no-subagents',
        '-c',
        'memories.use_memories=false',
        '-c',
        'memories.generate_memories=false',
        '-c',
        'web_search="disabled"',
        ...(!workspace ? ['-c', 'features.shell_tool=false'] : []),
        ...(r.effort ? ['-c', 'model_reasoning_effort=' + JSON.stringify(r.effort)] : []),
        ...(r.fast ? ['-c', 'service_tier="fast"'] : []),
        ...model,
        '-',
      ]
    : [
        '--print',
        '--verbose',
        '--include-partial-messages',
        '--input-format',
        'text',
        '--output-format',
        'stream-json',
        '--tools',
        editable ? 'Read,Glob,Grep,Edit,Write,Bash' : workspace ? 'Read,Glob,Grep' : '',
        '--strict-mcp-config',
        '--disable-slash-commands',
        '--no-session-persistence',
        '--permission-mode',
        editable ? 'acceptEdits' : 'dontAsk',
        ...(workspace && !editable
          ? ['--safe-mode', '--allowedTools', 'Read', 'Glob', 'Grep']
          : []),
        ...(editable
          ? [
              '--permission-prompts',
              'none',
              '--safe-mode',
              '--allowedTools',
              ...allowed.map((cmd) => 'Bash(' + cmd + ')'),
              '--disallowedTools',
              'Bash(git *)',
              'Bash(sudo *)',
              'Bash(curl *)',
              'Bash(wget *)',
              '--settings',
              JSON.stringify({
                sandbox: {
                  enabled: true,
                  autoAllowBashIfSandboxed: false,
                  allowUnsandboxedCommands: false,
                  network: { allowedDomains: [] },
                },
              }),
            ]
          : []),
        '--setting-sources',
        'user',
        ...(r.effort ? ['--effort', r.effort] : []),
        ...model,
      ]
}
export function message(o: any, p: Provider): string {
  if (
    p === 'google' &&
    o.event === 'result' &&
    o.result?.status === 'SUCCESS' &&
    typeof o.result.response === 'string'
  )
    return o.result.response.trim()
  if (
    p === 'codex' &&
    o.type === 'item.completed' &&
    o.item?.type === 'agent_message' &&
    (!o.item.phase || o.item.phase === 'final_answer')
  )
    return String(o.item.text || '')
  if (p === 'claude' && o.type === 'result' && !o.is_error) return String(o.result || '')
  return ''
}
export function usage(o: any, profile: Profile) {
  const limits = o.rate_limits || o.payload?.rate_limits
  if (!limits) return
  const windows = [limits.primary, limits.secondary]
    .filter(
      (x) =>
        x &&
        Number.isFinite(x.used_percent) &&
        x.used_percent >= 0 &&
        x.used_percent <= 100 &&
        x.window_minutes > 0 &&
        Number.isFinite(x.resets_at) &&
        x.resets_at > Date.now() / 1000 &&
        x.resets_at < 1e11,
    )
    .map((x) => ({
      label:
        x.window_minutes % 1440 === 0
          ? x.window_minutes / 1440 + ' 天'
          : x.window_minutes % 60 === 0
            ? x.window_minutes / 60 + ' 小时'
            : x.window_minutes + ' 分钟',
      remaining: Math.floor(100 - x.used_percent),
      reset: new Date(x.resets_at * 1000).toISOString(),
    }))
  if (windows.length) {
    profile.windows = windows
    profile.updated = Date.now()
    profile.manual = false
  }
}
// Only send action names and workspace-relative paths to the renderer. Never
// copy a tool's output, arbitrary shell input, prompt or hidden reasoning.
export function activityLog(
  workspace: string,
  send: (line: string) => void,
  allowed = projectChecks,
) {
  const checks = new Map<string, string>()
  const relative = (s: unknown) => {
    if (typeof s !== 'string' || !s.trim()) return ''
    const rel = path.relative(workspace, path.resolve(workspace, s))
    return !rel || rel.startsWith('..') || path.isAbsolute(rel) || /[\x00-\x1f]/.test(rel)
      ? ''
      : redact(rel.split(path.sep).join('/')).slice(0, 160)
  }
  const command = (raw: unknown, id?: string) => {
    if (typeof raw !== 'string') return
    const cmd = raw.trim().replace(/^\/[\w/]*(?:ba|z)?sh -l?c '([^']*)'$/, '$1')
    const check = allowed.find((c) => c === cmd)
    if (check && id) checks.set(id, check)
    if (check) send('运行 ' + check)
    else if (/^cat [\w./ -]+$/.test(cmd)) {
      const paths = cmd
        .slice(4)
        .split(/\s+/)
        .filter((p) => !p.startsWith('-'))
        .map(relative)
        .filter(Boolean)
      send(paths.length ? '读取 ' + paths.join('、').slice(0, 140) : '检查项目文件')
    } else
      send(
        /^(?:rg|ls|pwd|find|grep|sed|head|tail|cat)\b/.test(cmd) ? '检查项目文件' : '执行本地命令',
      )
  }
  const result = (id: string, status: unknown) => {
    const name = checks.get(id)
    if (!name) return
    checks.delete(id)
    if (typeof status === 'boolean') send((status ? '测试命令完成 · ' : '测试命令失败 · ') + name)
  }
  function file(name: string, value: unknown) {
    const file = relative(value)
    if (!file) return
    if (/^(read|read_file)$/i.test(name)) send('读取 ' + file)
    else if (
      /^(edit|write|edit_file|write_file|replace_file_content|multi_replace_file_content)$/i.test(
        name,
      )
    )
      send('修改 ' + file)
  }
  return (e: any) => {
    const v = e.item
    if (e.type === 'item.started' && v?.type === 'command_execution') command(v.command, v.id)
    if (e.type === 'item.completed' && v?.type === 'command_execution')
      result(v.id, v.exit_code === 0)
    if (e.type === 'item.completed' && v?.type === 'file_change')
      for (const f of v.changes || []) file('edit', f.path)
    if ((e.type === 'assistant' || e.type === 'user') && Array.isArray(e.message?.content))
      for (const b of e.message.content) {
        if (b.type === 'tool_use') {
          if (b.name === 'Bash') command(b.input?.command, b.id)
          else if (b.name === 'Glob' || b.name === 'Grep') send('检索项目')
          else file(b.name, b.input?.file_path)
        }
        if (b.type === 'tool_result') result(b.tool_use_id, !b.is_error)
      }
    const s = e.step_update,
      t = s?.tool_info
    if (t && s.state === 'ACTIVE') {
      if (t.name === 'run_command') command(t.parameters?.CommandLine, String(s.step_index))
      else file(t.name, t.parameters?.Path)
    }
    if (t?.name === 'run_command' && s.state === 'DONE') {
      const code = /^Command exited with code (\d+)\./.exec(t.output || '')?.[1]
      result(String(s.step_index), code === undefined ? undefined : code === '0')
    }
    if (e.sessionUpdate === 'tool_call') {
      if (e.kind === 'execute') command(e.rawInput?.CommandLine, e.toolCallId)
      else file(e.kind, e.rawInput?.Path)
    }
    if (e.sessionUpdate === 'tool_call_update' && e.status === 'failed') result(e.toolCallId, false)
  }
}
export function run(
  root: string,
  tool: Tool,
  r: Run,
  prompt: string,
  done: () => void,
  preview?: PreviewSink,
  workspace?: string,
  onActivity?: (action: string) => void,
) {
  if (!tool.version) throw Error('未检测到可用 CLI，请检查设置')
  if (
    workspace &&
    (!path.isAbsolute(workspace) ||
      !isPlainPath(workspace) ||
      !fs.statSync(workspace).isDirectory())
  )
    throw Error('工作目录已变化')
  const dir = path.join(root, 'requests', r.id)
  fs.mkdirSync(dir, { recursive: true })
  const account = tool.profiles.find((x) => x.name === r.account)!
  const env = providerEnv(root, r, !!account.native)
  if (workspace) {
    for (const k of Object.keys(env)) {
      if (
        /^(GIT_|NODE_OPTIONS$|PYTHONPATH$|BASH_ENV$|ENV$|ZDOTDIR$|CDPATH$|NPM_CONFIG_USERCONFIG$)/i.test(
          k,
        )
      )
        delete env[k]
    }
    env.PWD = workspace
    env.GIT_TERMINAL_PROMPT = '0'
    env.GIT_OPTIONAL_LOCKS = '0'
    env.GIT_CONFIG_COUNT = '1'
    env.GIT_CONFIG_KEY_0 = 'core.hooksPath'
    env.GIT_CONFIG_VALUE_0 = path.join(dir, 'disabled-hooks')
    env.PATH = runtimeDirs().join(path.delimiter)
  }
  const pictures = inputPictures(root, r)
  const vision = r.provider === 'google' && !!pictures.length
  if (vision) googleModel(r)
  // Do not derive permissions from file contents or another agent's reply.
  const allowed = workspace
    ? requestedChecks(workspace, r.dispatch?.message || r.prompt || prompt)
    : projectChecks
  const argv = vision
    ? [
        'acp',
        '--sandbox',
        '--include-default-customizations=false',
        '--log-file',
        path.join(dir, 'agy.log'),
      ]
    : args(r, workspace, dir, allowed)
  if (pictures.length && r.provider === 'codex') {
    for (const [index, picture] of pictures.entries()) {
      const file = path.join(dir, 'attachment-' + index + '.' + picture.mimeType.split('/')[1])
      fs.writeFileSync(file, Buffer.from(picture.data, 'base64'), { flag: 'wx', mode: 0o600 })
      argv.splice(2 + index * 2, 0, '--image', file)
    }
  }
  if (pictures.length && r.provider === 'claude')
    argv[argv.indexOf('--input-format') + 1] = 'stream-json'
  // Read-only image sessions use only attached material. Keep the ACP process
  // and its session in the temporary directory, away from the project.
  const cwd = vision && r.mode !== '修改' ? dir : workspace || dir
  const child = spawn(tool.path, argv, {
    env,
    cwd,
    windowsHide: true,
    detached: !win,
    stdio: 'pipe',
  })
  let rejection: ReturnType<typeof requestLimit>
  let diagnostic = '',
    stopped = '',
    count = 0,
    failed = false,
    complete = false
  const activity = workspace && onActivity ? activityLog(workspace, onActivity, allowed) : undefined
  function terminate(force: boolean) {
    if (!child.pid) return
    if (win) return stopWindows(child)
    try {
      process.kill(-child.pid, force ? 'SIGKILL' : 'SIGTERM')
    } catch {
      child.kill(force ? 'SIGKILL' : 'SIGTERM')
    }
  }
  function stop(reason = '用户已停止', keepPreview = true) {
    if (stopped) return
    stopped = reason
    watch.close()
    live.withdraw(keepPreview)
    terminate(false)
  }
  const watch = watchCli(r.provider, !!workspace && r.mode === '修改', stop)
  child.stdin.on('error', () => {})
  const live = replyPreview(r, preview)
  child.once('exit', live.close)
  let visionFinished = false
  const receive = vision
    ? googleVision(
        child,
        cwd,
        r.modelId!,
        pictures,
        r.mode === '修改' && workspace
          ? prompt
          : '本次图片会话仅使用随消息提供的图片、引用和差异，禁止调用任何工具。材料不够时请指出缺口。\n' +
              prompt,
        (answer, error, limit) => {
          watch.terminal()
          rejection = limit
          diagnostic = error || ''
          failed = !!error
          complete = !error
          r.answer = redact(answer.slice(0, 180000))
          visionFinished = true
          child.stdin.end()
          terminate(true)
        },
        live.delta,
        workspace && r.mode === '修改' ? allowed : undefined,
        activity,
        watch.vision,
      )
    : undefined
  if (!vision)
    child.stdin.end(
      pictures.length && r.provider === 'claude'
        ? claudeInput(pictures, prompt)
        : r.provider === 'google'
          ? JSON.stringify({ event: 'user', message: { role: 'user', content: prompt } }) + '\n'
          : prompt,
    )
  child.on('error', (e) => {
    live.withdraw()
    diagnostic = e.message
  })
  child.stderr.on('data', (chunk) => {
    diagnostic = (diagnostic + chunk).slice(-1000)
  })
  child.stdout.on('data', (chunk) => {
    count += chunk.length
    if (count > 5_000_000) stop('输出过长，已停止', false)
  })
  const lines = createInterface({ input: child.stdout })
  lines.on('line', (line) => {
    if (stopped) return
    try {
      const item = JSON.parse(line)
      if (receive) {
        receive(item)
        return
      }
      const terminal =
        (item.type === 'turn.completed' && r.provider === 'codex') ||
        (item.type === 'result' && r.provider === 'claude' && !item.is_error) ||
        (item.event === 'result' &&
          r.provider === 'google' &&
          item.result?.status === 'SUCCESS')
      if (
        item.type === 'turn.failed' ||
        item.is_error ||
        (item.event === 'result' && item.result?.status !== 'SUCCESS')
      )
        failed = true
      if (terminal || failed) watch.terminal()
      else watch.event(item)
      if (stopped) return
      if (
        item.type === 'stream_event' &&
        item.event?.type === 'content_block_delta' &&
        item.event.delta?.type === 'text_delta'
      )
        live.delta(item.event.delta.text)
      if (item.type === 'response.output_text.delta') live.delta(item.delta)
      if (!account.native) usage(item, account)
      activity?.(item)
      const content = capture(r, item, message(item, r.provider), workspace || dir)
      if (content) r.answer = redact(content.slice(0, 180000))
      if (failed || item.type === 'error' || usedTool(item) || (complete && content))
        live.withdraw()
      if (terminal) {
        complete = true
        live.completed()
      }
      if (
        r.provider === 'google' &&
        item.event === 'result' &&
        item.result?.status !== 'SUCCESS'
      ) {
        const error = item.result?.error
        diagnostic = String(error?.message || error || 'Antigravity 未完成本轮请求')
        rejection = requestLimit(error)
      }
      if (item.is_error || item.type === 'error' || item.type === 'turn.failed')
        diagnostic = String(item.result || item.error?.message || item.message || '调用失败')
      if (r.provider === 'codex' && item.type === 'turn.failed')
        rejection = requestLimit(item.error ?? item.message)
      if (r.provider === 'claude' && item.type === 'result' && item.is_error === true)
        rejection = requestLimit(item.error ?? item.result)
    } catch {}
  })
  const reaper = win
    ? undefined
    : setInterval(() => {
        if (stopped) terminate(true)
      }, 1200)
  child.on('close', (code) => {
    live.close()
    if (r.provider === 'codex')
      for (const [i, p] of pictures.entries()) {
        try {
          fs.unlinkSync(path.join(dir, 'attachment-' + i + '.' + p.mimeType.split('/')[1]))
        } catch {}
      }
    watch.close()
    clearInterval(reaper)
    if (stopped) {
      if (!win) terminate(true)
      r.state = '已中断'
      r.answer = ''
      r.error = stopped
    } else if (
      failed ||
      !complete ||
      (!visionFinished && code !== 0) ||
      (!r.answer && !r.images?.length)
    ) {
      r.state = '失败'
      r.answer = ''
      if (rejection && !complete) diagnostic = rejection.message
      if (
        /--dangerously|--yolo|a tool required .*permission|bypassPermissions/i.test(diagnostic)
      )
        diagnostic =
          r.provider === 'google' && workspace
            ? 'Google 请求的操作需要授权。可在消息中写明项目内的文件路径，或换模型重试。'
            : 'CLI 未获准执行本轮操作，请指定项目内测试文件或使用项目测试命令'
      const flag = diagnostic.match(
        /(?:unexpected argument|unknown (?:argument|option)|unrecognized (?:argument|option))[:\s]+['"]?(--[a-z][a-z0-9-]*)/i,
      )?.[1]
      if (flag)
        diagnostic = '本机 CLI 不支持参数 ' + flag + '，请更新 CLI 或在设置里切换程序后重试。'
      else if (
        /not (?:logged|signed) in|login required|please (?:log|sign) in|authentication required|\b401 unauthorized\b/i.test(
          diagnostic,
        )
      )
        diagnostic = '登录已失效，请先在本机 CLI 登录，再回到这里重试。'
      if (rejection && !complete && rejection.message === diagnostic)
        r.limitReason = rejection.reason
      r.error =
        (r.limitReason
          ? redact(diagnostic.slice(0, 1000)).slice(0, 500)
          : redact(diagnostic.slice(-500))) ||
        (!complete
          ? workspace
            ? 'CLI 未发出完成事件，请先核对工作目录，再重试。'
            : 'CLI 未发出完成事件，回答可能不完整，请重试。'
          : '未收到有效回答，请检查本地登录、版本和模型权限')
    } else r.state = '已完成'
    done()
  })
  return stop
}

export function providerEnv(root: string, r: Pick<Run, 'provider' | 'account'>, native: boolean) {
  if (r.provider === 'google' && !native) throw Error('Google 仅使用本机 Antigravity 登录')
  const env = win ? windowsEnvironment(process.env) : { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  if (r.provider !== 'claude' || !native) {
    for (const key of Object.keys(env))
      if (/^(ANTHROPIC_|CLAUDE_CODE_OAUTH)/.test(key)) delete env[key]
  }
  delete env.OPENAI_API_KEY
  delete env.CODEX_API_KEY
  if (!native) {
    const profile = path.join(root, 'profiles', r.provider, r.account)
    fs.mkdirSync(profile, { recursive: true, mode: 0o700 })
    if (r.provider === 'codex') env.CODEX_HOME = profile
    else env.CLAUDE_CONFIG_DIR = profile
  }
  return env
}
