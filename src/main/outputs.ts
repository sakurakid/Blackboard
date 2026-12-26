import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { packageTarget, verifyFile, type PackageTarget } from './package-reader'
import {
  packageFile,
  type Command,
  type OutputResult,
  type Run,
  type State,
  type Task,
} from '../shared'
import { rasterType, svg } from './images'
import { hash, validatePath, isPlainPath, readBytes } from './workspace'

type OutputRequest = Pick<Command, 'id' | 'value' | 'intent'> & { panelRoot?: string }
export type OutputTarget =
  | Extract<OutputResult, { content: string } | { kind: 'cancelled' }>
  | PackageTarget
  | { kind: 'url'; url: string }
  | { kind: 'open' | 'reveal'; file: string; dir: string }

const denied = '只能打开当前任务内的普通文件或目录'
const pending = '此步改动尚未合入任务，请在步骤中查看差异'
const textFile =
  /^(?:readme|license|makefile|dockerfile|changelog|.*\.(?:txt|sha256|md|markdown|mdx|rst|log|diff|patch|css|less|s[ac]ss|[cm]?[jt]sx?|vue|svelte|astro|json[cl]?|ya?ml|toml|ini|conf|csv|tsv|xml|sql|graphql|proto|pyi?|go|rs|java|kt[s]?|swift|rb|php|dart|scala|lua|c|cc|cpp|h|hh|hpp|cs|m|mm|sh|zsh|bash|fish|ps1|bat|r|gradle|mod|sum|lock))$/i

function owner(db: State, id?: string, panelRoot?: string) {
  if (!id || typeof id !== 'string') throw Error('无效的输出来源')
  if (panelRoot !== undefined) {
    for (const t of db.tasks) {
      const anchor = t.runs.find(
        (r) =>
          r.id === panelRoot ||
          r.dispatch?.planner?.id === panelRoot ||
          r.dispatch?.id === panelRoot,
      )
      if (!anchor) continue
      const r = t.runs.find((x) => x.id === id)
      if (r && (r === anchor || (anchor.dispatch && r.dispatch?.id === anchor.dispatch.id)))
        return { t, r }
      break
    }
    throw Error('此窗口只能查看本轮')
  }
  const t = db.tasks.find((x) => x.id === db.current)
  const r = t?.runs.find((x) => x.id === id)
  if (!t || (!r && t.id !== id)) throw Error('请先切换到对应任务')
  return { t, r }
}

function localPath(raw: string) {
  const value = raw.split(/[?#]/, 1)[0].replace(/:\d+(?:(?::|-L?)\d+)?$/i, '')
  try {
    if (/^file:\/\/(?:localhost)?\//i.test(value)) return fileURLToPath(value)
    if (process.platform === 'win32' && /^[a-z]:[\\/]/i.test(value))
      return decodeURIComponent(value)
    if (/^[a-z][\w+.-]*:/i.test(value) || /^\/\//.test(value)) throw Error()
    return decodeURIComponent(value)
  } catch {
    throw Error('链接格式不支持')
  }
}

function taskFile(root: string, t: Task, value: string) {
  if (process.platform === 'win32') value = value.replace(/\\/g, '/')
  if (
    !value ||
    value.startsWith('//') ||
    /[\x00-\x1f\\]/.test(value) ||
    value.split('/').includes('..')
  )
    throw Error(denied)
  const file = path.resolve(t.dir, value)
  // A merged parallel step can have absolute links to a checkout which has since been removed.
  const parallel = path.join(root, 'parallel', t.id)
  if (file.startsWith(parallel + path.sep)) {
    const [id, ...rest] = path.relative(parallel, file).split(path.sep)
    const source = t.runs.find((r) => r.id === id)
    if (!source?.native || source.state !== '已完成' || source.isolated !== false)
      throw Error(pending)
    return path.join(t.dir, ...rest)
  }
  return file
}

function checkLocal(dir: string, file: string) {
  try {
    const relative = path.relative(dir, file).split(path.sep).join('/')
    validatePath(relative)
    if (path.isAbsolute(relative) || !isPlainPath(file)) throw Error()
    const stat = fs.lstatSync(file)
    if (!stat.isDirectory() && !(stat.isFile() && stat.nlink === 1)) throw Error()
    return stat
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw Error('文件已移动或不存在')
    throw Error(denied)
  }
}

export function resolveOutput(root: string, db: State, request: OutputRequest): OutputTarget {
  const { t, r } = owner(db, request.id, request.panelRoot)
  const { value, intent = 'open' } = request
  if (
    !value ||
    typeof value !== 'string' ||
    value.length > 8192 ||
    /[\x00-\x1f\x7f]/.test(value) ||
    (value.includes('\\') &&
      !(
        process.platform === 'win32' &&
        (/^[a-z]:[\\/]/i.test(value) || (packageFile.test(value) && !value.startsWith('\\')))
      )) ||
    typeof intent !== 'string' ||
    !['open', 'reveal', 'info', 'preview'].includes(intent)
  )
    throw Error('链接格式不支持')
  if (/^https?:\/\/[^/]/i.test(value)) {
    try {
      const url = new URL(value)
      if (
        intent !== 'open' ||
        url.username ||
        url.password ||
        !['http:', 'https:'].includes(url.protocol)
      )
        throw Error()
      return { kind: 'url', url: url.href }
    } catch {
      throw Error('网页地址无效')
    }
  }
  if (db.projects.some((p) => p.id === t.pid && p.discussion)) throw Error('自由讨论不能打开本地文件')
  if (r?.isolated) throw Error(pending)
  if (t.closed && t.branch) throw Error('任务工作目录已清理，无法打开本地文件')
  const file = taskFile(root, t, localPath(value))
  const stat = checkLocal(t.dir, file)
  const name = path.basename(file)
  // Revisiting a local preview must never launch the shell, even when the
  // file has since been replaced by a folder or by a different file type.
  const previewOnly = intent === 'preview'
  const unavailable = '当前文件无法预览，请检查文件类型或内容'
  if (previewOnly && !stat.isFile()) throw Error(unavailable)
  if (!previewOnly && intent !== 'reveal' && packageFile.test(name))
    return packageTarget(t.dir, file, stat, r?.startedAt)
  if (intent === 'info') throw Error('请选择安装包或压缩包')
  if (intent === 'reveal' || stat.isDirectory()) return { kind: 'reveal', file, dir: t.dir }
  const relative = path.relative(t.dir, file).split(path.sep).join('/')
  if (!previewOnly && /\.(html?|pdf)$/i.test(name)) {
    return { kind: 'open', file, dir: t.dir }
  }
  if (/\.(png|jpg|jpeg|webp|gif|svg)$/i.test(name)) {
    const bytes = readBytes(file, stat, 3_000_000)
    let content
    if (/\.svg$/i.test(name)) {
      const image = {} as Run
      svg(image, bytes.toString('utf8'), name)
      content = image.images?.[0]?.src
    } else {
      const format = rasterType(bytes)
      if (format && path.extname(file).slice(1).toLowerCase().replace(/^jpg$/, 'jpeg') === format)
        content = 'data:image/' + format + ';base64,' + bytes.toString('base64')
    }
    if (!content) throw Error('图片格式无效或无法安全预览')
    return { kind: 'image', name, relative, content, version: hash(bytes) }
  }
  if (textFile.test(name) || name.startsWith('.')) {
    const bytes = readBytes(file, stat, 512_000)
    const content = bytes.toString('utf8')
    if (!content.includes('\0') && Buffer.from(content).equals(bytes))
      return {
        kind: 'text',
        name,
        content,
        relative,
        version: hash(bytes),
      }
  }
  if (previewOnly) throw Error(unavailable)
  return { kind: 'reveal', file, dir: t.dir }
}

export async function presentOutput(
  target: OutputTarget,
  shell: Pick<Electron.Shell, 'openExternal' | 'openPath' | 'showItemInFolder'>,
): Promise<OutputResult> {
  if (target.kind === 'url') {
    try {
      await shell.openExternal(target.url)
    } catch {
      throw Error('无法打开网页，请检查系统默认浏览器')
    }
    return { kind: 'opened' }
  }
  if (!('file' in target)) return target
  // Recheck after the worker → main IPC hop. Never pass arbitrary file types to Launch Services.
  const stat = checkLocal(target.dir, target.file)
  if (target.kind === 'package') {
    verifyFile(target, stat)
    return target.info
  }
  const reveal = () => {
    try {
      shell.showItemInFolder(target.file)
      return { kind: 'revealed' } as const
    } catch {
      throw Error('无法在文件管理器中显示此项目')
    }
  }
  if (target.kind === 'reveal') return reveal()
  if (!stat.isFile() || !/\.(html?|pdf)$/i.test(target.file)) throw Error(denied)
  const head = readBytes(target.file, stat, 1024, true)
  const valid = /\.pdf$/i.test(target.file)
    ? head.subarray(0, 5).toString() === '%PDF-'
    : !head.includes(0) && !head.toString().startsWith('#!')
  if (!valid || stat.mode & 0o111) return reveal()
  try {
    if (await shell.openPath(target.file)) throw Error()
  } catch {
    throw Error('系统未能打开文件，请检查默认应用')
  }
  return { kind: 'opened' }
}
