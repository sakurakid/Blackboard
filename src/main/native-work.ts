import path from 'node:path'
import fs from 'node:fs'
import { atIndex, snapshot, saveCheckpoint } from './checkpoints'
import {
  atomic,
  beginChanges,
  executeGit,
  git,
  guard,
  hash,
  paths,
  revisionDiff,
  validatePath,
} from './workspace'
import { overlaps } from './planning'
import { mergeStep, TextConflict, verifyRecovery } from './merge'
import { redact } from './providers'
import type { Engine } from './engine'
import type { Run, Task } from '../shared'

type Checkout = { dir: string; base: string }
const diffFlags = ['diff', '--no-renames', '--no-ext-diff', '--no-textconv']
// A private index captures uncommitted edits and new files without touching the user's index.
// Nothing here advances a branch, creates a commit or interprets model output as file contents.
export class NativeWork {
  private expected: string
  private readonly initial: string
  private originals = new Map<string, string>()
  private readOnlyChanged = false
  private pending = new Map<string, Run>()
  private applied = new Map<string, Run>()
  private live = new Map<string, Checkout>()
  constructor(
    private engine: Engine,
    private task: Task,
  ) {
    this.guard()
    this.initial = this.expected = snapshot(engine.root, task.dir, this.originals)
  }

  checkpoint(group: string) {
    if (this.readOnlyChanged) throw Error('只读步骤期间文件发生变化，无法安全撤回')
    if (this.initial === this.expected) return
    this.verify()
    saveCheckpoint(this.engine.root, this.task, group, this.initial, this.expected, this.originals)
  }

  private patchFile(r: Pick<Run, 'id'>) {
    if (!/^[\w-]+$/.test(r.id)) throw Error('无效的步骤编号')
    return path.join(this.engine.root, 'tasks', this.task.id, 'runs', r.id, 'change.patch')
  }
  private savedTrees(id: string, files: string[], restoring = false) {
    const file = this.patchFile({ id })
    const { base, after, deps, digest } = JSON.parse(fs.readFileSync(file + '.json', 'utf8'))
    const patch = fs.readFileSync(file, 'utf8')
    if (
      ![base, after].every((s) => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s)) ||
      digest !== hash(JSON.stringify([id, base, after, deps, files]) + patch)
    )
      throw Error('独立步骤的差异已变化，请重新发送')
    // Git may collect unreachable trees between sessions. Rebuild from the
    // original dependencies and patch only if both tree identities still match.
    const dir = this.task.dir
    if (
      restoring &&
      executeGit(dir, {}, ['cat-file', '--batch-check'], base + '\n' + after + '\n').includes(
        ' missing',
      )
    ) {
      if (
        this.dependencies(deps) !== base ||
        atIndex(this.engine.root, dir, base, (run) =>
          run(['apply', '--cached', '--whitespace=nowarn', '-'], patch),
        ) !== after
      )
        throw Error('无法还原独立步骤的原始版本，请重新发送')
    }
    return { base, after }
  }
  private delta(dir: string, base: string, after: string) {
    return git(dir, ...diffFlags, '--binary', '--full-index', base, after, '--')
  }
  private guard() {
    const t = this.task
    guard(t.commit ? { ...t, head: t.commit, commit: undefined } : t)
  }
  verify() {
    this.guard()
    if (snapshot(this.engine.root, this.task.dir) !== this.expected)
      throw Error('工作目录在执行期间有其他改动，已停止汇入')
  }
  retryKey(context: string) {
    // Even if the user disabled diff sharing, never replay pending patches
    // onto a different set of files than the one the successful agents saw.
    return 'tree:' + hash(JSON.stringify([this.expected, context]))
  }
  restore(id: string, r: Run) {
    if (!r.native) throw Error('旧版建议不能复用，请重新发送')
    if (r.isolated && r.files?.length) {
      if (!fs.existsSync(this.patchFile(r))) throw Error('独立步骤的差异已不可用，请重新发送')
      if (fs.existsSync(this.patchFile(r) + '.json')) this.savedTrees(r.id, r.files, true)
      this.pending.set(id, r)
    } else this.applied.set(id, r)
  }

  private dependencies(deps: string[]) {
    return this.combined(
      [...this.pending].filter(([id]) => deps.includes(id)).map(([, step]) => step),
    )
  }
  private combined(list: Run[]) {
    if (!list.length) return this.expected
    return atIndex(this.engine.root, this.task.dir, this.expected, (run) => {
      for (const r of list) {
        const file = this.patchFile(r)
        if (fs.existsSync(file + '.json')) {
          mergeStep(this.engine.root, this.task.dir, run, this.savedTrees(r.id, r.files!), r.files!)
        } else {
          // Legacy runs only saved a patch. A replay must produce that exact
          // full-index diff, not simply match a similar hunk at a new offset.
          const patch = fs.readFileSync(file, 'utf8')
          const base = run(['write-tree']).trim()
          run(['apply', '--cached', '--whitespace=nowarn', '-'], patch)
          if (this.delta(this.task.dir, base, run(['write-tree']).trim()) !== patch)
            throw Error('独立步骤的底稿已变化，请重新发送')
        }
      }
    })
  }
  flush() {
    if (!this.pending.size) return
    const dir = this.task.dir
    const next = this.combined([...this.pending.values()])
    const patch = this.delta(dir, this.expected, next)
    this.verify()
    if (patch) {
      executeGit(dir, {}, ['apply', '--whitespace=nowarn', '-'], patch)
      beginChanges(this.task)
    }
    this.expected = next
    for (const [id, r] of this.pending) {
      r.isolated = false
      this.applied.set(id, r)
      this.engine.recordProgress(this.task, r)
    }
    this.pending.clear()
    this.verify()
  }
  open(r: Run, independent: boolean, deps: string[]) {
    const t = this.task
    this.verify()
    // Reviewers normally read the task checkout directly. A separate snapshot
    // is only needed if unmerged dependencies coexist with unrelated writers.
    if (
      r.mode !== '修改' &&
      independent &&
      r.dispatch?.direct?.kind !== 'pair' &&
      !deps.some((id) => this.pending.has(id))
    ) {
      return t.dir
    }
    if (!independent && !r.recovery) {
      this.flush()
      this.live.set(r.id, { dir: t.dir, base: this.expected })
      return t.dir
    }
    const base = this.dependencies(deps)
    const dir = path.join(this.engine.root, 'parallel', t.id, r.id)
    fs.mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 })
    git(t.dir, 'worktree', 'add', '--detach', '--no-checkout', dir, t.commit || t.head)
    r.isolated = true
    git(dir, 'read-tree', '--reset', '-u', base)
    this.live.set(r.id, { dir, base })
    return dir
  }

  finish(r: Run, id: string, deps: string[]) {
    const checkout = this.live.get(r.id)
    if (!checkout) return
    this.live.delete(r.id)
    const { dir, base } = checkout
    const t = this.task
    const isolated = dir !== t.dir
    if (isolated) {
      if (
        git(dir, 'rev-parse', 'HEAD').trim() !== (t.commit || t.head) ||
        git(dir, 'branch', '--show-current').trim()
      )
        throw Error('独立工作树的分支发生变化，已保留在 ' + dir)
    } else {
      this.guard()
      if (t.commit && paths(dir).length) beginChanges(t)
    }
    const after = snapshot(this.engine.root, dir)
    const names = git(dir, ...diffFlags, '--name-only', '-z', base, after, '--')
      .split('\0')
      .filter(Boolean)
    r.files = names
    if (names.length) {
      const previews = names.map((file) => {
        validatePath(file)
        const text = revisionDiff(dir, base, after, file)
        return { path: file, diff: redact(text.slice(0, 220000)) }
      })
      this.engine.saveDiffs(t, r, previews)
      if (isolated) {
        const patch = this.delta(dir, base, after)
        const digest = hash(JSON.stringify([r.id, base, after, deps, names]) + patch)
        atomic(this.patchFile(r), patch)
        atomic(this.patchFile(r) + '.json', JSON.stringify({ base, after, deps, digest }))
      } else this.expected = after
    }
    if (isolated) {
      // Only our private checkout can be removed, and only once its diff is durable.
      if (snapshot(this.engine.root, dir) !== after)
        throw Error('独立工作树有新的改动，已保留在 ' + dir)
      git(t.dir, 'worktree', 'remove', '--force', dir)
      if (!names.length && r.dispatch?.direct?.kind === 'pair') r.isolated = false
    }
    if (names.length && r.mode !== '修改') {
      if (!isolated) this.readOnlyChanged = true
      throw Error('只读期间工作目录发生变化，请核对差异')
    }
    if (r.state !== '已完成') return
    if (r.recovery) {
      const { from, files } = r.recovery
      if (!isolated || !names.length || names.some((n) => !files.includes(n)))
        throw Error('接力结果为空或超出文件范围，已保留差异')
      verifyRecovery(
        this.engine.root,
        t.dir,
        this.savedTrees(from, files, true),
        { base, after },
        files,
      )
    }
    if (isolated && names.length) {
      const conflicts = new Set<string>()
      const common = new Set<string>()
      let aliases = false
      for (const [prior, other] of [...this.applied, ...this.pending]) {
        if (deps.includes(prior)) continue
        for (const file of names)
          for (const s of other.files || []) {
            if (!overlaps(file, s)) continue
            conflicts.add(prior)
            common.add(file)
            if (file !== s) aliases = true
          }
      }
      if (conflicts.size) {
        try {
          if (aliases) throw Error('并行改动的文件路径重叠，已保留差异')
          // Check the whole candidate on a private index before descendants run.
          this.combined([...this.pending.values(), r])
          r.mergedFiles = [...common]
        } catch (e) {
          r.conflicts = [...conflicts]
          if (!(e instanceof TextConflict)) throw e
          r.textConflict = true
          throw Error('并行步骤同时改了 ' + e.message + '。已保留差异，可按先后顺序重试。')
        }
      }
      this.pending.set(id, r)
    } else {
      r.isolated = false
      this.applied.set(id, r)
    }
  }
}
