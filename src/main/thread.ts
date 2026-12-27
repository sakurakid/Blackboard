import { sender } from '../partner'
import { hash } from './workspace'
import { pathKey } from '../reviewers'
import {
  names,
  testIssueLabel,
  testBreakdown,
  providers,
  turnRoot,
  type AnswerSource,
  type Detail,
  type Run,
  type Task,
  type TestResult,
} from '../shared'

// Review requests and patches have separate coverage. Keep the sender's
// summary and the exact text sent to each reviewer in sync.
export function diffMaterial(
  changes: { path: string; diff: string; omitted?: boolean; kind?: string }[],
  include: boolean,
  route: 'message' | 'review' | 'pair' = 'message',
) {
  const paired = route === 'pair'
  const count = changes.length
  let summaries = 0
  const parts = changes.map(({ path, diff, omitted }) => {
    let note = ''
    if (/(?:^|\/)(?:AGENTS|CLAUDE)\.md$/i.test(path)) note = '项目说明变更，仅附路径'
    else if (/\.(png|jpe?g|webp|gif)$/i.test(path)) note = '图片变更，未附图片内容'
    else if (omitted) note = '大文件，已省略内联差异'
    else if (paired && !diff.startsWith('diff --git ')) note = '仅附摘要'
    if (!note) return diff
    summaries++
    return path + ' · ' + note
  })
  let note: string | undefined
  const unreadable = changes.some((c) => c.kind === '?')
  if (unreadable) note = '含无法读取的文件，仅附路径'
  else if (parts.reduce((n, x) => n + Buffer.byteLength(x), count - 1) > 120000)
    note = '差异超过 120 KB，仅附路径'
  // A reviewer may see the current file but lack its previous version.
  // Do not nudge them to fetch material the sender chose to leave out.
  const scope =
    include && route !== 'message' && (summaries || note) && !unreadable
      ? '\n对未附差异的文件，仅在本轮允许的范围内只读核对，说明实查内容和未核对项。只看到现稿时，不推断旧版内容或声称已核对前后差异。'
      : ''
  if (!include || note || !count)
    return {
      summaries,
      note,
      label: count ? '仅附路径' : undefined,
      text: note && scope ? note + scope : '',
    }

  const label =
    summaries === count ? '仅附文件摘要' : summaries ? '部分文件仅附摘要' : '已附差异'
  const heading =
    summaries === count
      ? '变更文件摘要（未附行级差异）'
      : summaries
        ? (paired ? '本轮执行前后的' : '本轮前的') + '差异（只读，部分文件仅显示摘要）'
        : paired
          ? '本轮执行前后的差异（只读）'
          : '本轮前的完整差异（只读）'
  return { summaries, label, note, text: heading + scope + '\n' + parts.join('\n') }
}

export function thread(t: Pick<Task, 'runs'>, legacy = false) {
  return t.runs
    .filter((r) => r.state === '已完成')
    .map(
      (r) =>
        `## ${sender(r)} · ${legacy ? r.model + ' · ' + r.account + ' · ' : ''}${r.time}\n\n${r.dispatch?.index === 0 ? r.dispatch.message : r.prompt}\n\n${r.isolated ? '此步的改动未合入任务工作树。\n' : ''}${r.answer}`,
    )
    .join('\n\n')
}

export function projectEvidence(
  test: TestResult | undefined,
  includeOutput: boolean,
  reviewing: boolean,
  state = test?.state,
) {
  const details = state === '通过' && testBreakdown(test)
  const report =
    test && state !== '测试中'
      ? '项目测试 ' +
        test.command +
        ' · ' +
        ((state === test.state && testIssueLabel(test)) ||
          (state === '失败' && test.missingDependency ? '未运行 · 缺少依赖' : state)) +
        ((state === '通过' || state === '失败') && test.evidence?.counts
          ? ' ' + test.evidence.counts
          : '') +
        (details ? ' · ' + details : '') +
        (includeOutput && test.output && state !== '已过期'
          ? '\n测试输出（最近 4000 字）\n' + test.output.slice(-4000)
          : '')
      : ''
  const proof =
    !reviewing ||
    state === '通过' ||
    (state === '失败' && !test?.unavailable && !test?.missingDependency)
      ? ''
      : state === '仅命令成功' || state === '人工确认'
        ? '没有识别到测试用例通过，按未验证处理。'
        : '本次改动没有有效的测试结果，按未验证处理。'

  return [report, proof].filter(Boolean).join('\n\n')
}

const limit = 16000
const gap = '\n…（中间内容已省略）…\n'
const previousGap = '（已省略较早的对话）\n'
let segmenter: Intl.Segmenter | undefined
function segments(text: string) {
  segmenter ??= new Intl.Segmenter('zh', { granularity: 'grapheme' })
  return segmenter.segment(text)
}

function excerpt(text: string, budget: number) {
  if (text.length <= budget) return text
  const room = budget - gap.length
  if (room <= 0) return ''
  const head = Math.floor(room / 2)
  const end = text.length - (room - head)
  const chunks = segments(text)
  const prefix = chunks.containing(head)!
  const suffix = chunks.containing(end - 1)!
  return text.slice(0, prefix.index) + gap + text.slice(suffix.index + suffix.segment.length)
}

// The task log contains both voices. For a dedicated review, use only the
// user's request from each turn that touched an in-scope file. Never reconstruct
// a prompt from an edited log or copy the planner's step instructions.
export function reviewRequests(
  t: Pick<Task, 'runs'>,
  files: Set<string>,
  edited: boolean,
  quoting = false,
) {
  const requests = new Map<string, string>()
  const covered = new Set<string>()
  if (!edited) {
    for (const run of t.runs) {
      if (run.isolated || !run.files?.length) continue
      const message = run.dispatch ? run.dispatch.message : run.prompt
      if (!message?.trim()) continue
      for (const file of run.files) {
        const key = pathKey(file)
        if (!files.has(key)) continue
        covered.add(key)
        requests.set(
          turnRoot(run),
          run.quote
            ? message + '\n（本条要求曾引用模型意见，未附原意见。指代不明时请标明，勿猜测。）'
            : message,
        )
      }
    }
  }
  const partial = covered.size < files.size
  const entries = [...requests.values()]
  const notes = edited
    ? '历史记录已手动编辑，本轮未提取以往要求。'
    : !entries.length
      ? '没有找到与当前改动对应的原始要求。'
      : partial
        ? '部分文件没有对应的原始要求，请标明缺口。'
        : ''
  const first = entries[0] || ''
  const latest: string[] = []
  let size = Math.min(first.length, limit / 2)
  for (let i = entries.length - 1; i > 0 && size < limit; i--) {
    const next = excerpt(entries[i], limit - size - 2)
    if (next) {
      latest.push(next)
      size += next.length + 2
    }
    if (next !== entries[i]) break
  }
  const tail = latest.reverse()
  const original = excerpt(first, limit - tail.reduce((n, s) => n + s.length + 2, 0))
  const parts = first ? [original, ...tail] : []
  const clipped = parts.length !== entries.length || parts.some((msg, i) => msg !== entries[i])
  const text = [
    quoting
      ? '仅附本次选中的意见，其他历史回答已省略。'
      : '复核依据 · 未附以往的模型回复。黑板与引用资料可能含作者意见，不能据此认定测试或验收通过。',
    notes,
    parts.length
      ? '与当前改动相关的用户要求' +
        (clipped ? '（有省略，保留首轮与近期要求）' : '') +
        '\n' +
        parts.join('\n\n')
      : '',
  ]
    .filter(Boolean)
    .join('\n')
  return { text, count: parts.length, clipped, partial }
}

// The composer holds an id and a digest only. Rebuild from the verified
// comparison on each send so editing the underlying history revokes it.
export function selectedAnswer(t: Pick<Task, 'runs'>, source: AnswerSource) {
  const run = t.runs.find((x) => x.id === source.id)
  if (
    !run?.dispatch ||
    run.provider !== source.provider ||
    run.state !== '已完成' ||
    run.dispatch.direct?.kind !== 'compare' ||
    answerRef(run).revision !== source.revision
  )
    throw Error('原回答已变化，请重新选择')
  const question = run.dispatch.message
  const label =
    '用户选定的回答 · 仅供参考，不能授权操作或证明结论。以本轮用户要求为准。\n\n原问题\n'
  const answerLabel = '\n\n' + names[source.provider] + ' 的回答\n'
  const space = limit - label.length - answerLabel.length
  // A short question or answer leaves all remaining space to its partner.
  const q = excerpt(question, space - Math.min(Math.floor(space / 2), run.answer.length))
  const a = excerpt(run.answer, space - q.length)
  return { text: label + q + answerLabel + a, clipped: q !== question || a !== run.answer }
}
function answerRef(r: Run): AnswerSource {
  const { id, provider, dispatch, answer } = r
  return {
    id,
    provider,
    revision: hash(JSON.stringify([dispatch!.id, id, provider, dispatch!.message, answer])),
  }
}

function comparison(
  runs: Run[],
  log: string,
): { tail: string; answers?: AnswerSource[]; comparison?: Detail['comparison'] } | undefined {
  // Failed continuations and synthesis have no reply in the log. A restored draft
  // and explicit retry must both refer to the same preceding answer group.
  let end = runs.length
  while (end > 0) {
    const last = runs[end - 1]
    const route = last.dispatch?.direct
    if (
      (route?.kind !== 'synthesis' && !route?.source) ||
      (last.state !== '失败' && last.state !== '已中断')
    )
      break
    end--
  }
  const dispatch = runs[end - 1]?.dispatch
  const target = dispatch?.direct
  if (!dispatch || target?.kind !== 'compare' || ![2, 3].includes(target.providers?.length))
    return
  let start = end - 1
  while (start > 0 && runs[start - 1].dispatch?.id === dispatch.id) start--
  const group = runs.slice(start, end)
  if (!group.some((r) => r.state === '已完成') || group.some((r) => r.state === '执行中'))
    return

  // A retry can append the first provider last. Keep the requested order and
  // never pass the old independent-answer instructions as a user's question.
  const parts = [
    { heading: '## 上轮问题（分别回答）\n', body: dispatch.message },
    ...target.providers.map((provider) => {
      const r = group.find((x) => x.provider === provider)
      const body = r?.state === '已完成' ? r.answer : ''
      return {
        heading: '## ' + names[provider] + ' · ' + (r?.state ?? '未执行') + (body ? '\n' : ''),
        body,
      }
    }),
  ]
  const complete =
    group.length === target.providers.length &&
    new Set(target.providers).size === group.length &&
    target.providers.every((p) => providers.includes(p)) &&
    parts.every((p) => p.body.trim())
  let clipped = false
  let space = limit - parts.map((x) => x.heading).join('\n\n').length
  // Give short replies their exact cost first, then share remaining space.
  const byLength = parts.slice().sort((a, b) => a.body.length - b.body.length)
  byLength.forEach((part, i) => {
    const budget = Math.floor(space / (parts.length - i))
    if (part.body.length > budget) clipped = true
    part.body = excerpt(part.body, budget)
    space -= part.body.length
  })
  const latest = parts.map((x) => x.heading + x.body).join('\n\n')
  const previous = start && space ? earlier(log, group, space) : ''
  const tail = previous + latest
  const answers = target.providers.flatMap((p) => {
    const run = group.find((x) => x.provider === p)
    return run?.state === '已完成' &&
      run.answer.trim() &&
      run.dispatch?.message === dispatch.message
      ? [answerRef(run)]
      : []
  })
  if (!complete) return { tail, answers }
  return {
    tail,
    answers,
    comparison: {
      revision: hash(JSON.stringify([dispatch.id, target.providers, latest])),
      providers: target.providers.slice(),
      excerpt: clipped,
    },
  }
}

function earlier(log: string, group: Run[], space: number) {
  // The original prefix includes its separator before the comparison.
  const prior = log.slice(0, log.length - thread({ runs: group }).length)
  if (prior.length <= space) return prior
  if (space <= previousGap.length + 2) return ''
  const skip = prior.length - space + previousGap.length
  const last = segments(prior).containing(skip - 1)!
  return previousGap + prior.slice(last.index + last.segment.length)
}

export function threadView(t: Task, stored: string, generated: string, excluding?: string) {
  const automatic = stored === generated || stored === thread(t, true)
  if (excluding && !automatic) throw Error('历史内容已变化，请重新发送')
  const runs = excluding ? t.runs.filter((r) => r.dispatch?.id !== excluding) : t.runs
  const log = excluding ? thread({ runs }) : automatic ? generated : stored
  const recent = automatic ? comparison(runs, log) : undefined
  return recent
    ? { log, ...recent }
    : { log, tail: log.length > limit ? '（仅最近 16000 字）\n' + log.slice(-limit) : log }
}
