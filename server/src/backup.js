import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { dataDir, db } from './db.js'

// Chats, tests, mistakes, the library index and settings live in one database file that nothing else backs up. Once a day (at start, and
// checked every few hours while the app stays open) a complete copy goes to data/backups/db/study-YYYY-MM-DD.db; the newest
// KEEP copies are kept. VACUUM INTO writes a consistent copy even while the app is using the database.

export const backupDir = join(dataDir, 'backups', 'db')
const KEEP = 14
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000
const NAME = /^study-\d{4}-\d{2}-\d{2}\.db$/

const today = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Makes today's copy if there is none yet, then removes the oldest beyond KEEP. Never throws: a failed backup must not stop the app. */
export function backupNow() {
  try {
    mkdirSync(backupDir, { recursive: true })
    const file = join(backupDir, `study-${today()}.db`)
    if (!existsSync(file)) db.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`)
    const copies = readdirSync(backupDir).filter((f) => NAME.test(f)).sort() // the date in the name sorts oldest first
    for (const old of copies.slice(0, Math.max(0, copies.length - KEEP))) rmSync(join(backupDir, old), { force: true })
    return file
  } catch (err) {
    console.error('Backup failed:', err)
    return null
  }
}

export function startBackups() {
  backupNow()
  setInterval(backupNow, CHECK_EVERY_MS).unref()
}

/** The backups kept, newest first. */
export function listBackups() {
  if (!existsSync(backupDir)) return []
  return readdirSync(backupDir)
    .filter((f) => NAME.test(f))
    .sort()
    .reverse()
    .map((f) => ({ file: f, path: join(backupDir, f), size: statSync(join(backupDir, f)).size }))
}
