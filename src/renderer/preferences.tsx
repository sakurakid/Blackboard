import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Check, ChevronDown, Copy, FolderOpen, RefreshCw, Terminal } from 'lucide-react'
import { names, providers, type Provider, type Snapshot } from '../shared'
import { accountName, current, Limits, Logo, quota, type Act } from './pickers'
import { loginCommand, providerStatus } from './provider-settings'
import './preferences.css'

const mac = navigator.platform.includes('Mac')
const titles = { codex: 'Codex CLI', google: 'Antigravity CLI', claude: 'Claude Code' }
type Props = { db: Snapshot; act: Act }

function Login({ command, open }: { command: string; open: boolean }) {
  const [feedback, setFeedback] = useState('')
  useEffect(() => {
    if (!feedback) return
    const id = window.setTimeout(() => setFeedback(''), 2200)
    return () => clearTimeout(id)
  }, [feedback])
  async function copy() {
    try {
      await navigator.clipboard.writeText(command)
      setFeedback('已复制')
    } catch {
      setFeedback('请手动复制')
    }
  }
  return (
    <details className="setting-section" open={open || undefined}>
      <summary>
        <Terminal />
        登录命令
        <ChevronDown />
      </summary>
      <div className="command-help">
        <div className="row">
          <small className="grow">在{mac ? '终端' : ' PowerShell '}里运行</small>
          <button onClick={copy} aria-live="polite">
            {feedback === '已复制' ? <Check /> : <Copy />}
            {feedback || '复制命令'}
          </button>
        </div>
        <code>{command}</code>
      </div>
    </details>
  )
}

function Connection({ p, db, act }: Props & { p: Provider }) {
  const [probing, setProbing] = useState(false)
  const tool = db.tools[p],
    profile = current(db, p)
  const { path, version, paths } = tool
  const info = profile.info
  const left = quota(profile)
  const command = loginCommand(p, path, profile, db.profilesRoot, mac)
  const others = paths.filter((item) => item !== path)
  const custom = path && path !== paths[0]
  const note = !path
    ? '安装 ' + titles[p] + ' 后重新检测，或指定本机已有的程序。'
    : !version
      ? '无法读取版本，请核对程序路径或重新选择。'
      : info?.signedOut
        ? '登录后，在输入框上方刷新登录状态。'
        : info?.relay
          ? '沿用本机中转配置，不提供额度。'
          : p === 'google'
            ? '沿用本机 Antigravity 登录。切换账号可使用下方命令。'
            : profile.native
              ? '沿用本机 CLI 登录。可在右下角的额度面板切换账号。'
              : '独立目录，需单独登录。可在右下角的额度面板切换账号。'
  async function probe() {
    setProbing(true)
    try {
      await act({ action: 'probe', provider: p })
    } finally {
      setProbing(false)
    }
  }
  return (
    <>
      <div className="setting-account">
        <div className="row">
          <small>当前账号</small>
          <b className="grow ellipsis" title={accountName(profile)}>
            {accountName(profile)}
          </b>
          {version &&
            !info?.relay &&
            !info?.signedOut &&
            (left !== '—' ? (
              <small>
                {info?.cached ? '缓存 · ' : profile.manual ? '手动 · ' : ''}剩余 {left}
              </small>
            ) : profile.windows.length > 0 ? (
              <small>额度已过期</small>
            ) : null)}
        </div>
        <p>{note}</p>
      </div>
      <div className="setting-cli">
        <div className="row">
          <b>{titles[p]}</b>
          <small className="grow ellipsis" title={version}>
            {version}
          </small>
          <button onClick={() => act({ action: 'binary', provider: p })} disabled={probing}>
            <FolderOpen />
            指定路径
          </button>
          <button
            onClick={probe}
            title={custom ? '取消指定路径并恢复自动探测' : '重新检测本机工具'}
            disabled={probing}
          >
            <RefreshCw className={probing ? 'spin' : ''} />
            {probing ? '检测中' : custom ? '恢复自动探测' : '重新检测'}
          </button>
        </div>
        {path && <code className="setting-path">{path}</code>}
        {!!others.length && (
          <details className="other-paths">
            <summary>
              其他路径 · {others.length}
              <ChevronDown />
            </summary>
            {others.map((item) => (
              <code key={item} className="setting-path">
                {item}
              </code>
            ))}
          </details>
        )}
      </div>
      {version && !info?.relay && (
        <Login key={command} command={command} open={!!info?.signedOut} />
      )}
      {!profile.native && <Limits key={tool.account} p={p} db={db} act={act} />}
    </>
  )
}

export function Preferences({ db, act, initial }: Props & { initial?: Provider }) {
  const [selected, select] = useState<Provider>(initial ?? 'codex')
  const tabs = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const root = body.current!
    const reveal = (e: Event) => {
      const el = e.target
      if (
        el instanceof HTMLDetailsElement &&
        el.open &&
        el.closest('[role=tabpanel]:not([hidden])')
      )
        el.scrollIntoView({ block: 'nearest' })
    }
    root.addEventListener('toggle', reveal, true)
    return () => root.removeEventListener('toggle', reveal, true)
  }, [])
  function key(e: KeyboardEvent<HTMLButtonElement>) {
    if (e.ctrlKey || e.altKey || e.metaKey || e.nativeEvent.isComposing) return
    const i = providers.indexOf(selected),
      last = providers.length - 1
    const target = {
      ArrowRight: i === last ? 0 : i + 1,
      ArrowLeft: i === 0 ? last : i - 1,
      Home: 0,
      End: last,
    }[e.key]
    if (typeof target !== 'number') return
    e.preventDefault()
    tabs.current?.querySelectorAll('button')[target]?.focus()
  }
  return (
    <div className="preferences" ref={body}>
      <div role="tablist" aria-label="模型服务" ref={tabs}>
        {providers.map((p) => {
          const status = providerStatus(db.tools[p], current(db, p))
          return (
            <button
              key={p}
              id={'prefs-' + p}
              role="tab"
              aria-controls={'connection-' + p}
              aria-selected={selected === p}
              tabIndex={selected === p ? 0 : -1}
              data-initial-focus={selected === p || undefined}
              onKeyDown={key}
              onFocus={() => select(p)}
              onClick={() => select(p)}
            >
              <span aria-hidden="true">
                <Logo p={p} />
              </span>
              <b>{names[p]}</b>
              <small data-status={status}>{status}</small>
            </button>
          )
        })}
      </div>
      {/* Keep the three small forms mounted. Unsubmitted limits survive a tab
        switch but never write to a profile until an explicit save. */}
      {providers.map((p) => (
        <section
          key={p}
          role="tabpanel"
          id={'connection-' + p}
          aria-labelledby={'prefs-' + p}
          hidden={p !== selected}
        >
          <Connection p={p} db={db} act={act} />
        </section>
      ))}
    </div>
  )
}
