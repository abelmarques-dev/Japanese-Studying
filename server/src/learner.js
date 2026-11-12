// What the app knows about the learner, so every chat, test and exercise is pitched at their level:
// - the profile: their current Genki lesson and notes Claude keeps (covered grammar, recurring mistakes, goals, preferences);
// - their mistakes: every wrong answer from tests and exercises, to turn into Anki cards or follow-up practice.
// Both are put in front of Claude on every reply (see chat.js), and both can be seen and edited on the Progress page.

import { db, getSetting, setSetting } from './db.js'

// ---------- Profile ----------

export function getProfile() {
  return {
    lesson: getSetting('learner.lesson', ''),
    notes: getSetting('learner.notes', ''),
    updatedAt: Number(getSetting('learner.updatedAt', '0')) || null,
  }
}

export function saveProfile({ lesson, notes }) {
  if (lesson !== undefined) setSetting('learner.lesson', String(lesson).trim().slice(0, 60))
  if (notes !== undefined) setSetting('learner.notes', String(notes).trim().slice(0, 6000))
  setSetting('learner.updatedAt', String(Date.now()))
  return getProfile()
}

// ---------- Mistakes ----------

const toMistake = (r) => ({
  id: r.id,
  testId: r.test_id,
  testTitle: r.test_title ?? null,
  questionId: r.question_id,
  sectionType: r.section_type,
  topic: r.topic,
  prompt: r.prompt,
  given: r.given,
  correct: r.correct,
  note: r.note,
  status: r.status,
  createdAt: r.created_at,
})

/** Records (or updates) the mistake for one question. A later correct answer to the same question marks it known. */
export function recordResult({ testId, questionId, sectionType, topic, prompt, given, correct, note, wasCorrect }) {
  if (wasCorrect) {
    db.prepare("UPDATE mistakes SET status = 'known' WHERE test_id = ? AND question_id = ? AND status = 'open'").run(testId, questionId)
    return
  }
  db.prepare(
    `INSERT INTO mistakes (test_id, question_id, section_type, topic, prompt, given, correct, note)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (test_id, question_id) DO UPDATE SET topic = excluded.topic, given = excluded.given, correct = excluded.correct,
       note = excluded.note, status = 'open', created_at = unixepoch()`,
  ).run(testId, questionId, sectionType ?? null, String(topic).slice(0, 120), String(prompt).slice(0, 600), given ?? null, correct ?? null, note ?? null)
}

export function listMistakes({ status = null, limit = 200 } = {}) {
  const where = status ? 'WHERE m.status = ?' : ''
  return db
    .prepare(`SELECT m.*, t.title AS test_title FROM mistakes m LEFT JOIN tests t ON t.id = m.test_id ${where} ORDER BY m.id DESC LIMIT ?`)
    .all(...(status ? [status] : []), limit)
    .map(toMistake)
}

export function setMistakeStatus(ids, status) {
  if (!['open', 'reviewed', 'known'].includes(status)) throw new Error('Bad status.')
  const stmt = db.prepare('UPDATE mistakes SET status = ? WHERE id = ?')
  for (const id of ids) stmt.run(status, Number(id))
}

export const openMistakeCount = () => db.prepare("SELECT COUNT(*) AS n FROM mistakes WHERE status = 'open'").get().n

/** The mistakes as text for Claude (e.g. "make Anki cards for these"). */
export function describeMistakes(ids) {
  const rows = ids.length ? listMistakes({ limit: 1000 }).filter((m) => ids.includes(m.id)) : []
  return rows
    .map((m, i) =>
      [
        `${i + 1}. ${m.topic} (${m.sectionType ?? 'question'}${m.testTitle ? `, from "${m.testTitle}"` : ''})`,
        `   Question: ${m.prompt.replace(/\s+/g, ' ')}`,
        `   Learner answered: ${m.given || '(nothing)'}`,
        `   Correct: ${m.correct ?? '?'}`,
        m.note ? `   Note: ${m.note.replace(/\s+/g, ' ').slice(0, 300)}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n')
}

// ---------- What Claude sees on every reply ----------

export function learnerContext() {
  const p = getProfile()
  const open = listMistakes({ status: 'open', limit: 15 })
  const parts = ['## About this learner (kept by the app; update with update_learner_profile when you learn something lasting)']
  parts.push(`- Current Genki lesson: ${p.lesson || 'not set yet. Ask the learner when it matters, then save it.'}`)
  parts.push(p.notes ? `- Notes:\n${p.notes}` : '- Notes: none yet.')
  if (open.length) {
    parts.push(`- Recent mistakes not yet reviewed (${openMistakeCount()} open):`)
    for (const m of open) parts.push(`  - ${m.topic}: answered "${m.given ?? ''}", correct "${m.correct ?? ''}"`)
  }
  return parts.join('\n')
}
