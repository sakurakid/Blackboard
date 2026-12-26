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

module.exports = { writeCli, desktopEnv }
