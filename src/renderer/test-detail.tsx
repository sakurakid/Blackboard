import { useState, type ReactNode } from 'react'
import { ArrowRight, FlaskConical } from 'lucide-react'
import type { Command, Detail, Task } from '../shared'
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
  const [checked, setChecked] = useState(false)
  const test = task.test
  const { testPlan: plan, testKey, version } = detail
  const command = plan?.command || test?.command
  const junit = command?.startsWith('JUnit 4 ')
  const blocked = plan?.blocked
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
  const needsDeps = test?.state === '失败' && !!test.missingDependency
  const recheck = async () => {
    setChecking(true)
    clearError()
    const next = await act({ action: 'get' })
    setChecked(!!next && next.current === task.id)
    setChecking(false)
  }
  const start = async (value: '' | 'dependencies') => {
    if (await act({ action: 'test', id: task.id, value, version, testKey })) close()
  }
  return (
    <div className="test-detail">
      <div className="row">
        <FlaskConical />
        <code className="grow">{junit ? 'JUnit 4 · 相关测试类' : command}</code>
        {test && (
          <small
            className={test.state === '通过' ? 'green' : test.state === '失败' ? 'red' : ''}
          >
            {label}
            {test.duration != null && ' · ' + (test.duration / 1000).toFixed(1) + ' s'}
          </small>
        )}
      </div>
      <div className="test-scroll" key={testKey + ':' + version}>
        {unmerged && <p className="gold">测试只覆盖当前工作树，未包含尚未汇入的改动。</p>}
        {notice}
        {test?.state === '仅命令成功' && (
          <p className="gold">
            未确认有用例通过。核对脚本与输出后，可人工确认本次本地提交。自动合并仍需可识别的测试结果。
          </p>
        )}
        {blocked && (test?.state !== '失败' || test.output !== blocked) && (
          <p className="gold">{blocked}</p>
        )}
        {plan?.manager && <p>{plan.manager.source}</p>}
        {plan?.script && <pre>{plan.script}</pre>}
        {junit && !plan && <pre>{command?.slice(8).split(' ').join('\n')}</pre>}
        {test?.localDependencies && <p>本次测试使用项目依赖的临时副本。</p>}
        {borrow && (
          <div className="borrow-test">
            <span>包清单与锁文件一致，可临时复制原项目的依赖。测试后自动清理副本。</span>
            <button className="fix-tests" disabled={busy} onClick={() => start('dependencies')}>
              用本地依赖测试 <ArrowRight />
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
          ) : test?.state === '已过期' && !blocked ? (
            <p className="gold">上次结果已过期，请重新测试。</p>
          ) : (
            !test && !blocked && <p>将执行工作树中的项目代码，请先核对命令和改动。</p>
          ))}
        {test && (
          <pre className="document">
            {test.output || (test.state === '测试中' ? '测试中…' : '无输出')}
            {test.exitCode != null ? '\n退出码 ' + test.exitCode : ''}
          </pre>
        )}
      </div>
      <div className="end">
        {/* Keep a double click on a read-only check away from the new start button. */}
        {!task.commit && !running && (!canStart || checking) && (
          <div className="row grow">
            <button className="outline" disabled={busy || checking} onClick={recheck}>
              {checking ? '检测中…' : '重新检测'}
            </button>
            {checked && !checking && <small role="status">仍无法运行</small>}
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
          <button className="primary" disabled={busy} onClick={() => start('')}>
            {test ? '重新测试' : '开始测试'}
          </button>
        )}
      </div>
    </div>
  )
}
