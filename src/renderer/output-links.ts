import { packageFile } from '../shared'
import type { Element, ElementContent, Root } from 'hast'

// Keep destinations as text until a user clicks. The main process checks every
// request against the actual run and worktree, including paths with line numbers.
const localServer = /^(?:localhost|127\.0\.0\.1|\[::1\]):\d{1,5}(?:[/?#]|$)/i
// Markdown may percent-encode backslashes. Exclude drive-relative paths and URL schemes.
const windowsDrive = /^[a-z]:(?:[\\/]|%5c)(?![\\/]|%5c)/i
const suffix = /(?:#L|:)([1-9]\d*)(?:(?:-L?|:)\d+)?$/i
const extension =
  /\.(?:html?|pdf|sha256|png|jpe?g|webp|gif|svg|txt|md|markdown|mdx|rst|log|diff|patch|css|less|s[ac]ss|[cm]?[jt]sx?|vue|svelte|astro|json[cl]?|ya?ml|toml|ini|csv|tsv|xml|sql|graphql|proto|pyi?|go|rs|java|kt[s]?|swift|rb|php|dart|scala|lua|c|cc|cpp|h|hh|hpp|cs|m|mm|sh|zsh|bash|fish|ps1|bat|r|gradle|mod|sum|lock)(?:[?#].*)?$/i
export function lineOf(target: string) {
  return Number(suffix.exec(target)?.[1]) || undefined
}

// Scan only as far as the requested line. A final newline terminates the
// previous line; it isn't a second, empty target for a link.
export function lineRange(text: string, line: number) {
  if (!Number.isSafeInteger(line) || line < 1) return
  const end = /\r\n?|\n/g
  for (let n = 1; n < line; n++) if (!end.exec(text)) return
  const start = end.lastIndex
  if (start >= text.length) return
  return { start, end: end.exec(text)?.index ?? text.length }
}
// Markdown paths are relative to the document. The final target still goes
// through the same worktree validation as an ordinary message link.
export function relativeOutput(target: string, source?: string) {
  if (!source || /^(?:https?:|file:|\/)/i.test(target) || windowsDrive.test(target)) return target
  const segments = source.split('/').slice(0, -1).map(encodeURIComponent)
  const path = target.split(/[?#]/, 1)[0]
  for (const part of path.split('/')) {
    if (part === '..') {
      if (!segments.length) throw Error('只能打开当前任务内的文件')
      segments.pop()
    } else if (part && part !== '.') segments.push(part)
  }
  return segments.join('/') + target.slice(path.length)
}
export function outputTarget(raw: string) {
  const value = raw.trim()
  if (!value || value.length > 8192 || /^[#?]|^\/\/|[\x00-\x1f]/.test(value)) return ''
  if (windowsDrive.test(value)) return value.replace(/\\|%5c/gi, '/')
  if (
    (packageFile.test(value) || /\.sha256$/i.test(value)) &&
    !value.includes(':') &&
    !/^(?:\\|%5c)/i.test(value)
  )
    return value.replace(/\\|%5c/gi, '/')
  if (value.includes('\\')) return ''
  if (localServer.test(value)) return 'http://' + value
  if (/^(?:https?:\/\/|file:\/\/(?:localhost)?\/)/i.test(value)) return value
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) {
    const name = value.replace(suffix, '')
    if (name !== value.slice(0, value.indexOf(':')) || !extension.test(name)) return ''
  }
  return value
}
function candidate(value: string) {
  const s = outputTarget(value)
  if (/^(?:https?|file):\/\//i.test(s)) return s
  if (/^www\.[\w.-]+\.\w+/i.test(s)) return 'https://' + s
  if (/^(?:node|npm|npx|pnpm|bun|git|cat|cd|open|python3?|bash|sh|code|tsx?|tsc)\s/i.test(s))
    return ''
  const path = s.replace(suffix, '')
  if (
    !/[=<>*|\x60"'{}]/.test(path.split(/[?#]/)[0]) &&
    (extension.test(path) ||
      packageFile.test(path) ||
      /(?:^|\/)(?:README|LICENSE|Makefile|Dockerfile)$/.test(path))
  )
    return s
  return ''
}
function link(href: string, child: ElementContent): Element {
  return { type: 'element', tagName: 'a', properties: { href }, children: [child] }
}

const proseTokens =
  /!?\[([^\]\n]{1,160})\]\(([^()\n]{1,1024})\)|[^\s，。、：；！？“”‘’《》【】（）,;<>"'()]+/gu
const prosePrefix =
  /^\p{sc=Han}+(?=(?:https?:\/\/|file:\/\/|localhost:|127\.0\.0\.1:))|^\p{sc=Han}*?(?:打开|预览|查看|点击|参见|访问|创建|新建|新增|修改|保存到|位于|生成到|生成在|生成|打包到|输出到)(?=[a-zA-Z./])/u

// Split prose, not Markdown source. Unescaped spaces in destinations are a
// common model output that CommonMark otherwise leaves as plain text.
function prose(value: string) {
  const result: ElementContent[] = []
  let from = 0
  for (const match of value.matchAll(proseTokens)) {
    const [, label, destination] = match
    const token = match[0].replace(/[.!?:]+$/, '')
    const prefix = destination ? '' : token.match(prosePrefix)?.[0] || ''
    const bare = token.slice(prefix.length)
    const href = candidate(destination ?? bare)
    if (!href) continue
    const at = match.index + prefix.length
    if (at > from) result.push({ type: 'text', value: value.slice(from, at) })
    result.push(link(href, { type: 'text', value: label ?? bare }))
    from = at + (destination ? match[0].length : bare.length)
  }
  if (from < value.length) result.push({ type: 'text', value: value.slice(from) })
  return result
}

// Extract unique local task output paths from reply markdown without invoking
// the full AST parser. Remote URLs and fenced code blocks are ignored.
export function extractLocalOutputs(text: string): string[] {
  const cleaned = text.replace(/```[\s\S]*?```/g, '\n').replace(/`([^`\r\n]+)`/g, '$1')
  const seen = new Set<string>()
  const out: string[] = []
  for (const match of cleaned.matchAll(proseTokens)) {
    const [, , destination] = match
    const token = match[0].replace(/[.!?:]+$/, '')
    const prefix = destination ? '' : token.match(prosePrefix)?.[0] || ''
    const raw = destination ?? token.slice(prefix.length)
    const href = candidate(raw)
    if (!href || /^(?:https?|file):\/\//i.test(href)) continue
    const target = href.replace(suffix, '').replace(/[?#].*$/, '')
    if (!target || seen.has(target)) continue
    seen.add(target)
    out.push(target)
  }
  return out
}
function decorate(node: ElementContent): ElementContent[] {
  if (node.type === 'text') return prose(node.value)
  if (node.type !== 'element' || ['pre', 'math', 'svg'].includes(node.tagName)) return [node]
  const only =
    node.children.length === 1 && node.children[0].type === 'text' ? node.children[0].value : ''
  if (node.tagName === 'a') {
    // GFM sometimes swallows the next clause of a Chinese paragraph into a
    // bare URL. Never reinterpret an explicitly labelled Markdown destination.
    const { start, end } = node.position ?? {}
    if (
      only &&
      end?.offset != null &&
      start?.offset != null &&
      end.offset - start.offset === only.length &&
      /[，。、；！？”）]/.test(only)
    )
      return prose(only)
    return [node]
  }
  if (node.tagName === 'img') {
    const label = String(node.properties.alt || '查看图片')
    return [link(String(node.properties.src || ''), { type: 'text', value: label })]
  }
  if (node.tagName === 'code') {
    const href = candidate(only)
    return href ? [link(href, node)] : [node]
  }
  node.children = node.children.flatMap(decorate)
  return [node]
}
export function outputLinks() {
  return (tree: Root) => {
    for (const child of tree.children) if (child.type === 'element') decorate(child)
  }
}
