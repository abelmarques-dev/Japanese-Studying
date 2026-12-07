import Fastify from 'fastify'
import fastifyStatic from '@fastify/static'
import fastifyMultipart from '@fastify/multipart'
import { createReadStream, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { dataDir, db } from './db.js'
import { backupNow, listBackups, startBackups } from './backup.js'
import { appOutdated, builtAt, rebuildAndRestart } from './buildInfo.js'
import { MODEL, findClaudeCode, setApiBase } from './claude.js'
import { activeReplies, createChat, deleteChat, getChat, listChats, listMessages, originContext, renameChat, sendMessage, stopReply } from './chat.js'
import { registerRemoteRoutes } from './remote.js'
import { SUPPORTED, deleteBook, importBook, libraryDir, listBooks, listChapters, readChapter, searchBooks } from './library.js'
import { callTool, toolList } from './tools/index.js'
import * as anki from './anki.js'
import * as tests from './tests.js'
import * as tts from './tts.js'
import * as learner from './learner.js'
import * as reading from './reading.js'
import * as speech from './speech.js'
import { imagesDir, isImageFile, mimeOf } from './images.js'
import { claudeLimits, refreshLimits } from './claude.js'

// JPSTUDY_PORT=0 picks any free port; JPSTUDY_CLIENT_DIR serves the built client (the desktop app).
const PORT = Number(process.env.JPSTUDY_PORT ?? 3101)
const CLIENT_DIR = process.env.JPSTUDY_CLIENT_DIR

const app = Fastify({ logger: { level: 'warn' }, bodyLimit: 60 * 1024 * 1024 /* pictures sent with a message */ })
await app.register(fastifyMultipart, { limits: { fileSize: 500 * 1024 * 1024, files: 20 } })

// Phone access (see remote.js): first, so its sign-in check runs before every other route. Claude jobs in progress (replies, test
// grading) delay a hand-over to the window until they are done.
let serverPort = PORT
registerRemoteRoutes(app, { busy: () => activeReplies() + tests.gradingCount(), port: () => serverPort })

const id = (req) => Number(req.params.id)
const notFound = (reply, what = 'Not found') => reply.code(404).send({ error: what })

// ---------- Status ----------
app.get('/api/health', async () => ({ ok: true, model: MODEL, claudeCode: findClaudeCode() }))

// ---------- Chats ----------
app.get('/api/chats', async () => listChats())
app.post('/api/chats', async () => createChat())

// Another of the learner's apps on this computer (Japan Guide) hands the tutor a request. The reply is written in the background and
// saved like any other (the chat shows in the Tutor with a tag naming the app); poll GET /api/chats (`running`) or
// GET /api/chats/:id/messages for it. `chatId` continues an earlier chat from the same app. Refused from the phone (remote.js).
app.post('/api/integration/request', async (req, reply) => {
  const b = req.body ?? {}
  const from = String(b.from ?? '').trim().slice(0, 40)
  const message = String(b.message ?? '').trim()
  if (!from || !message) return reply.code(400).send({ error: 'Both `from` (the app’s name) and `message` are needed.' })
  let chat
  if (b.chatId != null) {
    chat = getChat(Number(b.chatId))
    if (!chat || chat.origin !== from) return reply.code(404).send({ error: `No chat ${b.chatId} from ${from}.` })
    if (listChats().find((c) => c.id === chat.id)?.running) return reply.code(409).send({ error: 'The tutor is still answering in this chat.' })
  } else {
    const title = String(b.title ?? '').trim().slice(0, 90) || message.replace(/\s+/g, ' ').slice(0, 50)
    chat = createChat({ title: title.startsWith(`${from}:`) ? title : `${from}: ${title}`, origin: from })
  }
  // Not awaited: the reply goes on by itself (and the app waits for it before quitting, like any reply).
  sendMessage(chat.id, message, () => {}, undefined, originContext(from)).catch((err) => app.log.error(err))
  return { chatId: chat.id }
})
app.patch('/api/chats/:id', async (req, reply) => {
  if (!getChat(id(req))) return notFound(reply)
  renameChat(id(req), req.body?.title ?? 'Chat')
  return { ok: true }
})
app.delete('/api/chats/:id', async (req) => {
  stopReply(id(req))
  deleteChat(id(req))
  return { ok: true }
})
app.get('/api/chats/:id/messages', async (req, reply) => (getChat(id(req)) ? listMessages(id(req)) : notFound(reply)))
app.post('/api/chats/:id/stop', async (req) => {
  stopReply(id(req))
  return { ok: true }
})

// Sends a message and streams the reply back as server-sent events (one JSON object per event).
// In an exercise's chat, `question` (e.g. "q3") tells Claude which question the learner is on (see tests.askContext).
app.post('/api/chats/:id/messages', async (req, reply) => {
  const content = String(req.body?.content ?? '').trim()
  const images = Array.isArray(req.body?.images) ? req.body.images : []
  if (!content && !images.length) return reply.code(400).send({ error: 'Empty message.' })
  const chat = getChat(id(req))
  if (!chat) return notFound(reply)
  const context = chat.test_id ? tests.askContext(chat.test_id, String(req.body?.question ?? '')) : ''
  reply.hijack()
  const res = reply.raw
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' })
  const emit = (ev) => {
    // Once the window has gone (closed, or the phone lost its connection), the reply carries on without it.
    if (res.writableEnded || res.destroyed) return
    try {
      res.write(`data: ${JSON.stringify(ev)}\n\n`)
    } catch {
      // the connection closed between the check and the write
    }
  }
  // The reply goes on even if the window closes or the phone loses its connection: it is saved, and shows up when the chat is
  // opened again. Only Stop (POST /api/chats/:id/stop) ends it early.
  try {
    await sendMessage(id(req), content, emit, undefined, context, images)
  } catch (err) {
    emit({ type: 'error', message: { role: 'assistant', content: '', error: err.message } })
  }
  res.end()
})

// Known problems (missing settings, a test already handed in…) answer 409 with the message; anything else 500.
const guarded = (fn, known = [tests.TestError, tts.TtsError]) => async (req, reply) => {
  try {
    return await fn(req, reply)
  } catch (err) {
    return reply.code(known.some((K) => err instanceof K) ? 409 : 500).send({ error: err.message })
  }
}

// ---------- Claude plan usage ----------
app.get('/api/claude/limits', async () => claudeLimits())
app.post('/api/claude/limits/refresh', guarded(() => refreshLimits()))

// ---------- Settings ----------
app.get('/api/settings', async () => ({
  azure: tts.publicSettings(),
  voices: Object.entries(tts.VOICES).map(([id, v]) => ({ id, label: v.label, engine: v.engine, role: v.role })),
}))
app.get('/api/settings/eleven/usage', guarded(() => tts.elevenUsage()))
app.put('/api/settings/azure', async (req) => {
  tts.saveSettings(req.body ?? {})
  return tts.publicSettings()
})

// ---------- Audio ----------
// lines: [{ text, voice }] (or text + voice), speed: natural | slow | fast → { url } of the (cached) clip.
app.post(
  '/api/tts',
  guarded(async (req) => {
    const b = req.body ?? {}
    const file = await tts.speak(b.lines ?? [{ text: b.text, voice: b.voice }], b.speed)
    return { url: `/api/audio/${file}` }
  }),
)
// Pictures sent with messages (see images.js).
app.get('/api/images/:file', async (req, reply) => {
  const file = String(req.params.file)
  const path = join(imagesDir, file)
  if (!isImageFile(file) || !existsSync(path)) return notFound(reply)
  return reply.header('cache-control', 'public, max-age=31536000, immutable').type(mimeOf(file)).send(createReadStream(path))
})
app.get('/api/audio/:file', async (req, reply) => {
  const file = String(req.params.file)
  const path = join(tts.audioDir, file)
  if (!/^[0-9a-f]{40}\.(mp3|wav)$/.test(file) || !existsSync(path)) return notFound(reply)
  // A clip never changes (its name is a hash of what it says), so the window may keep it.
  return reply
    .header('cache-control', 'public, max-age=31536000, immutable')
    .type(file.endsWith('.wav') ? 'audio/wav' : 'audio/mpeg')
    .send(createReadStream(path))
})

// ---------- Tests and exercises ----------
app.get('/api/tests', async (req) => tests.listTests(req.query.kind === 'exercise' ? 'exercise' : 'test'))
app.get('/api/tests/unseen', async () => tests.unseenCounts())
app.post('/api/tests/seen', async (req) => {
  tests.markListSeen(req.body?.kind === 'exercise' ? 'exercise' : 'test')
  return tests.unseenCounts()
})
app.get('/api/tests/:id', async (req, reply) => {
  const t = tests.getTest(id(req))
  if (!t) return notFound(reply)
  tests.markOpened(id(req))
  return t
})
app.delete('/api/tests/:id', async (req) => {
  tests.deleteTest(id(req))
  return { ok: true }
})
app.put('/api/tests/:id/answers', guarded(async (req) => ({ answers: tests.saveAnswers(id(req), req.body?.answers ?? {}) })))
app.post('/api/tests/:id/submit', guarded(async (req) => tests.submitTest(id(req))))
app.post('/api/tests/:id/start', guarded(async (req) => tests.startTest(id(req))))
app.post('/api/tests/:id/check', guarded((req) => tests.checkQuestion(id(req), String(req.body?.question), req.body?.answer)))
app.post(
  '/api/tests/:id/audio',
  guarded(async (req) => ({ url: `/api/audio/${await tests.testAudio(id(req), String(req.body?.part), req.body?.speed)}` })),
)
app.get('/api/tests/:id/chat', guarded(async (req) => ({ chatId: tests.askChatId(id(req)) })))

// ---------- Speaking practice: the learner's voice (base64 WAV, 16 kHz mono) ----------
const wavOf = (req) => {
  const wav = Buffer.from(String(req.body?.audio ?? ''), 'base64')
  if (wav.length < 2000) throw new speech.SpeechError('The recording is empty.')
  return wav
}
app.post('/api/speech/assess', guarded(async (req) => speech.assess(wavOf(req), String(req.body?.reference ?? '')), [speech.SpeechError]))
app.post('/api/speech/transcribe', guarded(async (req) => speech.transcribe(wavOf(req)), [speech.SpeechError]))

// ---------- Reading support (Library): words with readings, dictionary ----------
// A chapter's passages as words (with furigana for the kanji), for the reader.
app.get(
  '/api/books/:id/chapters/:chapter/words',
  guarded(
    async (req, reply) => {
      const ch = readChapter(id(req), Number(req.params.chapter), 1, Infinity)
      if (!ch) return notFound(reply)
      const passages = []
      for (const p of ch.passages) passages.push({ passage: p.passage, lines: await Promise.all(p.text.split('\n').map((line) => reading.words(line))) })
      return { title: ch.title, passages }
    },
    [reading.ReadingError],
  ),
)
app.get(
  '/api/dictionary',
  guarded(async (req) => reading.lookup({ word: String(req.query.word ?? ''), base: String(req.query.base ?? ''), reading: String(req.query.reading ?? '') }), [reading.ReadingError]),
)

// ---------- The learner: profile, mistakes, progress ----------
app.get('/api/learner/profile', async () => learner.getProfile())
app.put('/api/learner/profile', async (req) => learner.saveProfile(req.body ?? {}))
app.get('/api/learner/mistakes', async (req) => learner.listMistakes({ status: req.query.status || null }))
app.post('/api/learner/mistakes/status', async (req) => {
  learner.setMistakeStatus((req.body?.ids ?? []).map(Number), String(req.body?.status))
  return { ok: true, open: learner.openMistakeCount() }
})
app.post('/api/learner/mistakes/describe', async (req) => ({ text: learner.describeMistakes((req.body?.ids ?? []).map(Number)) }))
app.get('/api/progress', async () => ({ ...tests.progressStats(), openMistakes: learner.openMistakeCount() }))

// ---------- The app itself: rebuild banner, backups, maintenance (the Debug page) ----------
app.get('/api/app/build', async () => ({ packaged: builtAt != null, builtAt, outdated: appOutdated() }))
app.post('/api/app/rebuild', async (req, reply) => {
  try {
    rebuildAndRestart()
    return { ok: true }
  } catch (err) {
    return reply.code(409).send({ error: err.message })
  }
})

function folderSize(dir) {
  if (!existsSync(dir)) return { files: 0, bytes: 0 }
  let files = 0
  let bytes = 0
  for (const f of readdirSync(dir)) {
    const s = statSync(join(dir, f))
    if (s.isFile()) {
      files++
      bytes += s.size
    }
  }
  return { files, bytes }
}
app.get('/api/debug', async () => ({
  dataDir,
  builtAt,
  claudeCode: findClaudeCode(),
  model: MODEL,
  backups: listBackups().map(({ file, size }) => ({ file, size })),
  ankiBackups: folderSize(anki.backupsDir).files,
  audio: folderSize(tts.audioDir),
  library: folderSize(libraryDir),
}))
app.post('/api/debug/backup', async () => ({ file: backupNow(), backups: listBackups().map(({ file, size }) => ({ file, size })) }))
app.post('/api/debug/audio', async () => {
  // Records any test audio that couldn't be recorded when the test was made (e.g. before a key was set).
  const ids = db.prepare("SELECT id FROM tests WHERE answer_key LIKE '%\"audio\"%'").all().map((r) => r.id)
  for (const i of ids) await tests.prepareAudio(i)
  return { tests: ids.length }
})
// Opens a folder in the file manager (on the computer running the app, which is the learner's own).
app.post('/api/debug/open', async (req, reply) => {
  const dirs = { data: dataDir, backups: join(dataDir, 'backups'), audio: tts.audioDir, library: libraryDir }
  const dir = dirs[req.body?.what]
  if (!dir) return reply.code(400).send({ error: 'Unknown folder.' })
  mkdirSync(dir, { recursive: true })
  const opener = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open'
  spawn(opener, [dir], { detached: true, stdio: 'ignore' }).unref()
  return { ok: true }
})

// ---------- Library ----------
app.get('/api/books', async () => listBooks())
app.post('/api/books', async (req, reply) => {
  const results = []
  for await (const part of req.files()) {
    try {
      const book = await importBook(part.filename, await part.toBuffer())
      results.push({ file: part.filename, book })
    } catch (err) {
      results.push({ file: part.filename, error: err.message })
    }
  }
  if (!results.length) return reply.code(400).send({ error: `No file was sent. Supported: ${SUPPORTED.join(', ')}` })
  return results
})
app.delete('/api/books/:id', async (req, reply) => (deleteBook(id(req)) ? { ok: true } : notFound(reply)))
app.get('/api/books/:id/chapters', async (req) => listChapters(id(req)))
app.get('/api/books/:id/chapters/:chapter', async (req, reply) => {
  const result = readChapter(id(req), Number(req.params.chapter), 1, Infinity)
  return result ?? notFound(reply)
})
app.get('/api/search', async (req) => searchBooks(req.query.q, { bookId: req.query.book ? Number(req.query.book) : null, limit: 50 }))

// ---------- Anki ----------
const ankiRoute = (fn) => async (req, reply) => {
  try {
    return await fn(req)
  } catch (err) {
    return reply.code(err instanceof anki.AnkiError ? 409 : 500).send({ error: err.message })
  }
}
app.get('/api/anki/status', ankiRoute(async () => ({ ...(await anki.status()), pending: anki.pendingCount() })))
app.post('/api/anki/launch', ankiRoute(() => anki.launch()))
app.post('/api/anki/sync', ankiRoute(() => anki.sync()))
app.get('/api/anki/decks', ankiRoute(() => anki.decks()))
app.get('/api/anki/proposals', ankiRoute(async (req) => anki.listProposals({ chatId: req.query.chat ? Number(req.query.chat) : null })))
app.get('/api/anki/proposals/:id', ankiRoute(async (req) => anki.getProposal(id(req)) ?? Promise.reject(new anki.AnkiError('No such proposal.'))))
app.post('/api/anki/proposals/:id/apply', ankiRoute((req) => anki.apply(id(req), req.body?.edits ?? {})))
app.post('/api/anki/proposals/:id/reject', ankiRoute(async (req) => anki.reject(id(req))))
app.post('/api/anki/proposals/:id/undo', ankiRoute((req) => anki.undo(id(req))))

// ---------- Tools (called by the MCP server that Claude Code starts) ----------
app.get('/api/tools', async () => ({ tools: toolList() }))
app.post('/api/tools/call', async (req) => callTool(req.body?.name, req.body?.arguments, { chatId: req.body?.chatId ?? null }))

// ---------- The built client (desktop app) ----------
if (CLIENT_DIR && existsSync(CLIENT_DIR)) {
  await app.register(fastifyStatic, { root: CLIENT_DIR })
  app.setNotFoundHandler((req, reply) => (req.url.startsWith('/api/') ? reply.code(404).send({ error: 'Not found' }) : reply.sendFile('index.html')))
}

// JPSTUDY_PORT_WAIT: the port may still be held for a moment by a server that is stopping (the window closing as the background
// server starts, or the reverse), so keep trying for a minute before giving up.
for (let tries = 0; ; tries++) {
  try {
    await app.listen({ port: PORT, host: '127.0.0.1' })
    break
  } catch (err) {
    if (err?.code !== 'EADDRINUSE') throw err
    if (process.env.JPSTUDY_PORT_WAIT && tries < 120) {
      await new Promise((r) => setTimeout(r, 500))
      continue
    }
    if (!process.env.JPSTUDY_PORT_FALLBACK) throw err
    await app.listen({ port: 0, host: '127.0.0.1' })
    break
  }
}
export const port = app.server.address().port
serverPort = port
setApiBase(`http://127.0.0.1:${port}`)
console.log(`Japanese Studying server on http://127.0.0.1:${port}`)

// Pull in changes made on other devices when the app starts (if Anki is open). JPSTUDY_NO_AUTOSYNC=1 turns it off (tests).
if (!process.env.JPSTUDY_NO_AUTOSYNC) anki.status().then((s) => s.connected && anki.sync())

// A copy of the database once a day (kept 14 days), so a bad day can be undone.
startBackups()

// A test whose correction was cut off (the app was closed or crashed while grading) is corrected again now.
tests.resumeGrading()
