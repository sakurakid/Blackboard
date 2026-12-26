import { names, partnerId, type AccountInfo, type Run, type Model } from './shared'

// The third-party pool is local to the selected Antigravity account.
// Never use the Gemini, Codex or independent Claude balance here.
export function partnerProblem(info: AccountInfo | undefined, id: string, now = Date.now()) {
  if (info?.signedOut) return '反重力未登录'
  const pool = info?.partner
  if (!id || !partnerId(id) || !pool?.models.some((m) => m.id === id))
    return '反重力未提供该型号，请刷新或重新选择'
  if (
    info &&
    now - info.updated < 300000 &&
    info.updated <= now &&
    pool.windows.some(
      (w) => w.remaining === 0 && !w.belowOne && (!w.reset || Date.parse(w.reset) > now),
    )
  )
    return '反重力共享额度已用尽'
  return ''
}

export function partnerLabel(models: readonly Model[]) {
  const claude = models.some((m) => m.id.startsWith('claude-'))
  return claude
    ? models.some((m) => m.id.startsWith('gpt-'))
      ? 'Claude/GPT'
      : 'Claude'
    : 'GPT'
}

export function displaySender(run: Run) {
  return run.dispatch?.direct?.reviewerKey &&
    run.provider === 'google' &&
    run.modelId?.startsWith('gemini-')
    ? run.model
    : sender(run)
}

export function sender(r: Pick<Run, 'provider' | 'model' | 'dispatch'>) {
  return r.dispatch?.direct?.kind === 'partner' ? r.model + ' · 反重力' : names[r.provider]
}
