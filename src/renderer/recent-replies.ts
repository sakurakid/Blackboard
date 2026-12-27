import type { Parser, Plugin } from 'unified'

export type ReplyKey = { task: string; run: string }
type Tree = ReturnType<Parser> & { children?: Tree[] }
type Entry = { source: string; tree: Tree; weight: number }
type Group = { entries: Map<string, Entry>; weight: number }

const taskBudget = 13_400

// Count both Markdown structure and text, so a list of tiny links and a long
// paragraph each have a cost. Avoid recursing through deeply nested replies.
function weight(tree: Tree, source: string) {
  const queue = [tree]
  for (let i = 0; i < queue.length; i++) {
    const { children } = queue[i]
    if (!children) continue
    if (queue.length + children.length > 1200) return Infinity
    queue.push(...children)
  }
  return 16 + queue.length + Math.ceil(source.length / 16)
}

// Cache only the parser result, before any HTML conversion or link handling.
// No React elements, UI callbacks, VFiles, Task objects or DOM nodes are held.
export function recentReplies(): Plugin<[ReplyKey]> {
  const groups = new Map<string, Group>()
  const clear = () => groups.clear()
  let idle: ReturnType<typeof setTimeout> | undefined

  return function ({ task, run }) {
    const parse = this.parser
    if (!parse) return
    this.parser = (source, file) => {
      if (source.length < 128 || source.length > 8192) return parse(source, file)
      clearTimeout(idle)
      idle = setTimeout(clear, 15_000)
      const group = groups.get(task) ?? { entries: new Map<string, Entry>(), weight: 0 }
      groups.delete(task)
      groups.set(task, group)
      if (groups.size > 3) groups.delete(groups.keys().next().value!)

      const hit = group.entries.get(run)
      if (hit?.source === source) return hit.tree
      if (hit) {
        group.entries.delete(run)
        group.weight -= hit.weight
      }
      const tree = parse(source, file)
      // A long conversation cannot evict the other two. Once full, keep
      // admitted replies stable across repeated reads of that same thread.
      if (group.weight < taskBudget) {
        const cost = weight(tree, source)
        if (cost + group.weight <= taskBudget) {
          group.entries.set(run, { tree, source, weight: cost })
          group.weight += cost
        }
      }
      return tree
    }
  }
}
