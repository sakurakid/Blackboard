import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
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
import {
  quotaEntries,
  quotaName,
  quotaModels,
  partnerProfile,
  quotaPercent,
  minimum,
  quotaReading,
} from './quota-info'
import { active, current, providerStatus } from './provider-settings'
import {
  activeChoice,
  modelChoices,
  moveChoice,
  namedProvider,
  type Choice,
} from './model-choices'
import './model-picker.css'
export type Act = (c: Command) => Promise<Snapshot | undefined>
export { providers, current }
export function Logo({ p }: { p: Provider }) {
  return <img width={16} height={16} src={{ codex, claude, google: agy }[p]} alt={names[p]} />
}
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
  return w.length ? quotaPercent(minimum(w)) : '—'
}
function Bar({ pct }: { pct: string }) {
  if (pct === '<1%') pct = '1%'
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
export function Usage({
  db,
  open,
  toggle,
}: {
  db: Snapshot
  open: boolean
  toggle: React.MouseEventHandler<HTMLButtonElement>
}) {
  const entries = quotaEntries(db)
  const info = entries.map((entry) => entry.name + ' ' + entry.description)
  return (
    <button
      title="账号与剩余额度"
      aria-label={['账号与剩余额度', ...info].join('，')}
      aria-haspopup="dialog"
      aria-expanded={open}
      className="quota-entry"
      onClick={toggle}
    >
      {!entries.length && <Gauge />}
      <span className="quota-caption">{entries.length ? '剩余' : '模型与额度'}</span>
      {entries.map(({ provider, name, value, belowOne, window, source, description }) => {
        const low = value !== undefined && value <= 20
        return (
          <span
            key={provider}
            className="quota-item"
            data-provider={provider}
            title={name + ' · ' + description}
          >
            <span aria-hidden="true">
              <Logo p={provider === 'partner' ? 'google' : provider} />
            </span>
            <span className="quota-name">{name}</span>
            {source && <span className="quota-source">{source}</span>}
            {value !== undefined && (
              <>
                <span className="quota-window">{window}</span>
                <span className={'quota-track' + (low ? ' low' : '')} aria-hidden="true">
                  <i style={{ width: (belowOne ? 1 : value) + '%' }} />
                </span>
                <span className={'quota-value' + (low ? ' low' : '')}>
                  {low && (
                    <span aria-label="额度偏低" role="img">
                      !
                    </span>
                  )}
                  {belowOne ? '<1%' : value + '%'}
                </span>
              </>
            )}
          </span>
        )
      })}
      <ChevronUp className="quota-toggle" />
    </button>
  )
}

function Catalog({ names }: { names: string[] }) {
  if (!names.length) return null
  const labels = names.join(' · ')
  return (
    <details className="quota-models">
      <summary>
        <ChevronRight />
        <span>{names.length} 个型号</span>
        <span className="ellipsis">{labels}</span>
      </summary>
      <p>{labels}</p>
    </details>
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
          <Bar pct={quotaPercent(w)} />
          <b>{quotaPercent(w)}</b>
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
      {!a.info?.cached && (!a.native || (a.updated && Date.now() - a.updated >= 300000)) && (
        <small>
          {a.manual && !a.info?.windows.length ? '手动记录' : '上次读取'} ·{' '}
          {new Date(a.updated!).toLocaleTimeString('zh-CN')}
        </small>
      )}
    </>
  )
}
export function Floating({
  menuLabel,
  anchor,
  returnFocus = anchor,
  close,
  children,
}: {
  menuLabel?: string
  returnFocus?: HTMLElement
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
      const r = anchor.getBoundingClientRect()
      const list = anchor.closest('.tree')?.getBoundingClientRect()
      if (list && (r.bottom <= list.top || r.top >= list.bottom)) {
        close()
        return
      }
      const up = r.top >= innerHeight - r.bottom
      panel.style.maxHeight = (up ? r.top - 18 : innerHeight - r.bottom - 18) + 'px'
      panel.style.left =
        Math.max(
          10,
          Math.min(
            innerWidth - panel.offsetWidth - 10,
            anchor.matches('main header button, .quota-entry')
              ? r.right - panel.offsetWidth
              : r.left,
          ),
        ) + 'px'
      panel.style.top = (up ? r.top - panel.offsetHeight - 8 : r.bottom + 8) + 'px'
    }
    const observer = new ResizeObserver(update)
    observer.observe(panel)
    update()
    const outside = (e: Event) => {
      if (!panel.contains(e.target as Node) && !anchor.contains(e.target as Node)) close()
    }
    const key = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) return
      if (e.key === 'Escape') {
        e.preventDefault()
        close()
        returnFocus.focus()
      }
      if (e.target instanceof HTMLElement && e.target.matches('input,textarea,select')) return
      const items = [...panel.querySelectorAll<HTMLElement>('button:not(:disabled)')].filter(
        (x) => x.offsetWidth,
      )
      if (menuLabel && (e.key === 'Home' || e.key === 'End')) {
        e.preventDefault()
        items.at(e.key === 'Home' ? 0 : -1)?.focus()
        return
      }
      if (menuLabel && e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        close()
        anchor.focus({ preventScroll: true })
        return
      }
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
  }, [anchor, returnFocus, menuLabel])
  return (
    <div
      className="float"
      role={menuLabel ? 'menu' : 'dialog'}
      aria-label={menuLabel ?? (anchor.matches('.quota-entry') ? '账号与剩余额度' : undefined)}
      ref={ref}
    >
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
  settings: (provider?: Provider) => void
}) {
  const t = db.tasks.find((t) => t.id === db.current)
  const [p, setP] = useState<Provider>(t?.provider || 'codex')
  const [page, setPage] = useState(kind)
  const [filter, search] = useState('')
  const [alias, name] = useState('')
  const [cursor, point] = useState<string>()
  const q = filter.trim()
  const list = useRef<HTMLDivElement>(null)
  const returnTo = useRef<string>('')
  const catalog = (k: Provider) => {
    const items = db.tools[k].catalog || []
    if (k !== 'google' || q) return items
    const groups = new Map<string, (typeof items)[number]>()
    for (const m of items)
      if (!groups.has(family(m)) || t?.modelId === m.id) groups.set(family(m), m)
    return [...groups.values()]
  }

  const partner = partnerProfile(db)
  const partnerUsage = partner && quotaReading(partner.profile, !!db.refreshing, Date.now())
  const partnerAmount =
    partnerUsage?.value === undefined
      ? partnerUsage?.source
      : partnerUsage.belowOne
        ? '<1%'
        : partnerUsage.value + '%'
  const partnerBlocked = t?.closed || t?.access === 'write' || t?.proposal
  const rows =
    page === 'model'
      ? modelChoices(db, p, q, catalog(p)).map((row) =>
          row.model.partner && partnerBlocked ? { ...row, disabled: true } : row,
        )
      : []
  const target = activeChoice(rows, cursor, q)
  const activeId = target ? 'model-choice-' + rows.indexOf(target) : undefined
  useLayoutEffect(() => {
    if (page !== 'model') return
    const panel = list.current
    if (!panel) return
    if (activeId) {
      panel.querySelector<HTMLElement>('#' + activeId)?.scrollIntoView({ block: 'nearest' })
    } else if (q) panel.scrollTop = 0
  }, [page, activeId, q, target?.key])
  useLayoutEffect(() => {
    if (q || page !== 'model' || cursor) return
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
  async function select({ model, provider, disabled }: Choice) {
    if (disabled) return
    if (
      await act(
        model.partner
          ? { action: 'direct', value: 'partner', id: t!.id, model: model.id }
          : { action: 'model', provider, id: t!.id, model: model.label },
      )
    )
      close()
  }
  if (page === 'usage')
    return (
      <div className="usage-panel account-overview" data-partner={!!partner || undefined}>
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
        {(partner && (!db.tools.claude.version || current(db, 'claude').info?.signedOut)
          ? (['codex', 'google', 'partner', 'claude'] as const)
          : [...providers, ...(partner ? ['partner' as const] : [])]
        ).map((k) => {
          if (k === 'partner')
            return (
              partner && (
                <section key={k} data-provider={k}>
                  <div className="row">
                    <img src={agy} width="17" height="17" alt="Antigravity" />
                    <b>{partner.name}</b>
                    <small className="grow">共享额度</small>
                    <small>仅本轮只读</small>
                  </div>
                  <Catalog names={[...new Set(partner.models.map(displayModel))]} />
                  <Meters account={partner.profile} />
                </section>
              )
            )
          const acct = current(db, k)
          if (
            partner &&
            k === 'claude' &&
            !acct.manual &&
            (!db.tools[k].version || acct.info?.signedOut)
          )
            return (
              <section key={k} data-provider={k}>
                <div className="row unavailable-provider">
                  <Logo p={k} />
                  <b>Claude Code</b>
                  <small className="grow">{providerStatus(db.tools[k], acct)}</small>
                  <button onClick={() => settings(k)}>
                    {db.tools[k].version ? '登录说明' : '检查设置'}
                    <ChevronRight />
                  </button>
                </div>
              </section>
            )
          return (
            <section key={k} data-provider={k}>
              <div className="row">
                {k === 'google' ? (
                  <img src={agy} width="17" height="17" alt="Antigravity" />
                ) : (
                  <Logo p={k} />
                )}
                <b>{k === 'claude' && partner ? 'Claude Code' : quotaName(k)}</b>
                <small className="grow ellipsis">
                  {k === 'google' ? 'Antigravity' : acct.info?.plan}
                </small>
                {k === 'google' ? (
                  <span className="account-id ellipsis">{acct.info?.identity}</span>
                ) : (
                  <button className="account-id" title="选择账号" onClick={() => accounts(k)}>
                    <span className="ellipsis">{accountName(acct)}</span>
                    <ChevronRight />
                  </button>
                )}
              </div>
              {!!db.tools[k].version && !acct.info?.signedOut && (
                <Catalog names={quotaModels(db.tools[k])} />
              )}
              {!db.tools[k].version && !acct.manual ? (
                <p className="muted">{db.tools[k].path ? 'CLI 检测失败' : '未找到本机 CLI'}</p>
              ) : acct.native && !acct.info && !db.refreshing ? (
                <p className="muted">暂无额度数据</p>
              ) : !acct.info?.relay ? (
                <Meters account={acct} />
              ) : (
                <p className="muted">使用本机中转配置，无需记录额度</p>
              )}
            </section>
          )
        })}
        <div className="row border">
          <small className="grow">底栏显示各家最低剩余比例</small>
          <button onClick={() => settings()}>额度设置</button>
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
  const inspected = !q
    ? p
    : !rows.length
      ? namedProvider(q)
      : (target?.provider ??
        (rows.every((item) => item.disabled) ? rows[0].provider : undefined))
  const blocked =
    inspected && (!db.tools[inspected].version || current(db, inspected).info?.signedOut)
      ? inspected
      : undefined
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
          if (
            choosing &&
            e.key === 'Escape' &&
            !e.nativeEvent.isComposing &&
            e.keyCode !== 229
          ) {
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
            aria-label="搜索模型"
            placeholder="搜索模型…"
            value={filter}
            role={q ? 'combobox' : 'searchbox'}
            aria-expanded={q ? true : undefined}
            aria-autocomplete="list"
            aria-controls="model-options"
            aria-activedescendant={activeId}
            onChange={(e) => {
              setPage('model')
              point(undefined)
              search(e.target.value)
            }}
            onKeyDown={(e) => {
              if (
                e.nativeEvent.isComposing ||
                e.keyCode === 229 ||
                e.ctrlKey ||
                e.metaKey ||
                e.altKey ||
                e.shiftKey ||
                choosing
              )
                return
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault()
                const next = moveChoice(rows, target, e.key === 'ArrowDown' ? 1 : -1)
                if (next) point(next.key)
              }
              if (e.key === 'Enter') {
                e.preventDefault()
                if (target && !e.repeat) void select(target)
              }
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
                    point(undefined)
                    setP(k)
                  }}
                >
                  <Logo p={k} />
                  <span className="grow">{names[k]}</span>
                  <small>
                    {(partner
                      ? modelChoices(db, k, '', catalog(k)).filter((x) => x.model.id).length
                      : catalog(k).filter((m) => m.id).length) || ''}
                  </small>
                </button>
              ))}
              <div className="collaboration-choice" role="group" aria-label="本轮协作">
                {[false, true].map((single) => (
                  <button
                    key={String(single)}
                    aria-pressed={!!t.single === single}
                    title={single ? '此任务仅使用当前模型' : '当前模型按需调度其他模型'}
                    onClick={() =>
                      act({ action: 'single', id: t.id, value: single ? 'yes' : 'no' })
                    }
                  >
                    {single ? <UserRound /> : <UsersRound />}
                    <span className="grow">{single ? '仅当前模型' : '自动协作'}</span>
                    {!!t.single === single && <Check />}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div
            className="model-options grow"
            ref={list}
            key={q ? 'search' : choosing ? page : p}
            id="model-options"
            role={q ? 'listbox' : 'group'}
            aria-label={q ? '搜索结果' : '可选型号'}
          >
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
                {rows.map((choice, index) => {
                  const {
                    model: { label: m, id },
                    provider: k,
                    key,
                    disabled,
                  } = choice
                  const chosen =
                    !choice.model.partner &&
                    t.provider === k &&
                    (t.modelId === undefined ? t.model === m : t.modelId === id)
                  const focused = choice === target
                  const profile = current(db, k)
                  const detail = q
                    ? disabled
                      ? providerStatus(db.tools[k], profile)
                      : displayQuota(profile)
                    : ''
                  const row = (
                    <button
                      key={key}
                      id={'model-choice-' + index}
                      role={q ? 'option' : undefined}
                      aria-selected={q ? focused : undefined}
                      aria-current={chosen || undefined}
                      data-target={focused || undefined}
                      onPointerMove={(e) => {
                        if (q && !disabled && !focused && (e.movementX || e.movementY))
                          point(key)
                      }}
                      title={
                        choice.model.partner
                          ? id +
                            ' · 反重力，' +
                            (partnerBlocked
                              ? '请先恢复只读提问'
                              : '只读提问一次，保留当前默认型号')
                          : id || '沿用 CLI 配置'
                      }
                      data-route={choice.model.partner ? 'partner' : undefined}
                      disabled={disabled}
                      className={'model-row ' + (chosen ? 'active' : '')}
                      onClick={() => {
                        void select(choice)
                      }}
                    >
                      {q && (
                        <span aria-hidden="true" className="model-mark">
                          <Logo p={k} />
                        </span>
                      )}
                      <span className="grow ellipsis">
                        {q ? m : displayModel(choice.model)}
                        {!q && !id && rows.length === 1 && !disabled && (
                          <small className="model-origin">沿用 {names[k]} CLI 配置</small>
                        )}
                      </span>
                      {!choice.model.partner && !q && !chosen && index === 0 && id && (
                        <small className="recommended">推荐</small>
                      )}
                      {choice.model.partner ? (
                        <small className="partner-origin">
                          {partnerBlocked
                            ? '须先恢复只读'
                            : disabled
                              ? '共享额度用尽'
                              : q
                                ? '反重力 · 本轮只读'
                                : '本轮只读'}
                        </small>
                      ) : (
                        q && (
                          <small>
                            {names[k]}
                            {detail && !['—', '…'].includes(detail) ? ' · ' + detail : ''}
                          </small>
                        )
                      )}
                      {chosen && <Check />}
                    </button>
                  )
                  if (!q && choice.model.partner && !rows[index - 1]?.model.partner)
                    return (
                      <React.Fragment key={key}>
                        <div className="partner-heading row">
                          <span className="grow">反重力</span>
                          <span>共享剩余 {partnerAmount}</span>
                        </div>
                        {row}
                      </React.Fragment>
                    )
                  if (!chosen || q) return row
                  return (
                    <div key={key} className="selected-model">
                      {row}
                      {(!!config.efforts.length || config.fast) && (
                        <div className="model-tuning row">
                          {!!config.efforts.length && (
                            <button
                              data-setting="effort"
                              title="思考强度"
                              onClick={() => {
                                point(undefined)
                                setPage('effort')
                              }}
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
                              onClick={() => {
                                point(undefined)
                                setPage('speed')
                              }}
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
                })}
                <span className="no-models muted" role="status">
                  {q
                    ? blocked
                      ? '当前工具暂时无法提供型号'
                      : '没有匹配的模型'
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
        {q ? (
          <div className="row model-footer match-footer">
            {blocked ? (
              <>
                <span className="grow">
                  {names[blocked]} · {providerStatus(db.tools[blocked], current(db, blocked))}
                </span>
                <button onClick={() => settings(blocked)}>
                  {!db.tools[blocked].version ? '检查设置' : '登录说明'}
                </button>
              </>
            ) : (
              <>
                <small className="grow" role="status">
                  {rows.length ? rows.length + ' 个匹配' : '可搜索厂商、名称或型号 ID'}
                </small>
                {target && <small>↑ ↓ 选择　Enter 确认</small>}
              </>
            )}
          </div>
        ) : (
          <div className="row model-footer">
            {p === 'claude' && blocked && rows.some((x) => x.model.partner) ? null : p ===
              'google' ? (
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
            {blocked && rows.some((x) => x.model.partner) ? (
              <>
                <small className="grow">Claude Code · {providerStatus(db.tools[p], a)}</small>
                <button className="blue" onClick={() => settings(p)}>
                  {db.tools[p].version ? '登录说明' : '检查设置'}
                </button>
              </>
            ) : blocked ? (
              <>
                <small className="grow">{providerStatus(db.tools[p], a)}</small>
                <button className="blue" onClick={() => settings(p)}>
                  {!db.tools[p].version ? '检查设置' : '登录说明'}
                </button>
              </>
            ) : (
              <>
                {quota(a) !== '—' && <Bar pct={quota(a)} />}
                {!a.info?.relay && <span className="grow ellipsis">{source(a)}</span>}
              </>
            )}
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
    <details className="setting-section">
      <summary>
        <Gauge />
        记录剩余额度
        <ChevronDown />
      </summary>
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
