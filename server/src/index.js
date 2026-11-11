import Fastify from 'fastify'
import fastifyStatic from '@fastify/static'
import fastifyMultipart from '@fastify/multipart'
import { createReadStream, existsSync } from 'node:fs'
import { join } from 'node:path'
import { MODEL, findClaudeCode, setApiBase } from './claude.js'
import { createChat, deleteChat, getChat, listChats, listMessages, renameChat, sendMessage, stopReply } from './chat.js'
import { SUPPORTED, deleteBook, importBook, listBooks, listChapters, readChapter, searchBooks } from './library.js'
import { callTool, toolList } from './tools/index.js'
import * as anki from './anki.js'
import * as tests from './tests.js'
import * as tts from './tts.js'
import { claudeLimits, refreshLimits } from './claude.js'

// JPSTUDY_PORT=0 picks any free port; JPSTUDY_CLIENT_DIR serves the built client (the desktop app).
const PORT = Number(process.env.JPSTUDY_PORT ?? 3101)
const CLIENT_DIR = process.env.JPSTUDY_CLIENT_DIR

const app = Fastify({ logger: { level: 'warn' }, bodyLimit: 10 * 1024 * 1024 })
await app.register(fastifyMultipart, { limits: { fileSize: 500 * 1024 * 1024, files: 20 } })

const id = (req) => Number(req.params.id)
const notFound = (reply, what = 'Not found') => reply.code(404).send({ error: what })

// ---------- Status ----------
app.get('/api/health', async () => ({ ok: true, model: MODEL, claudeCode: findClaudeCode() }))

// ---------- Chats ----------
app.get('/api/chats', async () => listChats())
app.post('/api/chats', async () => createChat())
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
  if (!content) return reply.code(400).send({ error: 'Empty message.' })
  const chat = getChat(id(req))
  if (!chat) return notFound(reply)
  const context = chat.test_id ? tests.askContext(chat.test_id, String(req.body?.question ?? '')) : ''
  reply.hijack()
  const res = reply.raw
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' })
  const emit = (ev) => {
    if (!res.writableEnded) res.write(`data: ${JSON.stringify(ev)}\n\n`)
  }
  // Closing the window (or the request) stops the reply.
  const disconnected = new AbortController()
  res.on('close', () => disconnected.abort())
  try {
    await sendMessage(id(req), content, emit, disconnected.signal, context)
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
app.post('/api/tests/:id/check', guarded((req) => tests.checkQuestion(id(req), String(req.body?.question), req.body?.answer)))
app.post(
  '/api/tests/:id/audio',
  guarded(async (req) => ({ url: `/api/audio/${await tests.testAudio(id(req), String(req.body?.part), req.body?.speed)}` })),
)
app.get('/api/tests/:id/chat', guarded(async (req) => ({ chatId: tests.askChatId(id(req)) })))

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

try {
  await app.listen({ port: PORT, host: '127.0.0.1' })
} catch (err) {
  if (err?.code !== 'EADDRINUSE' || !process.env.JPSTUDY_PORT_FALLBACK) throw err
  await app.listen({ port: 0, host: '127.0.0.1' })
}
export const port = app.server.address().port
setApiBase(`http://127.0.0.1:${port}`)
console.log(`Japanese Studying server on http://127.0.0.1:${port}`)

// Pull in changes made on other devices when the app starts (if Anki is open). JPSTUDY_NO_AUTOSYNC=1 turns it off (tests).
if (!process.env.JPSTUDY_NO_AUTOSYNC) anki.status().then((s) => s.connected && anki.sync())
