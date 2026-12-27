import { useState, type ReactNode } from 'react'
import { ArrowRight, ChevronRight, FlaskConical } from 'lucide-react'
import { testBreakdown, type Command, type Detail, type Task } from '../shared'
import type { Act } from './pickers'

// Keep the existing action lock until a fresh snapshot can replace the rejected
// confirmation. A read may fail, but the original error must still be visible.
export async function requestTest(c: Command, invoke: Window['desk']['invoke']) {
  try {
    return { received: await invoke(c), issue: undefined }
  } catch (error) {
    const received = await invoke({ action: 'get' }).catch(() => null)
    if (!received) throw error
    return {
      received,
      issue: (error as Error).message.replace(/^.*?Error: /, '').slice(0, 540),
    }
  }
}

type Props = {
  task: Task
  detail: Detail
  running: boolean
  busy: boolean
  unmerged: boolean
  label: string
  notice: ReactNode
  fix: ReactNode
  act: Act
  clearError: () => void
  close: () => void
}

export function TestDetail({
  task,
  detail,
  running,
  busy,
  unmerged,
  label,
  notice,
  fix,
  act,
  clearError,
  close,
}: Props) {
  const [checking, setChecking] = useState(false)
  const [checked, setChecked] = useState('')
  const [attempt, setAttempt] = useState<{ version: string; testKey?: string }>()
  const { testPlan: plan, testKey, version } = detail
  const test = task.test
  const stale = test?.state === '已过期'
  const current = stale ? undefined : test
  const details = testBreakdown(current)
  const command = plan?.command || current?.command
  const junit = command?.startsWith('JUnit 4 ')
  const previousCommand = stale && test.command !== command && test.command !== '项目测试'
  const blocked = plan?.blocked
  const changed = attempt && (attempt.version !== version || attempt.testKey !== testKey)
  const canStart =
    !!plan &&
    !!testKey &&
    !blocked &&
    !task.commit &&
    !task.proposal &&
    !detail.warning &&
    !detail.changes.some((file) => file.kind === '?') &&
    !running
  const borrow = canStart && detail.canBorrow
  const usedCopy = test?.localDependencies && test.exitCode != null
  const repeatCopy = borrow && !stale && usedCopy
  const hint = borrow && current?.state === '失败' && detail.borrowHint
  const preferCopy = repeatCopy || !!hint
  const needsDeps = current?.state === '失败' && !!current.missingDependency
  const directLabel = !test ? '开始测试' : stale && changed ? '确认并重测' : '重新测试'
  const copyLabel = hint
    ? '用本地依赖测试'
    : current && usedCopy
      ? repeatCopy
        ? '用本地依赖重测'
        : '不复制依赖重测'
      : ''
  const elapsed =
    test?.duration != null && !test.unavailable && !test.missingDependency
      ? (test.duration / 1000).toFixed(1) + ' s'
      : ''
  const log = test && (
    <pre className="document">
      {test.output || (test.state === '测试中' ? '测试中…' : '无输出')}
      {test.exitCode != null ? '\n退出码 ' + test.exitCode : ''}
    </pre>
  )
  const recheck = async () => {
    setChecking(true)
    clearError()
    const next = await act({ action: 'get' })
    setChecked(next?.current === task.id ? new Date().toTimeString().slice(0, 8) : '')
    setChecking(false)
  }
  const start = async (value: '' | 'dependencies') => {
    if (await act({ action: 'test', id: task.id, value, version, testKey })) close()
    else setAttempt({ version, testKey })
  }
  return (
    <div className="test-detail">
      {command && command !== '项目测试' && (
        <div className="row test-command">
          <FlaskConical />
          <code className="grow">{junit ? 'JUnit 4 · 相关测试类' : command}</code>
          {current && (
            <small
              className={
                current.state === '通过' ? 'green' : current.state === '失败' ? 'red' : ''
              }
            >
              {label}
              {elapsed && ' · ' + elapsed}
            </small>
          )}
        </div>
      )}
      <div className="test-scroll" key={testKey + ':' + version}>
        {blocked && <p className="gold">{blocked}</p>}
        {unmerged && <p className="gold">测试只覆盖当前工作树，未包含尚未汇入的改动。</p>}
        {notice}
        {details && <p className="test-breakdown">{details}</p>}
        {current?.state === '仅命令成功' && (
          <p className="gold">
            未确认有用例通过。核对脚本与输出后，可人工确认本次本地提交。自动合并仍需可识别的测试结果。
          </p>
        )}
        {plan?.manager && <p>{plan.manager.source}</p>}
        {plan?.script && <pre>{plan.script}</pre>}
        {junit && !plan && <pre>{command?.slice(8).split(' ').join('\n')}</pre>}
        {current && usedCopy && !repeatCopy && <p>本次测试使用项目依赖的临时副本。</p>}
        {borrow && (
          <div className="borrow-test">
            <span>
              {hint ? (
                <>
                  缺少 <b>{hint}</b>。可临时复制原项目的依赖目录，测试后自动清理副本。
                </>
              ) : repeatCopy ? (
                '上次用了副本。重测时重新复制，用后清理。'
              ) : (
                '包清单与锁文件一致，可临时复制原项目的依赖。测试后自动清理副本。'
              )}
            </span>
            <button
              key={preferCopy ? 'direct' : 'copy'}
              className="fix-tests"
              disabled={busy}
              onClick={() => start(preferCopy ? '' : 'dependencies')}
            >
              {preferCopy ? '不复制依赖重测' : '用本地依赖测试'} <ArrowRight />
            </button>
          </div>
        )}
        {!task.commit &&
          !running &&
          (detail.warning ? (
            <p className="gold">{detail.warning}</p>
          ) : !plan ? (
            <p className="gold">当前工作树未识别到可运行的项目测试。</p>
          ) : !blocked && !canStart ? (
            <p className="gold">请先核对未能读取的文件或待确认的改动。</p>
          ) : (
            !test && !blocked && <p>将执行工作树中的项目代码，请先核对命令和改动。</p>
          ))}
        {stale ? (
          <details className="previous-test">
            <summary className="row">
              <ChevronRight aria-hidden="true" />
              <span className={previousCommand ? undefined : 'grow'}>上次结果已过期</span>
              {previousCommand && (
                <code className="grow ellipsis">
                  {test.command.startsWith('JUnit 4 ') ? 'JUnit 4' : test.command}
                </code>
              )}
              {elapsed && <small>{elapsed}</small>}
            </summary>
            {test.command === command && !junit && (
              <p>
                上次命令 · <code>{test.command}</code>
              </p>
            )}
            {test.command.startsWith('JUnit 4 ') && (
              <pre>{test.command.slice(8).split(' ').join('\n')}</pre>
            )}
            {usedCopy && <p>上次测试使用了依赖的临时副本。</p>}
            {log}
          </details>
        ) : current?.unavailable || needsDeps ? (
          current?.output &&
          current.output !== blocked && <p className="gold">{current.output}</p>
        ) : (
          log
        )}
      </div>
      <div className="end">
        {/* Keep a double click on a read-only check away from the new start button. */}
        {!task.commit && !running && (!canStart || checking) && (
          <div className="row grow">
            <button className="outline" disabled={busy || checking} onClick={recheck}>
              {checking ? '检测中…' : '重新检测'}
            </button>
            {checked && !checking && <small role="status">已检测 {checked}</small>}
          </div>
        )}
        <button onClick={close}>关闭</button>
        {fix}
        {test?.state === '仅命令成功' && canStart && (
          <button
            disabled={busy}
            onClick={async () => {
              if (await act({ action: 'confirmTest', id: task.id, version })) close()
            }}
          >
            已核对，允许本地提交
          </button>
        )}
        {canStart && !checking && !(needsDeps && borrow) && (
          <button
            key={preferCopy ? 'copy' : 'direct'}
            className="primary"
            disabled={busy}
            onClick={() => start(preferCopy ? 'dependencies' : '')}
          >
            {copyLabel || directLabel}
          </button>
        )}
      </div>
    </div>
  )
}
