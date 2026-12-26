const fs = require('node:fs')
const path = require('node:path')
const { copyTree } = require('./copy-tree.cjs')
module.exports = function writeApp(resources) {
  const dir = path.join(resources, 'app')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'blackboard-build'), 'local')
  copyTree('out', path.join(dir, 'out'))
  fs.unlinkSync(path.join(resources, 'default_app.asar'))
  const { name, productName, version, main } = require('../package.json')
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name, productName, main, version }),
  )
  const notices = [
    'electron',
    'cross-spawn',
    'which',
    'isexe',
    'shebang-command',
    'shebang-regex',
    'path-key',
    'react',
    'react-dom',
    'scheduler',
    'lucide-react',
    'zod',
    'diff',
    'react-markdown',
    'remark-gfm',
    'katex',
  ].map((mod) => {
    const root = 'node_modules/' + mod
    const file = fs.readdirSync(root).find((f) => /^license(\.|$)/i.test(f))
    return mod + '\n' + fs.readFileSync(path.join(root, file), 'utf8')
  })
  // The math plug-ins ship their MIT license and author in their package metadata.
  for (const mod of ['remark-math', 'rehype-katex']) {
    const metadata = JSON.parse(fs.readFileSync('node_modules/' + mod + '/package.json', 'utf8'))
    if (metadata.license !== 'MIT') throw Error('请检查 ' + mod + ' 许可')
    const mit = fs.readFileSync('node_modules/remark-gfm/license', 'utf8')
    notices.push(mod + '\n' + mit.replace(/^Copyright .+$/m, 'Copyright (c) ' + metadata.author))
  }
  fs.writeFileSync(path.join(resources, 'Libraries.txt'), notices.join('\n\n'))
}
