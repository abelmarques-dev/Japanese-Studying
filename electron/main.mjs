import { app, BrowserWindow, Menu, session, shell } from 'electron'
import { spawn } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const TITLE = 'Japanese Studying'
const ICON = join(root, 'electron', 'icon', 'icon.png')
const PORT = 47621
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// Started from its shortcut, the app's current folder is the release folder, and every program it starts (Anki, Claude Code…) would
// inherit it and keep that folder in use, so it can't be replaced by a rebuild ("EBUSY … rmdir"). Work from the home folder instead.
try {
  process.chdir(homedir())
} catch {
  // stays where it is
}

// Its own taskbar identity, so Windows never groups or pins it together with the other Electron apps (e.g. the Chatroom).
const APP_ID = 'com.abel.japanese-studying'
if (process.platform === 'win32') app.setAppUserModelId(APP_ID)

/**
 * Windows puts a window on the same taskbar button as a pinned shortcut only when both carry the same app ID. A shortcut made by
 * hand (or pinned from one) has none, so clicking the pin opened a second button. Each start, every shortcut to this app on the
 * desktop, the taskbar and the Start menu gets the app's ID.
 */
function fixShortcuts() {
  if (process.platform !== 'win32' || !app.isPackaged) return
  const exe = process.execPath.toLowerCase()
  const appData = app.getPath('appData')
  const places = [
    app.getPath('desktop'),
    join(appData, 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar'),
    join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
  ]
  for (const dir of places) {
    let names = []
    try {
      names = readdirSync(dir).filter((n) => n.toLowerCase().endsWith('.lnk'))
    } catch {
      continue
    }
    for (const name of names) {
      const path = join(dir, name)
      try {
        const link = shell.readShortcutLink(path)
        if (link.target?.toLowerCase() === exe && link.appUserModelId !== APP_ID) shell.writeShortcutLink(path, 'update', { appUserModelId: APP_ID })
      } catch {
        // not a readable shortcut
      }
    }
  }
}

let url
// How many Claude jobs (replies, test corrections) are running in this app's server; set once the server is loaded.
let busyNow = () => 0
// File › Quit completely: no background server afterwards (see the will-quit handler).
let quitCompletely = false

/** Who answers on the app's port: null (nobody), 'other' (another program) or this app's server ({ mode }). */
async function whoHasPort() {
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/api/app/identity`, { signal: AbortSignal.timeout(2000) })
    const data = await res.json().catch(() => null)
    return data?.app === 'japanese-studying' ? data : 'other'
  } catch (err) {
    return err?.name === 'TimeoutError' ? 'other' : null
  }
}

/**
 * The background server (electron/background.mjs, for the phone) may be running: it is asked to stop, after Claude finishes anything
 * it is writing or grading, so this window runs the server itself. One server at a time ever uses the data.
 */
async function takeOverFromBackground() {
  let waitWindow = null
  for (let i = 0; i < 1500; i++) {
    const who = await whoHasPort()
    if (who === null || who === 'other') break
    if (who.mode === 'background') {
      const r = await fetch(`http://127.0.0.1:${PORT}/api/app/handover`, { method: 'POST' }).then((x) => x.json()).catch(() => null)
      if (r?.waiting && !waitWindow) {
        waitWindow = new BrowserWindow({ width: 440, height: 160, title: TITLE, icon: ICON, resizable: false, minimizable: false, autoHideMenuBar: true, backgroundColor: '#16171c' })
        waitWindow.loadURL(
          `data:text/html;charset=utf-8,${encodeURIComponent('<body style="font:15px system-ui;padding:24px;background:#16171c;color:#e6e6ea">Claude is finishing something started from the phone. The app opens as soon as it is done…</body>')}`,
        )
      }
    }
    await sleep(400)
  }
  waitWindow?.destroy()
}

/** Starts the server without a window (for the phone): it waits for this process to let go of the port. */
function startBackground() {
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  spawn(process.execPath, [join(root, 'electron', 'background.mjs')], { env, detached: true, stdio: 'ignore', windowsHide: true }).unref()
}

function openWindow() {
  const win = new BrowserWindow({ width: 1200, height: 820, minWidth: 800, minHeight: 500, title: TITLE, icon: ICON, backgroundColor: '#16171c' })
  // Never navigate away from the app; open links in the real browser.
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^https?:/.test(target)) shell.openExternal(target)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, target) => {
    if (!target.startsWith(url)) {
      e.preventDefault()
      if (/^https?:/.test(target)) shell.openExternal(target)
    }
  })
  win.loadURL(url)
  return win
}

// Opens a page of the app (the page listens for this event; see App.tsx).
function showPage(page) {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  win?.webContents.executeJavaScript(`window.dispatchEvent(new CustomEvent('app:page', { detail: ${JSON.stringify(page)} }))`)
}

function buildMenu() {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: 'File',
        submenu: [
          { label: 'New Window', accelerator: 'CmdOrCtrl+N', click: openWindow },
          { label: 'Phone access…', click: () => showPage('settings') },
          { type: 'separator' },
          { role: 'quit' },
          {
            label: 'Quit completely (also for the phone)',
            click: () => {
              quitCompletely = true
              app.quit()
            },
          },
        ],
      },
      { role: 'editMenu' },
      {
        label: 'View',
        submenu: [{ role: 'reload' }, { role: 'togglefullscreen' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'toggleDevTools' }],
      },
      {
        label: 'Help',
        submenu: [
          { label: 'What every button does', accelerator: 'F1', click: () => showPage('help') },
          { type: 'separator' },
          { label: 'Debug…', click: () => showPage('debug') },
        ],
      },
    ]),
  )
}

// A second launch just opens another window in the running app.
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => url && openWindow())
  app.on('window-all-closed', () => app.quit())
  // Closing the window (or quitting) while Claude is writing a reply or correcting a test: the app keeps running without a window
  // until that is finished and saved, then quits (and, with "Keep running for the phone" on, the background server takes over).
  // Opening the app again meanwhile just shows a window again.
  let finished = false
  app.on('before-quit', (e) => {
    if (finished || busyNow() === 0) return
    e.preventDefault()
    for (const w of BrowserWindow.getAllWindows()) w.destroy()
    const wait = setInterval(() => {
      if (BrowserWindow.getAllWindows().length) return clearInterval(wait) // opened again: no longer quitting
      if (busyNow() > 0) return
      clearInterval(wait)
      finished = true
      app.quit()
    }, 1000)
  })
  // Not a top-level await: Electron won't emit 'ready' until this module finishes loading.
  app.whenReady().then(async () => {
    // Must be set before the server module is imported: it reads these at load time.
    process.env.JPSTUDY_DATA_DIR = join(app.getPath('userData'), 'data')
    process.env.JPSTUDY_CLIENT_DIR = join(root, 'client', 'dist')
    // A fixed port so the address (and with it what the page remembers) stays the same; any free port if it is taken.
    process.env.JPSTUDY_PORT = String(PORT)
    process.env.JPSTUDY_PORT_FALLBACK = '1'
    process.env.JPSTUDY_PORT_WAIT = '1'
    process.env.JPSTUDY_MODE = 'desktop'
    // The microphone (speaking practice) is the only permission the app's own page may have; anything else is refused.
    session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => callback(permission === 'media' && wc.getURL().startsWith('http://127.0.0.1:')))
    session.defaultSession.setPermissionCheckHandler((wc, permission) => permission === 'media' && !!wc?.getURL().startsWith('http://127.0.0.1:'))
    await takeOverFromBackground()
    const { port } = await import('../server/src/index.js')
    url = `http://127.0.0.1:${port}/`
    const { activeReplies } = await import('../server/src/chat.js')
    const { gradingCount } = await import('../server/src/tests.js')
    busyNow = () => activeReplies() + gradingCount()
    // With "Keep running for the phone" on (Settings › Phone access), closing the window leaves the server running in the background.
    const { keepRunning } = await import('../server/src/remote.js')
    app.on('will-quit', () => {
      if (!quitCompletely && app.isPackaged && keepRunning()) startBackground()
    })
    buildMenu()
    openWindow()
    fixShortcuts()
  })
}
