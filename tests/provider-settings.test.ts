import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { active, loginCommand, providerStatus } from '../src/renderer/provider-settings'
import type { Profile, Tool } from '../src/shared'

const profile: Profile = { name: '工作', windows: [] }
const tool: Tool = {
  path: '',
  paths: [],
  version: '',
  account: profile.name,
  profiles: [profile],
}

test('路径、版本、登录和本机中转各有明确状态，额度不能证明登录成功', () => {
  const found = { ...tool, path: 'C:\\tools\\codex.cmd' }
  const ready = { ...found, version: 'codex-cli 0.179' }
  const info = { note: '', updated: Date.now(), windows: [] }
  assert.equal(providerStatus(tool, profile), '未找到')
  assert.equal(providerStatus(found, profile), '检测失败')
  assert.equal(providerStatus(ready, profile), '已检测')
  assert.equal(
    providerStatus(ready, { ...profile, info: { ...info, relay: true } }),
    '本机中转',
  )
  const stale = {
    ...profile,
    info: { ...info, signedOut: true },
    windows: [{ label: '日预算', remaining: 80, reset: '' }],
  }
  assert.equal(providerStatus(ready, stale), '未登录')
  assert.equal(providerStatus(tool, stale), '未找到')
})
test('设置页和底栏共用额度时间，0% 有效，过期的缓存不展示', () => {
  const now = Date.now(),
    windows = [{ label: '7 天', remaining: 0, reset: new Date(now + 5000).toISOString() }]
  const info = { cached: true, updated: now - 599999, windows, note: '' }
  assert.equal(active({ ...profile, windows, info }, now)[0].remaining, 0)
  assert.deepEqual(active({ ...profile, windows, info }, now + 1), [])
  assert.deepEqual(active({ ...profile, windows }, now + 5000), [])
  assert.deepEqual(
    active({ ...profile, updated: now - 600000, windows: [{ ...windows[0], reset: '' }] }, now),
    [],
  )
})

test('登录命令按工具和账号隔离，本机账号不附加独立目录，路径中的引号按系统处理', () => {
  const native = { ...profile, native: true }
  assert.equal(
    loginCommand('google', "D:\\Lee's Tools\\agy.exe", native, 'ignored', false),
    "& 'D:\\Lee''s Tools\\agy.exe' login",
  )
  assert.equal(
    loginCommand('claude', 'claude', native, 'ignored', false),
    "& 'claude' auth login",
  )
  assert.equal(
    loginCommand('codex', 'codex', profile, "/a'b", true),
    "CODEX_HOME='/a'\\''b/codex/工作' 'codex' login",
  )
  assert.equal(
    loginCommand('claude', 'claude', profile, '/test', true),
    "CLAUDE_CONFIG_DIR='/test/claude/工作' 'claude' auth login",
  )
})
test(
  'Windows PowerShell 独立登录成功或失败均恢复原终端的账号目录',
  { skip: process.platform !== 'win32' },
  () => {
    // Use only a private function in a child shell. No real provider or login.
    const root = "C:\\模型 空间\\Lee's $local"
    const call = loginCommand('claude', 'Get-DemoLogin', profile, root, false)
    const unknown = loginCommand('codex', 'Get-DemoFailure', profile, root, false)
    const program = [
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      '$ErrorActionPreference = "Stop"',
      '$env:CLAUDE_CONFIG_DIR = "original"',
      '$env:CODEX_HOME = $null',
      'function Get-DemoLogin { $env:CLAUDE_CONFIG_DIR; $args -join " " }',
      'function Get-DemoFailure { $env:CODEX_HOME; throw "simulated" }',
      call,
      '$env:CLAUDE_CONFIG_DIR',
      'try { ' + unknown + ' } catch { $_.Exception.Message }',
      '[string]::IsNullOrEmpty($env:CODEX_HOME)',
    ].join('\n')
    const output = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', program],
      { encoding: 'utf8', windowsHide: true, timeout: 15000 },
    )
    assert.deepEqual(output.trim().split(/\r?\n/), [
      root + '\\claude\\工作',
      'auth login',
      'original',
      root + '\\codex\\工作',
      'simulated',
      'True',
    ])
  },
)
