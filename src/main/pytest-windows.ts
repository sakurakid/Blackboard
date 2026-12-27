import fs from 'node:fs'
import path from 'node:path'
import type { Detail } from '../shared'
import { installed, outsideCheckout, runtimeDirs } from './commands'
import { hash, projectFileKey } from './workspace'

type Plan = NonNullable<Detail['testPlan']>

// Resolve one PATH entry at a time. A venv's python.exe should win over a
// python3.exe in a later directory. Never use an installer or a shell shim.
function interpreter(dir: string) {
  let skipped = false
  const root = fs.realpathSync.native(dir)
  for (const folder of runtimeDirs()) {
    if (/(?:^|[\\/])WindowsApps(?:[\\/]|$)/i.test(folder)) continue
    for (const name of ['python3', 'python']) {
      const file = path.join(folder, name + '.exe')
      if (!fs.existsSync(file) || !installed(file)) continue
      const real = fs.realpathSync.native(file)
      if (!outsideCheckout(dir, file) || !outsideCheckout(root, real)) {
        skipped = true
        continue
      }
      const stat = fs.statSync(real)
      if (!stat.size || /[\\/]WindowsApps[\\/]/i.test(real)) continue
      return {
        file,
        name,
        skipped,
        identity: [file, real, stat.dev, stat.ino, stat.size, stat.mtimeMs],
      }
    }
  }
}

const configs = [
  'pytest.toml',
  '.pytest.toml',
  'pytest.ini',
  '.pytest.ini',
  'pyproject.toml',
  'tox.ini',
  'setup.cfg',
]

export function windowsPytest(dir: string): { plan: Plan; program?: string } {
  const blocked = (reason: string) => ({ plan: { command: 'pytest', blocked: reason } })
  try {
    const python = interpreter(dir)
    if (!python)
      return blocked('在 PATH 中找不到工作树外的 Python 3。请先准备带 pytest 的本地环境。')
    const exists = (file: string) =>
      !!fs.lstatSync(path.join(dir, file), { throwIfNoEntry: false })
    // python -m searches the working directory before installed packages.
    if (
      [
        'pytest.py',
        'pytest.pyc',
        'pytest.pyd',
        'pytest/__init__.py',
        'pytest/__init__.pyc',
      ].some(exists)
    )
      return blocked('项目根目录的同名模块可能覆盖 pytest，请先核对。')
    const inputs = configs.filter(exists).map((name) => [name, projectFileKey(dir, name)])
    const command = python.name + ' -m pytest'
    return {
      program: python.file,
      plan: {
        command,
        script: python.skipped ? '已跳过工作树内的 Python，使用外部环境。' : undefined,
        pytestKey: hash(JSON.stringify([command, python.identity, python.skipped, inputs])),
      },
    }
  } catch {
    return blocked('无法核对 Python 或 pytest 配置。请检查本机环境和根目录的配置文件。')
  }
}

// Probe once outside the checkout without importing the project or pytest.
// Keep site packages enabled so an external venv and user installs both work.
export const pytestProbe = [
  '-B',
  '-c',
  [
    'import sys',
    'if sys.version_info[0] != 3: sys.exit(2)',
    'sys.path = [p for p in sys.path if p]',
    'from importlib.util import find_spec',
    'print("pytest" if find_spec("pytest") else "missing")',
  ].join('\n'),
]

export function pytestIssue(code: number | null, text: string) {
  if (code === 0 && text === 'pytest') return ''
  if (code === 0 && text === 'missing')
    return '当前 Python 3 环境没有 pytest，请准备好依赖后重试。'
  return '无法确认当前环境提供 Python 3 和 pytest，请检查本机 PATH。'
}
