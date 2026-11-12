import { spawn } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// The packaged app carries build-info.json (written by scripts/package.mjs): when it was built and the source folder it came from.
// Whether the source has changed since tells the learner when the app needs closing so it can be rebuilt. Without the file (running from
// the source folder with npm) there is nothing to compare, so the app is never out of date.

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
// The code that ends up in the exe.
const CODE_DIRS = ['client/src', 'client/index.html', 'server/src', 'electron']
const CHECK_EVERY_MS = 30_000

function readBuildInfo() {
  const file = join(appRoot, 'build-info.json')
  if (!existsSync(file)) return null
  try {
    const info = JSON.parse(readFileSync(file, 'utf8'))
    return Number.isFinite(info.builtAt) && typeof info.source === 'string' ? info : null
  } catch {
    return null
  }
}

/** The newest modification time among the files under a path (0 when it does not exist). */
function newestUnder(path) {
  if (!existsSync(path)) return 0
  const stat = statSync(path)
  if (!stat.isDirectory()) return stat.mtimeMs
  let newest = 0
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
    newest = Math.max(newest, newestUnder(join(path, entry.name)))
  }
  return newest
}

const info = readBuildInfo()
/** When this exe was built (null when running from the source folder). */
export const builtAt = info?.builtAt ?? null
let checked = { at: 0, outdated: false }

/** Whether the app's code has changed since this exe was built (checked at most every 30 seconds). */
export function appOutdated() {
  if (!info) return false
  if (Date.now() - checked.at < CHECK_EVERY_MS) return checked.outdated
  let outdated = false
  try {
    outdated = CODE_DIRS.some((d) => newestUnder(join(info.source, d)) > info.builtAt)
  } catch {
    // the source folder moved or cannot be read: say nothing rather than guess
  }
  checked = { at: Date.now(), outdated }
  return outdated
}

/**
 * The banner's "Rebuild and restart": starts scripts/rebuild-and-restart.mjs of the source folder in its own console window (so the
 * build can be followed, and an error stays on screen), then quits this app. The script waits until the app has closed, rebuilds it
 * and opens it again. Only for the packaged app, whose build-info.json says where the source is.
 */
export function rebuildAndRestart() {
  if (!info) throw new Error('Only the packaged app can rebuild itself.')
  // The background server may be running in Windows' hidden session (the boot task): reopening the app from there gives a window
  // nobody can see, which then holds the app's port. Rebuild from the window, or with npm run package (it handles this server).
  if (process.env.JPSTUDY_MODE !== 'desktop') throw new Error("Open the app's window on the computer to rebuild it.")
  if (process.platform !== 'win32') throw new Error('Rebuild and restart works on the Windows computer only: build there with npm run package:linux and copy the new folder over.')
  const script = join(info.source, 'scripts', 'rebuild-and-restart.mjs')
  if (!existsSync(script)) throw new Error(`The rebuild script was not found in ${info.source}.`)
  // A small .cmd file sidesteps the quoting of paths with spaces on a command line.
  const cmd = join(tmpdir(), 'japanese-studying-rebuild.cmd')
  writeFileSync(
    cmd,
    [
      '@echo off',
      'title Rebuilding Japanese Studying',
      `cd /d "${info.source}"`,
      `node "${script}" ${process.pid} "${process.execPath}"`,
      // On an error the window waits for a key so it can be read; either way it then closes (`start` leaves it open otherwise).
      'if errorlevel 1 pause',
      'exit',
      '',
    ].join('\r\n'),
  )
  spawn('cmd.exe', ['/c', 'start', '', cmd], { detached: true, stdio: 'ignore', windowsHide: false }).unref()
  // Answer the request first, then close: the script waits for this process to be gone.
  setTimeout(() => process.exit(0), 500)
}
