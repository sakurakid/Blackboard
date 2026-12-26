import { atomic } from './workspace'
import { createHash } from 'node:crypto'
import { commandOutput as exec, spawn } from './commands'
import { createInterface } from 'node:readline'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import type { AccountInfo, Profile, State, Tool } from '../shared'
import { providers, type Provider, type Model } from '../shared'
import { googleModels, partnerModels, codexModels, claudeModels } from './catalog'

const missing = (note: string): AccountInfo => ({ windows: [], note, updated: Date.now() })
export function masked(value: unknown) {
  if (typeof value !== 'string') return ''
  const m = value.match(/([\w.+-]+)@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/)
  if (!m) return ''
  return m[1].slice(0, 2) + '•••' + (m[1].length > 4 ? m[1].slice(-2) : '') + '@' + m[2]
}
export function codexWindows(result: any): Profile['windows'] {
  const limits = result?.rateLimitsByLimitId?.codex
  const primary = parseWindows(limits)
  if (primary.length || (result?.rateLimits?.limitId && result.rateLimits.limitId !== 'codex'))
    return primary
  return parseWindows(result?.rateLimits)
}
function parseWindows(limits: any): Profile['windows'] {
  return [limits?.primary, limits?.secondary]
    .flatMap((item) => {
      const mins = item?.windowDurationMins,
        used = item?.usedPercent,
        reset = item?.resetsAt >= 1e12 ? item.resetsAt / 1000 : item?.resetsAt
      if (
        !Number.isFinite(used) ||
        used < 0 ||
        used > 100 ||
        !Number.isFinite(mins) ||
        mins <= 0 ||
        !Number.isFinite(reset) ||
        reset * 1000 <= Date.now() ||
        reset >= 1e11
      )
        return []
      const label =
        mins === 10080 ? '7 天' : mins % 60 === 0 ? mins / 60 + ' 小时' : mins + ' 分钟'
      return [{ label, ...percent(100 - used), reset: new Date(reset * 1000).toISOString() }]
    })
    .sort((x, y) => Number(x.label.split(' ')[0]) - Number(y.label.split(' ')[0]))
}
function percent(value: number) {
  return value > 0 && value < 1
    ? { remaining: 0, belowOne: true as const }
    : { remaining: Math.round(value) }
}
export function googleWindows(result: any): Profile['windows'] {
  return agyWindows(result, false)
}
export function partnerWindows(result: any): Profile['windows'] {
  return agyWindows(result, true)
}
function agyWindows(result: any, partner: boolean): Profile['windows'] {
  const groups = result?.command?.data?.groups
  if (!Array.isArray(groups)) return []
  // An explicit pool ID wins over the label. Never mix in a different pool.
  return groups
    .flatMap((group) => {
      if (!Array.isArray(group?.buckets)) return []
      const matchingName = partner
        ? /^Claude and GPT models$/i.test(group.name)
        : /^Gemini\b/i.test(group.name)
      return group.buckets.flatMap((b: any) => {
        const n = b?.remaining_fraction,
          reset = b?.reset_time
        if (
          b?.id
            ? typeof b.id !== 'string' || !b.id.startsWith(partner ? '3p-' : 'gemini-')
            : !matchingName
        )
          return []
        if (
          !Number.isFinite(n) ||
          n < 0 ||
          n > 1 ||
          (reset && (typeof reset !== 'string' || !(Date.parse(reset) > Date.now())))
        )
          return []
        const label = b.window === 'weekly' ? '7 天' : b.window === '5h' ? '5 小时' : b.window
        if (!label || typeof label !== 'string' || label.length > 32) return []
        return [{ label, ...percent(n * 100), reset: reset || '' }]
      })
    })
    .sort((x, y) => (x.label === '5 小时' ? -1 : y.label === '5 小时' ? 1 : 0))
}
export function quotaCache(dir?: string) {
  const entries = new Map<string, AccountInfo>()
  return (key: string, info: AccountInfo) => {
    if (!key) return info
    const file =
      dir && /^[a-f0-9]{64}$/.test(key) ? path.join(dir, 'limits-' + key + '.json') : undefined
    let last = entries.get(key)
    if (info.windows.length) {
      entries.set(key, info)
      if (file)
        try {
          atomic(file, JSON.stringify({ windows: info.windows, updated: info.updated }))
        } catch {}
      return info
    }
    if (!last && file) {
      try {
        const data = JSON.parse(fs.readFileSync(file, 'utf8'))
        if (
          Number.isFinite(data.updated) &&
          data.updated <= Date.now() &&
          Array.isArray(data.windows) &&
          data.windows.every(
            (w: any) =>
              typeof w?.label === 'string' &&
              Number.isFinite(w.remaining) &&
              w.remaining >= 0 &&
              w.remaining <= 100 &&
              typeof w.reset === 'string',
          )
        )
          last = { ...info, windows: data.windows, updated: data.updated }
      } catch {}
    }
    if (!last || Date.now() - last.updated >= 600000) return info
    const windows = last.windows.filter((w) => Date.parse(w.reset) > Date.now())
    return windows.length ? { ...info, windows, updated: last.updated, cached: true } : info
  }
}
export function codexAccount(
  bin: string,
  dir: string,
  signal: AbortSignal,
  onModels: (items: Model[]) => void = () => {},
  home?: string,
  cached = quotaCache(),
  onCached?: (data: AccountInfo) => void,
): Promise<AccountInfo> {
  if (!bin) return Promise.resolve(missing('未安装 Codex CLI'))
  return new Promise((resolve) => {
    const child = spawn(bin, ['app-server', '--listen', 'stdio://', '--log-dir', dir], {
      cwd: dir,
      env: home ? { ...process.env, CODEX_HOME: home } : process.env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    let accountDone = false,
      modelsDone = false
    const complete = () => {
      accountDone = true
      if (modelsDone) finish()
    }
    let finished = false
    let result = missing('Codex 查询失败，请重试')
    let key = '',
      retry = false
    const timer = setTimeout(() => {
      if (!accountDone) result.note = 'Codex 查询超时，请刷新'
      finish()
    }, 18000)
    function retryLimits() {
      if (retry) {
        complete()
        return
      }
      retry = true
      setTimeout(() => {
        if (!finished) send('account/rateLimits/read', 3, {})
      }, 650)
    }
    function finish() {
      if (finished) return
      finished = true
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      child.stdin.end()
      child.kill()
      resolve(cached(key, result))
    }
    signal.addEventListener('abort', finish, { once: true })
    child.on('error', finish)
    child.on('close', finish)
    child.stdin.on('error', finish)
    function send(method: string, id?: number, params?: object) {
      child.stdin.write(JSON.stringify({ method, id, params }) + '\n')
    }
    const reader = createInterface({ input: child.stdout })
    reader.on('line', (line) => {
      if (finished) return
      try {
        const { id, result: data, error } = JSON.parse(line)
        if (id === 4) {
          if (!error) {
            onModels(codexModels(data?.data))
            if (data?.nextCursor) {
              send('model/list', 4, { limit: 100, includeHidden: false, cursor: data.nextCursor })
              return
            }
          }
          modelsDone = true
          if (accountDone) finish()
          return
        }
        if (error) {
          if (id === 3) {
            const reason = String(error.message)
            result.note = /429|too many/i.test(reason)
              ? '查询过于频繁，请稍后刷新'
              : /401|403|unauthor/i.test(reason)
                ? '额度查询未授权，请检查登录'
                : '额度服务暂时不可用，请刷新'
            if (/429|401|403/.test(reason)) complete()
            else retryLimits()
          } else if (id === 1) finish()
          else complete()
          return
        }
        if (id === 1) {
          send('initialized')
          send('model/list', 4, { limit: 100, includeHidden: false })
          send('account/read', 2, { refreshToken: false })
        } else if (id === 2) {
          const a = data?.account
          if (!a) {
            result = {
              ...missing(
                home
                  ? '独立账号未登录，请切回本机或在设置中查看登录命令'
                  : '未登录，请运行 codex login',
              ),
              signedOut: true,
            }
            complete()
            return
          }
          if (a.type !== 'chatgpt' && a.type !== 'chatgptAuthTokens') {
            result = missing('非 ChatGPT 登录，未提供套餐额度')
            complete()
            return
          }
          const plan = String(a.planType || '')
          if (a.email)
            key = createHash('sha256')
              .update(JSON.stringify([home, a.email, a.accountId, plan]))
              .digest('hex')
          result = {
            ...missing('Codex 未返回有效额度窗口'),
            identity: masked(a.email),
            plan: /^[a-zA-Z0-9_-]{1,24}$/.test(plan)
              ? plan === 'prolite'
                ? 'Pro Lite'
                : plan[0].toUpperCase() + plan.slice(1)
              : 'ChatGPT',
          }
          const previous = cached(key, { ...result, note: '刷新中' })
          if (previous.cached) onCached?.(previous)
          send('account/rateLimits/read', 3, {})
        } else if (id === 3) {
          result.windows = codexWindows(data)
          if (result.windows.length) {
            result.note = ''
            complete()
          } else retryLimits()
        }
      } catch {
        finish()
      }
    })
    send('initialize', 1, { clientInfo: { name: 'blackboard_desk', version: '0.1.0' } })
  })
}
async function googleAccount(bin: string, dir: string, signal: AbortSignal): Promise<AccountInfo> {
  if (!bin) return missing('未安装 Antigravity CLI')
  const options = { cwd: dir, signal, timeout: 14000, windowsHide: true }
  let identity = ''
  try {
    const res = await exec(bin, ['login', '--status'], options)
    identity = masked(res.stdout + ' ' + res.stderr)
  } catch (e) {
    if ((e as any).code === 1)
      return { ...missing('未登录，请运行 agy login'), signedOut: true }
    return missing('无法读取 Google 登录状态')
  }
  const info: AccountInfo = {
    ...missing('未获取到 Gemini 额度'),
    identity,
    partner: { models: [], windows: [] },
  }
  try {
    const res = await exec(bin, ['usage', '--json'], options)
    const data = JSON.parse(res.stdout)
    info.windows = googleWindows(data)
    info.partner!.windows = partnerWindows(data)
    if (info.windows.length) info.note = ''
  } catch {}
  return info
}
async function claudeAccount(bin: string, dir: string, signal: AbortSignal): Promise<AccountInfo> {
  if (!bin) return missing('未安装 Claude Code')
  let endpoint = process.env.ANTHROPIC_BASE_URL
  if (!endpoint) {
    try {
      const file = path.join(
        process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'),
        'settings.json',
      )
      endpoint = JSON.parse(fs.readFileSync(file, 'utf8')).env?.ANTHROPIC_BASE_URL
    } catch {}
  }
  if (endpoint) {
    try {
      if (new URL(endpoint).hostname !== 'api.anthropic.com')
        return { ...missing('中转站不提供额度'), relay: true }
    } catch {}
  }
  try {
    const res = await exec(bin, ['auth', 'status', '--json'], {
      cwd: dir,
      signal,
      timeout: 5000,
      windowsHide: true,
    })
    const data = JSON.parse(res.stdout)
    if (data.loggedIn === false)
      return { ...missing('未登录，请运行 claude auth login'), signedOut: true }
    return { ...missing('CLI 未提供额度'), identity: masked(data.email) }
  } catch {
    return missing('未获取到 Claude 登录状态')
  }
}

// Keep manually configured profiles intact. Only upgrade an empty, unused default.
export function ensureNative(tool: Tool, folder: string) {
  if (tool.profiles.some((p) => p.native)) return
  const fallback = tool.profiles.find((p) => p.name === '默认')
  const dir = path.join(folder, '默认')
  if (
    fallback &&
    !fallback.manual &&
    !fallback.windows.length &&
    (!fs.existsSync(dir) || fs.readdirSync(dir).length === 0)
  ) {
    fallback.native = true
    return
  }
  let name = '本机 CLI'
  while (tool.profiles.some((p) => p.name === name)) name += ' ·'
  tool.profiles.unshift({ name, native: true, windows: [] })
}

export class Accounts {
  info: Partial<Record<Provider, AccountInfo>> = {}
  catalog: Partial<Record<Provider, Model[]>> = {}
  isolatedCodex?: AccountInfo
  invalidate(p: Provider) {
    delete this.catalog[p]
    delete this.info[p]
    if (p === 'codex') this.isolatedCodex = undefined
    this.controller?.abort()
    this.refreshing = false
    void this.refresh(true)
  }
  refreshing = false
  private last = 0
  private cached: ReturnType<typeof quotaCache>
  private controller?: AbortController
  private dir: string
  constructor(
    private db: State,
    root: string,
    private update: () => void,
  ) {
    this.dir = path.join(root, 'account-checks')
    this.cached = quotaCache(this.dir)
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 })
  }
  stop() {
    this.controller?.abort()
  }
  async refresh(force = false) {
    if (this.refreshing || (!force && Date.now() - this.last < 60000)) return
    this.refreshing = true
    this.last = Date.now()
    this.controller = new AbortController()
    const signal = this.controller.signal
    const { codex, claude, google } = this.db.tools
    this.update()
    try {
      await Promise.all(
        providers.map(async (p) => {
          const tool = this.db.tools[p]
          const native = tool.profiles.find((a) => a.name === tool.account)?.native
          const models: Model[] = []
          try {
            let data: AccountInfo
            if (p === 'codex') {
              const home = native ? undefined : path.join(this.db.profilesRoot, p, tool.account)
              const selected = codexAccount(
                codex.path,
                this.dir,
                signal,
                (items) => {
                  if (signal.aborted || !items.length) return
                  models.push(...items)
                  this.catalog.codex = [...models]
                  this.update()
                },
                home,
                this.cached,
                (info) => {
                  if (signal.aborted) return
                  if (home) this.isolatedCodex = info
                  else this.info.codex = info
                  this.update()
                },
              )
              if (home) {
                const [active, local] = await Promise.all([
                  selected,
                  codexAccount(codex.path, this.dir, signal, undefined, undefined, this.cached),
                ])
                if (signal.aborted) return
                this.isolatedCodex = active
                data = local
              } else data = await selected
            } else if (p === 'google') {
              let partners: Model[] = []
              const catalog = google.path
                ? exec(google.path, ['models'], {
                    cwd: this.dir,
                    signal,
                    timeout: 15000,
                    windowsHide: true,
                  })
                    .then((r) => {
                      partners = partnerModels(r.stdout)
                      return googleModels(r.stdout)
                    })
                    .catch(() => [])
                : Promise.resolve([])
              const [account] = await Promise.all([
                googleAccount(google.path, this.dir, signal),
                catalog.then((items) => {
                  if (!signal.aborted && items.length) {
                    this.catalog.google = items
                    this.update()
                  }
                }),
              ])
              if (account.partner && partners.length) account.partner.models = partners
              else delete account.partner
              data = account
            } else {
              if (native) models.push(...claudeModels())
              data = await claudeAccount(claude.path, this.dir, signal)
            }
            if (signal.aborted) return
            this.info[p] = data
            if (models.length) this.catalog[p] = models
          } catch {
            if (!signal.aborted) this.info[p] = missing('查询失败，请刷新')
          }
          if (!signal.aborted) this.update()
        }),
      )
    } finally {
      if (signal.aborted) return
      this.refreshing = false
      this.update()
    }
  }
}
