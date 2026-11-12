// Builds the client, stages a minimal app folder, and packages it with Electron.
// Output: release/Japanese Studying-win32-x64/Japanese Studying.exe
// With --linux (npm run package:linux): release/Japanese Studying-linux-x64/ and, beside it, a .tar.gz of that folder with the
// files marked executable (a folder made on Windows carries no such marks), ready to unpack on the Linux computer.
import { packager } from '@electron/packager'
import { execSync, spawn } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const stage = join(root, '.stage')
// Built for the system it runs on (npm run package on the Linux laptop makes the Linux app); --linux builds the Linux app on Windows.
const linux = process.argv.includes('--linux') || process.platform === 'linux'
const crossBuild = linux && process.platform === 'win32'
const run = (cmd, cwd = root) => execSync(cmd, { cwd, stdio: 'inherit' })

// The app may be running: the window must be closed first (its files are in use), and the background server for the phone
// (electron/background.mjs) is stopped here and started again from the new build at the end. Asking the port is more exact than
// looking for the program by name: the background server runs under the same program name.
const PORT = 47621
async function whoHasPort() {
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/api/app/identity`, { signal: AbortSignal.timeout(2000) })
    return (await res.json().catch(() => null))?.mode ?? null
  } catch {
    return null
  }
}
let restartBackground = false
if (!crossBuild) {
  const mode = await whoHasPort()
  if (mode === 'desktop') {
    console.error('The app is open: close its window first, then build again.')
    process.exit(1)
  }
  if (mode === 'background') {
    console.log('Stopping the background server (it lets Claude finish first)…')
    await fetch(`http://127.0.0.1:${PORT}/api/app/handover`, { method: 'POST' }).catch(() => undefined)
    while ((await whoHasPort()) === 'background') await new Promise((r) => setTimeout(r, 500))
    await new Promise((r) => setTimeout(r, 1000)) // its program lets go of its files
    restartBackground = true
  }
}

console.log('Building client…')
run('npm run build --prefix client')

console.log('Staging app…')
rmSync(stage, { recursive: true, force: true })
mkdirSync(stage, { recursive: true })
cpSync(join(root, 'electron'), join(stage, 'electron'), { recursive: true })
cpSync(join(root, 'server', 'src'), join(stage, 'server', 'src'), { recursive: true })
cpSync(join(root, 'server', 'package.json'), join(stage, 'server', 'package.json'))
cpSync(join(root, 'client', 'dist'), join(stage, 'client', 'dist'), { recursive: true })

// Server dependencies are installed at the stage root so the server's imports resolve upward.
const serverPkg = JSON.parse(readFileSync(join(root, 'server', 'package.json'), 'utf8'))
writeFileSync(
  join(stage, 'package.json'),
  JSON.stringify(
    { name: 'japanese-studying', version: '1.0.0', main: 'electron/main.mjs', dependencies: serverPkg.dependencies },
    null,
    2,
  ),
)
run('npm install --omit=dev --no-audit --no-fund', stage)

// When this build was made and from where: the running app compares it with the source files to tell when a rebuild is due
// (see server/src/buildInfo.js).
writeFileSync(join(stage, 'build-info.json'), JSON.stringify({ builtAt: Date.now(), source: root }, null, 2))

console.log('Packaging…')
const out = await packager({
  dir: stage,
  out: join(root, 'release'),
  name: 'Japanese Studying',
  platform: linux ? 'linux' : 'win32',
  arch: 'x64',
  icon: join(root, 'electron', 'icon', linux ? 'icon.png' : 'icon.ico'), // the exe's icon (npm run icon makes them from icon.svg)
  overwrite: true,
  asar: false,
  prune: false, // already production-only
})
rmSync(stage, { recursive: true, force: true })
console.log(`Done: ${out[0]}`)

if (restartBackground) {
  const exe = join(out[0], process.platform === 'win32' ? 'Japanese Studying.exe' : 'Japanese Studying')
  spawn(exe, [join(out[0], 'resources', 'app', 'electron', 'background.mjs')], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  }).unref()
  console.log('The background server for the phone is running again (from the new build).')
}

if (crossBuild) {
  // Python's tarfile can set the executable marks that Windows' own tar cannot.
  const tarball = `${out[0]}.tar.gz`
  const script = [
    'import sys, tarfile, os',
    'src, dst = sys.argv[1], sys.argv[2]',
    'def mark(t):',
    '    t.mode = 0o755; t.uid = t.gid = 0; t.uname = t.gname = ""',
    '    return t',
    'with tarfile.open(dst, "w:gz") as tar:',
    '    tar.add(src, arcname=os.path.basename(src), filter=mark)',
  ].join('\n')
  try {
    execSync(`python -c "exec(open(0).read())" "${out[0]}" "${tarball}"`, { input: script, stdio: ['pipe', 'inherit', 'inherit'] })
    console.log(`Packed: ${tarball}`)
  } catch {
    console.log('Could not make the .tar.gz (Python is needed). Copy the folder and run: chmod -R +x "Japanese Studying-linux-x64"')
  }
}
