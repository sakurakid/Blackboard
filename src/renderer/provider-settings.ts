import { accountChanged } from '../turn-options'
import type { Profile, Provider, Snapshot, Task, Tool } from '../shared'

export function current(db: Pick<Snapshot, 'tools'>, p: Provider) {
  const tool = db.tools[p]
  return tool.profiles.find((a) => a.name === tool.account)!
}

export function needsReselection(
  db: Pick<Snapshot, 'tools'>,
  t: Pick<Task, 'preferences'>,
  p: Provider,
) {
  return accountChanged(t, p, db.tools[p].account, current(db, p)?.info?.identity)
}

// Use the same local evidence in the status bar and recipient picker. The CLI
// catalog cannot guarantee permission for any particular request.
export function available(db: Pick<Snapshot, 'tools'>, p: Provider) {
  const tool = db.tools[p]
  const profile = current(db, p)
  return (
    !!tool.version &&
    !!profile &&
    !profile.info?.signedOut &&
    (p !== 'google' || !!tool.catalog?.length)
  )
}

// A path or a CLI version alone says nothing about the account. Only use
// information already returned by the existing discovery and account reads.
export function providerStatus(tool: Tool, account: Profile) {
  if (!tool.path) return '未找到'
  if (!tool.version) return '检测失败'
  if (account.info?.signedOut) return '未登录'
  if (account.info?.relay) return '本机中转'
  return '已检测'
}

export function active(a: Profile, now = Date.now()) {
  if (a.info?.cached && now - a.info.updated >= 600000) return []
  return a.windows.filter((w) =>
    w.reset ? Date.parse(w.reset) > now : !!a.updated && now - a.updated < 600000,
  )
}

// Only ever render or copy this text. An independent account must not log in
// to the default directory. Scope the PowerShell change to this command.
export function loginCommand(
  p: Provider,
  path: string,
  profile: Profile,
  root: string,
  mac: boolean,
) {
  const quote = (value: string) => "'" + value.replaceAll("'", mac ? "'\\''" : "''") + "'"
  const file = path || (p === 'google' ? 'agy' : p)
  const login = (mac ? '' : '& ') + quote(file) + (p === 'claude' ? ' auth login' : ' login')
  if (profile.native || p === 'google') return login
  const key = p === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR'
  const dir = quote([root, p, profile.name].join(mac ? '/' : '\\'))
  if (mac) return key + '=' + dir + ' ' + login
  const env = '$env:' + key
  return (
    '& { $old = ' +
    env +
    '; try { ' +
    env +
    ' = ' +
    dir +
    '; ' +
    login +
    ' } finally { ' +
    env +
    ' = $old } }'
  )
}
