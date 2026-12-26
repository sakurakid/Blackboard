import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  Plus,
  Search,
  X,
  RefreshCw,
  ChartNoAxesColumnIncreasing,
  Gauge,
  UserRound,
  UsersRound,
} from 'lucide-react'
import {
  references,
  levels,
  tuning,
  family,
  displayModel,
  providers,
  names,
  type Provider,
  type Profile,
  type Snapshot,
  type Command,
} from '../shared'
import codex from './codex.svg'
import claude from './claude.svg'
import agy from './antigravity.svg'
import './model-picker.css'
export type Act = (c: Command) => Promise<Snapshot | undefined>
export { providers }
export function Logo({ p }: { p: Provider }) {
  return <img width={16} height={16} src={{ codex, claude, google: agy }[p]} alt={names[p]} />
}
export function current(db: Snapshot, p: Provider) {
  return db.tools[p].profiles.find((a) => a.name === db.tools[p].account)!
}
const active = (a: Profile) =>
  a.info?.cached && Date.now() - a.info.updated >= 600000
    ? []
    : a.windows.filter((w) =>
        w.reset ? Date.parse(w.reset) > Date.now() : !!a.updated && Date.now() - a.updated < 600000,
      )
export function accountName(a: Profile, compact = false) {
  if (!a.native) return a.name
  if (a.info?.relay) return '中转站'
  return compact ? a.info?.plan || '本机 CLI' : a.info?.identity || a.info?.plan || '本机 CLI'
}
function displayQuota(a: Profile) {
  if (a.info?.signedOut) return '未登录'
  if (a.info?.relay) return '中转'
  if (a.native && !a.info) return '…'
  return quota(a)
}
function source(a: Profile) {
  if (a.info?.signedOut) return '未登录'
  if (a.native && !a.info) return '正在读取额度…'
  if (a.info?.relay) return '中转站不提供额度'
  return quota(a) === '—' ? a.info?.note || '额度未知' : '剩余 ' + quota(a)
}
export function quota(a: Profile) {
  const w = active(a)
  return w.length ? Math.min(...w.map((x) => x.remaining)) + '%' : '—'
}
function Bar({ pct }: { pct: string }) {
  return (
    <span className="rail">
      <i
        style={{
          width: pct === '—' ? '0' : pct,
          background:
            parseFloat(pct) <= 10
              ? 'var(--red)'
              : parseFloat(pct) <= 25
                ? 'var(--gold)'
                : undefined,
        }}
      />
    </span>
  )
}
export function Usage({ db }: { db: Snapshot }) {
  return (
    <>
      <small>剩余</small>
      {providers.map((p) => {
        const acct = current(db, p),
          pct = displayQuota(acct)
        return (
          <span
            key={p}
            title={
              (p === 'google' ? 'Google Gemini' : names[p]) +
              ' · ' +
              accountName(acct) +
              ' · ' +
              source(acct)
            }
            className="mini"
          >
            <Logo p={p} />
            {pct}
            {pct.endsWith('%') && <Bar pct={pct} />}
          </span>
        )
      })}
      <ChevronDown size={13} />
    </>
  )
}
function Meters({ account: a }: { account: Profile }) {
  if (a.info?.signedOut) return <p className="gold">{a.info.note}</p>
  const windows = active(a)
  if (!windows.length)
    return (
      <p className="muted">
        {a.native && !a.info
          ? '正在读取本机账号…'
          : a.info?.note || (a.windows.length ? '已过重置时间，请刷新额度' : '暂无用量数据')}
      </p>
    )
  return (
    <>
      {a.info?.cached && (
        <small className="gold">
          {a.info.note} · 上次读取 {new Date(a.info.updated).toLocaleTimeString('zh-CN')}
        </small>
      )}
      {windows.map((w) => (
        <div className="meter" key={w.label}>
          <span>{w.label}</span>
          <Bar pct={w.remaining + '%'} />
          <b>{w.remaining}%</b>
          <span>
            {w.reset
              ? new Date(w.reset).toLocaleString('zh-CN', {
                  month: 'numeric',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                }) + ' 重置'
              : '未提供重置时间'}
          </span>
        </div>
      ))}
      {!a.native && (
        <small>
          {a.manual ? '手动记录' : 'CLI 返回'} · {new Date(a.updated!).toLocaleTimeString('zh-CN')}
        </small>
      )}
    </>
  )
}
export function Floating({
  anchor,
  close,
  children,
}: {
  anchor: HTMLElement
  close: () => void
  children: React.ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const panel = ref.current!
    const update = () => {
      if (!anchor.isConnected) {
        close()
        return
      }
      const r = anchor.getBoundingClientRect(),
        up = r.top >= innerHeight - r.bottom
      panel.style.maxHeight = (up ? r.top - 18 : innerHeight - r.bottom - 18) + 'px'
      panel.style.left =
        Math.max(
          10,
          Math.min(
            innerWidth - panel.offsetWidth - 10,
            anchor.matches('.tools .model,.tools button[title="查看下轮上下文"],main header button')
              ? r.right - panel.offsetWidth
              : r.left,
          ),
        ) + 'px'
      if (anchor.closest('.usage')) panel.style.left = '12px'
      panel.style.top = (up ? r.top - panel.offsetHeight - 8 : r.bottom + 8) + 'px'
    }
    const observer = new ResizeObserver(update)
    observer.observe(panel)
    update()
    const outside = (e: Event) => {
      if (!panel.contains(e.target as Node) && !anchor.contains(e.target as Node)) close()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        close()
        anchor.focus()
      }
      if (
        e.isComposing ||
        (e.target instanceof HTMLElement && e.target.matches('input,textarea,select'))
      )
        return
      const items = [...panel.querySelectorAll<HTMLElement>('button:not(:disabled)')].filter(
        (x) => x.offsetWidth,
      )
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const i = items.indexOf(document.activeElement as HTMLElement)
        const options = panel.querySelectorAll<HTMLElement>(
          '.model-row:not(:disabled),.tuning-choice',
        )
        if (i < 0 && options.length) options[0].focus()
        else items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', key)
    window.addEventListener('resize', update)
    document.addEventListener('scroll', update, true)
    return () => {
      observer.disconnect()
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', key)
      window.removeEventListener('resize', update)
      document.removeEventListener('scroll', update, true)
    }
  }, [anchor])
  return (
    <div className="float" role="dialog" ref={ref}>
      {children}
    </div>
  )
}
// Keep the exact outgoing text in one scroll area. Jump links do not change the payload.
export function ContextPreview({ text }: { text: string }) {
  const area = useRef<HTMLPreElement>(null)
  const anchors = [
    ['引用', '引用文件 '],
    ['差异', '本轮前的'],
    ['测试', '项目测试 '],
    ['本轮', '本轮要求\n'],
  ]
    .flatMap(([label, key]) => {
      const offset = text.indexOf('\n\n' + key)
      return offset < 0 ? [] : [{ label, offset: offset + 2 }]
    })
    .sort((a, b) => a.offset - b.offset)
  const jump = (pos: number) => {
    const pre = area.current
    if (!pre) return
    pre.scrollTop = pos < 0 ? 0 : (pre.children[pos] as HTMLElement).offsetTop
  }
  return (
    <>
      {anchors.length > 1 && (
        <div className="row jump-links">
          <button onClick={() => jump(-1)}>开头</button>
          {anchors.map(({ label }, i) => (
            <button key={label} onClick={() => jump(i)}>
              {label}
            </button>
          ))}
        </div>
      )}
      <pre className="document context-text" ref={area}>
        {text.slice(0, anchors[0]?.offset)}
        {anchors.map(({ offset, label }, i) => (
          <span key={label}>{text.slice(offset, anchors[i + 1]?.offset)}</span>
        ))}
      </pre>
    </>
  )
}
export function Picker({
  db,
  act,
  kind,
  close,
  context,
  settings,
}: {
  db: Snapshot
  act: Act
  kind: string
  close: () => void
  context: string
  settings: () => void
}) {
  const t = db.tasks.find((t) => t.id === db.current)
  const [p, setP] = useState<Provider>(t?.provider || 'codex')
  const [page, setPage] = useState(kind)
  const [q, search] = useState(''),
    [alias, name] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const returnTo = useRef<string>('')
  useLayoutEffect(() => {
    if (q || page !== 'model') return
    const row = list.current?.querySelector<HTMLElement>('.selected-model')
    if (row && t?.modelId) row.scrollIntoView({ block: 'nearest' })
    if (returnTo.current) {
      row?.querySelector<HTMLButtonElement>('[data-setting="' + returnTo.current + '"]')?.focus()
      returnTo.current = ''
    }
  }, [p, page, q, t?.modelId, db.tools[p].catalog?.length])
  const a = current(db, p)
  useEffect(() => {
    if (kind === 'usage' || kind === 'model') void act({ action: 'syncAccounts' })
  }, [kind])
  function title(text: string, back?: string) {
    return (
      <div className="row">
        <button hidden={!back} onClick={() => setPage(back!)}>
          <ArrowLeft />
        </button>
        <b className="grow">{text}</b>
        <button onClick={close}>
          <X />
        </button>
      </div>
    )
  }
  function accounts(key: Provider) {
    setP(key)
    setPage('accounts')
  }
  async function select(model: string, k: Provider) {
    if (await act({ action: 'model', provider: k, id: t!.id, model })) close()
  }
  if (page === 'usage')
    return (
      <div className="usage-panel account-overview">
        <div className="row panel-head">
          <b className="grow">剩余额度</b>
          <button
            title="刷新本机账号与额度"
            disabled={db.refreshing}
            onClick={() => act({ action: 'syncAccounts', value: 'force' })}
          >
            <RefreshCw className={db.refreshing ? 'spin' : ''} />
            {db.refreshing ? '刷新中' : '刷新'}
          </button>
        </div>
        {providers.map((k) => {
          const acct = current(db, k)
          return (
            <section key={k} data-provider={k}>
              <div className="row">
                {k === 'google' ? (
                  <img src={agy} width="17" height="17" alt="Antigravity" />
                ) : (
                  <Logo p={k} />
                )}
                <b>{k === 'google' ? 'Google' : names[k]}</b>
                <small className="grow ellipsis">
                  {k === 'google' ? 'Gemini' : acct.info?.plan}
                </small>
                {k === 'google' ? (
                  <span className="account-id ellipsis">
                    {acct.info?.identity || 'Antigravity'}
                  </span>
                ) : (
                  <button className="account-id" title="选择账号" onClick={() => accounts(k)}>
                    <span className="ellipsis">{accountName(acct)}</span>
                    <ChevronRight />
                  </button>
                )}
              </div>
              {!acct.info?.relay ? (
                <Meters account={acct} />
              ) : (
                <p className="muted">使用本机中转配置，无需记录额度</p>
              )}
            </section>
          )
        })}
        <div className="row border">
          <small className="grow">
            {current(db, 'google').updated
              ? '自动更新 · ' + new Date(current(db, 'google').updated!).toLocaleTimeString('zh-CN')
              : '底栏显示各窗口最低剩余值'}
          </small>
          <button onClick={settings}>额度设置</button>
        </div>
      </div>
    )
  if (page === 'accounts')
    return (
      <div className="usage-panel">
        {title(names[p] + ' 账号', kind === 'accounts' ? undefined : kind)}
        {db.tools[p].profiles.map((item) => (
          <button
            key={item.name}
            className={'profile ' + (item === a ? 'active' : '')}
            onClick={async () => {
              if (await act({ action: 'account', provider: p, value: item.name }))
                kind === 'accounts' ? close() : setPage(kind)
            }}
          >
            <div className="row">
              <b className="grow">
                {item.native ? '本机 · ' : ''}
                {accountName(item)}
              </b>
              {item === a ? <Check /> : '切换'}
            </div>
            <Meters account={item} />
          </button>
        ))}
        <form
          className="row"
          onSubmit={async (e) => {
            e.preventDefault()
            if (await act({ action: 'profile', provider: p, value: alias })) {
              name('')
              kind === 'accounts' ? close() : setPage(kind)
            }
          }}
        >
          <input
            aria-label="新账号别名"
            value={alias}
            onChange={(e) => name(e.target.value)}
            placeholder="新账号别名"
          />
          <button disabled={!alias}>
            <Plus />
            添加并切换
          </button>
        </form>
        <p className="muted">所有任务下次使用该厂商时生效。新账号需在设置中查看登录方式。</p>
      </div>
    )
  if (!t) return null
  const config = tuning(t, db.tools[t.provider].catalog || [])
  const count = db.detail?.diffCount || 0
  const catalog = (k: Provider) => {
    const items = db.tools[k].catalog || []
    if (k !== 'google' || q) return items
    const groups = new Map<string, (typeof items)[number]>()
    for (const m of items)
      if (!groups.has(family(m)) || t.modelId === m.id) groups.set(family(m), m)
    return [...groups.values()]
  }
  const choosing = page === 'effort' || page === 'speed'
  const speed = page === 'speed'
  const selected = speed ? (t.fast ? 'fast' : 'standard') : config.effort
  const back = () => {
    returnTo.current = page
    setPage('model')
  }
  if (page === 'model' || choosing)
    return (
      <div
        className="models model-picker"
        onKeyDown={(e) => {
          if (choosing && e.key === 'Escape' && !e.nativeEvent.isComposing) {
            e.preventDefault()
            e.stopPropagation()
            back()
          }
        }}
      >
        <div className="search row">
          <Search />
          <input
            autoFocus
            placeholder="搜索模型…"
            value={q}
            onChange={(e) => {
              setPage('model')
              search(e.target.value)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && q.trim() && !e.nativeEvent.isComposing)
                document.querySelector<HTMLButtonElement>('.model-row:not(:disabled)')?.click()
            }}
          />
          <button
            title="刷新型号和额度"
            disabled={db.refreshing}
            onClick={() => act({ action: 'syncAccounts', value: 'force' })}
          >
            <RefreshCw className={db.refreshing ? 'spin' : ''} />
          </button>
        </div>
        <div className="row columns">
          {!q && (
            <div className="rail-list">
              {providers.map((k) => (
                <button
                  className={p === k ? 'active' : ''}
                  key={k}
                  onClick={() => {
                    setPage('model')
                    setP(k)
                  }}
                >
                  <Logo p={k} />
                  <span className="grow">{names[k]}</span>
                  <small>{catalog(k).filter((m) => m.id).length || ''}</small>
                </button>
              ))}
              <div className="collaboration-choice" role="group" aria-label="本轮协作">
                {[false, true].map((single) => (
                  <button
                    key={String(single)}
                    aria-pressed={!!t.single === single}
                    title={single ? '仅本轮使用当前模型' : '当前模型按需调度其他模型'}
                    onClick={() =>
                      act({ action: 'single', id: t.id, value: single ? 'yes' : 'no' })
                    }
                  >
                    {single ? <UserRound /> : <UsersRound />}
                    <span className="grow">{single ? '仅本轮当前模型' : '自动协作'}</span>
                    {!!t.single === single && <Check />}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="model-options grow" ref={list} key={q ? 'search' : choosing ? page : p}>
            {choosing ? (
              <div className="tuning-page">
                <button className="tuning-back" onClick={back} aria-label="返回型号列表">
                  <ArrowLeft />
                  <span className="ellipsis">
                    {displayModel({ label: t.model, id: t.modelId || '' })}
                  </span>
                </button>
                <small>{speed ? '速度' : '思考强度'}</small>
                {(speed ? ['standard', 'fast'] : config.efforts).map((value, i) => (
                  <button
                    key={value}
                    data-value={value}
                    className="tuning-choice"
                    aria-pressed={value === selected}
                    autoFocus={selected ? value === selected : i === 0}
                    onClick={async () => {
                      if (
                        await act({
                          action: page,
                          id: t.id,
                          provider: t.provider,
                          model: t.modelId,
                          value,
                        })
                      )
                        back()
                    }}
                  >
                    <span className="grow">
                      {speed ? (value === 'fast' ? '快速' : '标准') : levels[value] || value}
                    </span>
                    {value === selected && <Check />}
                  </button>
                ))}
                {speed && <small>快速模式可能消耗更多额度</small>}
              </div>
            ) : (
              <>
                {(q ? providers : [p]).flatMap((k) =>
                  catalog(k)
                    .filter((m) => m.id || !db.refreshing || db.tools[k].catalog!.length > 1)
                    .filter(({ id, label }) =>
                      [names[k], k === 'google' ? 'Gemini Antigravity 谷歌 反重力' : '', label, id]
                        .join(' ')
                        .toLowerCase()
                        .includes(q.toLowerCase().trim()),
                    )
                    .map(({ label: m, id }, index) => {
                      const chosen = t.model === m && t.provider === k
                      const row = (
                        <button
                          key={k + m}
                          title={id || '沿用 CLI 配置'}
                          disabled={!db.tools[k].version}
                          className={'model-row ' + (chosen ? 'active' : '')}
                          onClick={() => {
                            void select(m, k)
                          }}
                        >
                          {q && <Logo p={k} />}
                          <span className="grow ellipsis">
                            {q ? m : displayModel({ id, label: m })}
                          </span>
                          {!q && !chosen && index === 0 && id && (
                            <small className="recommended">推荐</small>
                          )}
                          {q && <small>{displayQuota(current(db, k))}</small>}
                          {chosen && <Check />}
                        </button>
                      )
                      if (!chosen || q) return row
                      return (
                        <div key={k + m} className="selected-model">
                          {row}
                          {(!!config.efforts.length || config.fast) && (
                            <div className="model-tuning row">
                              {!!config.efforts.length && (
                                <button
                                  data-setting="effort"
                                  title="思考强度"
                                  onClick={() => setPage('effort')}
                                >
                                  <ChartNoAxesColumnIncreasing />
                                  强度 <b>{levels[config.effort || ''] || '自动'}</b>
                                  <ChevronDown />
                                </button>
                              )}
                              {config.fast && (
                                <button
                                  data-setting="speed"
                                  title="速度"
                                  onClick={() => setPage('speed')}
                                >
                                  <Gauge />
                                  速度 <b>{t.fast ? '快速' : '标准'}</b>
                                  <ChevronDown />
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      )
                    }),
                )}
                <span className="no-models muted">
                  {q
                    ? '没有匹配的模型'
                    : !db.tools[p].version
                      ? '未检测到 CLI，请检查设置'
                      : db.refreshing
                        ? '正在读取型号…'
                        : '未获取到型号，请检查登录后刷新'}
                </span>
              </>
            )}
          </div>
        </div>
        {!q && (
          <div className="row model-footer">
            {p === 'google' ? (
              <span className="row" title={accountName(a)}>
                <Logo p={p} />
                Antigravity
              </span>
            ) : (
              <button onClick={() => accounts(p)}>
                <Logo p={p} />
                {accountName(a, true)}
                <ChevronDown />
              </button>
            )}
            {!a.info?.signedOut && quota(a) !== '—' && <Bar pct={quota(a)} />}
            {!a.info?.relay && <span className="grow ellipsis">{source(a)}</span>}
            {!db.tools[p].version && <small>未检测到 CLI</small>}
          </div>
        )}
      </div>
    )
  if (page === 'context')
    return (
      <div className="usage-panel">
        {title('下一轮上下文')}
        <small>
          资料正文 · {new TextEncoder().encode(context).length.toLocaleString('zh-CN')}{' '}
          字节（不含草稿和图片）
        </small>
        <p>
          {t.model}
          {t.branch
            ? ' · ' + t.branch
            : db.projects.find((project) => project.id === t.pid)?.base
              ? ' · 开发时新建工作分支'
              : ' · 只读'}
          {!!references(t).length && ' · ' + references(t).length + ' 个引用文件'}
        </p>
        {(t.branch || db.projects.find((project) => project.id === t.pid)?.base) && (
          <p className="muted">
            下方是随消息发送的资料。模型还可读取项目，开发时可在工作分支修改和测试。
          </p>
        )}
        {!!db.detail?.rules?.length && (
          <p className="muted">项目说明 · {db.detail.rules.join('、')}</p>
        )}
        <div className="context-options">
          {!!count &&
            (db.detail?.diffNote ? (
              <small>{db.detail?.diffNote}</small>
            ) : (
              <label>
                <input
                  type="checkbox"
                  checked={t.includeDiff ?? !!t.branch}
                  onChange={(e) =>
                    act({ action: 'includeDiff', id: t.id, value: e.target.checked ? 'yes' : 'no' })
                  }
                />
                附带差异 · {count} 个文件
              </label>
            ))}
          {t.test?.output && t.test.state !== '已过期' && (
            <label>
              <input
                type="checkbox"
                checked={!!t.includeOutput}
                onChange={(e) =>
                  act({ action: 'includeOutput', id: t.id, value: e.target.checked ? 'yes' : 'no' })
                }
              />
              附测试输出
            </label>
          )}
        </div>
        <ContextPreview text={context || '暂无上下文'} />
      </div>
    )
  return null
}
export function Limits({ p, db, act }: { p: Provider; db: Snapshot; act: Act }) {
  const a = current(db, p)
  return (
    <details>
      <summary>记录剩余额度</summary>
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          const f = new FormData(e.currentTarget)
          const rows = ['5 小时', '7 天', '日预算'].flatMap((label) =>
            f.get(label) !== ''
              ? [
                  {
                    label,
                    remaining: Number(f.get(label)),
                    reset: f.get(label + 'reset')
                      ? new Date(String(f.get(label + 'reset'))).toISOString()
                      : '',
                  },
                ]
              : [],
          )
          if (rows.some((x) => !x.reset)) {
            e.currentTarget
              .querySelector<HTMLInputElement>('input[type=datetime-local]:invalid')
              ?.reportValidity()
            return
          }
          const form = e.currentTarget
          if (await act({ action: 'limit', provider: p, value: JSON.stringify(rows) }))
            form.closest('details')!.open = false
        }}
      >
        <small>按厂商页面填写剩余百分比和本地重置时间。留空可清除。</small>
        {['5 小时', '7 天', '日预算'].map((label) => {
          const item = active(a).find((x) => x.label === label)
          return (
            <label key={label} className="row limit">
              {label}
              <input
                type="number"
                min={0}
                max={100}
                placeholder="%"
                defaultValue={item?.remaining}
                name={label}
                onChange={(e) => {
                  ;(e.currentTarget.nextElementSibling as HTMLInputElement).required =
                    e.target.value !== ''
                }}
              />
              <input
                type="datetime-local"
                name={label + 'reset'}
                required={!!item}
                defaultValue={
                  item
                    ? new Date(Date.parse(item.reset) - new Date().getTimezoneOffset() * 60000)
                        .toISOString()
                        .slice(0, 16)
                    : ''
                }
              />
            </label>
          )
        })}
        <button className="primary">保存记录</button>
      </form>
    </details>
  )
}
