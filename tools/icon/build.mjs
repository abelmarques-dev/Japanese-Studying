// Renders electron/icon/icon.svg into the app's icons: icon.png (512 px: the window icon, and Linux) and icon.ico (16 to 256 px:
// the Windows exe and taskbar). Each size is drawn from the SVG itself, so small sizes stay sharp. Run with Electron (npm run icon).
// The .ico holds PNG images, which Windows reads since Vista.
// Also the phone app's icons in client/public (see manifest.webmanifest): 192 and 512 px, and a "maskable" 512 px one that Android
// cuts to its own shape (circle, squircle…): the drawing sits inside the middle 80% there, on the icon's violet.
import { app, BrowserWindow } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'electron', 'icon')
const publicDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'client', 'public')
const svg = readFileSync(join(dir, 'icon.svg'), 'utf8')
const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256]

function ico(pngs) {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0) // reserved
  header.writeUInt16LE(1, 2) // icon
  header.writeUInt16LE(pngs.length, 4)
  const entries = []
  let offset = 6 + 16 * pngs.length
  for (const { size, data } of pngs) {
    const e = Buffer.alloc(16)
    e.writeUInt8(size >= 256 ? 0 : size, 0) // 0 means 256
    e.writeUInt8(size >= 256 ? 0 : size, 1)
    e.writeUInt8(0, 2) // no palette
    e.writeUInt8(0, 3)
    e.writeUInt16LE(1, 4) // colour planes
    e.writeUInt16LE(32, 6) // bits per pixel
    e.writeUInt32LE(data.length, 8)
    e.writeUInt32LE(offset, 12)
    offset += data.length
    entries.push(e)
  }
  return Buffer.concat([header, ...entries, ...pngs.map((p) => p.data)])
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false })
  await win.loadURL('data:text/html,<html><body></body></html>')
  const render = (size, maskable = false) =>
    win.webContents.executeJavaScript(`new Promise((resolve, reject) => {
      const img = new Image()
      img.onload = () => {
        const c = document.createElement('canvas')
        c.width = c.height = ${size}
        const g = c.getContext('2d')
        g.imageSmoothingQuality = 'high'
        if (${maskable}) {
          g.fillStyle = '#e05a5a'
          g.fillRect(0, 0, ${size}, ${size})
          g.drawImage(img, ${size} * 0.05, ${size} * 0.05, ${size} * 0.9, ${size} * 0.9)
        } else g.drawImage(img, 0, 0, ${size}, ${size})
        resolve(c.toDataURL('image/png').split(',')[1])
      }
      img.onerror = () => reject(new Error('the SVG did not load'))
      img.src = 'data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}'
    })`)
  try {
    writeFileSync(join(dir, 'icon.png'), Buffer.from(await render(512), 'base64'))
    const pngs = []
    for (const size of ICO_SIZES) pngs.push({ size, data: Buffer.from(await render(size), 'base64') })
    writeFileSync(join(dir, 'icon.ico'), ico(pngs))
    console.log(`Wrote icon.png and icon.ico (${ICO_SIZES.join(', ')} px) in ${dir}`)
    writeFileSync(join(publicDir, 'icon-192.png'), Buffer.from(await render(192), 'base64'))
    writeFileSync(join(publicDir, 'icon-512.png'), Buffer.from(await render(512), 'base64'))
    writeFileSync(join(publicDir, 'icon-maskable-512.png'), Buffer.from(await render(512, true), 'base64'))
    console.log(`Wrote the phone app's icons in ${publicDir}`)
  } catch (err) {
    console.error(err)
    process.exitCode = 1
  }
  app.quit()
})
