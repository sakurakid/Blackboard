const fs = require('node:fs')
const path = require('node:path')

// Keep the Node script's original basename so a single script can impersonate
// multiple providers. Windows discovers the .cmd wrapper on PATH.
function writeCli(dir, name, script) {
  const file = path.join(dir, name)
  fs.writeFileSync(file, script, { mode: 0o700 })
  if (process.platform !== 'win32') return file
  fs.writeFileSync(file + '.cmd', '@node "%~dpn0" %*\r\n')
  return file + '.cmd'
}

function desktopEnv(dir) {
  const env = { ...process.env, DESK_TEST: '1' }
  for (const k of Object.keys(env)) if (k.toUpperCase() === 'PATH') delete env[k]
  env.PATH = dir + path.delimiter + process.env.PATH
  delete env.ELECTRON_RUN_AS_NODE
  delete env.DESK_TEST_ACCOUNTS
  return env
}

function portableEnv(fixture) {
  const env = desktopEnv(fixture)
  for (const key of Object.keys(env))
    if (/^(?:DESK_|OPENAI_|ANTHROPIC_|GEMINI_|GOOGLE_|ELECTRON_)/i.test(key)) delete env[key]
  for (const key of [
    'USERPROFILE',
    'HOME',
    'APPDATA',
    'LOCALAPPDATA',
    'CODEX_HOME',
    'CLAUDE_CONFIG_DIR',
  ])
    env[key] = fixture
  // Keep Node for fixture .cmd files and Windows system tools. No global CLIs.
  env.PATH = [
    fixture,
    path.dirname(process.execPath),
    path.join(process.env.SystemRoot, 'System32'),
    process.env.SystemRoot,
  ].join(path.delimiter)
  return env
}

// These Windows scenarios normally launch a packaged executable. Only a
// development suite running in a temporary copy can opt into the source build.
function windowsLaunch(executablePath, args = []) {
  if (!process.env.DESK_APP && process.env.BLACKBOARD_DEV_SMOKE === '1')
    return { args: [...args, '.'] }
  return { executablePath, args }
}

module.exports = { writeCli, desktopEnv, portableEnv, windowsLaunch }
