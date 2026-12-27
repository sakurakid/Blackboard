import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Markdown from 'react-markdown'
import gfm from 'remark-gfm'
import { plainReply } from '../src/renderer/formatting'
import {
  lineOf,
  lineRange,
  outputLinks,
  outputTarget,
  relativeOutput,
} from '../src/renderer/output-links'

const render = (text: string) =>
  renderToStaticMarkup(
    createElement(
      Markdown,
      {
        skipHtml: true,
        urlTransform: outputTarget,
        remarkPlugins: [gfm],
        rehypePlugins: [outputLinks],
        components: {
          a: ({ href, children }) =>
            href ? createElement('a', { href }, children) : createElement('span', null, children),
          img: ({ alt }) => createElement('span', null, alt),
        },
      },
      text,
    ),
  )
const targets = (text: string) => [...render(text).matchAll(/href="([^"]+)"/g)].map((m) => m[1])

test('回答里仍可核对未跟踪的包、校验文件和说明，代码块不会生成入口', () => {
  const text = [
    '已生成到 dist/app-0.11.3.zip 和 \x60dist/app-0.11.3.zip.sha256\x60。',
    '更新了 [升级说明](docs/upgrade.md#L12) 以及 docs/upgrade.md:20。',
    '参考 src/main/engine.ts:45 和 https://example.com/guide.md。',
    '~~~',
    'dist/ignored-in-fence.zip',
    '~~~',
  ].join('\n')
  assert.deepEqual(targets(text), [
    'dist/app-0.11.3.zip',
    'dist/app-0.11.3.zip.sha256',
    'docs/upgrade.md#L12',
    'docs/upgrade.md:20',
    'src/main/engine.ts:45',
    'https://example.com/guide.md',
  ])
})

test('文档内相对链接基于文档目录，层级不能超出任务目录', () => {
  const doc = 'docs/part A/start.md'
  assert.equal(relativeOutput('./sub/f.ts#L9', doc), 'docs/part%20A/sub/f.ts#L9')
  assert.equal(relativeOutput('../../src/示例.ts:2', doc), 'src/示例.ts:2')
  assert.equal(relativeOutput('../guide.md', doc), 'docs/guide.md')
  assert.throws(() => relativeOutput('../../../src/a.ts', doc), /只能打开/)
  for (const link of ['http://localhost:4111', '/tmp/app/index.html', 'file:///tmp/demo.png'])
    assert.equal(relativeOutput(link, doc), link)
})

test('链接与中文标点相邻时可分别打开，保留端口、查询和行号', () => {
  assert.deepEqual(
    targets(
      'https://example.invalid/demo，localhost:4173。打开index.html 和 127.0.0.1:1234/foo?q=1#bar。',
    ),
    [
      'https://example.invalid/demo',
      'http://localhost:4173',
      'index.html',
      'http://127.0.0.1:1234/foo?q=1#bar',
    ],
  )
  assert.deepEqual(
    targets(
      '参考 src/说明.ts:2:3、[位置](src/entry.ts#L20-L22)，\x60/Users/user/App Folder/main.py\x60。',
    ),
    ['src/说明.ts:2:3', 'src/entry.ts#L20-L22', '/Users/user/App Folder/main.py'],
  )
  assert.equal(lineOf('src/entry.ts:2:3'), 2)
  assert.equal(lineOf('file:///src/a.ts#L20-L22'), 20)
})

test('行号定位按物理行切分，区分空白行、末尾换行、越界和空文档', () => {
  const text = '第一行\r\n\r\n第三行\r最后\n'
  for (const [i, label] of ['第一行', '', '第三行', '最后'].entries()) {
    const target = lineRange(text, i + 1)
    assert(target)
    assert.equal(text.slice(target.start, target.end), label)
  }
  assert.deepEqual(lineRange('one', 1), { start: 0, end: 3 })
  for (const n of [0, -1, 5, 12, Number.MAX_VALUE, Infinity])
    assert.equal(lineRange(text, n), undefined)
  assert.equal(lineRange('', 1), undefined)
  assert.equal(lineRange('new\n', 2), undefined)
})

test('Windows 盘符路径支持 Markdown、行号和空格，不拼接文档目录', () => {
  assert.deepEqual(
    targets(
      'C:\\src\\index.ts:5、[入口](D:/demo/index.html) [文档](D:\\docs\\readme.md) \x60C:\\项目 A\\说明.md#L2\x60',
    ),
    ['C:/src/index.ts:5', 'D:/demo/index.html', 'D:/docs/readme.md', 'C:/项目 A/说明.md#L2'],
  )
  assert.equal(relativeOutput('D:/src/app.js', 'docs/help.md'), 'D:/src/app.js')
  for (const target of [
    'C:relative.txt',
    'x://host/test.md',
    '\\\\host\\file.txt',
    'https:\\host\\a.md',
  ])
    assert.equal(outputTarget(target), '')
})

test('支持 Markdown 中含空格的本地文件和图片，禁止自动加载远程资源', () => {
  const reply =
    '[示例](报告 目录/示例.md) [入口](file:///tmp/start.html) ![预览](demo.png) ![远程](https://example.org/pic.png) [![小图](nested.png)](index.html)'
  assert.deepEqual(targets(reply), [
    '报告 目录/示例.md',
    'file:///tmp/start.html',
    'demo.png',
    'https://example.org/pic.png',
    'index.html',
  ])
  assert.doesNotMatch(render(reply), /<(?:img|link|script)\b/)
})

test('不处理可执行协议、整段命令、嵌套代码或代码块', () => {
  assert.equal(outputTarget('javascript:app.ts#L3'), '')
  assert.equal(outputTarget('app.ts:3:4'), 'app.ts:3:4')
  assert.deepEqual(
    targets(
      '[执行](javascript:alert) [数据](data:text/html,123) [跳转](vscode://file/tmp/file.ts) [非法](javascript:23) \x60node --test test/demo.js\x60\n\n\x60\x60\x60txt\nindex.html https://example.org\n\x60\x60\x60',
    ),
    [],
  )
  assert.deepEqual(targets('[\x60index.html\x60](https://example.org) \x60src/app.tsx\x60'), [
    'https://example.org',
    'src/app.tsx',
  ])
})

// Exercise the classifier against the actual Markdown + file-link pipeline.
test('单行短答与富文本结果一致，连字符不应吞掉列表、链接或文件名', () => {
  for (const text of [
    'API-v2 已完成，待核验工单 QA-42。',
    'local-test-result',
    '版本 0.4.2 已发布！',
    '中间 - 有空格',
    '分支 task-1',
  ]) {
    assert(plainReply(text), text)
    assert.equal(render(text), '<p>' + text + '</p>')
  }
  for (const text of [
    '- 示例',
    '   - item',
    '---',
    '1. 有序列表',
    '    code',
    'www.example.com',
    '查看main.ts',
    '打开foo-bar.md',
    'README',
    'LICENSE',
    'Dockerfile',
    'Makefile',
    '[资料](./q.md)',
    '**强调**',
    '<abc>',
    'a@b.com',
    'a|b',
    '`code`',
    '$x$',
    'a\nb',
    '\\*',
  ]) {
    assert.equal(plainReply(text), false, text)
  }
  assert.match(render('1. 有序列表'), /<ol>/)
  assert.deepEqual(targets('打开foo-bar.md'), ['foo-bar.md'])
})

test('回复中包名和 Windows 中文路径可点，代码块和网络盘不自动变成本地链接', () => {
  assert.deepEqual(
    targets('已生成 dist/app.zip，新版.msi、\x60dist\\旧 版.7z\x60。安装包.sha256'),
    ['dist/app.zip', '新版.msi', 'dist/旧 版.7z', '安装包.sha256'],
  )
  assert.deepEqual(targets('点击dist/agent.tar.gz 和 [安装包](build/Windows 版本.exe)。'), [
    'dist/agent.tar.gz',
    'build/Windows 版本.exe',
  ])
  assert.deepEqual(targets('已生成dist/App.zip 和 \x60dist\\App.zip.sha256\x60'), [
    'dist/App.zip',
    'dist/App.zip.sha256',
  ])
  assert.deepEqual(targets('~~~\ndist/app.zip\n~~~'), [])
  for (const path of [
    '\\\\host\\setup.exe',
    'C:relative.zip',
    'file+cmd:dist.zip',
    'javascript:demo.exe',
    'https:\\host\\demo.zip',
  ]) {
    assert.equal(outputTarget(path), '')
  }
})
