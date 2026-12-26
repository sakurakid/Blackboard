import {
  ArrowRight,
  FolderOpen,
  MessagesSquare,
  ScanSearch,
  ListChecks,
  Lightbulb,
} from 'lucide-react'

export function Mark() {
  return (
    <svg className="chalk" viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <rect x="3" y="5" width="34" height="27" rx="6" stroke="currentColor" strokeWidth="2.4" />
      <path
        d="M10 23l6-7 5 4 8-9M10 35h20m-6-8h6"
        stroke="currentColor"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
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
      <div>
        <Mark />
        <h1>今天想一起做什么？</h1>
        <p>和一个模型聊聊，或点名让它们分工。</p>
        <div className="start-actions">
          <button className="start-choice" disabled={busy} onClick={talk}>
            <MessagesSquare />
            <b>直接讨论</b>
            <small>聊思路、看截图，无需项目</small>
          </button>
          <button className="start-choice" disabled={busy} onClick={add}>
            <FolderOpen />
            <b>打开项目</b>
            <small>读代码、做改动、验证结果</small>
          </button>
        </div>
        <div className="row example">
          <button disabled={busy} onClick={sample}>
            体验本地示例 <ArrowRight />
          </button>
          <small>创建独立 Git 示例，无需登录</small>
        </div>
      </div>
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
