import fs from 'node:fs'
import path from 'node:path'
import type { Change, Task } from '../shared'
import { assertIdleGit, checkedChanges, git, guard, hash } from './workspace'

// Porcelain also reports the tip and branch. Include metadata for already dirty
// paths so an edit to an untracked / modified file doesn't look unchanged.
export function gitStamp(dir: string) {
  const status = git(dir, 'status', '--porcelain=v2', '--branch', '--no-renames', '-z', '-uall')
  const metadata = status
    .split('\0')
    .filter((row) => /^[1u?] /.test(row))
    .map((row) => {
      const name = row
        .split(' ')
        .slice(row[0] === '?' ? 1 : row[0] === '1' ? 8 : 10)
        .join(' ')
      const stat = fs.lstatSync(path.join(dir, name), { throwIfNoEntry: false })
      return stat && [stat.size, stat.mtimeMs, stat.ctimeMs]
    })
  return hash(status + JSON.stringify(metadata))
}

// Only an explicitly selected two-reader review pays for this check. Reuse the
// change keys already computed for the selection and send. Re-read the paths
// on completion, including edits whose size and mtime have been preserved.
export function reviewTree(t: Task, known?: Change[]) {
  if (t.branch && t.commit) guard({ ...t, head: t.commit, commit: undefined })
  assertIdleGit(git(t.dir, 'rev-parse', '--absolute-git-dir').trim())
  const changes = known ?? checkedChanges(t)
  return hash(JSON.stringify([t.id, t.dir, changes.map((c) => c.key), gitStamp(t.dir)]))
}
