// Started by the app's "Rebuild and restart" button (see server/src/buildInfo.js), in its own console window:
//   node scripts/rebuild-and-restart.mjs <pid of the app> <path of the app's exe>
// Waits until the app has fully closed (its files are locked while it runs), rebuilds it with `npm run package`, and opens it again.
import { execSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const [pid, exe] = process.argv.slice(2)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const alive = (id) => {
  try {
    process.kill(Number(id), 0)
    return true
  } catch {
    return false
  }
}
// Electron runs several processes under the same exe name; all of them must be gone before the folder can be replaced.
const exeRunning = () => execSync(`tasklist /FI "IMAGENAME eq ${basename(exe)}" /NH`, { encoding: 'utf8' }).toLowerCase().includes(basename(exe).toLowerCase())

console.log('Waiting for the app to close…')
for (let i = 0; i < 120 && (alive(pid) || exeRunning()); i++) await sleep(500)
if (exeRunning()) {
  console.error('The app is still running after a minute. Close it, then run "npm run package" in this folder.')
  process.exit(1)
}

console.log('Rebuilding…')
try {
  execSync('npm run package', { cwd: root, stdio: 'inherit' })
} catch {
  console.error('\nThe rebuild failed (see above). The app was not reopened.')
  process.exit(1)
}

if (!existsSync(exe)) {
  console.error(`The rebuilt app was not found at ${exe}.`)
  process.exit(1)
}
// Opening it can fail quietly (e.g. Windows still scanning the freshly built program), so check that the app really answers on its
// port, and try again a couple of times before giving up with a message that stays on screen.
const answers = async () => {
  try {
    const r = await fetch('http://127.0.0.1:47621/api/app/identity', { signal: AbortSignal.timeout(2000) })
    const who = await r.json()
    // The window's own server: the phone's background server answers on the same port with the same name, but isn't "the app opened".
    return who?.app === 'japanese-studying' && who?.mode === 'desktop'
  } catch {
    return false
  }
}
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE // would make the program run as plain Node instead of the app
for (let attempt = 1; attempt <= 3; attempt++) {
  console.log(attempt === 1 ? 'Opening the app…' : `Opening the app again (try ${attempt})…`)
  const child = spawn(exe, [], { detached: true, stdio: 'ignore', env })
  child.on('error', (err) => console.error(`  could not start it: ${err.message}`))
  child.unref()
  for (let i = 0; i < 40; i++) {
    await sleep(500)
    if (await answers()) process.exit(0)
  }
}
console.error(`The app did not open. Start it from its shortcut (or ${exe}).`)
process.exit(1)
