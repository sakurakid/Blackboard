import React from 'react'
import {
  ArrowDown,
  CircleAlert,
  FileDiff,
  FileText,
  FlaskConical,
  GitBranch,
  Layers,
  Package,
  RefreshCw,
  ArrowLeftRight,
} from 'lucide-react'
import { OutputLink } from './outputs'
import { artifactValue, type TriageAction, type TriageInfo } from './triage'
import './triage.css'

function ActionIcon({ kind }: { kind: TriageAction['kind'] }) {
  switch (kind) {
    case 'diff':
    case 'apply':
    case 'committedDiff':
      return <FileDiff aria-hidden="true" />
    case 'test':
      return <FlaskConical aria-hidden="true" />
    case 'unmerged':
      return <GitBranch aria-hidden="true" />
    case 'refresh':
      return <RefreshCw aria-hidden="true" />
    case 'jump':
      return <ArrowDown aria-hidden="true" />
    case 'model':
      return <ArrowLeftRight aria-hidden="true" />
    case 'step':
      return <Layers aria-hidden="true" />
  }
}

export function TriageBar({
  info,
  onAction,
}: {
  info: TriageInfo
  onAction: (action: TriageAction, trigger: HTMLButtonElement) => void
}) {
  return (
    <section
      className="triage-bar"
      role="region"
      aria-label="当前任务卡点"
      data-tone={info.tone}
      data-pending-files={info.pendingFiles || undefined}
    >
      <div className="triage-main">
        <span className={'triage-badge ' + info.tone}>
          <CircleAlert aria-hidden="true" />
          <span>{info.badge}</span>
        </span>
        {info.summary && (
          <span className="triage-summary" title={info.summary}>
            {info.summary}
          </span>
        )}
        {info.evidence && (
          <span className="triage-evidence" title={info.evidence}>
            {info.evidence}
          </span>
        )}
      </div>
      {(info.actions.length > 0 || info.artifacts.length > 0) && (
        <div className="triage-actions">
          {info.actions.map((action) => (
            <button
              key={action.kind + ('runId' in action ? ':' + action.runId : '')}
              type="button"
              className="triage-action"
              data-action={action.kind}
              title={action.title || action.label}
              onClick={(e) => onAction(action, e.currentTarget)}
            >
              <ActionIcon kind={action.kind} />
              <span>{action.label}</span>
            </button>
          ))}
          {info.artifacts.map((artifact) => (
            <OutputLink
              key={artifact.kind + ':' + artifact.runId + ':' + artifact.target}
              id={artifact.runId}
              value={artifactValue(artifact.target)}
              intent={
                artifact.kind === 'package'
                  ? 'info'
                  : /\.(?:html?|pdf)$/i.test(artifact.target)
                    ? 'open'
                    : 'preview'
              }
              title={
                (artifact.kind === 'package' ? '核对包 · ' : '打开文件 · ') + artifact.target
              }
              className="triage-action triage-artifact"
            >
              {artifact.kind === 'package' ? (
                <Package aria-hidden="true" />
              ) : (
                <FileText aria-hidden="true" />
              )}
              <span className="ellipsis">{artifact.label}</span>
            </OutputLink>
          ))}
        </div>
      )}
    </section>
  )
}
