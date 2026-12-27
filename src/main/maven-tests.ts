import fs from 'node:fs'
import path from 'node:path'
import type { Detail } from '../shared'
import { git, gitIgnores, hash, isPlainPath, read } from './workspace'

export const mavenCommand = 'mvn -o -B test'

// Recognise a common layout, not the Maven model. A wrapper, extra project
// arguments or a reactor could change which goals and modules actually run.
export function mavenPlan(dir: string): Detail['testPlan'] {
  const item = (rel: string) => fs.lstatSync(path.join(dir, rel), { throwIfNoEntry: false })
  try {
    if (
      !item('.git') ||
      item('.mvn') ||
      !item('src')?.isDirectory() ||
      !item('src/test')?.isDirectory() ||
      !isPlainPath(path.join(dir, 'src/test'))
    )
      return
    const pom = read(dir, 'pom.xml')
    if (
      !/<project[\s>]/.test(pom) ||
      /<!DOCTYPE|<(?:[\w.-]+:)?(?:modules?|subprojects?)(?:[\s/>])|<packaging>\s*pom\s*<\//i.test(
        pom,
      )
    )
      return
    return { command: mavenCommand, mavenKey: hash(mavenCommand + '\0' + pom) }
  } catch {
    return
  }
}

// Even an absolute PATH entry can point into the current checkout.
export function outsideCheckout(dir: string, location: string) {
  const relative = path.relative(dir, location)
  return path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep)
}

// Check Git only on launch, never on every snapshot of the conversation.
// Do not clean or replace any existing build artifacts.
export function mavenIssue(dir: string) {
  try {
    const target = path.join(dir, 'target')
    const info = fs.lstatSync(target, { throwIfNoEntry: false })
    if (info && (!info.isDirectory() || !isPlainPath(target)))
      return 'Maven 的 target 必须是普通目录。'
    if (git(dir, 'ls-files', '--cached', '--', 'target') || !gitIgnores(dir, 'target/'))
      return '未运行 Maven。请确认 target/ 不包含已跟踪文件，并在项目中忽略该构建目录。'
  } catch {
    return '无法核对 Maven 构建目录和 Git 忽略规则，未运行测试。'
  }
}
