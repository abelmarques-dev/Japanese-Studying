// The app's server without its window, for the phone (see server/src/remote.js). Runs with the app's own program in "Node" mode
// (ELECTRON_RUN_AS_NODE=1): background.cmd at boot (the Windows task made in Settings › Phone access), or main.mjs when the window
// closes. Uses the same data as the window; the window, when it opens, asks this server to hand over.
import { createWriteStream, existsSync, mkdirSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

// Started by the Windows task at boot, before anyone signs in, Windows hasn't loaded the learner's profile: "home" is then
// C:\Users\Default (or the system profile), with an empty data folder and no Claude Code login. Point everything back at the real
// profile, found from the account name: data, Claude Code's login (~/.claude) and its program (~/.vscode/extensions) live there.
if (process.platform === 'win32') {
  const home = homedir()
  const profile = join(process.env.SystemDrive ?? 'C:', '\\Users', userInfo().username)
  const wrong = /[\\/](default|default user|systemprofile|public)$/i.test(home.replace(/[\\/]+$/, '')) || !existsSync(join(home, 'AppData', 'Roaming'))
  if (wrong && existsSync(profile)) {
    process.env.USERPROFILE = profile
    process.env.HOME = profile
    process.env.APPDATA = join(profile, 'AppData', 'Roaming')
    process.env.LOCALAPPDATA = join(profile, 'AppData', 'Local')
  }
}
// Not the release folder as the current folder: programs started from here (Anki…) would keep it in use and block rebuilds.
process.chdir(homedir())
// Where Electron keeps the app's things (app.getPath('userData')), worked out by hand: Electron is not loaded in this mode.
const userData =
  process.platform === 'win32'
    ? join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'japanese-studying')
    : join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'japanese-studying')

process.env.JPSTUDY_DATA_DIR = join(userData, 'data')
process.env.JPSTUDY_CLIENT_DIR = join(root, 'client', 'dist')
process.env.JPSTUDY_PORT = '47621'
process.env.JPSTUDY_PORT_WAIT = '1' // the window may still be closing
process.env.JPSTUDY_MODE = 'background'

// No console here: what the server says goes to data/background.log (started afresh each time, and kept under 20 MB).
mkdirSync(process.env.JPSTUDY_DATA_DIR, { recursive: true })
const logPath = join(process.env.JPSTUDY_DATA_DIR, 'background.log')
let log = createWriteStream(logPath, { flags: 'w' })
let written = 0
const write = (chunk) => {
  written += chunk.length
  if (written > 20 * 1024 * 1024) {
    log.end()
    log = createWriteStream(logPath, { flags: 'w' })
    written = 0
  }
  log.write(chunk)
  return true
}
process.stdout.write = write
process.stderr.write = write
process.on('uncaughtException', (err) => {
  write(`${new Date().toISOString()} uncaught: ${err?.stack ?? err}\n`)
})
write(`${new Date().toISOString()} background server starting (pid ${process.pid})\n`)

try {
  await import('../server/src/index.js')
  write(`${new Date().toISOString()} listening on 127.0.0.1:47621\n`)
} catch (err) {
  // Most often: the window's server holds the port (it is open), so this one is not needed.
  write(`${new Date().toISOString()} not started: ${err?.stack ?? err}\n`)
  setTimeout(() => process.exit(err?.code === 'EADDRINUSE' ? 0 : 1), 200)
}
