import {
  ArrowUpRight,
  FolderGit2,
  FolderOpen,
  MessagesSquare,
  ScanSearch,
  ListChecks,
  Lightbulb,
} from 'lucide-react'

export function Mark() {
  return (
    <svg className="chalk" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <g strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" stroke="currentColor">
        <rect x="2" y="3.5" width="20" height="16" rx="4" />
        <path d="m7.2 12.8 4.6-4.6M11 14.5l5.5-5.5" />
        <path d="M8 21.8h8" stroke="var(--blue)" />
      </g>
    </svg>
  )
}

export function Welcome({
  busy,
  talk,
  add,
  sample,
}: {
  busy: boolean
  talk: () => void
  add: () => void
  sample: () => void
}) {
  return (
    <div className="welcome grow">
      <div className="welcome-content">
        <Mark />
        <h1>今天想一起做什么？</h1>
        <p>聊聊想法，或打开本地项目一起写代码。</p>
        <div className="start-actions">
          <button className="start-choice primary" disabled={busy} onClick={talk}>
            <MessagesSquare />
            直接讨论
          </button>
          <button className="start-choice open-project" disabled={busy} onClick={add}>
            <FolderOpen />
            打开项目
          </button>
        </div>
        <button
          className="example"
          disabled={busy}
          onClick={sample}
          title="创建独立 Git 示例，无需登录或调用模型"
        >
          体验本地示例 <ArrowUpRight />
        </button>
      </div>
    </div>
  )
}

export function ProjectGreeting({
  name,
  path,
  base,
  isolated,
}: {
  name: string
  path: string
  base: string
  isolated: boolean
}) {
  return (
    <div className="project-greeting">
      <h1 title={path}>
        {base || isolated ? <FolderGit2 /> : <FolderOpen />}
        <span className="ellipsis">{name}</span>
      </h1>
      <p title={base || undefined}>
        {isolated ? (
          base ? (
            <>
              独立工作树 · 基于 <b>{base}</b>
            </>
          ) : (
            '独立工作树'
          )
        ) : base ? (
          <>
            需要修改时，从 <b>{base}</b> 新建工作分支
          </>
        ) : (
          '可引用文件或粘贴截图提问'
        )}
      </p>
    </div>
  )
}

export function Starters({
  discussion,
  compare,
  fill,
}: {
  discussion: boolean
  compare?: { label: string; run: () => void }
  fill: (text: string) => void
}) {
  return (
    <div className="starters">
      <button onClick={() => fill('先讨论方案，比较两种做法的取舍，给出推荐理由。我的需求是')}>
        <Lightbulb />
        讨论方案
      </button>
      {compare && (
        <button onClick={compare.run}>
          <MessagesSquare />
          {compare.label}
        </button>
      )}
      {discussion ? (
        <button onClick={() => fill('请帮我梳理下面的内容，列出结论、分歧和下一步。\n')}>
          <ListChecks />
          整理要点
        </button>
      ) : (
        <button
          onClick={() =>
            fill('只读，评审当前代码改动，按影响程度列出问题、位置和遗漏的测试。\n')
          }
        >
          <ScanSearch />
          代码评审
        </button>
      )}
    </div>
  )
}
