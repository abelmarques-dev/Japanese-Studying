// Tests and exercises that Claude writes (tool create_test). The learner takes them in the app without Claude watching.
//
// - Claude writes every question together with its answer key (answer, accepted variants, explanation, rubric). The key is stored
//   apart from what the learner sees and is shown only after grading.
// - Multiple choice, and short answers that match the key exactly, are checked by the app itself. Only what's left (writing,
//   free translations, near-misses) goes to Claude, which grades with the key in hand.
// - A test is handed in as a whole and graded in the background. An exercise is checked question by question, and has an
//   "Ask Claude" chat that knows which question the learner is on.

import { db } from './db.js'
import { runClaude } from './claude.js'
import * as learner from './learner.js'
import { audioDir, speak, VOICES } from './tts.js'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

export class TestError extends Error {}

export const SECTION_TYPES = ['reading', 'grammar', 'vocabulary', 'kanji', 'listening', 'writing', 'speaking', 'conversation', 'translation', 'other']
// speaking: the learner records an answer; it is transcribed and graded like a long answer.
export const QUESTION_TYPES = ['multiple_choice', 'short_answer', 'long_answer', 'speaking']

const parse = (s, fallback) => {
  try {
    return s ? JSON.parse(s) : fallback
  } catch {
    return fallback
  }
}

// ---------- Creating ----------

/** Checks a test Claude wrote and splits it into what the learner sees and the private key. Returns { problems } or the new id. */
export function createTest({ kind = 'test', title, description = '', sections, time_limit_minutes, jlpt_level }, chatId = null) {
  const problems = []
  if (!['test', 'exercise'].includes(kind)) problems.push('kind must be "test" or "exercise".')
  if (!String(title ?? '').trim()) problems.push('title is missing.')
  if (!Array.isArray(sections) || !sections.length) problems.push('sections must be a non-empty list.')
  if (problems.length) return { problems }

  const content = { sections: [] }
  // A time limit (tests only): the learner presses Start, and the test is handed in by itself when the time is up.
  const minutes = Number(time_limit_minutes)
  if (kind === 'test' && minutes > 0) content.timeLimit = Math.min(Math.round(minutes), 240)
  if (/^N[1-5]$/.test(String(jlpt_level ?? ''))) content.jlpt = String(jlpt_level)
  const key = {}
  let n = 0
  sections.forEach((s, si) => {
    const where = `Section ${si + 1}`
    if (!SECTION_TYPES.includes(s.type)) problems.push(`${where}: type must be one of ${SECTION_TYPES.join(', ')}.`)
    if (!Array.isArray(s.questions) || !s.questions.length) problems.push(`${where}: needs at least one question.`)
    const audio = cleanAudio(s.audio, `${where} audio`, problems)
    if (s.type === 'listening' && !audio && !(s.questions ?? []).some((q) => q.audio?.length)) problems.push(`${where}: a listening section needs audio.`)
    const section = { title: String(s.title ?? '').trim() || `Section ${si + 1}`, type: s.type, instructions: s.instructions ?? '', passage: s.passage ?? '', hasAudio: !!audio, questions: [] }
    if (audio) key[`s${si}`] = { audio }
    ;(s.questions ?? []).forEach((q, qi) => {
      const id = `q${++n}`
      const at = `${where}, question ${qi + 1}`
      if (!QUESTION_TYPES.includes(q.type)) problems.push(`${at}: type must be one of ${QUESTION_TYPES.join(', ')}.`)
      if (!String(q.prompt ?? '').trim()) problems.push(`${at}: prompt is missing.`)
      const qAudio = cleanAudio(q.audio, `${at} audio`, problems)
      const entry = { answer: q.answer, acceptable: Array.isArray(q.acceptable) ? q.acceptable.map(String) : [], explanation: q.explanation ?? '', rubric: q.rubric ?? '' }
      if (q.type === 'multiple_choice') {
        if (!Array.isArray(q.choices) || q.choices.length < 2) problems.push(`${at}: multiple choice needs at least 2 choices.`)
        else {
          const index = typeof q.answer === 'number' ? q.answer : q.choices.findIndex((c) => String(c).trim() === String(q.answer ?? '').trim())
          if (!(index >= 0 && index < q.choices.length)) problems.push(`${at}: answer must be the 0-based index (or exact text) of the correct choice.`)
          entry.answer = index
        }
      } else if (q.type === 'short_answer' && !String(q.answer ?? '').trim()) problems.push(`${at}: short_answer needs the answer.`)
      else if ((q.type === 'long_answer' || q.type === 'speaking') && !String(q.answer ?? '').trim() && !String(q.rubric ?? '').trim())
        problems.push(`${at}: ${q.type} needs a model answer and/or a rubric.`)
      if (qAudio) entry.audio = qAudio
      key[id] = entry
      section.questions.push({ id, type: q.type, prompt: q.prompt ?? '', choices: q.type === 'multiple_choice' ? (q.choices ?? []).map(String) : undefined, points: Math.max(Number(q.points) || 1, 1), hasAudio: !!qAudio })
    })
    content.sections.push(section)
  })
  if (problems.length) return { problems }

  const { lastInsertRowid } = db
    .prepare('INSERT INTO tests (kind, title, description, chat_id, content, answer_key, status) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(kind, String(title).trim().slice(0, 200), String(description ?? ''), chatId, JSON.stringify(content), JSON.stringify(key), kind === 'exercise' ? 'in_progress' : 'new')
  const id = Number(lastInsertRowid)
  // Make its audio now, in the background, so it's ready (and fixed) before the learner opens it.
  prepareAudio(id).catch(() => {})
  return { id, questions: n }
}

/**
 * Makes every audio clip of a test once and records each clip's file with that part of the test, so the test always plays the
 * same recordings and never asks for them again. Parts that failed (e.g. no Azure key yet) are tried again on first play.
 */
export async function prepareAudio(id) {
  const key = parse(row(id)?.answer_key, null)
  if (!key) return
  let changed = false
  for (const [part, entry] of Object.entries(key)) {
    if (!entry.audio || (entry.file && existsSync(join(audioDir, entry.file)))) continue
    try {
      entry.file = await speak(entry.audio)
      changed = true
    } catch {
      // left for the first play to retry
    }
  }
  if (changed) {
    // Merge into the stored key (other parts may have been recorded meanwhile).
    const now = parse(row(id)?.answer_key, {})
    for (const [part, entry] of Object.entries(key)) if (entry.file && now[part]) now[part].file = entry.file
    db.prepare('UPDATE tests SET answer_key = ? WHERE id = ?').run(JSON.stringify(now), id)
  }
}

function cleanAudio(audio, where, problems) {
  if (audio == null || (Array.isArray(audio) && !audio.length)) return null
  if (!Array.isArray(audio)) {
    problems.push(`${where}: must be a list of { voice, text } lines.`)
    return null
  }
  const lines = audio.map((l) => (typeof l === 'string' ? { text: l } : l)).filter((l) => String(l?.text ?? '').trim())
  for (const l of lines) if (l.voice && !VOICES[String(l.voice).toLowerCase()]) problems.push(`${where}: unknown voice "${l.voice}" (voices: ${Object.keys(VOICES).join(', ')}).`)
  // A dialogue must say who speaks each line, or every character would get the same default voice.
  if (lines.length > 1 && lines.some((l) => !l.voice)) problems.push(`${where}: with several lines, give every line a voice (one fixed voice per character).`)
  // The same character must always sound the same.
  const voiceOf = new Map()
  for (const l of lines) {
    if (!l.speaker || !l.voice) continue
    const v = String(l.voice).toLowerCase()
    if (voiceOf.has(l.speaker) && voiceOf.get(l.speaker) !== v) problems.push(`${where}: ${l.speaker} speaks with two voices (${voiceOf.get(l.speaker)} and ${v}); keep one voice per character.`)
    voiceOf.set(l.speaker, v)
  }
  const speakers = new Set(lines.map((l) => l.speaker || l.voice).filter(Boolean))
  if (speakers.size > 3) problems.push(`${where}: at most 3 speakers in one clip.`)
  return lines.length
    ? lines.map((l) => ({ voice: String(l.voice ?? 'nanami').toLowerCase(), ...(l.speaker ? { speaker: String(l.speaker).slice(0, 30) } : {}), text: String(l.text) }))
    : null
}

// The script as the learner sees it: without emotion tags ([annoyed] …), which are only for the voice.
const shownScript = (lines) => lines.map(({ voice, speaker, text }) => ({ voice, speaker, text: text.replace(/\[[^\]\n]{1,40}\]\s*/g, '').trim() }))

// ---------- Reading ----------

const row = (id) => db.prepare('SELECT * FROM tests WHERE id = ?').get(id)

export function listTests(kind) {
  return db
    .prepare('SELECT id, kind, title, description, status, seen, result_seen, result, created_at, submitted_at, graded_at FROM tests WHERE kind = ? ORDER BY id DESC')
    .all(kind)
    .map((r) => {
      const result = parse(r.result, null)
      return {
        id: r.id,
        kind: r.kind,
        title: r.title,
        description: r.description,
        status: r.status,
        isNew: !r.seen,
        newResult: !r.result_seen,
        score: result && r.kind === 'test' ? { total: result.total, max: result.max } : null,
        createdAt: r.created_at,
        gradedAt: r.graded_at,
      }
    })
}

/** What the learner may see: the answer key only once the test is graded (for an exercise: per question, once checked). */
export function getTest(id) {
  const r = row(id)
  if (!r) return null
  // A timed test whose time ran out (e.g. while the app was closed) is handed in now, with the answers saved so far.
  if (timeUp(r) && ['new', 'in_progress'].includes(r.status)) return submitTest(id)
  const content = parse(r.content, { sections: [] })
  const key = parse(r.answer_key, {})
  const result = parse(r.result, null)
  const revealAll = r.kind === 'test' && r.status === 'graded'
  const checked = result?.questions ?? {}
  for (const [si, s] of content.sections.entries()) {
    if (revealAll && key[`s${si}`]?.audio) s.script = shownScript(key[`s${si}`].audio)
    for (const q of s.questions) {
      if (revealAll || (r.kind === 'exercise' && checked[q.id])) {
        const k = key[q.id] ?? {}
        q.key = { answer: k.answer, acceptable: k.acceptable, explanation: k.explanation }
        if (k.audio) q.script = shownScript(k.audio)
      }
    }
  }
  return {
    id: r.id,
    kind: r.kind,
    title: r.title,
    description: r.description,
    status: r.status,
    error: r.error,
    content,
    answers: parse(r.answers, {}),
    result: r.kind === 'test' && r.status !== 'graded' ? null : result,
    createdAt: r.created_at,
    submittedAt: r.submitted_at,
    startedAt: r.started_at ?? null,
    gradedAt: r.graded_at,
  }
}

/** How many new tests (or newly graded results) the learner hasn't looked at yet, per kind. */
export function unseenCounts() {
  const counts = { test: 0, exercise: 0 }
  for (const r of db.prepare('SELECT kind, COUNT(*) AS n FROM tests WHERE seen = 0 OR result_seen = 0 GROUP BY kind').all()) counts[r.kind] = r.n
  return counts
}

export const markListSeen = (kind) => db.prepare('UPDATE tests SET seen = 1 WHERE kind = ?').run(kind)
export const markOpened = (id) => db.prepare('UPDATE tests SET seen = 1, result_seen = 1 WHERE id = ?').run(id)
export const deleteTest = (id) => db.prepare('DELETE FROM tests WHERE id = ?').run(id)

/** The audio of a section (s<index>) or question (q<n>): the recording made for this test (made now if it couldn't be before). */
export async function testAudio(id, part) {
  const entry = parse(row(id)?.answer_key, null)?.[part]
  if (!entry?.audio) throw new TestError('This part has no audio.')
  if (entry.file && existsSync(join(audioDir, entry.file))) return entry.file
  await prepareAudio(id)
  const file = parse(row(id)?.answer_key, null)?.[part]?.file
  if (!file) return speak(entry.audio) // surfaces the reason it can't be made (e.g. no Azure key)
  return file
}

// ---------- Answering ----------

const timeLimitOf = (r) => parse(r.content, {}).timeLimit ?? null
/** Whether a started timed test is past its time (a few seconds' grace for the last answers to be saved). */
const timeUp = (r) => {
  const limit = timeLimitOf(r)
  return !!(limit && r.started_at && Date.now() / 1000 > r.started_at + limit * 60 + 5)
}

/** Starts a timed test's clock (once). */
export function startTest(id) {
  const r = row(id)
  if (!r) throw new TestError('No such test.')
  if (!timeLimitOf(r)) throw new TestError('This test has no time limit.')
  db.prepare("UPDATE tests SET started_at = COALESCE(started_at, unixepoch()), status = CASE WHEN status = 'new' THEN 'in_progress' ELSE status END WHERE id = ?").run(id)
  return getTest(id)
}

export function saveAnswers(id, answers) {
  const r = row(id)
  if (!r) throw new TestError('No such test.')
  if (r.kind === 'test' && !['new', 'in_progress', 'grading_failed'].includes(r.status)) throw new TestError('This test was already handed in.')
  if (timeUp(r)) throw new TestError('Time is up for this test.')
  const merged = { ...parse(r.answers, {}), ...answers }
  db.prepare("UPDATE tests SET answers = ?, status = CASE WHEN status = 'new' THEN 'in_progress' ELSE status END WHERE id = ?").run(JSON.stringify(merged), id)
  return merged
}

const normalize = (s) =>
  String(s ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s。、，．,.!?！？「」『』"'・〜~]/g, '')

/** The app's own check: certain for multiple choice and exact short answers; null when Claude has to judge. */
function autoCheck(q, k, answer) {
  const max = q.points
  if (answer == null || String(answer).trim() === '') return { score: 0, max, correct: false, feedback: 'No answer.', auto: true }
  if (q.type === 'multiple_choice') {
    const correct = Number(answer) === k.answer
    return { score: correct ? max : 0, max, correct, feedback: correct ? '' : `The answer is ${q.choices[k.answer]}.`, auto: true }
  }
  if (q.type === 'short_answer') {
    const accepted = [k.answer, ...(k.acceptable ?? [])].map(normalize)
    if (accepted.includes(normalize(answer))) return { score: max, max, correct: true, feedback: '', auto: true }
  }
  return null
}

const GRADER = `You are grading a Japanese learner's answers (an English speaker studying with Genki I/II). For each item you get the
question, the answer key written when the test was made (model answer, accepted variants, explanation, rubric), and the learner's
answer. Judge the meaning and the Japanese, not the formatting. Accept any answer that is correct even if it differs from the key
(other valid readings, conjugations, word orders or translations). Give partial credit where deserved, out of the item's maximum.

Feedback: in English, short, kind and concrete. Point out each mistake, show the corrected Japanese, and say why. When the answer is
right, say so briefly (one line), and mention anything that could be more natural. Use {漢字|かんじ} for readings of kanji the learner
may not know.`

const gradeSchema = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          score: { type: 'number' },
          correct: { type: 'boolean' },
          feedback: { type: 'string' },
          topic: { type: 'string', description: 'If not fully right: what was missed, in a few words, e.g. "七時 reading (しちじ)" or "で for place of action".' },
        },
        required: ['id', 'score', 'correct', 'feedback'],
      },
    },
    topics: {
      type: 'array',
      description: 'For a whole test: a topic for each wrong automatically-checked item, same style as items[].topic.',
      items: { type: 'object', properties: { id: { type: 'string' }, topic: { type: 'string' } }, required: ['id', 'topic'] },
    },
    summary: { type: 'string', description: 'For a whole test: 2-4 sentences on how it went, what to review. Empty for single checks.' },
  },
  required: ['items', 'summary'],
}

function describeItem(q, k, answer, section, sectionAudio) {
  return [
    `### ${q.id} (${q.type}, max ${q.points} point${q.points === 1 ? '' : 's'}; section: ${section.title} [${section.type}])`,
    section.passage ? `Passage: ${section.passage}` : '',
    `Question: ${q.prompt}`,
    q.choices ? `Choices: ${q.choices.map((c, i) => `${i}) ${c}`).join(' | ')}` : '',
    sectionAudio ? `Section audio script: ${sectionAudio.map((l) => `${l.voice}: ${l.text}`).join(' / ')}` : '',
    k.audio ? `Question audio script: ${k.audio.map((l) => `${l.voice}: ${l.text}`).join(' / ')}` : '',
    `Key answer: ${q.type === 'multiple_choice' ? q.choices?.[k.answer] : k.answer ?? ''}`,
    k.acceptable?.length ? `Also accepted: ${k.acceptable.join(' | ')}` : '',
    k.rubric ? `Rubric: ${k.rubric}` : '',
    k.explanation ? `Explanation: ${k.explanation}` : '',
    q.type === 'speaking' ? 'This answer was SPOKEN and transcribed by speech recognition: judge what was said (words, grammar, fitness), not kanji/kana choices or punctuation, which the recognizer picked.' : '',
    `Learner's answer: ${q.type === 'multiple_choice' ? (q.choices?.[Number(answer)] ?? '(none)') : String(answer ?? '').trim() || '(none)'}`,
  ]
    .filter(Boolean)
    .join('\n')
}

/** Grades the given questions: the app's own checks first, Claude for the rest. Returns { questions: {id: grade}, summary }. */
async function grade(r, ids, { summary }) {
  const content = parse(r.content, { sections: [] })
  const key = parse(r.answer_key, {})
  const answers = parse(r.answers, {})
  const all = content.sections.flatMap((s, si) => s.questions.map((q) => ({ q, s, si })))
  const chosen = all.filter(({ q }) => ids.includes(q.id))
  const grades = {}
  const topics = {} // question id → short label of what was missed (from the grader)
  const forClaude = []
  for (const { q, s, si } of chosen) {
    const auto = autoCheck(q, key[q.id] ?? {}, answers[q.id])
    if (auto) grades[q.id] = { ...auto, feedback: auto.feedback || '' }
    else forClaude.push({ q, s, si })
  }
  let summaryText = ''
  if (forClaude.length || (summary && chosen.length)) {
    const prompt = [
      `Test: ${r.title}${r.description ? ` (${r.description})` : ''}`,
      forClaude.length ? `Grade these items:\n\n${forClaude.map(({ q, s, si }) => describeItem(q, key[q.id] ?? {}, answers[q.id], s, key[`s${si}`]?.audio)).join('\n\n')}` : 'No items need grading.',
      summary
        ? `Already checked automatically (for the summary only; don't list them in items):\n${chosen
            .filter(({ q }) => grades[q.id])
            .map(({ q, s }) => `${q.id} [${s.type}] "${q.prompt.replace(/\s+/g, ' ').slice(0, 80)}": ${grades[q.id].correct ? 'correct' : `wrong (answered ${shownAnswer(q, answers[q.id])}, key ${shownAnswer(q, key[q.id]?.answer)})`}`)
            .join('\n')}\n\nThen write the summary for the whole test, and give a topic for every wrong item (also the automatic ones).`
        : 'Leave the summary empty.',
    ].join('\n\n')
    const { data } = await runClaude({ system: GRADER, prompt, schema: gradeSchema, withTools: false, effort: 'medium' })
    for (const item of data.items ?? []) {
      const found = forClaude.find(({ q }) => q.id === item.id)
      if (!found) continue
      const max = found.q.points
      grades[item.id] = { score: Math.min(Math.max(Number(item.score) || 0, 0), max), max, correct: !!item.correct, feedback: item.feedback ?? '', auto: false }
      if (item.topic) topics[item.id] = item.topic
    }
    for (const t of data.topics ?? []) if (t?.id && t?.topic) topics[t.id] ??= t.topic
    summaryText = data.summary ?? ''
    for (const { q } of forClaude) grades[q.id] ??= { score: 0, max: q.points, correct: false, feedback: 'Claude did not grade this one.', auto: false }
  }

  // Every answer checked here goes to the learner's mistakes (or clears an earlier mistake on the same question).
  for (const { q, s } of chosen) {
    const g = grades[q.id]
    if (!g) continue
    const k = key[q.id] ?? {}
    learner.recordResult({
      testId: r.id,
      questionId: q.id,
      sectionType: s.type,
      topic: topics[q.id] || `${s.title}: ${plainText(q.prompt).slice(0, 60)}`,
      prompt: plainText(q.prompt),
      given: shownAnswer(q, answers[q.id]),
      correct: shownAnswer(q, k.answer),
      note: g.feedback || k.explanation || '',
      wasCorrect: g.correct && g.score >= g.max,
    })
  }
  return { questions: grades, summary: summaryText }
}

const plainText = (s) =>
  String(s ?? '')
    .replace(/\{([^{}|\n]+)\|([^{}|\n]+)\}/g, '$1')
    .replace(/\{\{[^{}]*\}\}/g, '🔊')
    .replace(/[*_`#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
/** An answer (or key) as readable text: the chosen option for multiple choice. */
const shownAnswer = (q, a) => (a == null || a === '' ? '' : q.type === 'multiple_choice' ? plainText(q.choices?.[Number(a)] ?? '') : plainText(String(a)))

/** Hands in a test: graded in the background (the app's own checks, then Claude for the rest). */
let grading = 0

/** Tests left 'being corrected' by a server that stopped in the middle: corrected again (their answers are all saved). */
export function resumeGrading() {
  for (const { id } of db.prepare("SELECT id FROM tests WHERE status = 'grading'").all()) {
    db.prepare("UPDATE tests SET status = 'in_progress' WHERE id = ?").run(id)
    try {
      submitTest(id)
    } catch {
      // left as it is; it can be handed in again
    }
  }
}
/** How many tests are being graded right now. */
export const gradingCount = () => grading

export function submitTest(id) {
  const r = row(id)
  if (!r) throw new TestError('No such test.')
  if (r.kind !== 'test') throw new TestError('Exercises are checked question by question.')
  if (!['new', 'in_progress', 'grading_failed'].includes(r.status)) throw new TestError('This test was already handed in.')
  db.prepare("UPDATE tests SET status = 'grading', error = NULL, submitted_at = COALESCE(submitted_at, unixepoch()) WHERE id = ?").run(id)
  grading++
  ;(async () => {
    try {
      const ids = parse(r.content, { sections: [] }).sections.flatMap((s) => s.questions.map((q) => q.id))
      const { questions, summary } = await grade(r, ids, { summary: true })
      const total = Object.values(questions).reduce((n, g) => n + g.score, 0)
      const max = Object.values(questions).reduce((n, g) => n + g.max, 0)
      const result = { questions, total: Math.round(total * 10) / 10, max, summary: summary || `${Math.round(total * 10) / 10} / ${max}` }
      db.prepare("UPDATE tests SET status = 'graded', result = ?, graded_at = unixepoch(), result_seen = 0 WHERE id = ?").run(JSON.stringify(result), id)
    } catch (err) {
      db.prepare("UPDATE tests SET status = 'grading_failed', error = ? WHERE id = ?").run(err.message, id)
    } finally {
      grading--
    }
  })()
  return getTest(id)
}

/** Checks one exercise question now (the app itself when it can, else Claude). */
export async function checkQuestion(id, qid, answer) {
  const r0 = row(id)
  if (!r0) throw new TestError('No such exercise.')
  if (answer !== undefined) saveAnswers(id, { [qid]: answer })
  const r = row(id)
  const { questions } = await grade(r, [qid], { summary: false })
  const result = parse(r.result, { questions: {} })
  result.questions = { ...result.questions, ...questions }
  db.prepare('UPDATE tests SET result = ? WHERE id = ?').run(JSON.stringify(result), id)
  return getTest(id)
}

// ---------- Progress ----------

/** Scores over time and accuracy by kind of section, from every graded test and checked exercise question. */
export function progressStats() {
  const rows = db.prepare('SELECT id, kind, title, content, result, status, graded_at, created_at FROM tests ORDER BY id').all()
  const bySection = {}
  const tests = []
  let exerciseChecks = 0
  for (const r of rows) {
    const result = parse(r.result, null)
    if (!result?.questions) continue
    const content = parse(r.content, { sections: [] })
    const typeOf = {}
    for (const s of content.sections) for (const q of s.questions) typeOf[q.id] = s.type
    for (const [qid, g] of Object.entries(result.questions)) {
      const t = typeOf[qid] ?? 'other'
      bySection[t] ??= { score: 0, max: 0, questions: 0 }
      bySection[t].score += g.score
      bySection[t].max += g.max
      bySection[t].questions++
      if (r.kind === 'exercise') exerciseChecks++
    }
    if (r.kind === 'test' && r.status === 'graded') tests.push({ id: r.id, title: r.title, total: result.total, max: result.max, at: r.graded_at ?? r.created_at })
  }
  return {
    tests,
    bySection: Object.entries(bySection).map(([type, v]) => ({ type, ...v })),
    exerciseChecks,
  }
}

// ---------- The exercise's "Ask Claude" chat ----------

export function askChatId(id) {
  const r = row(id)
  if (!r) throw new TestError('No such exercise.')
  const existing = db.prepare('SELECT id FROM chats WHERE test_id = ?').get(id)
  if (existing) return existing.id
  const { lastInsertRowid } = db.prepare('INSERT INTO chats (title, test_id) VALUES (?, ?)').run(`Practice: ${r.title}`.slice(0, 100), id)
  return Number(lastInsertRowid)
}

/** What Claude is told, privately, along with a question the learner asks during an exercise. */
export function askContext(id, qid) {
  const r = row(id)
  if (!r) return ''
  const content = parse(r.content, { sections: [] })
  const key = parse(r.answer_key, {})
  const answers = parse(r.answers, {})
  const result = parse(r.result, { questions: {} })
  const si = content.sections.findIndex((x) => x.questions.some((q) => q.id === qid))
  const s = content.sections[si]
  const q = s?.questions.find((x) => x.id === qid)
  const lines = [`[Context from the app, not typed by the learner] The learner is doing the exercise "${r.title}".`]
  if (q) {
    lines.push(describeItem(q, key[q.id] ?? {}, answers[q.id], s, key[`s${si}`]?.audio))
    if (s.passage) lines.push('(The passage above belongs to this question\'s section.)')
    const g = result.questions?.[q.id]
    lines.push(g ? `Already checked: ${g.correct ? 'correct' : 'not correct'}.` : 'Not checked yet.')
    lines.push(
      "You know the key answer, but the learner hasn't seen it. Help them think it through (hints, grammar explanations, word meanings); only give the answer outright if they ask for it.",
    )
  } else lines.push('They are not on a particular question right now.')
  return lines.join('\n')
}
