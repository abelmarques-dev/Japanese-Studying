import { app, BrowserWindow, Menu, shell } from 'electron'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const TITLE = 'Japanese Studying'
const ICON = join(root, 'electron', 'icon', 'icon.png')

// Its own taskbar identity, so Windows never groups or pins it together with the other Electron apps (e.g. the Chatroom).
if (process.platform === 'win32') app.setAppUserModelId('com.abel.japanese-studying')

let url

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

function buildMenu() {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { label: 'File', submenu: [{ label: 'New Window', accelerator: 'CmdOrCtrl+N', click: openWindow }, { type: 'separator' }, { role: 'quit' }] },
      { role: 'editMenu' },
      {
        label: 'View',
        submenu: [{ role: 'reload' }, { role: 'togglefullscreen' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'toggleDevTools' }],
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
  // Not a top-level await: Electron won't emit 'ready' until this module finishes loading.
  app.whenReady().then(async () => {
    // Must be set before the server module is imported: it reads these at load time.
    process.env.JPSTUDY_DATA_DIR = join(app.getPath('userData'), 'data')
    process.env.JPSTUDY_CLIENT_DIR = join(root, 'client', 'dist')
    // A fixed port so the address (and with it what the page remembers) stays the same; any free port if it is taken.
    process.env.JPSTUDY_PORT = '47621'
    process.env.JPSTUDY_PORT_FALLBACK = '1'
    const { port } = await import('../server/src/index.js')
    url = `http://127.0.0.1:${port}/`
    buildMenu()
    openWindow()
  })
}
