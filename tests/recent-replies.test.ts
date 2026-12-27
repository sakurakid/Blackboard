import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Markdown from 'react-markdown'
import gfm from 'remark-gfm'
import type { Parser, Plugin } from 'unified'
import { recentReplies } from '../src/renderer/recent-replies'
import { outputLinks, outputTarget } from '../src/renderer/output-links'

const sample = [
  '## 核对记录',
  '- [x] [打开文件](src/check.ts#L24)',
  '- [ ] 重新验证 docs/guide.md',
  '',
  '|范围|结果|',
  '|---|---|',
  '|两个任务|**一致**|',
  '',
  '~~~ts',
  "console.log('src/ignore.ts')",
  '~~~',
  '',
  '[不可打开](javascript:alert) ~~旧结论~~ [说明][1]',
  '',
  '[1]: docs/todo.md',
].join('\n')

function freeze(tree: unknown) {
  if (!tree || typeof tree !== 'object' || Object.isFrozen(tree)) return
  Object.freeze(tree)
  for (const child of Object.values(tree)) freeze(child)
}

function fixture() {
  const reuse = recentReplies()
  return (task: string, run = '1', text = sample, owner = task) => {
    let seen: ReturnType<Parser> | undefined
    const observe: Plugin = function () {
      const parse = this.parser!
      this.parser = (source, file) => {
        seen = parse(source, file)
        // If a future plugin mutates the cached tree, catch it on the first render.
        freeze(seen)
        return seen
      }
    }
    const html = renderToStaticMarkup(
      createElement(Markdown, {
        children: text,
        skipHtml: true,
        urlTransform: outputTarget,
        remarkPlugins: [gfm, [reuse, { task, run }], observe],
        rehypePlugins: [outputLinks],
        components: {
          a: ({ href, children }) => createElement('a', { href, title: owner }, children),
        },
      }),
    )
    assert(seen)
    return { html, tree: seen }
  }
}

test('切回任务只复用相同原文的解析结果，链接、表格和操作仍按当前界面生成', (ctx) => {
  ctx.mock.timers.enable({ apis: ['setTimeout'] })
  const read = fixture()
  const first = read('a')
  const again = read('a', '1', sample, '下一次')
  assert.equal(again.tree, first.tree)
  assert.equal(again.html, first.html.replaceAll('title="a"', 'title="下一次"'))
  assert.match(first.html, /<table>/)
  assert.match(first.html, /href="docs\/guide.md"/)
  assert.match(first.html, /href="src\/check.ts#L24"/)
  assert.doesNotMatch(first.html, /javascript:|href="src\/ignore.ts"/)
  assert.notEqual(read('b').tree, first.tree)
  assert.notEqual(read('a', '2').tree, first.tree)
  const edited = read('a', '1', sample.replace('一致', '有差异'))
  assert.notEqual(edited.tree, first.tree)
  assert.match(edited.html, /有差异/)
  assert.notEqual(read('a').tree, first.tree)
})

test('最多保留最近三个任务，重新读取延长存活时间，静置后释放', (ctx) => {
  ctx.mock.timers.enable({ apis: ['setTimeout'] })
  const read = fixture()
  const a = read('a')
  const b = read('b')
  const c = read('c')
  ctx.mock.timers.tick(14_000)
  assert.equal(read('a').tree, a.tree)
  read('d')
  ctx.mock.timers.tick(2_000)
  assert.equal(read('c').tree, c.tree)
  assert.equal(read('a').tree, a.tree)
  assert.notEqual(read('b').tree, b.tree)
  ctx.mock.timers.tick(15_001)
  assert.notEqual(read('a').tree, a.tree)
})

test('不留存过短、超长和结构密集的回答，长会话填满后仍能切回另一任务', (ctx) => {
  ctx.mock.timers.enable({ apis: ['setTimeout'] })
  const read = fixture()
  for (const text of ['**短**', 'x'.repeat(8193), '*a* '.repeat(420)]) {
    assert.notEqual(read('a', '1', text).tree, read('a', '1', text).tree)
  }
  const other = read('b')
  const first = read('a')
  for (let i = 2; i <= 32; i++) read('a', String(i), 'y'.repeat(8192))
  const last = () => read('a', '32', 'y'.repeat(8192))
  assert.notEqual(last().tree, last().tree)
  assert.equal(read('a').tree, first.tree)
  assert.equal(read('b').tree, other.tree)
})
