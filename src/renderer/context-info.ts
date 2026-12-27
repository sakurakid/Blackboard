import { directKey, matchesAnswer, matchesComparison, reviewRevision } from '../direct'
import { reviewOptions } from '../reviewers'
import { partnerProblem } from '../partner'
import { redact } from '../redact'
import { dualReview, levels, names, references, type Snapshot, type Task } from '../shared'
import { firstTitle, turnMessage, turnModel, turnScope } from '../turn-options'
import { current, needsReselection } from './provider-settings'

// The first send names an untitled task before assembling its material. Only
// substitute the known heading. User-provided headings in the body are data.
export function previewText(t: Task, draft: string, text: string) {
  if (!t.untitled || !(draft.trim() || t.attachments?.length || t.direct?.kind === 'review'))
    return text
  const prefix = redact('任务目标\n' + t.title) + '\n\n'
  return text.startsWith(prefix)
    ? '任务目标\n' + firstTitle(draft, t.direct) + '\n\n' + text.slice(prefix.length)
    : text
}

export function contextInfo(db: Snapshot, t: Task, draft: string) {
  const project = db.projects.find((p) => p.id === t.pid)
  const { direct } = t
  const partner = direct?.kind === 'partner'
  const d = db.detail
  const review =
    direct?.kind === 'review' && d
      ? reviewOptions(t, d, direct.providers, (p) => db.tools[p].catalog || [])
      : undefined
  const changed =
    direct?.kind === 'pair' || direct?.kind === 'follow'
      ? !!db.changedRecipients ||
        !!(direct.source && !matchesAnswer(direct.source, d)) ||
        !!(direct.kind === 'follow' && t.single && direct.providers[0] !== t.provider)
      : direct?.kind === 'synthesis'
        ? !matchesComparison(direct, d?.comparison)
        : direct?.kind === 'review' &&
          (!direct.revision ||
            reviewRevision(t, d) !== direct.revision ||
            (dualReview(direct) && !!db.changedRecipients))
  const scope = turnScope(t, project, turnMessage(draft, direct), direct)
  const checkout = scope.checkout && turnScope(t, project, draft, direct).checkout
  const write = scope.writing || checkout
  const rows = (direct?.providers ?? [t.provider]).map((p) => {
    const tool = db.tools[p]
    const account = current(db, p)
    const options = tool.catalog || []
    const chosen = turnModel(t, p, options, partner ? direct.model : undefined)
    const id = chosen.modelId
    const stale = !partner && needsReselection(db, t, p)
    const issue = !tool.version
      ? '未检测到'
      : account?.info?.signedOut
        ? '未登录'
        : stale
          ? '账号已切换，请重选型号'
          : review && !review.choices.includes(p)
            ? '参与写入'
            : partner
              ? !direct.model || db.confirmPartner
                ? '待确认'
                : partnerProblem(account?.info, direct.model.id)
              : p === 'google' && !options.some((m) => m.id === id)
                ? '型号不可用'
                : ''
    const name = p === 'google' ? '反重力' : p === 'claude' ? 'Claude Code' : names[p]
    const label = partner ? direct.model?.label || '待选择型号' : chosen.model
    const flags = stale
      ? []
      : [
          chosen.effort && (levels[chosen.effort] || chosen.effort),
          chosen.fast && '快速',
        ].filter(Boolean)
    return { provider: p, name, label, id, flags, issue, account: tool.account }
  })
  const invalid =
    (direct?.kind === 'pair' && (!draft.trim() || !write)) ||
    !!d?.warning ||
    d?.quoteStatus === 'unknown' ||
    !d ||
    !rows.length ||
    !!changed ||
    rows.some((r) => r.issue) ||
    (!!direct && t.closed)
  const route = JSON.stringify([
    t.id,
    directKey(direct),
    db.quoteKey,
    t.single,
    t.branch,
    write,
    rows.map((r) => [
      r.provider,
      r.account,
      r.id,
      r.label,
      r.flags,
      db.tools[r.provider].path,
      current(db, r.provider)?.info?.identity,
    ]),
  ])
  const count = !t.closed && !project?.discussion ? references(t).length : 0
  const images = t.attachments?.length || 0
  const basis = d?.reviewBasis
  const testState = basis ? basis.test : t.test?.state
  const sources = [
    !!t.board && '黑板',
    d?.hasThread && '近期对话',
    t.quote && (t.quote.discussion ? '引用选段' : t.quote.label + '意见'),
    direct?.source &&
      matchesAnswer(direct.source, d) &&
      names[direct.source.provider] + ' 的回答' + (d?.selectedExcerpt ? '（有省略）' : ''),
    basis &&
      (basis.count
        ? basis.count + ' 条原始要求' + (basis.clipped ? '（有省略）' : '')
        : '未附原始要求'),
    !!count && count + ' 个引用文件',
    testState && testState !== '测试中' && (basis ? '测试' + testState : '测试结果'),
    d?.diffSummary === '仅附路径' && '变更路径',
  ].filter(Boolean)
  const place = checkout
    ? '发送后新建独立工作分支'
    : t.branch
      ? '工作分支 · ' + t.branch
      : scope.readable
        ? '项目只读 · ' + project?.name
        : ''
  return {
    rows,
    invalid,
    route,
    write,
    place,
    changed,
    sources,
    testState,
    images,
    reviewUnknown: review?.unknown,
  }
}
