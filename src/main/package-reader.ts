import type { Stats } from 'node:fs'
import { open } from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import type { PackageInfo, PackageRead } from '../shared'
import { hash } from './workspace'

export type PackageTarget = { kind: 'package'; file: string; dir: string; info: PackageInfo }
const changed = '文件已变化，请刷新后再核对'

// Cheap identity only. The file contents are read exclusively on request.
function version(file: string, stat: Stats) {
  if (!stat.isFile() || stat.nlink !== 1) throw Error('请选择任务目录内的普通文件')
  return hash(
    JSON.stringify([
      file,
      stat.dev,
      stat.ino,
      stat.size,
      stat.birthtimeMs,
      stat.ctimeMs,
      stat.mtimeMs,
    ]),
  )
}

export function packageTarget(
  dir: string,
  file: string,
  stat: Stats,
  startedAt?: number,
): PackageTarget {
  return {
    kind: 'package',
    file,
    dir,
    info: {
      kind: 'package',
      name: path.basename(file),
      relative: path.relative(dir, file).split(path.sep).join('/'),
      size: stat.size,
      modified: stat.mtimeMs,
      version: version(file, stat),
      predates: !!startedAt && stat.mtimeMs < startedAt,
    },
  }
}

export function verifyFile(target: PackageTarget, stat: Stats) {
  if (version(target.file, stat) !== target.info.version) throw Error(changed)
}

// At most one read per window. A descriptor pins the opened file but its
// directory entry can be replaced, so also resolve the path after the last read.
export class PackageReader {
  private reads = new Map<string, { token: string; version: string; cancelled: boolean }>()
  cancelAll() {
    for (const read of this.reads.values()) read.cancelled = true
    this.reads.clear()
  }
  async run(scope: string, intent: PackageRead, locate: () => PackageTarget) {
    if (
      !intent ||
      typeof intent.token !== 'string' ||
      !/^[a-z0-9-]{1,64}$/i.test(intent.token) ||
      typeof intent.version !== 'string' ||
      !/^[a-f0-9]{64}$/.test(intent.version)
    )
      throw Error('无效的文件核对请求')
    const current = this.reads.get(scope)
    const cancelled = { kind: 'cancelled' } as const
    if (intent.action === 'cancel') {
      if (current?.token === intent.token && current.version === intent.version) {
        current.cancelled = true
        this.reads.delete(scope)
      }
      return cancelled
    }
    if (intent.action !== 'hash') throw Error('无效的文件核对请求')
    if (current) throw Error('请先结束上一次计算')
    const target = locate()
    if (target.info.version !== intent.version) throw Error(changed)
    if (!target.info.size) throw Error('文件为空，无法核对安装包')
    const read = { token: intent.token, version: intent.version, cancelled: false }
    this.reads.set(scope, read)
    try {
      const handle = await open(target.file, 'r')
      try {
        verifyFile(target, await handle.stat())
        const digest = createHash('sha256')
        const buffer = Buffer.allocUnsafe(Math.min(512 * 1024, target.info.size))
        for (let offset = 0; offset < target.info.size;) {
          if (read.cancelled) return cancelled
          const count = Math.min(buffer.length, target.info.size - offset)
          const { bytesRead } = await handle.read(buffer, 0, count, offset)
          if (read.cancelled) return cancelled
          if (!bytesRead) throw Error(changed)
          digest.update(buffer.subarray(0, bytesRead))
          offset += bytesRead
        }
        verifyFile(target, await handle.stat())
        if (read.cancelled) return cancelled
        const latest = locate()
        if (latest.info.version !== intent.version) throw Error(changed)
        latest.info.sha256 = digest.digest('hex')
        return latest
      } finally {
        await handle.close()
      }
    } catch (e) {
      if (read.cancelled) return cancelled
      if ((e as NodeJS.ErrnoException)?.code)
        throw Error('读取失败，请检查文件是否存在或正被占用')
      throw e
    } finally {
      if (this.reads.get(scope) === read) this.reads.delete(scope)
    }
  }
}
