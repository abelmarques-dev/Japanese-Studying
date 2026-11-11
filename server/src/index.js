import Fastify from 'fastify'
import fastifyStatic from '@fastify/static'
import fastifyMultipart from '@fastify/multipart'
import { existsSync } from 'node:fs'
import { MODEL, findClaudeCode, setApiBase } from './claude.js'
import { createChat, deleteChat, getChat, listChats, listMessages, renameChat, sendMessage, stopReply } from './chat.js'
import { SUPPORTED, deleteBook, importBook, listBooks, listChapters, readChapter, searchBooks } from './library.js'
import { callTool, toolList } from './tools/index.js'
import * as anki from './anki.js'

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
app.post('/api/chats/:id/messages', async (req, reply) => {
  const content = String(req.body?.content ?? '').trim()
  if (!content) return reply.code(400).send({ error: 'Empty message.' })
  if (!getChat(id(req))) return notFound(reply)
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
    await sendMessage(id(req), content, emit, disconnected.signal)
  } catch (err) {
    emit({ type: 'error', message: { role: 'assistant', content: '', error: err.message } })
  }
  res.end()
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
