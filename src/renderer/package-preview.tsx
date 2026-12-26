import React, { useRef, useState } from 'react'
import { Check, Copy, FileCheck2, FolderOpen, Loader, RefreshCw } from 'lucide-react'
import type { PackageInfo } from '../shared'

function sizeText(bytes: number) {
  const exact = bytes.toLocaleString('zh-CN') + ' 字节'
  if (bytes < 1024) return exact
  const power = Math.min(3, Math.floor(Math.log2(bytes) / 10))
  return (
    (bytes / 1024 ** power).toFixed(1) + ' ' + ['', 'KiB', 'MiB', 'GiB'][power] + ' · ' + exact
  )
}

const checksumNotes = {
  unreadable: '无法读取普通文件，请检查链接和文件权限',
  format: '需为单行校验值、两个空格和完整文件名，大小不超过 4 KiB',
  changed: '核对期间校验文件有变化，请刷新',
  missing: '未找到同名校验文件',
}

function Checksum({ file }: { file: PackageInfo }) {
  const result = file.checksum
  if (!file.sha256 || !result) return null
  const status =
    result.state === 'read'
      ? result.expected === file.sha256
        ? { label: '与同目录 .sha256 一致', color: 'blue' }
        : { label: '与同目录 .sha256 不一致', color: 'red' }
      : result.state === 'missing'
        ? { label: '未找到同名 .sha256', color: 'muted' }
        : { label: '无法核对同名 .sha256', color: 'gold' }
  const title =
    file.relative +
    '.sha256' +
    (result.state === 'read' ? '' : '\n' + checksumNotes[result.state])
  return (
    <>
      <dt>校验文件</dt>
      <dd title={title}>
        <span className={status.color} role="status">
          {status.label}
        </span>
      </dd>
    </>
  )
}

function warning(file: PackageInfo) {
  if (!file.size) return '空文件，请检查打包结果'
  const old = file.checksum?.state === 'read' && file.checksum.older
  if (old === 'run')
    return file.predates ? '文件和校验文件均早于本轮开始' : '校验文件早于本轮开始'
  if (old === 'package') return '校验文件比当前包更早，请核对版本'
  return file.predates ? '修改时间早于本轮开始' : ''
}

type Operation = 'refresh' | 'hash' | 'copy' | 'reveal'

export function PackagePreview({
  id,
  value,
  initial,
}: {
  id: string
  value: string
  initial: PackageInfo
}) {
  const [file, update] = useState<PackageInfo | undefined>(initial)
  const [pending, setPending] = useState<Operation>()
  const [copied, setCopied] = useState(false)
  const [error, fail] = useState('')
  const job = useRef<{ token: string; version: string; operation: Operation } | undefined>(
    undefined,
  )
  function cancel() {
    const read = job.current
    job.current = undefined
    if (read?.operation === 'hash') {
      void window.desk
        .output(id, value, { action: 'cancel', token: read.token, version: read.version })
        .catch(() => {})
    }
  }
  React.useLayoutEffect(() => {
    window.addEventListener('pagehide', cancel)
    return () => {
      window.removeEventListener('pagehide', cancel)
      cancel()
    }
  }, [id, value])
  React.useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1600)
    return () => clearTimeout(timer)
  }, [copied])
  async function request(operation: Operation) {
    if (job.current) return
    const token = crypto.randomUUID()
    const version = (file ?? initial).version
    job.current = { token, version, operation }
    setPending(operation)
    setCopied(false)
    fail('')
    try {
      const result = await window.desk.output(
        id,
        value,
        operation === 'hash'
          ? { action: 'hash', token, version }
          : file?.sha256
            ? { action: 'checksum', token, version }
            : 'info',
      )
      if (job.current?.token !== token) return
      if (result.kind !== 'package') throw Error('无法核对这个文件')
      if (file && result.version !== version) {
        update(result)
        fail(file.sha256 ? '文件已变化，请重新计算校验值' : '文件已变化，已更新信息')
      } else {
        // A refresh or copy rechecks the small companion file, without hashing
        // the entire package again. The displayed digest is always our own.
        if (file?.sha256 && operation !== 'hash') update({ ...result, sha256: file.sha256 })
        else update(result)
        if (operation === 'reveal') {
          await window.desk.output(id, value, 'reveal')
        } else if (operation === 'copy' && file?.sha256) {
          try {
            await navigator.clipboard.writeText(file.sha256)
            if (job.current?.token === token) setCopied(true)
          } catch {
            fail('无法复制，请选中校验值后手动复制')
          }
        }
      }
    } catch (e) {
      if (job.current?.token !== token) return
      update(undefined)
      fail(
        (e instanceof Error ? e.message.split('Error: ').at(-1) : '') ||
          '无法核对，请刷新后重试',
      )
    } finally {
      if (job.current?.token === token) {
        job.current = undefined
        setPending(undefined)
      }
    }
  }
  const note = file && warning(file)
  return (
    <div className="package-details">
      <div className="row package-path">
        <span className="grow">{initial.relative}</span>
        <button
          type="button"
          disabled={!!pending}
          title="刷新文件信息"
          onClick={() => void request('refresh')}
        >
          <RefreshCw />
        </button>
        <button
          type="button"
          disabled={!!pending || !file}
          title="在文件夹中显示"
          onClick={() => void request('reveal')}
        >
          <FolderOpen />
        </button>
      </div>
      {file && (
        <>
          <dl>
            <dt>文件大小</dt>
            <dd>{sizeText(file.size)}</dd>
            <dt>修改时间</dt>
            <dd>{new Date(file.modified).toLocaleString('zh-CN', { hour12: false })}</dd>
            {file.sha256 && (
              <>
                <dt>SHA-256</dt>
                <dd>
                  <code tabIndex={0} aria-label="SHA-256 校验值">
                    {file.sha256}
                  </code>
                </dd>
              </>
            )}
            <Checksum file={file} />
          </dl>
          {note && <p className="gold">{note}</p>}
        </>
      )}
      {error && (
        <p className="gold" role="alert">
          {error}
        </p>
      )}
      <div className="row package-actions">
        <small className="grow">本地文件，未核实安装或发布</small>
        {!file ? (
          <button type="button" disabled={!!pending} onClick={() => void request('refresh')}>
            重新读取
          </button>
        ) : pending === 'hash' ? (
          <button
            type="button"
            onClick={() => {
              cancel()
              setPending(undefined)
            }}
          >
            <Loader className="spin" />
            取消计算
          </button>
        ) : file.sha256 ? (
          <button type="button" disabled={!!pending} onClick={() => void request('copy')}>
            {copied ? <Check /> : <Copy />}
            {copied ? '已复制' : '复制 SHA-256'}
          </button>
        ) : (
          <button
            type="button"
            title="计算本地文件校验值，并与同目录的同名 .sha256 文件比对"
            disabled={!!pending || !file.size}
            onClick={() => void request('hash')}
          >
            <FileCheck2 />
            核对 SHA-256
          </button>
        )}
      </div>
    </div>
  )
}
