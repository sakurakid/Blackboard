import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Plugin } from 'vite'

// Emit an executable from this checkout. Hash those exact bytes, since the
// .NET Framework compiler can put a new module identifier in each build.
function workerJob(): Plugin {
  let digest = ''
  const input = path.resolve('src/main/worker-job.cs')
  const fileName = 'Blackboard.Job.exe'
  return {
    name: 'blackboard-windows-job',
    buildStart() {
      if (process.platform !== 'win32') return
      this.addWatchFile(input)
      const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'blackboard-compile-'))
      const file = path.join(folder, fileName)
      try {
        const compiler = path.join(
          process.env.SystemRoot!,
          'Microsoft.NET/Framework64/v4.0.30319/csc.exe',
        )
        if (!fs.existsSync(compiler))
          throw Error('构建 Windows 版本需要系统 .NET Framework 4.x 编译器 csc.exe')
        execFileSync(
          compiler,
          [
            '/nologo',
            '/noconfig',
            '/optimize+',
            '/platform:x64',
            '/target:exe',
            '/out:' + file,
            input,
          ],
          { windowsHide: true, stdio: 'inherit' },
        )
        const source = fs.readFileSync(file)
        this.emitFile({ type: 'asset', fileName, source })
        digest = createHash('sha256').update(source).digest('hex')
      } finally {
        fs.rmSync(file, { force: true })
        fs.rmdirSync(folder)
      }
    },
    renderChunk(code) {
      if (!code.includes('__WINDOWS_JOB_SHA256__')) return
      return { code: code.replaceAll('__WINDOWS_JOB_SHA256__', digest), map: null }
    },
  }
}

export default defineConfig({
  main: {
    plugins: [workerJob()],
    build: {
      externalizeDeps: false,
      rollupOptions: { input: { index: 'src/main/index.ts', worker: 'src/main/worker.ts' } },
    },
  },
  preload: {},
  renderer: { plugins: [react()], build: { minify: 'esbuild' } },
})
