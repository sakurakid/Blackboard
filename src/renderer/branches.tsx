import React, { useState } from 'react'
import {
  ArrowRight,
  ChevronDown,
  CircleAlert,
  GitBranch,
  GitMerge,
  Loader,
  RefreshCw,
} from 'lucide-react'
import { merging, names, type Project, type Task } from '../shared'
import type { Act } from './pickers'
import { CopyText } from './outputs'
import { deliverySummary } from './delivery-summary'
import './branches.css'

export const short = (ref: string) => ref.replace(/^refs\/(heads|remotes)\//, '')
export const localName = (ref: string) => ref.replace(/^refs\/(heads\/|remotes\/[^/]+\/)/, '')
const remote = (ref: string) => ref.startsWith('refs/remotes/')

function BranchSelect({
  project,
  value,
  change,
  source = false,
}: {
  project: Project
  value: string
  change: (v: string) => void
  source?: boolean
}) {
  return (
    <select
      id={source ? undefined : 'branch-target'}
      className={source ? 'branch-source' : 'branch-base'}
      title={short(value)}
      value={value}
      onChange={(e) => change(e.target.value)}
    >
      {!project.refs.includes(value) && (
        <option disabled value={value}>
          {value ? '分支已变化，请重新选择' : '选择本地或远端分支'}
        </option>
      )}
      {['heads', 'remotes'].map((kind) => {
        const refs = project.refs.filter((ref) => ref.startsWith('refs/' + kind + '/'))
        return refs.length ? (
          <optgroup key={kind} label={kind === 'heads' ? '本地' : '远端跟踪'}>
            {refs.map((ref) => (
              <option key={ref} value={ref}>
                {short(ref)}
              </option>
            ))}
          </optgroup>
        ) : null
      })}
    </select>
  )
}

// The new-task dialog and a quick conversation use exactly the same branch settings.
export function BranchForm({
  project,
  task,
  title,
  act,
  finish,
  children,
}: {
  project: Project
  task?: Task
  title?: string
  act: Act
  finish: () => void
  children?: React.ReactNode
}) {
  const [selected, setBase] = useState(project.base)
  const [branch, setBranch] = useState(() => 'task/' + Date.now().toString(36))
  const [existing, setExisting] = useState(false)
  const [source, setSource] = useState('')
  const [loading, setLoading] = useState(false)
  const base = selected || project.base
  const work = existing ? localName(source) : branch.trim()
  const local = localName(base)
  const localExists = (name: string) => project.refs.includes('refs/heads/' + name)
  const warning =
    !base || !work
      ? ''
      : work === local
        ? '工作分支与合并目标相同，请换一个分支。'
        : existing && remote(source) && localExists(work)
          ? '已有同名本地分支，请直接选择本地分支。'
          : !existing && localExists(work)
            ? '本地已有这个分支，可切换到「检出已有分支」。'
            : ''
  const ready =
    !base ||
    !!(
      work &&
      !warning &&
      project.refs.includes(base) &&
      (!existing || project.refs.includes(source))
    )
  async function update(action: 'refresh' | 'fetch') {
    setLoading(true)
    try {
      await act({ action, id: project.id })
    } finally {
      setLoading(false)
    }
  }
  const fields = (
    <div className="branch-fields">
      <div className="row branch-switch">
        <button type="button" aria-pressed={!existing} onClick={() => setExisting(false)}>
          新建工作分支
        </button>
        <button type="button" aria-pressed={existing} onClick={() => setExisting(true)}>
          检出已有分支
        </button>
      </div>
      {existing && (
        <label>
          要检出的分支
          <BranchSelect source project={project} value={source} change={setSource} />
        </label>
      )}
      <div>
        <div className="row branch-label">
          <label className="grow" htmlFor="branch-target">
            {existing ? '合并基准' : '基于分支'}
          </label>
          <button
            type="button"
            disabled={loading}
            title="从远端获取最新分支列表"
            onClick={() => update('fetch')}
          >
            <RefreshCw className={loading ? 'spin' : ''} />
            {loading ? '更新中' : '更新分支'}
          </button>
        </div>
        <BranchSelect project={project} value={base} change={setBase} />
      </div>
      {!existing && (
        <label>
          工作分支名
          <input value={branch} onChange={(e) => setBranch(e.target.value)} />
        </label>
      )}
      {warning ? (
        <small className="gold">{warning}</small>
      ) : (
        remote(base) && <small>合并时仅更新本地 {local}，不会推送到远端。</small>
      )}
    </div>
  )
  return (
    <form
      className={task ? 'convert-branch' : ''}
      onSubmit={async (e) => {
        e.preventDefault()
        if (!ready || loading) return
        const result = await act({
          action: task ? 'convert' : 'new',
          id: task?.id || project.id,
          value: title,
          base,
          branch: base && !existing ? work : undefined,
          checkout: base && existing ? source : undefined,
        })
        if (result) finish()
      }}
    >
      {children}
      {base ? (
        <>
          {task ? (
            fields
          ) : (
            <details
              className="branch-options"
              onToggle={(e) => {
                if (e.currentTarget.open) void update('refresh')
              }}
            >
              <summary className="row">
                <GitBranch />
                <span className="grow ellipsis" title={work}>
                  {existing
                    ? '检出 ' + (short(source) || '已有分支')
                    : short(base) + ' → ' + (work || '新分支')}
                </span>
                <ChevronDown />
              </summary>
              {fields}
            </details>
          )}
          <p>
            {existing
              ? remote(source)
                ? '在独立目录建立同名本地跟踪分支，原目录保持不变。'
                : '在独立目录继续这个分支。已被其他目录占用的分支不会被切换。'
              : '在独立工作目录开发，不带入原目录的未提交改动。请只打开可信项目。'}
          </p>
        </>
      ) : !project.empty ? (
        <p>当前目录没有可用的 Git 分支，可引用文件和图片提问。</p>
      ) : null}
      <div className="end">
        {task && (
          <button type="button" onClick={finish}>
            取消
          </button>
        )}
        <button className="primary" disabled={loading || !ready || (!!task && !base)}>
          {task ? (existing ? '检出分支' : '创建分支') : '创建任务'} <ArrowRight />
        </button>
      </div>
    </form>
  )
}

export function mergeInfo(t?: Task) {
  return t?.commit && t.integration?.source === t.commit ? t.integration : undefined
}

export function MergePrompt({
  projectCheck,
  notice,
  project,
  task,
  act,
  close,
  blocked,
  warning,
}: {
  project: Project
  task: Task
  act: Act
  close: () => void
  blocked: boolean
  warning?: string
  projectCheck?: React.ReactNode
  notice?: React.ReactNode
}) {
  const [initial] = useState(() => ({
    id: task.id,
    branch: task.branch,
    source: task.commit,
    target: localName(task.base),
  }))
  const { id, branch, source, target } = initial
  const stale =
    id !== task.id ||
    task.commit !== source ||
    task.branch !== branch ||
    localName(task.base) !== target
  const unavailable = !project.refs.includes('refs/heads/' + target)
  return (
    <div className="merge-prompt">
      <b className="row">
        <GitMerge />
        合并到本地分支
      </b>
      {projectCheck}
      <div className="merge-path">
        <div className="row">
          <small>来源</small>
          <code>{branch}</code>
          <small>{source?.slice(0, 8)}</small>
        </div>
        <div className="row">
          <small>目标</small>
          <code>{target}</code>
        </div>
      </div>
      <p>
        合并整个分支，包含此前提交。文本冲突交给 {names[task.provider]}{' '}
        处理，在临时目录运行可识别的测试。
        {task.test?.localDependencies &&
          '若运行 npm test，会再次临时复制原项目依赖，测试后清理。'}
      </p>
      {notice}
      {warning ? (
        <p className="gold">{warning}</p>
      ) : unavailable ? (
        <p className="gold">本地没有 {target}，请先建立对应的本地分支。</p>
      ) : stale ? (
        <p className="gold">任务或提交已变更，请重新打开。</p>
      ) : (
        <p>保留工作分支，不推送。若原目录正使用目标分支，仅在目录干净时更新。</p>
      )}
      <div className="end">
        <button onClick={close}>取消</button>
        <button
          className="primary"
          disabled={blocked || unavailable || stale || !!warning || !source}
          onClick={async () => {
            close()
            await act({ action: 'merge', id, version: source, base: target })
          }}
        >
          确认合并
        </button>
      </div>
    </div>
  )
}

export function DeliveryPreview({
  task,
  files,
  dirty,
  close,
}: {
  task?: Task
  files: number
  dirty?: boolean
  close: () => void
}) {
  const receipt = task && deliverySummary(task, files)
  const [original] = useState(receipt?.key)
  const stale = !receipt || receipt.key !== original
  React.useLayoutEffect(() => {
    if (stale) close()
  }, [stale, close])
  if (stale) return null
  return (
    <div className="delivery-preview">
      <div className="row">
        <b className="grow">交付摘要</b>
        <CopyText title="复制摘要" text={receipt.text} showLabel />
      </div>
      <pre tabIndex={0}>{receipt.text}</pre>
      {dirty && <small>未包含提交后的工作树改动</small>}
    </div>
  )
}

export function MergeStatus({
  task,
  retry,
  inspect,
  cleanup,
}: {
  task: Task
  retry?: React.MouseEventHandler<HTMLButtonElement>
  inspect?: () => void
  cleanup?: () => void
}) {
  const info = mergeInfo(task)
  if (!info) return null
  const { state, target, commit, files, message, provider, test } = info
  const done = state === '已合并',
    busy = merging(task)
  const title = done
    ? '已合并到 ' + target
    : state === '处理冲突'
      ? names[provider || task.provider] + ' 正在处理冲突'
      : state === '准备中'
        ? '准备合并到 ' + target
        : state === '测试中'
          ? '正在验证合并结果'
          : '合并' + state
  return (
    <div className="merge-status" role="status">
      <div className="row">
        {busy ? (
          <Loader className="spin" />
        ) : done ? (
          <GitMerge className="green" />
        ) : (
          <CircleAlert className="gold" />
        )}
        {inspect && done ? (
          <button className="inspect-merge" onClick={inspect} title={'查看合并结果 · ' + commit}>
            <span className="ellipsis green">{title}</span>
            <small>{commit?.slice(0, 8)}</small>
          </button>
        ) : (
          <>
            <span className={'ellipsis ' + (done ? 'green' : busy ? '' : 'gold')} title={title}>
              {title}
            </span>
            {done && commit && <small title={commit}>{commit.slice(0, 8)}</small>}
          </>
        )}
        {!!files?.length && (
          <small title={files.join('\n')}>
            {done
              ? (provider ? names[provider] + ' ' : '') + '已解决 ' + files.length + ' 个文件的冲突'
              : files.length + ' 个冲突文件'}
          </small>
        )}
        {done && task.closed ? (
          <small>工作树已清理</small>
        ) : done && cleanup ? (
          <button className="cleanup-link" onClick={cleanup}>
            清理工作树
          </button>
        ) : null}
        {!done && !busy && retry && <button onClick={retry}>重试合并</button>}
      </div>
      {message && message !== '已停止合并' && <p>{message}</p>}
      {test && (
        <small
          className={test.includes('未识别项目测试') || test.includes('仅命令成功') ? 'gold' : ''}
        >
          合并验证 · {test}
        </small>
      )}
    </div>
  )
}
