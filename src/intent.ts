import { providers, type Provider, type Step } from './shared'

// Keep a question with its comma-separated clauses. Splitting before this
// check turns “删除缓存，会影响用户吗” into an imperative. Only narrow existing
// edit requests: a polite suffix cannot supply a missing action.
function requestsEdit(s: string) {
  if (/[吗么？?]$/.test(s) && /这句话|说法|表述|措辞/.test(s.slice(s.lastIndexOf('\n') + 1)))
    return false
  return s.split(/[。；;！!\n]/).some((part) => {
    const line = part.trim()
    const clauses = line.split(/[，,]/)
    if (!/[?？]|[吗么呢]\s*(?:$|[，,])/.test(line)) return clauses.some(editClause)
    if (clauses.length > 2 || !editClause(clauses[0])) return false

    const body = line.replace(/[？?]$/, '').trimEnd()
    if (/[？?]/.test(body)) return false
    const english = /^(?:can|could|would) you\s+/i.exec(body)
    if (english) {
      return (
        clauses.length === 1 &&
        englishAction.test(body.slice(english[0].length)) &&
        !/\b(?:or|if|unless|without|before|instead|whether)\b/i.test(body)
      )
    }

    // Allow “帮我修改 app.ts，可以吗？” and “更新 README，顺便看版本对吗？”.
    // A further question, condition or choice still calls for a read-only reply.
    if (/先|再|如果|还是|不|别|确认|是否|风险|影响|能否|合适|可行/.test(body)) return false
    const polite = /(?:好吗|可以吗|行吗)$/.exec(body)
    if (polite && /^(?:帮我|请|麻烦)/.test(body)) {
      const action = body
        .slice(0, polite.index)
        .trimEnd()
        .replace(/[，,]$/, '')
      return !/[，,吗么呢]/.test(action)
    }
    if (clauses.length !== 2 || /[吗么呢]/.test(clauses[0])) return false
    return /^(?:顺便|顺手)(?:看|核对|检查)[^吗么呢]+[吗么呢]?$/.test(
      clauses[1].trim().replace(/[？?]$/, ''),
    )
  })
}

const englishAction =
  /^(?:fix|apply|create|update|implement|write|edit|delete|run|add|refactor|remove|build|change|install|upgrade)\b/i

function editClause(part: string) {
  const request = part
    .trim()
    .replace(
      /^(?:(?:请你|请|帮我|麻烦你|麻烦|能否|能不能|可以|给我|直接|顺便|顺手|一起|分别|然后|并且|接着|再|同时|继续|现在|先|让|由|并|codex|claude|gpt|google|gemini|谷歌|反重力|antigravity)\s*)+/i,
      '',
    )
  if (
    /(?:如何|为什么|怎么|哪[些个里]|多少|多久|何时|什么|是否|了吗|了没|有何|有没有|进展|可行吗|前先确认(?:一下)?$)/.test(
      request,
    )
  )
    return false
  if (
    /^(?:写|编写)(?:一下|一份|个|一段|下)?(?:方案|建议|思路|总结|邮件|一封信|故事|文章|诗|文案|计划)(?![.。]?(?:md|文件))/.test(
      request,
    )
  )
    return false
  if (
    /^(?:不要|不用|不改|别|禁止|只读|为什么|如何|怎么|是否|what\b|why\b|how\b|explain\b|review\b)/i.test(
      request,
    )
  )
    return false
  const english = request.replace(/^(?:(?:please|(?:can|could|would) you)\s+)*/i, '')
  if (englishAction.test(english)) return true
  if (
    /^(?:为|给|把|将).{1,50}(?:增加|添加|改成|改为|改到|删掉|替换|调整|实现|新增|修复|补上|加上|重构)/.test(
      request,
    )
  )
    return true
  if (/^(?:梳理|解释|讲讲|讨论|分析|评审|看看|盘点|对比|比较|介绍|描述)/.test(request))
    return false
  return /^(?:更新|加(?:一个|上|个)|添加|增加|新增|实现|开发|修复|修正|修一下|修好|编写|写|修改|改成|改为|改下|改掉|改一下|改进|改(?=这|两|一|个|下)|运行|跑测试|跑一下|执行|调整|补|提交|删除|创建|新建|重构|优化|整合|完善|处理.{0,12}(?:模块|代码|冲突)|忽略.{0,12}(?:文件|目录)|做整合|做一个|构建|编译|打包)/.test(
    request,
  )
}

// The composer needs both the automatic choice and the effective permission.
// Classify one draft once, even if several controls display that decision.
export function editPermission(text: string, access?: 'read' | 'write') {
  const s = text.trim()
  const restricted = !!s && restrictEdits(s)
  const automatic = !!s && !restricted && requestsEdit(s)
  const allowed = access === 'write' ? !restricted : access !== 'read' && automatic
  return { restricted, automatic, allowed }
}

export function questionOnly(text: string) {
  return !editPermission(text).automatic
}

// “按此执行” supplies a reference, never an instruction. Accept this extra
// phrasing only for a short, explicit file request in the user's own draft.
function requestsPlanEdit(text: string) {
  if (text.length > 360) return false
  const parts =
    /^(?:请|帮我)?[ \t]*(?:按照?|照|依据|根据)(?:选中|所选|上述|这个|该|此)的?方案[ \t]*(?:更新|修改|修复|编写|写入|创建|新建)[ \t]*([^，,。！!]+)(?:[，,][ \t]*(.+?))?[。！!]?$/u.exec(
      text,
    )
  if (!parts) return false
  const [, file, detail] = parts
  if (
    !/^[\p{L}\p{N}_][\p{L}\p{N}_.\\/-]*\.[a-z][a-z0-9]{0,11}$/iu.test(file) ||
    file.includes('..')
  )
    return false
  if (!detail) return true
  // A second clause may specify contents, never a question, condition or gate.
  return (
    /^(?:列出|列明|注明|记录)[\p{L}\p{N}、. _-]{1,64}$/u.test(detail) &&
    !/先|再|后|前|若|假如|如果|是否|风险|只|仅|勿|不|别|吗|么|呢|如何|怎么|多久|何时|确认|同意|允许|等待|需|建议|讨论/.test(
      detail,
    )
  )
}

export function canWrite(text: string, access?: 'read' | 'write', selectedPlan = false) {
  const { allowed, restricted } = editPermission(text, access)
  return allowed || (selectedPlan && !access && !restricted && requestsPlanEdit(text.trim()))
}

const roleName: Record<Provider, RegExp> = {
  codex: /codex|gpt/i,
  claude: /claude/i,
  google: /gemini|google|谷歌|antigravity/i,
}
const assignsWork =
  /实现|开发|修复|改动|编写|调整|修改|补(?:充|上)?(?:单测|测试)|写代码|implement|\bfix\b/i
const review =
  /只读|评审|审阅|审查|(?:只|仅)(?:做|负责)?(?:分析|检查|核对|解释|回答|讨论)|\breview\b|read[- ]only/i
const explicitlyReadOnly =
  /只读|(?:只|仅)(?:做|负责|评审|审阅|分析|检查|核对|解释|回答|讨论)|不改|别改|read[- ]only|review only/i
// Keep a named reviewer and its delayed instruction together. Never join
// sentences or a standalone global restriction to a preceding assignment.
const clausesOf = (text: string) =>
  text
    .replace(
      /((?:^|[，,。；;、！!\n])\s*(?:请|由|让)?\s*(?:codex|gpt|claude|google|gemini|谷歌|antigravity)\s*(?:等|待|在)[^，,。；;、！!\n]{0,36}(?:完成|结束|写完|合并|汇入)(?:以|之)?后)\s*[，,]\s*(?=只读(?:打开|读取|检查|复核|核对|查看|审阅|评审|分析|审查))/gi,
      '$1 ',
    )
    // Leave an empty clause at a sentence break. A named reviewer can
    // own the next comma clause, but cannot absorb a new global restriction.
    .replace(/[。；;！!\n]/g, '，，')
    .split(/[，,、]/)
function namedAgent(text: string) {
  const names = providers.filter((p) => roleName[p].test(text))
  return names.length === 1 ? names[0] : undefined
}
function reviewerRole(text: string) {
  if (!review.test(text) || (assignsWork.test(text) && !explicitlyReadOnly.test(text))) return
  return namedAgent(text)
}

// “等我确认再改” holds the whole request, even with one-turn write access.
// Leave objective checks (“确认版本号”) and later publication to their own steps.
function awaitsUser(clause: string) {
  if (!clause.includes('我')) return false
  const condition = clause.replace(
    /^(?:修改|改动|更新|修复|执行|开始|动手|编辑|写入|开发|实现).{0,100}?前\s*(?:请先|请|先)?/,
    '',
  )
  return /^(?:(?:等待?|待|让|向)我的?(?:确认|同意|批准)|问(?:过)?我)(?:一下)?(?:(?:以|之)?后)?(?:$|(?:再|才)(?:开始|动手|继续|执行|操作|改|修改|更新|修复|编辑|写|编写|开发|实现))/.test(
    condition,
  )
}

// Intent stays with the agent. An explicit prohibition can only reduce access.
export function restrictEdits(message: string) {
  // Only recognise global restrictions. “不要修改 package.json，改 README” still needs edits.
  const clauses = clausesOf(message)
  const writers = new Set(
    clauses.filter((part) => assignsWork.test(part) && !review.test(part)).map(namedAgent),
  )
  return clauses.some((part, index) => {
    if (!part) return false
    const clause = part
      .trim()
      .replace(/^(?:请你|请|本轮|这次|先)+/, '')
      .trim()
    if (awaitsUser(clause)) return true
    // “Claude 实现，Google 评审，别改代码” limits the reviewer, not its sibling.
    // Never infer a writer from the reviewer's own mention of existing code.
    const reviewer = reviewerRole(clauses[index - 1] || '')
    if (reviewer && [...writers].some((actor) => actor && actor !== reviewer)) return false
    if (
      /^(?:在?我(?:确认|同意|批准)(?:之|以)?前)?(?:暂时|暂且|现在)?(?:先)?(?:不要|别|禁止|不准|不允许)(?:直接)?(?:动手|执行|开始|操作)(?:了|哦)?$/.test(
        clause,
      )
    )
      return true
    if (
      /^(?:暂时|暂且|现在)?(?:不要|别|禁止|无需|先别|不用|不允许|不)(?:直接|动手|去)?(?:改动|改|动|修改|写入|编辑|写)(?:任何|项目的?|任何的|我的|现有的?)?(?:代码|文件|项目|内容|东西|改动|磁盘)(?:了|哦|即可)?$/.test(
        clause,
      )
    )
      return true
    if (/^(?:用|以)?只读(?!文件系统|属性|变量|字段|接口|标志|类型)/.test(clause)) return true
    if (
      /^只(?:做)?(?:审阅|评审|分析|讨论|解释|回答|看一看|看看|看)(?:一下|即可|就好)?$/.test(
        clause,
      )
    )
      return true
    if (
      /^(?:不要|别|禁止|不允许|不用|无需|不准|不)(?:直接|动手|去)?(?:修改|写入|改动|改|写|动|做改动)(?:任何|任何的|项目的?|我的|现有的?)?(?:代码|文件|内容|东西|项目|改动)?(?:了|哦)?$/.test(
        clause,
      )
    )
      return true
    return /^(?:please )?(?:(?:read[- ]only|review only)(?:$|[:. ])|(?:do not|don't|never) (?:change|edit|modify|write)(?: (?:the |any )?(?:code|files?))?\.?$)/i.test(
      clause,
    )
  })
}
export function stepIsReadOnly(job: Step, message: string) {
  if (job.readonly || job.advice || restrictEdits(job.instruction)) return true
  if (review.test(job.instruction) && !assignsWork.test(job.instruction)) return true
  // A missing or mistaken planner flag must not override a named read-only role.
  return clausesOf(message).some(
    (part, index, clauses) =>
      reviewerRole(part) === job.provider &&
      (explicitlyReadOnly.test(part) || restrictEdits(clauses[index + 1] || '')),
  )
}
