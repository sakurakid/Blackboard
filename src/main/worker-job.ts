import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const digest = '__WINDOWS_JOB_SHA256__'

// This checks the current build, not a signature. The installed application
// directory (including this script) is assumed to be trusted.
export async function protectWorker() {
  if (process.platform !== 'win32') return
  const file = path.join(__dirname, 'Blackboard.Job.exe')
  try {
    const stat = fs.lstatSync(file)
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.size > 1024 * 1024 ||
      createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== digest
    )
      throw Error()
  } catch {
    throw Error('进程保护文件缺失或版本不一致，请重新解压完整的 Windows 版。')
  }
  const token = randomUUID()
  await new Promise<void>((resolve, reject) => {
    const child = spawn(file, [], {
      cwd: __dirname,
      windowsHide: true,
      stdio: 'pipe',
      timeout: 5000,
    })
    let line = '',
      reason = '',
      ack = false
    child.once('error', () =>
      reject(Error('无法启动进程保护，请检查 Windows 应用限制或 .NET Framework。')),
    )
    child.stdin.on('error', () => {})
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      line += chunk
      if (!ack && line.trim() === 'ready ' + token) {
        ack = true
        child.stdin.end('ack ' + token + '\n')
      }
    })
    child.stderr
      .setEncoding('utf8')
      .on('data', (chunk) => (reason = (reason + chunk).slice(0, 128)))
    child.once('close', (code) => {
      if (ack && code === 0) return resolve()
      const stage = /^(worker|pipe|create|limits|transfer|assign) \d+$/.test(reason.trim())
        ? '（' + reason.trim() + '）'
        : ''
      reject(
        Error(child.killed ? '进程保护启动超时。' : 'Windows 未能启用进程保护' + stage + '。'),
      )
    })
    child.stdin.write(token + '\n')
  })
}
