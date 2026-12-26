import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { spawn, stopWindows } from '../src/main/commands'
import { args, locate, message } from '../src/main/providers'
import type { Run } from '../src/shared'
for (const provider of ['codex', 'claude'] as const) {
  const exe = locate(provider)[0]
  test(
    '真实 ' + provider + ' CLI · 本地回环模型，不使用外部账号',
    { skip: !exe || process.env.CLI_LOOPBACK !== '1', timeout: 85000 },
    async () => {
      const root = path.resolve('.local-data/loopback')
      fs.mkdirSync(root, { recursive: true })
      const dir = fs.mkdtempSync(path.join(root, provider))
      const temp = path.join(dir, 'tmp')
      fs.mkdirSync(temp)
      const windows = process.platform === 'win32'
      const work = path.join(dir, '测试 仓库')
      fs.mkdirSync(work)
      fs.mkdirSync(path.join(dir, 'memories'))
      fs.writeFileSync(
        path.join(dir, 'memories', 'memory_summary.md'),
        'MUST_NOT_SEND_MEMORY_QA',
      )
      let received = false,
        config: any
      const server = http.createServer((req, res) => {
        let data = ''
        req.on('data', (chunk) => (data += chunk))
        req.on('end', () => {
          if (!data.includes('blackboard-test-request')) {
            res.writeHead(404)
            res.end('{}')
            return
          }
          received = true
          const text = 'blackboard-local-answer'
          const json = JSON.parse(data)
          config = {
            tools: (json.tools || []).map(
              (t: { name?: string; type: string }) => t.name || t.type,
            ),
            memory: data.includes('MUST_NOT_SEND_MEMORY_QA'),
            tier: json.service_tier,
            effort: json.reasoning?.effort,
            claude: json.output_config?.effort,
          }
          const item = {
            type: 'message',
            id: 'msg_01',
            role: 'assistant',
            status: 'completed',
            content: [{ type: 'output_text', text, annotations: [] }],
          }
          const response = {
            id: 'resp_01',
            object: 'response',
            created_at: Math.floor(Date.now() / 1000),
            model: json.model,
            status: 'completed',
            output: [item],
            usage: { input_tokens: 100, output_tokens: 6, total_tokens: 106 },
          }
          const claude = {
            type: 'message',
            role: 'assistant',
            id: 'msg_01',
            model: json.model,
            content: [{ type: 'text', text }],
            stop_reason: 'end_turn',
            stop_sequence: null,
            usage: { input_tokens: 100, output_tokens: 6 },
          }
          if (!json.stream) {
            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify(provider === 'claude' ? claude : response))
            return
          }
          res.writeHead(200, {
            'content-type': 'text/event-stream',
            'cache-control': 'no-cache',
          })
          const emit = (type: string, v: object) =>
            res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...v }) + '\n\n')
          if (provider === 'claude') {
            emit('message_start', { message: { ...claude, content: [], stop_reason: null } })
            emit('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
            emit('content_block_delta', { index: 0, delta: { type: 'text_delta', text } })
            emit('content_block_stop', { index: 0 })
            emit('message_delta', {
              delta: { stop_reason: 'end_turn', stop_sequence: null },
              usage: { output_tokens: 6 },
            })
            emit('message_stop', {})
          } else {
            emit('response.created', {
              response: { ...response, status: 'in_progress', output: [] },
            })
            emit('response.output_item.added', {
              output_index: 0,
              item: { ...item, status: 'in_progress', content: [] },
            })
            emit('response.output_text.delta', {
              item_id: 'msg_01',
              output_index: 0,
              content_index: 0,
              delta: text,
            })
            emit('response.output_item.done', { output_index: 0, item })
            emit('response.completed', { response })
          }
          res.end()
        })
      })
      await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
      try {
        const url = 'http://127.0.0.1:' + (server.address() as import('net').AddressInfo).port
        for (const mode of provider === 'codex' ? ['讨论', '审阅', '修改'] : ['讨论']) {
          received = false
          const workspace = mode === '讨论' ? undefined : work
          const options = args(
            {
              mode,
              provider,
              model: provider === 'codex' ? 'GPT-6.3-Astra' : 'Sonnet',
              effort: 'high',
              fast: provider === 'codex',
            } as Run,
            workspace,
          )
          if (provider === 'codex')
            options.splice(
              -1,
              0,
              '-c',
              'model_provider="fixture"',
              '-c',
              'model_providers.fixture.name="Local test"',
              '-c',
              'model_providers.fixture.base_url="' + url + '/v1"',
              '-c',
              'model_providers.fixture.wire_api="responses"',
            )
          const child = spawn(exe, options, {
            cwd: work,
            windowsHide: true,
            env: {
              ...(windows
                ? {
                    SystemRoot: process.env.SystemRoot,
                    ComSpec: process.env.ComSpec,
                    PATHEXT: process.env.PATHEXT,
                    USERPROFILE: dir,
                    APPDATA: dir,
                    LOCALAPPDATA: dir,
                    TEMP: temp,
                    TMP: temp,
                  }
                : {}),
              PATH: process.env.PATH,
              HOME: dir,
              TMPDIR: temp,
              CODEX_HOME: dir,
              CLAUDE_CONFIG_DIR: dir,
              ANTHROPIC_BASE_URL: url,
              ANTHROPIC_API_KEY: 'local-test-only',
              CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
              DISABLE_AUTOUPDATER: '1',
              NO_PROXY: '127.0.0.1,localhost',
              ALL_PROXY: 'http://127.0.0.1:1',
              HTTPS_PROXY: 'http://127.0.0.1:1',
              HTTP_PROXY: 'http://127.0.0.1:1',
            },
          })
          const timeout = setTimeout(
            () => (windows ? stopWindows(child) : child.kill('SIGKILL')),
            25000,
          )
          let out = '',
            err = ''
          child.stdout.on('data', (s) => (out += s))
          child.stderr.on('data', (s) => (err += s))
          child.stdin.on('error', () => {})
          child.stdin.end('blackboard-test-request\n')
          const code = await new Promise((resolve, reject) => {
            child.once('error', reject)
            child.once('close', resolve)
          }).finally(() => clearTimeout(timeout))
          assert.equal(code, 0, err.slice(-450) + out.slice(-400))
          assert(received)
          if (provider === 'codex') {
            assert.equal(config.tier, 'priority')
            assert.equal(config.effort, 'high')
            assert(!config.memory)
            assert(!config.tools.some((s: string) => s.startsWith('web_search')))
            if (!workspace)
              assert(
                !config.tools.some((s: string) =>
                  /^(shell|shell_command|exec_command|local_shell)$/.test(s),
                ),
                JSON.stringify(config.tools),
              )
            assert(
              out
                .split('\n')
                .some((line) => line && JSON.parse(line).type === 'turn.completed'),
            )
          } else assert.equal(config.claude, 'high')
          const actual = out
            .trim()
            .split('\n')
            .map((l) => message(JSON.parse(l), provider))
            .filter(Boolean)
            .at(-1)
          assert.equal(actual, 'blackboard-local-answer')
        }
      } finally {
        server.closeAllConnections()
        server.close()
      }
    },
  )
}
