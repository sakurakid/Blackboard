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
} from 'lucide-react'
import {
  levels,
  tuning,
  family,
  displayModel,
  providers,
  names,
  type Provider,
  type Snapshot,
  selectedTask,
  type Command,
} from '../shared'
import {
  currentTarget,
  partnerProfile,
  quotaReading,
  refreshingFor,
  type QuotaTarget,
} from './quota-info'
import {
  Logo,
  accountName,
  quota,
  source,
  displayQuota,
  Bar,
  Meters,
  QuotaOverview,
} from './quota'
export { Logo, accountName, quota, Usage } from './quota'
import { active, current, needsReselection, providerStatus } from './provider-settings'
import {
  activeChoice,
  browseCatalog,
  modelChoices,
  moveChoice,
  namedProvider,
  providerQuickChoice,
  type Choice,
} from './model-choices'
import type { FocusChoice } from './review-focus'
import { NextContext } from './context'
import './model-picker.css'
export type Act = (c: Command) => Promise<Snapshot | undefined>
export { providers, current }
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
    const context = anchor.matches('.context-size')
    const delivery = anchor.matches('.summary-link')
    const side = anchor.matches('.undo-turn, .undo-file') && anchor.closest('.side')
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
      const composerBox = panel.querySelector('.model-picker:not(.quota-preview)')
        ? anchor.closest('.box')
        : null
      const boxRect = composerBox?.getBoundingClientRect()
      const footerTop = document.querySelector('footer')?.getBoundingClientRect().top ?? innerHeight
      const up = r.top >= innerHeight - r.bottom
      let space = (up ? r.top : innerHeight - r.bottom) - 18
      let placeBelow = !up
      if (boxRect) {
        const spaceAbove = boxRect.top - 16
        const spaceBelow = footerTop - boxRect.bottom - 16
        if (spaceAbove >= 190) {
          space = spaceAbove
          placeBelow = false
        } else if (spaceBelow >= 190) {
          space = spaceBelow
          placeBelow = true
        } else {
          space = Math.max(100, r.top - 18)
          placeBelow = false
        }
      }
      // A fresh task puts the input in the middle. Give a context preview the
      // full window height there, keeping the trigger reachable when possible.
      panel.style.maxHeight = (context || side ? innerHeight - 20 : space) + 'px'
      const width = panel.offsetWidth
      const height = panel.offsetHeight
      let left = anchor.matches('main header button, .quota-entry, .pick-reviewer')
        ? r.right - width
        : r.left
      let top = boxRect
        ? placeBelow
          ? boxRect.bottom + 8
          : boxRect.top - height - 8
        : up
          ? r.top - height - 8
          : r.bottom + 8
      if (side) {
        // Keep the diff in view while confirming the files and the scope.
        left = side.getBoundingClientRect().left - width - 12
        top = Math.max(10, Math.min(r.top - 48, innerHeight - height - 10))
      } else if (context) {
        top = Math.max(10, Math.min(innerHeight - height - 10, top))
        if (innerWidth - r.right >= width + 18) left = r.right + 8
        else if (r.left >= width + 18) left = r.left - width - 8
      }
      panel.style.left = Math.max(10, Math.min(innerWidth - width - 10, left)) + 'px'
      panel.style.top = Math.max(8, Math.min(innerHeight - height - 8, top)) + 'px'
    }
    const observer = new ResizeObserver(update)
    observer.observe(panel)
    update()
    if ((delivery || anchor.matches('.quota-entry')) && anchor.matches(':focus-visible'))
      panel.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true })
    if (context && anchor.matches(':focus-visible'))
      panel
        .querySelector<HTMLElement>('.focus-confirm button, input:not(:disabled), summary')
        ?.focus({ preventScroll: true })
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
      if (
        e.key === 'Tab' &&
        (context || side || delivery || panel.querySelector('.account-overview'))
      ) {
        const focusable = [
          ...panel.querySelectorAll<HTMLElement>(
            'button,input,summary,pre[tabindex],ul[tabindex],.focus-text[tabindex],.quota-families[tabindex]',
          ),
        ].filter((x) => x.offsetWidth && !x.matches(':disabled'))
        if (document.activeElement === (e.shiftKey ? focusable[0] : focusable.at(-1))) {
          e.preventDefault()
          close()
          returnFocus.focus({ preventScroll: true })
        }
        return
      }
      if (
        e.target instanceof HTMLElement &&
        e.target.matches('input,textarea,select,.context-text,.focus-text,.undo-box ul')
      )
        return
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
      aria-label={
        menuLabel ??
        (anchor.matches('.quota-entry')
          ? '账号与剩余额度'
          : anchor.matches('.context-size')
            ? '本轮上下文'
            : anchor.matches('.undo-turn, .undo-file')
              ? '撤回改动'
              : anchor.matches('.summary-link')
                ? '交付摘要'
                : undefined)
      }
      ref={ref}
    >
      {children}
    </div>
  )
}
export function Picker({
  db,
  act,
  kind,
  close,
  draft,
  pending,
  settings,
  canChoose,
  canReview,
  focusChoice,
  editFocus,
  reviewers,
}: {
  db: Snapshot
  act: Act
  kind: string
  close: (selected?: boolean) => void
  draft: string
  pending: boolean
  settings: (provider?: Provider) => void
  canChoose: boolean
  canReview?: boolean
  focusChoice: FocusChoice
  editFocus: () => void
  reviewers?: Provider[]
}) {
  const t = selectedTask(db)
  const visibleProviders = reviewers
    ? providers.filter((k) => reviewers.includes(k))
    : providers
  const singleExpandReviewer =
    reviewers?.length === 1 &&
    !!t &&
    providerQuickChoice(db, t, reviewers[0], { reviewers }).kind === 'expand'
  const [p, setP] = useState<Provider>(reviewers?.[0] || t?.provider || 'codex')
  const [page, setPage] = useState(kind)
  const [view, setView] = useState<'home' | 'provider' | 'effort' | 'speed'>(
    singleExpandReviewer ? 'provider' : 'home',
  )
  const [filter, search] = useState('')
  const [alias, name] = useState('')
  const [cursor, point] = useState<string>()
  const [preview, setPreview] = useState<QuotaTarget>()
  const q = filter.trim()
  const locate = (target: QuotaTarget) => {
    setP(target.provider)
    setPage('model')
    setView('provider')
    setPreview(target)
    search(displayModel(target.model))
    // The quota link opens a scoped list. It never assigns an Enter target.
    point('')
  }
  const backToUsage = () => {
    setPage('usage')
    setView('home')
    search('')
    point(undefined)
  }
  const list = useRef<HTMLDivElement>(null)
  const returnTo = useRef<string>('')
  const returnView = useRef<'home' | 'provider'>('home')
  const focusProvider = useRef<Provider | undefined>(undefined)
  const focusDetail = useRef(false)

  const partner = partnerProfile(db)
  const partnerUsage =
    partner && quotaReading(partner.profile, refreshingFor(db, 'google'), Date.now())
  const partnerAmount =
    partnerUsage?.value === undefined
      ? partnerUsage?.source
      : partnerUsage.belowOne
        ? '<1%'
        : partnerUsage.value + '%'
  const partnerBlocked =
    t?.heldDraft || t?.quote || t?.closed || t?.access === 'write' || t?.proposal
  const previewExpired =
    preview && page === 'model' && (!canChoose || !currentTarget(db, preview))
  const rows =
    page === 'model' && !previewExpired && (q || view === 'provider' || preview)
      ? modelChoices(db, p, q, browseCatalog(db, p, t?.modelId))
          .filter(
            (row) => !reviewers || (!row.model.partner && reviewers.includes(row.provider)),
          )
          .filter(
            (row) =>
              !preview ||
              (row.provider === preview.provider &&
                !!row.model.partner === (preview.group === 'partner') &&
                family(row.model) === preview.id),
          )
          .map((row) =>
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
    if (view === 'home' && focusProvider.current) {
      const targetRow = list.current?.querySelector<HTMLElement>(
        '.provider-row[data-provider="' + focusProvider.current + '"]',
      )
      targetRow?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
      focusProvider.current = undefined
      return
    }
    if (view === 'provider' && focusDetail.current) {
      const panel = list.current?.closest('.model-picker')
      const targetBtn =
        panel?.querySelector<HTMLElement>('.provider-back') ||
        panel?.querySelector<HTMLElement>('.search input')
      targetBtn?.focus()
      focusDetail.current = false
      return
    }
    const row = list.current?.querySelector<HTMLElement>('.selected-model')
    if (row && t?.modelId && view === 'provider') row.scrollIntoView({ block: 'nearest' })
    if (returnTo.current) {
      row?.querySelector<HTMLButtonElement>('[data-setting="' + returnTo.current + '"]')?.focus()
      returnTo.current = ''
    }
  }, [p, page, view, q, t?.modelId, db.tools[p].catalog?.length])
  const a = current(db, p)
  useEffect(() => {
    if (kind === 'usage' || kind === 'model') void act({ action: 'syncAccounts' })
  }, [kind])
  function title(text: string, onBack?: () => void) {
    return (
      <div className="row">
        <button hidden={!onBack} onClick={onBack}>
          <ArrowLeft />
        </button>
        <b className="grow">{text}</b>
        <button onClick={() => close()}>
          <X />
        </button>
      </div>
    )
  }
  function accounts(key: Provider) {
    setP(key)
    setPreview(undefined)
    setPage('accounts')
  }
  async function select({ model, provider, disabled }: Choice) {
    if (disabled || !canChoose || (preview && !currentTarget(db, preview))) return
    if (
      await act(
        model.partner
          ? { action: 'direct', value: 'partner', id: t!.id, model: model.id }
          : { action: 'model', provider, id: t!.id, model: model.label, modelId: model.id },
      )
    )
      close(true)
  }
  if (page === 'usage')
    return (
      <QuotaOverview
        db={db}
        accounts={accounts}
        settings={settings}
        refresh={() => act({ action: 'syncAccounts', value: 'force' })}
        restore={preview}
        allowPartner={!partnerBlocked}
        locate={canChoose ? locate : undefined}
      />
    )
  if (page === 'accounts') {
    const backFromAccounts =
      kind === 'accounts'
        ? undefined
        : () => {
            setPage(kind)
            if (kind === 'model') {
              focusDetail.current = true
              setView('provider')
            }
          }
    return (
      <div
        className="usage-panel"
        onKeyDown={(e) => {
          if (
            backFromAccounts &&
            e.key === 'Escape' &&
            !e.nativeEvent.isComposing &&
            e.keyCode !== 229
          ) {
            e.preventDefault()
            e.stopPropagation()
            e.nativeEvent.stopPropagation()
            backFromAccounts()
          }
        }}
      >
        {title(names[p] + ' 账号', backFromAccounts)}
        {db.tools[p].profiles.map((item) => (
          <button
            key={item.name}
            autoFocus={item === a}
            className={'profile ' + (item === a ? 'active' : '')}
            onClick={async () => {
              if (await act({ action: 'account', provider: p, value: item.name }))
                kind === 'accounts' ? close() : backFromAccounts!()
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
              kind === 'accounts' ? close() : backFromAccounts!()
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
  }
  if (!t) return null
  const config = tuning(t, db.tools[t.provider].catalog || [])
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
  const choosing = view === 'effort' || view === 'speed'
  const speed = view === 'speed'
  const selected = speed ? (t.fast ? 'fast' : 'standard') : config.effort
  const backFromTuning = () => {
    returnTo.current = view
    setView(returnView.current)
  }
  const openProvider = (k: Provider) => {
    focusDetail.current = true
    point(undefined)
    setP(k)
    setView('provider')
  }
  const backToHome = () => {
    focusProvider.current = p
    point(undefined)
    setView('home')
  }
  const openTuning = (mode: 'effort' | 'speed', from: 'home' | 'provider') => {
    returnView.current = from
    point(undefined)
    setView(mode)
  }
  const canGoHome = visibleProviders.length > 1 || !singleExpandReviewer
  const isHome = !q && !preview && view === 'home'
  const isProvider = !q && !preview && view === 'provider'
  if (page === 'model')
    return (
      <div
        className={'models model-picker' + (preview ? ' quota-preview' : '')}
        data-view={q ? 'search' : preview ? 'preview' : view}
        onKeyDown={(e) => {
          if (e.key !== 'Escape' || e.nativeEvent.isComposing || e.keyCode === 229) return
          if (preview) {
            e.preventDefault()
            e.stopPropagation()
            e.nativeEvent.stopPropagation()
            backToUsage()
          } else if (choosing) {
            e.preventDefault()
            e.stopPropagation()
            e.nativeEvent.stopPropagation()
            backFromTuning()
          } else if (view === 'provider' && q) {
            e.preventDefault()
            e.stopPropagation()
            e.nativeEvent.stopPropagation()
            search('')
            point(undefined)
          } else if (view === 'provider' && !q && canGoHome) {
            e.preventDefault()
            e.stopPropagation()
            e.nativeEvent.stopPropagation()
            backToHome()
          }
        }}
      >
        <div className="search row">
          {preview ? (
            <button aria-label="返回额度面板" title="返回额度面板" onClick={backToUsage}>
              <ArrowLeft />
            </button>
          ) : (
            <Search />
          )}
          <input
            autoFocus
            aria-label={preview ? '已定位型号' : '搜索模型'}
            readOnly={!!preview}
            placeholder={reviewers ? '选择审查模型 · 选中不发送' : '搜索模型…'}
            value={filter}
            role={q ? 'combobox' : 'searchbox'}
            aria-expanded={q ? true : undefined}
            aria-autocomplete="list"
            aria-controls="model-options"
            aria-activedescendant={activeId}
            onChange={(e) => {
              setPage('model')
              setPreview(undefined)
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
                if (!q && !preview) {
                  const items = [
                    ...(list.current?.querySelectorAll<HTMLElement>(
                      'button:not(:disabled)',
                    ) || []),
                  ].filter((x) => x.offsetWidth)
                  if (items.length) {
                    e.preventDefault()
                    items.at(e.key === 'ArrowDown' ? 0 : -1)?.focus()
                  }
                  return
                }
                e.preventDefault()
                const next = moveChoice(rows, target, e.key === 'ArrowDown' ? 1 : -1)
                if (next) point(next.key)
              }
              if (e.key === 'Enter') {
                e.preventDefault()
                if ((q || preview) && target && !e.repeat) void select(target)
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
          <div
            className="model-options grow"
            ref={list}
            key={q ? 'search' : choosing ? view : isHome ? 'home' : 'provider-' + p}
            id="model-options"
            role={q ? 'listbox' : 'group'}
            aria-label={
              q
                ? '搜索结果'
                : isHome
                  ? '选择厂商与型号'
                  : choosing
                    ? speed
                      ? '速度'
                      : '思考强度'
                    : names[p] + ' 可选型号'
            }
          >
            {isHome ? (
              <div className="provider-list">
                {visibleProviders.map((k) => {
                  const state = providerQuickChoice(db, t, k, { reviewers })
                  const isActive = state.kind === 'direct' && state.active
                  const tuningControls = isActive &&
                    (!!config.efforts.length || config.fast) && (
                      <div className="model-tuning row">
                        {!!config.efforts.length && (
                          <button
                            data-setting="effort"
                            title="思考强度"
                            onClick={() => openTuning('effort', 'home')}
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
                            onClick={() => openTuning('speed', 'home')}
                          >
                            <Gauge />
                            速度 <b>{t.fast ? '快速' : '标准'}</b>
                            <ChevronDown />
                          </button>
                        )}
                      </div>
                    )
                  const topLine = (extra?: React.ReactNode) => (
                    <span className="provider-top">
                      <b className="provider-name">{names[k]}</b>
                      {state.accountBadge && (
                        <span className="provider-badge ellipsis">{state.accountBadge}</span>
                      )}
                      <span
                        className="provider-quota"
                        data-tone={state.quotaTone}
                        title={state.quotaTitle}
                      >
                        {state.quotaText}
                      </span>
                      {extra}
                    </span>
                  )
                  if (state.kind === 'blocked')
                    return (
                      <div
                        key={k}
                        className="provider-row blocked"
                        data-provider={k}
                        data-reason={state.reason}
                      >
                        <div className="provider-blocked grow">
                          <Logo p={k} />
                          <span className="provider-body">
                            {topLine()}
                            <span className="provider-sub muted">{state.status}</span>
                          </span>
                        </div>
                        {state.action && (
                          <button
                            className="provider-action"
                            onClick={() => settings(k)}
                          >
                            {state.action === 'login' ? '登录说明' : '检查设置'}
                          </button>
                        )}
                        {state.partnerCount > 0 && (
                          <button
                            className="provider-more provider-partner-entry"
                            aria-label={'查看 ' + names[k] + ' 反重力只读型号'}
                            title={'查看经反重力提供的 ' + state.partnerCount + ' 个只读型号'}
                            onClick={() => openProvider(k)}
                          >
                            <span>反重力 {state.partnerCount}</span>
                            <ChevronRight />
                          </button>
                        )}
                      </div>
                    )
                  if (state.kind === 'expand')
                    return (
                      <div
                        key={k}
                        className="provider-row"
                        data-provider={k}
                        data-reason={state.reason}
                      >
                        <button
                          className="provider-direct provider-expand"
                          title={
                            state.detail
                              ? `${names[k]} · ${state.label}（${state.detail}）· 点击展开全部型号`
                              : `${names[k]} · ${state.label} · 点击展开全部型号`
                          }
                          onClick={() => openProvider(k)}
                        >
                          <Logo p={k} />
                          <span className="provider-body">
                            {topLine()}
                            <span
                              className={
                                'provider-sub' +
                                (state.reason === 'choose' ? '' : ' warn')
                              }
                            >
                              <span className="ellipsis">{state.label}</span>
                              {state.detail && <small>{state.detail}</small>}
                            </span>
                          </span>
                          <ChevronRight className="provider-chevron" />
                        </button>
                      </div>
                    )
                  const directTitle = [
                    names[k],
                    displayModel(state.choice.model),
                    state.choice.model.id || '沿用 CLI 配置',
                    state.accountBadge,
                    state.quotaTitle,
                  ]
                    .filter(Boolean)
                    .join(' · ')
                  const directBtn = (
                    <button
                      className={'provider-direct model-row' + (isActive ? ' active' : '')}
                      aria-current={isActive || undefined}
                      data-origin={state.origin}
                      title={directTitle}
                      onClick={() => {
                        if (isActive) close(true)
                        else void select(state.choice)
                      }}
                    >
                      <Logo p={k} />
                      <span className="provider-body">
                        {topLine()}
                        <span className="provider-sub">
                          <span className="provider-model">
                            {displayModel(state.choice.model)}
                          </span>
                          {state.subtitle && <small>{state.subtitle}</small>}
                        </span>
                      </span>
                      {isActive && <Check className="provider-check" />}
                    </button>
                  )
                  return (
                    <div
                      key={k}
                      className={'provider-row' + (isActive ? ' selected-model' : '')}
                      data-provider={k}
                    >
                      <div className="provider-main">
                        {directBtn}
                        {tuningControls}
                      </div>
                      <button
                        className="provider-more"
                        aria-label={'查看 ' + names[k] + ' 全部型号与账号'}
                        title="全部型号与账号"
                        onClick={() => openProvider(k)}
                      >
                        <ChevronRight />
                      </button>
                    </div>
                  )
                })}
              </div>
            ) : choosing ? (
              <div className="tuning-page">
                <button
                  className="tuning-back"
                  onClick={backFromTuning}
                  aria-label="返回型号列表"
                >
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
                          action: view,
                          id: t.id,
                          provider: t.provider,
                          model: t.modelId,
                          value,
                        })
                      )
                        backFromTuning()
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
                {isProvider && (
                  <div className="provider-header row">
                    {canGoHome && (
                      <button
                        className="provider-back"
                        aria-label="返回厂商列表"
                        title="返回厂商列表 (Esc)"
                        onClick={backToHome}
                      >
                        <ArrowLeft />
                        <span>返回</span>
                      </button>
                    )}
                    <Logo p={p} />
                    <b className="grow ellipsis">{names[p]}</b>
                    {rows.filter((x) => !x.model.partner && x.model.id).length > 0 && (
                      <small>
                        {rows.filter((x) => !x.model.partner && x.model.id).length} 个型号
                      </small>
                    )}
                  </div>
                )}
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
                    !needsReselection(db, t, k) &&
                    (t.modelId === undefined ? t.model === m : t.modelId === id)
                  const focused = choice === target
                  const profile = current(db, k)
                  const detail =
                    q && !preview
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
                        if (
                          q &&
                          !(preview && cursor === '') &&
                          !disabled &&
                          !focused &&
                          (e.movementX || e.movementY)
                        )
                          point(key)
                      }}
                      title={
                        choice.model.partner
                          ? id +
                            ' · 反重力，' +
                            (t?.heldDraft
                              ? '请先返回草稿再使用本轮专用型号'
                              : partnerBlocked
                                ? t?.quote
                                  ? '请先移除引用再使用本轮专用型号'
                                  : '请先恢复只读提问'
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
                      {preview ? null : choice.model.partner ? (
                        <small className="partner-origin">
                          {t?.heldDraft
                            ? '须先返回草稿'
                            : partnerBlocked
                              ? t?.quote
                                ? '须先移除引用'
                                : '须先恢复只读'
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
                              onClick={() => openTuning('effort', 'provider')}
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
                              onClick={() => openTuning('speed', 'provider')}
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
                  {previewExpired
                    ? '额度或型号已变化，请返回额度面板重新选择'
                    : q
                      ? blocked
                        ? '当前工具暂时无法提供型号'
                        : '没有匹配的模型'
                      : !db.tools[p].version
                        ? '未检测到 CLI，请检查设置'
                        : refreshingFor(db, p)
                          ? '正在读取型号…'
                          : '未获取到型号，请检查登录后刷新'}
                </span>
              </>
            )}
          </div>
        </div>
        {q ? (
          <div className="row model-footer match-footer">
            {preview ? (
              <>
                <small className="grow ellipsis">
                  {preview.name} ·{' '}
                  {preview.group === 'partner' ? '本轮只读' : '选择后用于当前任务'}
                </small>
                <small>
                  {previewExpired ? 'Esc 返回' : target ? 'Enter 确认' : '↑ ↓ 选择'}
                </small>
              </>
            ) : blocked ? (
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
        ) : isHome ? (
          <div className="row model-footer home-footer">
            <small className="grow">
              {reviewers ? '仅列未参与写入的审查候选' : '切换只改变接收者，不发送请求'}
            </small>
            <small>› 展开全部</small>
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
      <NextContext
        canReview={canReview}
        focusChoice={focusChoice}
        editFocus={editFocus}
        key={t.id}
        db={db}
        t={t}
        act={act}
        draft={draft}
        pending={pending}
        close={close}
      />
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
