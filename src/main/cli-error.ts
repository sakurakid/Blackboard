import type { Run } from '../shared'

// Only inspect a provider's final rejection. Tool output, stderr, reconnects
// and the local quota meter aren't evidence about this request.
export function requestLimit(error: unknown) {
  const fields = error && typeof error === 'object' ? (error as Record<string, unknown>) : {}
  const raw = typeof error === 'string' ? error : fields.message
  const message = typeof raw === 'string' ? raw.trim() : ''
  const codes = [fields.code, fields.type, fields.status, fields.statusCode]
    .filter((v) => typeof v === 'string' || typeof v === 'number')
    .map(String)
  const exhausted = codes.find((c) =>
    /^(credit_balance_exhausted|usage_limit_reached)$/i.test(c),
  )
  const limited = codes.find((c) =>
    /^(429|resource_exhausted|rate_limit_(error|exceeded)|insufficient_quota|(?:organization|project|api_key)_spend_limit_exceeded)$/i.test(
      c,
    ),
  )
  const prefix = message.slice(0, 400).replace(/^(api error|error):\s*/i, '')
  const http =
    /^(?:(?:unexpected status|http(?: status)?)\s+429\b|429(?=$|:| too many requests\b| resource_exhausted\b| \{))/i
  const body = prefix.replace(http, '').replace(/^(?: too many requests)?\s*[:·-]?\s*/i, '')
  let reason: Run['limitReason']
  if (
    exhausted ||
    /^(you(?:'ve| have) hit your usage limit\b|usage limit reached\b|credit balance exhausted\b|(?:本期|当前)?额度已(?:用尽|耗尽))/i.test(
      body,
    )
  )
    reason = 'quota'
  else if (
    limited ||
    http.test(prefix) ||
    /^(too many requests\b|resource_exhausted\b|rate limit (reached|exceeded)\b|rate_limit_(error|exceeded)\b|请求过于频繁|限流(?:$|[，。]))/i.test(
      prefix,
    )
  )
    reason = 'request'

  if (reason) return { reason, message: message || exhausted || limited || '' }
}
