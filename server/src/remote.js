// Phone access (adapted from the Chatroom app, which does the same): the app on the learner's phone is this same server, reached
// through Tailscale (a private network between their own devices). `tailscale serve --https=8443` passes
// https://<computer>.<tailnet>.ts.net:8443/ on to this server, which itself only ever listens on 127.0.0.1. (The Chatroom has port 443.)
// Requests that come through it are "remote": they need the phone password once, then a long-lived cookie keeps the phone signed in.
// Requests made on the computer itself (the app's window, Claude Code's tool calls, scripts) are never asked for anything.
//
// The background server: with "Keep running for the phone" on, the server also runs without its window. A Windows scheduled task
// starts it at boot, before anyone signs in, and closing the window starts it again. When the window opens, it asks the background
// server to hand over (POST /api/app/handover) and runs the server itself, so only one server ever uses the data.

import { execFile, spawn } from 'node:child_process'
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getSetting, setSetting } from './db.js'

/** 'desktop' (inside the app's window process), 'background' (no window: electron/background.mjs) or 'dev'. */
export const MODE = process.env.JPSTUDY_MODE ?? 'dev'
export const APP_ID = 'japanese-studying'
export const HTTPS_PORT = 8443

const COOKIE = 'jpstudy_session'
const YEAR = 365 * 24 * 3600
const PASSWORD_KEY = 'remote.password'
const SESSIONS_KEY = 'remote.sessions'
export const KEEP_RUNNING_KEY = 'remote.keepRunning'
export const TASK_NAME = 'Japanese Studying (background)'
// The app's own folder (in the packaged app: resources/app), which holds electron/background.cmd and electron/autostart.ps1.
const APP_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

/** Whether a request came from another device: Tailscale's proxy marks what it passes on, and this server only listens on 127.0.0.1. */
export function isRemoteHeaders(headers = {}, address = '127.0.0.1') {
  if (headers['tailscale-user-login'] || headers['x-forwarded-for'] || headers['x-forwarded-proto']) return true
  return !/^(127\.|::1$|::ffff:127\.)/.test(address ?? '')
}
export const isRemote = (req) => isRemoteHeaders(req.headers, req.socket?.remoteAddress)

const sha = (s) => createHash('sha256').update(s).digest('hex')

function cookieOf(header = '') {
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=')
    if (k === COOKIE) return decodeURIComponent(v.join('='))
  }
  return null
}

const readSessions = () => {
  try {
    return JSON.parse(getSetting(SESSIONS_KEY, '[]'))
  } catch {
    return []
  }
}
const writeSessions = (list) => setSetting(SESSIONS_KEY, JSON.stringify(list))

/** The signed-in device for this cookie header, or null. */
function sessionFor(cookieHeader) {
  const token = cookieOf(cookieHeader)
  if (!token) return null
  const id = sha(token)
  const list = readSessions()
  const s = list.find((x) => x.id === id)
  if (!s) return null
  // Remember when each device was last seen (at most once an hour, to spare the database).
  const now = Math.floor(Date.now() / 1000)
  if (now - (s.seen ?? 0) > 3600) {
    s.seen = now
    writeSessions(list)
  }
  return s
}

export const passwordSet = () => Boolean(getSetting(PASSWORD_KEY, ''))

function checkPassword(password) {
  const stored = getSetting(PASSWORD_KEY, '')
  if (!stored || typeof password !== 'string') return false
  const [salt, hash] = stored.split(':')
  const got = scryptSync(password, Buffer.from(salt, 'hex'), 32)
  return timingSafeEqual(got, Buffer.from(hash, 'hex'))
}

function setPassword(password) {
  const salt = randomBytes(16)
  setSetting(PASSWORD_KEY, `${salt.toString('hex')}:${scryptSync(password, salt, 32).toString('hex')}`)
}

/** A short name for the device, from its browser's description. */
function deviceName(ua = '') {
  // Chrome on Android hides the model now (it says "K" or "Mobile"), so a name that says nothing becomes "Android phone".
  const android = ua.match(/Android [\d.]+; ([^;)]+)/)?.[1].replace(/ Build.*/, '').trim()
  if (android && android.length > 2 && !/^(mobile|k)$/i.test(android)) return android
  if (/Android/.test(ua)) return 'Android phone'
  if (/iPhone/.test(ua)) return 'iPhone'
  if (/Windows/.test(ua)) return 'Windows computer'
  if (/Linux/.test(ua)) return 'Linux computer'
  return 'Device'
}

// What another device may use without signing in: the page itself and its files, and the sign-in.
const OPEN_PATHS = ['/api/remote/status', '/api/remote/login', '/api/app/identity']
// Things that only make sense, or are only safe, on the computer itself.
const LOCAL_ONLY = [
  /^\/api\/tools(\/|$)/, // Claude Code's own tool calls
  /^\/api\/settings\/azure$/, // voice keys
  /^\/api\/app\/rebuild$/,
  /^\/api\/integration\//, // other apps on this computer (Japan Guide)
  /^\/api\/debug\/(open|backup|audio)$/,
  /^\/api\/anki\/launch$/, // opens a window on the computer
  /^\/api\/remote\/(password|keep-running|tailscale\/serve|devices\/forget)$/,
  /^\/api\/app\/handover$/,
]

export const keepRunning = () => getSetting(KEEP_RUNNING_KEY, '0') === '1'

// ---------- Tailscale ----------

function tailscaleExe() {
  const known = process.platform === 'win32' ? join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Tailscale', 'tailscale.exe') : '/usr/bin/tailscale'
  return existsSync(known) ? known : process.platform === 'win32' ? 'tailscale.exe' : 'tailscale'
}

const runTailscale = (args, timeout = 20000) =>
  new Promise((resolve) => {
    execFile(tailscaleExe(), args, { timeout, windowsHide: true }, (err, stdout, stderr) =>
      resolve({ ok: !err, out: String(stdout ?? ''), err: String(stderr ?? '') || (err?.code === 'ENOENT' ? 'not installed' : (err?.message ?? '')) }),
    )
  })

/** What the phone needs: whether Tailscale runs here, this computer's name on it, and whether the app is passed on to the phone. */
export async function tailscaleStatus(port) {
  const status = await runTailscale(['status', '--json'])
  if (!status.ok && /not installed|ENOENT/.test(status.err)) return { installed: false }
  let self = null
  let state = null
  try {
    const s = JSON.parse(status.out)
    state = s.BackendState ?? null
    self = s.Self?.DNSName?.replace(/\.$/, '') ?? null
  } catch {
    // not running, or not signed in
  }
  const serve = await runTailscale(['serve', 'status', '--json'])
  let served = false
  try {
    // The serve setup lists, per address and port, where each path goes; the app is served when one of them points at its port.
    served = JSON.stringify(JSON.parse(serve.out || '{}')).includes(`127.0.0.1:${port}`)
  } catch {
    // no serve setup
  }
  return { installed: true, running: state === 'Running', state, name: self, served, address: self ? `https://${self}:${HTTPS_PORT}/` : null }
}

/** Passes https://<this computer>.<tailnet>.ts.net:8443/ on to the app (a Tailscale setting; it stays across restarts). */
export async function tailscaleServe(port) {
  const r = await runTailscale(['serve', '--bg', '--yes', `--https=${HTTPS_PORT}`, `http://127.0.0.1:${port}`], 30000)
  const said = `${r.out}\n${r.err}`.trim()
  const link = said.match(/https:\/\/login\.tailscale\.com\/\S+/)?.[0] ?? null
  return { ok: r.ok, said: said.slice(0, 600), link }
}

// ---------- The background task (Windows) ----------

/** Whether the boot task exists (schtasks needs no admin rights to look). */
export const autostartInstalled = () =>
  new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve(false)
    execFile('schtasks', ['/query', '/tn', TASK_NAME], { windowsHide: true }, (err) => resolve(!err))
  })

/**
 * Adds or removes the boot task. Windows asks the learner to allow it (admin rights are needed for a task that runs before anyone
 * signs in). The script is electron/autostart.ps1 beside the app.
 */
export function setAutostart(on, appDir = APP_DIR) {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32') return reject(new Error('Starting at boot is set up on the Windows computer only.'))
    const script = join(appDir, 'electron', 'autostart.ps1')
    const launcher = join(appDir, 'electron', 'background.cmd')
    if (!existsSync(script) || !existsSync(launcher)) return reject(new Error('The background files were not found: rebuild the app.'))
    // The task runs as the person using the app, named here (the elevated window may belong to a separate admin account).
    const user = process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${process.env.USERNAME}` : process.env.USERNAME
    // The elevated window is hidden: what it did is written here, and shown when it fails.
    const log = join(tmpdir(), 'japanese-studying-autostart.log')
    rmSync(log, { force: true })
    const inner = `-NoProfile -ExecutionPolicy Bypass -File "${script}" -Action ${on ? 'install' : 'remove'} -TaskName "${TASK_NAME}" -Launcher "${launcher}" -User "${user}" -Log "${log}"`
    const outer = `$p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '${inner.replace(/'/g, "''")}'; exit $p.ExitCode`
    const child = spawn('powershell.exe', ['-NoProfile', '-Command', outer], { windowsHide: true })
    let err = ''
    child.stderr.on('data', (d) => (err += d))
    child.on('close', async (code) => {
      let said = ''
      try {
        said = readFileSync(log, 'utf8').replace(/^\uFEFF/, '').trim()
      } catch {
        // the elevated window never started
      }
      // Trust what Windows has, not only the exit code.
      if (code === 0 && (await autostartInstalled()) === on) return resolve()
      if (/canceled|cancelled/i.test(err)) return reject(new Error('Windows was not allowed to make the change.'))
      const failed = said.match(/FAILED: (.*)/)?.[1]
      reject(new Error(`The start-up task could not be ${on ? 'added' : 'removed'}${failed ? `: ${failed}` : ` (${code}). ${(said || err).slice(0, 400)}`}`))
    })
  })
}

// ---------- Routes and checks ----------

/**
 * Checks every request from another device, and adds the routes for signing in, the Phone access card in Settings, and the
 * hand-over between the background server and the window. `busy()` counts Claude jobs in progress; `port()` is the server's port.
 */
export function registerRemoteRoutes(app, { busy, port }) {
  app.addHook('onRequest', async (req, reply) => {
    if (!isRemote(req)) return
    const path = req.url.split('?')[0]
    if (!path.startsWith('/api/') || OPEN_PATHS.includes(path)) return
    if (LOCAL_ONLY.some((re) => re.test(path))) return reply.code(403).send({ error: 'This can only be done on the computer.' })
    if (!passwordSet()) return reply.code(403).send({ error: 'Phone access is not set up: set a phone password on the computer first.', kind: 'login' })
    if (!sessionFor(req.headers.cookie)) return reply.code(401).send({ error: 'Sign in with the phone password.', kind: 'login' })
  })

  app.get('/api/app/identity', async () => ({ app: APP_ID, mode: MODE, pid: process.pid }))

  // The window is opening: the background server lets Claude finish what it is writing or grading, then stops so the window's server
  // can start.
  let handingOver = false
  app.post('/api/app/handover', async (req, reply) => {
    if (MODE !== 'background') return reply.code(409).send({ error: 'Not the background server.' })
    if (!handingOver) {
      handingOver = true
      ;(async () => {
        while (busy() > 0) await new Promise((r) => setTimeout(r, 500))
        await app.close().catch(() => {})
        setTimeout(() => process.exit(0), 200)
      })()
    }
    return { ok: true, waiting: busy() > 0 }
  })

  app.get('/api/remote/status', async (req) => {
    const remote = isRemote(req)
    const base = { remote, mode: MODE, passwordSet: passwordSet(), signedIn: remote ? Boolean(sessionFor(req.headers.cookie)) : true }
    if (remote) return base
    return {
      ...base,
      keepRunning: keepRunning(),
      autostart: await autostartInstalled(),
      devices: readSessions().map(({ id, device, at, seen }) => ({ id: id.slice(0, 12), device, at, seen })),
      tailscale: await tailscaleStatus(port()),
    }
  })

  app.post('/api/remote/login', async (req, reply) => {
    const ok = passwordSet() && checkPassword(req.body?.password)
    if (!ok) {
      await new Promise((r) => setTimeout(r, 1500)) // slows down guessing
      return reply.code(401).send({ error: passwordSet() ? 'Wrong password.' : 'Phone access is not set up on the computer yet.' })
    }
    const token = randomBytes(32).toString('hex')
    const now = Math.floor(Date.now() / 1000)
    writeSessions([...readSessions(), { id: sha(token), device: deviceName(req.headers['user-agent']), at: now, seen: now }])
    reply.header('Set-Cookie', `${COOKIE}=${token}; Path=/; Max-Age=${YEAR}; HttpOnly; Secure; SameSite=Lax`)
    return { ok: true }
  })

  app.post('/api/remote/logout', async (req, reply) => {
    const token = cookieOf(req.headers.cookie)
    if (token) writeSessions(readSessions().filter((s) => s.id !== sha(token)))
    reply.header('Set-Cookie', `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`)
    return { ok: true }
  })

  app.put('/api/remote/password', async (req, reply) => {
    const password = String(req.body?.password ?? '')
    if (password.length < 6) return reply.code(400).send({ error: 'Use at least 6 characters.' })
    setPassword(password)
    return { ok: true }
  })

  // Signs a device out (or every device, without an id): it needs the password again.
  app.post('/api/remote/devices/forget', async (req) => {
    const id = req.body?.id
    writeSessions(id ? readSessions().filter((s) => !s.id.startsWith(id)) : [])
    return { ok: true }
  })

  app.post('/api/remote/keep-running', async (req, reply) => {
    const on = Boolean(req.body?.on)
    if (on && !passwordSet()) return reply.code(400).send({ error: 'Set the phone password first.' })
    if (MODE === 'desktop' && process.platform === 'win32' && on !== (await autostartInstalled())) {
      try {
        await setAutostart(on)
      } catch (err) {
        return reply.code(400).send({ error: err.message })
      }
    }
    setSetting(KEEP_RUNNING_KEY, on ? '1' : '0')
    return { ok: true, autostart: await autostartInstalled() }
  })

  app.post('/api/remote/tailscale/serve', async () => tailscaleServe(port()))
}
