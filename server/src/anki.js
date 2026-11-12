// Anki, through the AnkiConnect add-on (code 2055492159), which listens on http://127.0.0.1:8765 while Anki is open.
//
// Reading is free. Writing never happens directly: Claude files a *proposal*, the learner reviews it in the app and approves all or
// part of it, and only then: 1) back up (every affected deck exported as .apkg with scheduling, plus a JSON snapshot of the notes),
// 2) apply, 3) sync with AnkiWeb. If the backup fails, nothing is applied. Applied proposals can be undone.

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { dataDir, db, getSetting, setSetting } from './db.js'

const ANKI_URL = process.env.JPSTUDY_ANKI_URL || 'http://127.0.0.1:8765'
export const backupsDir = join(dataDir, 'backups', 'anki')

export class AnkiError extends Error {}

// AnkiConnect drops connections when several requests arrive at once, so every request waits for the one before it.
// When Anki is closed, it is opened automatically (once; requests made meanwhile wait for it) and the request is tried again.
let queue = Promise.resolve()
export function anki(action, params = {}, timeoutMs = 30000) {
  const run = queue.then(async () => {
    try {
      return await ankiNow(action, params, timeoutMs)
    } catch (err) {
      if (!(err instanceof NotRunning) || !findAnki()) throw err
      // The background server (for the phone) has no screen to open Anki on.
      if (process.env.JPSTUDY_MODE === 'background') throw new AnkiError('Anki is not open on the computer. Open it there (with AnkiConnect), then try again.')
      await launch()
      return ankiNow(action, params, timeoutMs)
    }
  })
  queue = run.catch(() => {})
  return run
}

class NotRunning extends AnkiError {}

async function ankiNow(action, params, timeoutMs) {
  let res
  try {
    res = await fetch(ANKI_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ action, version: 6, params }),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch {
    throw new NotRunning('Anki is not reachable. Open Anki (with the AnkiConnect add-on installed) and try again.')
  }
  const data = await res.json()
  if (data.error) throw new AnkiError(`Anki: ${data.error}`)
  return data.result
}

// ---------- Status, launching, syncing ----------

/** Whether Anki is open right now. Never opens it (it bypasses the queue, so it also works while a request is opening Anki). */
export async function status() {
  try {
    const version = await ankiNow('version', {}, 3000)
    const profile = await ankiNow('getActiveProfile', {}, 3000).catch(() => null)
    return { connected: true, version, profile, lastSync: lastSync() }
  } catch (err) {
    return { connected: false, error: err.message, canLaunch: !!findAnki(), lastSync: lastSync() }
  }
}

function findAnki() {
  const candidates =
    process.platform === 'win32'
      ? [join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Anki', 'anki.exe'), join(process.env.ProgramFiles ?? 'C:/Program Files', 'Anki', 'anki.exe')]
      : ['/usr/bin/anki', '/usr/local/bin/anki', join(homedir(), '.local', 'bin', 'anki')]
  return process.env.JPSTUDY_ANKI_PATH || candidates.find((p) => existsSync(p)) || null
}

/** Starts Anki (unless it's already open or being opened) and waits, up to ~45 s, until AnkiConnect answers. */
let launching = null
export function launch() {
  launching ??= (async () => {
    try {
      if ((await status()).connected) return status()
      const exe = findAnki()
      if (!exe) throw new AnkiError('Anki was not found. Start it yourself, or set JPSTUDY_ANKI_PATH.')
      // JPSTUDY_ANKI_ARGS (a JSON list) is for tests, which start a fake AnkiConnect in Anki's place.
      const args = process.env.JPSTUDY_ANKI_ARGS ? JSON.parse(process.env.JPSTUDY_ANKI_ARGS) : []
      // Started from the home folder, not the app's: Anki would keep that folder in use, and the app couldn't be rebuilt.
      spawn(exe, args, { detached: true, stdio: 'ignore', cwd: homedir() }).unref()
      for (let i = 0; i < 45; i++) {
        await new Promise((r) => setTimeout(r, 1000))
        if ((await status()).connected) {
          // AnkiConnect answers as soon as the add-on loads; give the collection a moment to finish opening.
          await new Promise((r) => setTimeout(r, 1500))
          return status()
        }
      }
      throw new AnkiError('Anki was started but AnkiConnect did not answer. Is the add-on installed and enabled?')
    } finally {
      launching = null
    }
  })()
  return launching
}

const lastSync = () => {
  try {
    return JSON.parse(getSetting('anki.lastSync', 'null'))
  } catch {
    return null
  }
}

/** Syncs with AnkiWeb (as Anki's own Sync button would). Never throws: the outcome is returned and remembered. */
export async function sync() {
  let result
  try {
    await anki('sync', {}, 120000)
    result = { ok: true, at: Date.now() }
  } catch (err) {
    result = { ok: false, at: Date.now(), error: err.message }
  }
  setSetting('anki.lastSync', JSON.stringify(result))
  return result
}

// ---------- Reading ----------

export async function decks() {
  const ids = await anki('deckNamesAndIds')
  const names = Object.keys(ids)
  // One getDeckStats per deck, bundled in a single 'multi' request: Anki refuses counts for some decks (e.g. a hidden, empty
  // "Default"), and asking for all decks in one getDeckStats would fail as a whole.
  const replies = names.length ? await anki('multi', { actions: names.map((d) => ({ action: 'getDeckStats', params: { decks: [d] } })) }) : []
  const stats = Object.assign({}, ...replies.map((r) => (r && typeof r === 'object' && !r.error ? (r.result ?? r) : {})))
  return names
    .map((name) => {
      const s = stats[ids[name]] ?? {}
      return { id: ids[name], name, new: s.new_count ?? 0, learning: s.learn_count ?? 0, review: s.review_count ?? 0, total: s.total_in_deck ?? 0 }
    })
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
}

export async function noteTypes() {
  const names = await anki('modelNames')
  return Promise.all(names.map(async (name) => ({ name, fields: await anki('modelFieldNames', { modelName: name }) })))
}

/** Notes with their fields, tags, and the deck(s) their cards are in. */
export async function notesInfo(noteIds) {
  if (!noteIds.length) return []
  const notes = await anki('notesInfo', { notes: noteIds })
  const cardIds = notes.flatMap((n) => n.cards ?? [])
  const cards = cardIds.length ? await anki('cardsInfo', { cards: cardIds }) : []
  const deckOf = new Map(cards.map((c) => [c.cardId, c.deckName]))
  return notes
    .filter((n) => n.noteId)
    .map((n) => ({
      id: n.noteId,
      noteType: n.modelName,
      fields: Object.fromEntries(Object.entries(n.fields).sort((a, b) => a[1].order - b[1].order).map(([k, v]) => [k, v.value])),
      tags: n.tags,
      decks: [...new Set((n.cards ?? []).map((c) => deckOf.get(c)).filter(Boolean))],
      cards: n.cards ?? [],
    }))
}

export async function findNotes(query, limit = 50) {
  const ids = await anki('findNotes', { query })
  return { total: ids.length, notes: await notesInfo(ids.slice(0, limit)) }
}

/** Review statistics for the cards matching a search: how well they're known. */
export async function cardStats(query, limit = 25) {
  const ids = await anki('findCards', { query })
  if (!ids.length) return { total: 0 }
  const cards = []
  for (let i = 0; i < ids.length; i += 500) cards.push(...(await anki('cardsInfo', { cards: ids.slice(i, i + 500) })))
  const fieldText = (c) =>
    Object.entries(c.fields ?? {})
      .sort((a, b) => a[1].order - b[1].order)
      .map(([k, v]) => `${k}: ${strip(v.value)}`)
      .join(' | ')
  const byType = { new: 0, learning: 0, review: 0, relearning: 0 }
  for (const c of cards) byType[['new', 'learning', 'review', 'relearning'][c.type] ?? 'new']++
  const suspended = cards.filter((c) => c.queue === -1).length
  const studied = cards.filter((c) => c.reps > 0)
  const weakest = [...studied]
    .sort((a, b) => b.lapses - a.lapses || a.factor - b.factor)
    .slice(0, limit)
    .map((c) => ({ noteId: c.note, deck: c.deckName, card: fieldText(c).slice(0, 200), lapses: c.lapses, reviews: c.reps, intervalDays: c.interval, ease: c.factor / 10 }))
  return {
    total: cards.length,
    byType,
    suspended,
    averageIntervalDays: studied.length ? Math.round(studied.reduce((n, c) => n + Math.max(c.interval, 0), 0) / studied.length) : 0,
    totalLapses: cards.reduce((n, c) => n + c.lapses, 0),
    weakest,
  }
}

export const strip = (html) =>
  String(html ?? '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim()

// ---------- Proposals ----------
// A change is one of:
//   { type: 'add_note', deck, noteType, fields: {..}, tags: [..] }
//   { type: 'update_note', noteId, fields?: {..only the fields that change..}, tags?: [..the full new tag list..] }
//   { type: 'delete_note', noteId }
//   { type: 'move_note', noteId, deck }
//   { type: 'create_deck', deck }
// Each also gets: approved (bool), and after applying: result { ok, error?, noteId? }.

const TYPES = ['add_note', 'update_note', 'delete_note', 'move_note', 'create_deck']

function rowToProposal(r) {
  return {
    id: r.id,
    chatId: r.chat_id,
    summary: r.summary,
    changes: JSON.parse(r.changes),
    before: JSON.parse(r.before),
    status: r.status,
    backupDir: r.backup_dir,
    log: r.log ? JSON.parse(r.log) : [],
    createdAt: r.created_at,
    decidedAt: r.decided_at,
  }
}

export const getProposal = (id) => {
  const r = db.prepare('SELECT * FROM anki_proposals WHERE id = ?').get(id)
  return r ? rowToProposal(r) : null
}

export function listProposals({ chatId = null, limit = 50 } = {}) {
  const rows = chatId
    ? db.prepare('SELECT * FROM anki_proposals WHERE chat_id = ? ORDER BY id DESC LIMIT ?').all(chatId, limit)
    : db.prepare('SELECT * FROM anki_proposals ORDER BY id DESC LIMIT ?').all(limit)
  return rows.map(rowToProposal)
}

export const pendingCount = () => db.prepare("SELECT COUNT(*) AS n FROM anki_proposals WHERE status = 'pending'").get().n

/**
 * Checks Claude's proposed changes against the collection and stores them for review. Returns { id, problems }: changes with
 * problems (unknown note, deck name typo, missing field…) are rejected with an explanation so Claude can fix them.
 */
export async function propose({ summary, changes, chatId = null }) {
  if (!Array.isArray(changes) || !changes.length) throw new AnkiError('No changes given.')
  if (changes.length > 200) throw new AnkiError('Too many changes in one proposal (200 at most). Split it up.')
  const [deckNames, types] = await Promise.all([anki('deckNames'), noteTypes()])
  const fieldsOf = new Map(types.map((t) => [t.name, t.fields]))
  const creating = new Set(changes.filter((c) => c?.type === 'create_deck').map((c) => c.deck))
  const deckOk = (d) => deckNames.includes(d) || creating.has(d)

  const noteIds = [...new Set(changes.filter((c) => c && c.noteId != null).map((c) => Number(c.noteId)))]
  const notes = await notesInfo(noteIds)
  const noteById = new Map(notes.map((n) => [n.id, n]))

  const problems = []
  const clean = []
  changes.forEach((c, i) => {
    const bad = (msg) => problems.push(`Change ${i + 1} (${c?.type ?? '?'}): ${msg}`)
    if (!c || !TYPES.includes(c.type)) return bad(`type must be one of ${TYPES.join(', ')}.`)
    if (c.type === 'create_deck') {
      if (!c.deck?.trim()) return bad('deck name is missing.')
      if (deckNames.includes(c.deck)) return bad(`deck "${c.deck}" already exists.`)
      return clean.push({ type: c.type, deck: c.deck.trim() })
    }
    if (c.type === 'add_note') {
      if (!deckOk(c.deck)) return bad(`there is no deck named "${c.deck}" (create it with create_deck, or check the exact name).`)
      const fields = fieldsOf.get(c.noteType)
      if (!fields) return bad(`there is no note type "${c.noteType}". Types: ${[...fieldsOf.keys()].join(', ')}.`)
      const unknown = Object.keys(c.fields ?? {}).filter((f) => !fields.includes(f))
      if (unknown.length) return bad(`note type "${c.noteType}" has no field(s) ${unknown.join(', ')}; its fields are ${fields.join(', ')}.`)
      if (!String(c.fields?.[fields[0]] ?? '').trim()) return bad(`the first field (${fields[0]}) must not be empty.`)
      return clean.push({ type: c.type, deck: c.deck, noteType: c.noteType, fields: c.fields, tags: Array.isArray(c.tags) ? c.tags : [] })
    }
    const note = noteById.get(Number(c.noteId))
    if (!note) return bad(`there is no note with id ${c.noteId}.`)
    if (c.type === 'update_note') {
      const unknown = Object.keys(c.fields ?? {}).filter((f) => !(f in note.fields))
      if (unknown.length) return bad(`this note has no field(s) ${unknown.join(', ')}; its fields are ${Object.keys(note.fields).join(', ')}.`)
      if (!c.fields && !Array.isArray(c.tags)) return bad('nothing to change (give fields and/or tags).')
      return clean.push({ type: c.type, noteId: note.id, ...(c.fields ? { fields: c.fields } : {}), ...(Array.isArray(c.tags) ? { tags: c.tags } : {}) })
    }
    if (c.type === 'move_note') {
      if (!deckOk(c.deck)) return bad(`there is no deck named "${c.deck}".`)
      return clean.push({ type: c.type, noteId: note.id, deck: c.deck })
    }
    if (c.type === 'delete_note') return clean.push({ type: c.type, noteId: note.id })
  })

  // Adding duplicates is almost always a mistake: Anki's own duplicate check (same first field, same note type).
  const adds = clean.filter((c) => c.type === 'add_note' && deckNames.includes(c.deck))
  if (adds.length) {
    try {
      const checks = await anki('canAddNotesWithErrorDetail', {
        notes: adds.map((c) => ({ deckName: c.deck, modelName: c.noteType, fields: c.fields, tags: c.tags })),
      })
      checks.forEach((r, i) => {
        if (!r.canAdd) adds[i].warning = `Anki says: ${r.error}`
      })
    } catch {
      // older AnkiConnect without this action: no warning
    }
  }

  if (!clean.length) return { id: null, problems }
  const before = { notes: Object.fromEntries(notes.map((n) => [n.id, n])) }
  const { lastInsertRowid } = db
    .prepare('INSERT INTO anki_proposals (chat_id, summary, changes, before) VALUES (?, ?, ?, ?)')
    // A change Anki flags (e.g. a duplicate) starts unticked.
    .run(chatId, String(summary || 'Anki changes').slice(0, 300), JSON.stringify(clean.map((c) => ({ ...c, approved: !c.warning }))), JSON.stringify(before))
  return { id: Number(lastInsertRowid), problems }
}

export function reject(id) {
  const p = getProposal(id)
  if (!p) throw new AnkiError('No such proposal.')
  if (p.status !== 'pending') throw new AnkiError(`This proposal is already ${p.status}.`)
  db.prepare("UPDATE anki_proposals SET status = 'rejected', decided_at = unixepoch() WHERE id = ?").run(id)
  return getProposal(id)
}

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
const safeName = (s) => s.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 80)

/** Exports every given deck (with scheduling) and saves a JSON snapshot of the given notes. Throws if any export fails. */
async function backup(label, deckNames, noteIds) {
  const dir = join(backupsDir, `${stamp()}-${label}`)
  mkdirSync(dir, { recursive: true })
  const notes = await notesInfo(noteIds)
  writeFileSync(join(dir, 'notes.json'), JSON.stringify({ when: new Date().toISOString(), notes }, null, 1), 'utf8')
  const existing = new Set(await anki('deckNames'))
  const exported = []
  for (const deck of [...new Set(deckNames)].filter((d) => existing.has(d))) {
    const file = join(dir, `${safeName(deck)}.apkg`)
    const ok = await anki('exportPackage', { deck, path: file, includeSched: true }, 300000)
    if (!ok || !existsSync(file)) throw new AnkiError(`The backup of deck "${deck}" failed, so nothing was changed.`)
    exported.push({ deck, file })
  }
  writeFileSync(join(dir, 'decks.json'), JSON.stringify(exported, null, 1), 'utf8')
  return { dir, exported, notes }
}

/** The decks a set of changes touches (to back them up). */
function affectedDecks(changes, notesNow) {
  const decks = new Set()
  for (const c of changes) {
    if (c.deck) decks.add(c.deck)
    if (c.noteId) for (const d of notesNow.get(c.noteId)?.decks ?? []) decks.add(d)
  }
  return [...decks]
}

/**
 * Applies the approved changes of a pending proposal. `edits` (optional) lets the learner change things first:
 * { [changeIndex]: { approved?, fields?, tags?, deck? } }. Backup first; sync after.
 */
export async function apply(id, edits = {}) {
  const p = getProposal(id)
  if (!p) throw new AnkiError('No such proposal.')
  if (p.status !== 'pending') throw new AnkiError(`This proposal is already ${p.status}.`)
  const changes = p.changes.map((c, i) => {
    const e = edits[i] ?? {}
    return {
      ...c,
      approved: e.approved ?? c.approved,
      ...(e.fields && (c.type === 'add_note' || c.type === 'update_note') ? { fields: e.fields } : {}),
      ...(Array.isArray(e.tags) && (c.type === 'add_note' || c.type === 'update_note') ? { tags: e.tags } : {}),
    }
  })
  const chosen = changes.filter((c) => c.approved)
  if (!chosen.length) throw new AnkiError('No changes are approved.')

  // 1) Backup. Anything that fails here stops everything.
  const noteIds = [...new Set(chosen.filter((c) => c.noteId).map((c) => c.noteId))]
  const notesNow = new Map((await notesInfo(noteIds)).map((n) => [n.id, n]))
  const { dir } = await backup(`proposal-${id}`, affectedDecks(chosen, notesNow), noteIds)
  db.prepare('UPDATE anki_proposals SET backup_dir = ? WHERE id = ?').run(dir, id)

  // 2) Apply in order: decks first, so new notes can go into them.
  const order = (c) => (c.type === 'create_deck' ? 0 : 1)
  const log = []
  for (const c of [...chosen].sort((a, b) => order(a) - order(b))) {
    try {
      c.result = await applyOne(c, notesNow)
      log.push(`✓ ${describe(c)}`)
    } catch (err) {
      c.result = { ok: false, error: err.message }
      log.push(`✗ ${describe(c)}: ${err.message}`)
    }
  }
  const failed = chosen.filter((c) => !c.result?.ok).length
  const statusNow = failed === 0 ? 'applied' : failed === chosen.length ? 'failed' : 'partial'

  // 3) Sync, so other devices get the changes.
  const synced = failed === chosen.length ? null : await sync()
  if (synced) log.push(synced.ok ? '✓ Synced with AnkiWeb' : `⚠ Sync failed: ${synced.error}`)

  db.prepare('UPDATE anki_proposals SET status = ?, changes = ?, log = ?, decided_at = unixepoch() WHERE id = ?').run(
    statusNow,
    JSON.stringify(changes),
    JSON.stringify(log),
    id,
  )
  return getProposal(id)
}

async function applyOne(c, notesNow) {
  switch (c.type) {
    case 'create_deck':
      await anki('createDeck', { deck: c.deck })
      return { ok: true }
    case 'add_note': {
      const noteId = await anki('addNote', { note: { deckName: c.deck, modelName: c.noteType, fields: c.fields, tags: c.tags ?? [] } })
      return { ok: true, noteId }
    }
    case 'update_note': {
      if (c.fields) await anki('updateNoteFields', { note: { id: c.noteId, fields: c.fields } })
      if (c.tags) await anki('updateNoteTags', { note: c.noteId, tags: c.tags })
      return { ok: true }
    }
    case 'move_note': {
      const note = notesNow.get(c.noteId)
      if (!note) throw new Error('the note no longer exists')
      // Remember where each card was, for undo.
      const cards = await anki('cardsInfo', { cards: note.cards })
      await anki('changeDeck', { cards: note.cards, deck: c.deck })
      return { ok: true, from: cards.map((x) => ({ card: x.cardId, deck: x.deckName })) }
    }
    case 'delete_note':
      if (!notesNow.get(c.noteId)) throw new Error('the note no longer exists')
      await anki('deleteNotes', { notes: [c.noteId] })
      return { ok: true }
  }
  throw new Error(`unknown change ${c.type}`)
}

export function describe(c, before = {}) {
  const front = (n) => (n ? strip(Object.values(n.fields)[0]).slice(0, 40) : '')
  switch (c.type) {
    case 'create_deck':
      return `Create deck "${c.deck}"`
    case 'add_note':
      return `Add "${strip(Object.values(c.fields)[0]).slice(0, 40)}" to "${c.deck}"`
    case 'update_note':
      return `Edit note ${c.noteId}${before[c.noteId] ? ` ("${front(before[c.noteId])}")` : ''}`
    case 'move_note':
      return `Move note ${c.noteId} to "${c.deck}"`
    case 'delete_note':
      return `Delete note ${c.noteId}${before[c.noteId] ? ` ("${front(before[c.noteId])}")` : ''}`
  }
  return c.type
}

/**
 * Reverses an applied proposal: removes added notes, restores edited fields and tags, moves cards back, re-imports deleted notes
 * from the backup (.apkg, which keeps their review history), and removes created decks if they are empty. Backs up first.
 */
export async function undo(id) {
  const p = getProposal(id)
  if (!p) throw new AnkiError('No such proposal.')
  if (!['applied', 'partial'].includes(p.status)) throw new AnkiError(`Only applied proposals can be undone (this one is ${p.status}).`)
  const done = p.changes.filter((c) => c.approved && c.result?.ok)
  const noteIds = [...new Set(done.flatMap((c) => [c.noteId, c.result?.noteId]).filter(Boolean))]
  const notesNow = new Map((await notesInfo(noteIds)).map((n) => [n.id, n]))
  const decks = new Set(affectedDecks(done, notesNow))
  for (const c of done) for (const m of c.result?.from ?? []) decks.add(m.deck)
  await backup(`undo-${id}`, [...decks], noteIds)

  const log = []
  const step = async (label, fn) => {
    try {
      await fn()
      log.push(`✓ Undo: ${label}`)
    } catch (err) {
      log.push(`✗ Undo: ${label}: ${err.message}`)
    }
  }
  // Reverse order: notes first, decks last.
  for (const c of [...done].reverse().sort((a, b) => (a.type === 'create_deck') - (b.type === 'create_deck'))) {
    const was = p.before.notes?.[c.noteId]
    if (c.type === 'add_note') await step(describe(c), () => anki('deleteNotes', { notes: [c.result.noteId] }))
    if (c.type === 'update_note' && was)
      await step(describe(c, p.before.notes), async () => {
        if (c.fields) await anki('updateNoteFields', { note: { id: c.noteId, fields: Object.fromEntries(Object.keys(c.fields).map((f) => [f, was.fields[f] ?? ''])) } })
        if (c.tags) await anki('updateNoteTags', { note: c.noteId, tags: was.tags })
      })
    if (c.type === 'move_note')
      await step(describe(c), async () => {
        const byDeck = new Map()
        for (const m of c.result.from ?? []) byDeck.set(m.deck, [...(byDeck.get(m.deck) ?? []), m.card])
        for (const [deck, cards] of byDeck) await anki('changeDeck', { cards, deck })
      })
    if (c.type === 'create_deck')
      await step(describe(c), async () => {
        const left = await anki('findCards', { query: `"deck:${c.deck.replace(/"/g, '\\"')}"` })
        if (left.length) throw new Error(`the deck still has ${left.length} card(s), so it was kept`)
        await anki('deleteDecks', { decks: [c.deck], cardsToo: true })
      })
  }
  // Deleted notes come back from the proposal's own backup, with their review history.
  if (done.some((c) => c.type === 'delete_note')) {
    await step('restore deleted notes from the backup', async () => {
      const files = p.backupDir && existsSync(p.backupDir) ? readdirSync(p.backupDir).filter((f) => f.endsWith('.apkg')) : []
      if (!files.length) throw new Error('the backup has no deck files')
      for (const f of files) await anki('importPackage', { path: join(p.backupDir, f) }, 300000)
    })
  }
  const synced = await sync()
  log.push(synced.ok ? '✓ Synced with AnkiWeb' : `⚠ Sync failed: ${synced.error}`)
  db.prepare("UPDATE anki_proposals SET status = 'undone', log = ? WHERE id = ?").run(JSON.stringify([...p.log, ...log]), id)
  return getProposal(id)
}
