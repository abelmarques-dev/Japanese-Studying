// Conversations with the tutor: storage, and one reply at a time per chat through Claude Code (claude.js).

import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { db } from './db.js'
import { runClaude } from './claude.js'
import { learnerContext } from './learner.js'
import { saveImages } from './images.js'

const promptsDir = join(dirname(fileURLToPath(import.meta.url)), 'prompts')
// Read on every reply, so edits to the prompt apply without a restart.
// The learner's profile and recent mistakes are added each time, so every reply is pitched at their level.
const tutorPrompt = () => `${readFileSync(join(promptsDir, 'tutor.md'), 'utf8')}\n\n${learnerContext()}\n`

const toMessage = (m) => ({
  id: m.id,
  role: m.role,
  content: m.content,
  tools: m.tools ? JSON.parse(m.tools) : [],
  images: m.images ? JSON.parse(m.images) : [],
  error: m.error,
  createdAt: m.created_at,
})

// running: a reply is being written in it right now (maybe started from the other device, or before the window was reopened).
export const listChats = () =>
  db
    .prepare('SELECT id, title, origin, updated_at AS updatedAt FROM chats WHERE test_id IS NULL ORDER BY updated_at DESC, id DESC')
    .all()
    .map((c) => ({ ...c, running: running.has(c.id) }))

// origin: the other app that asked for this chat (shown as a tag in the chat list), or null.
export function createChat({ title = null, origin = null } = {}) {
  const { lastInsertRowid } = db.prepare("INSERT INTO chats (title, origin) VALUES (COALESCE(?, 'New chat'), ?)").run(title, origin)
  return db.prepare('SELECT id, title, origin, updated_at AS updatedAt FROM chats WHERE id = ?').get(lastInsertRowid)
}

/** What Claude is told (not stored or shown) when another of the learner's apps sends a message on their behalf. */
export const originContext = (origin) =>
  `[This message was sent from ${origin}, another of the learner's own apps, on their behalf. The learner reads your reply later ` +
  `in this app's Tutor tab. ${origin === 'Japan Guide' ? "Japan Guide helps them prepare to live in Japan (daily life, culture, paperwork), so tie practice to those situations. " : ''}` +
  `Anki changes still go through anki_propose_changes and the learner's approval in this app.]`

export const getChat = (id) => db.prepare('SELECT * FROM chats WHERE id = ?').get(id)
export const renameChat = (id, title) => db.prepare('UPDATE chats SET title = ? WHERE id = ?').run(String(title).slice(0, 100), id)
export const deleteChat = (id) => db.prepare('DELETE FROM chats WHERE id = ?').run(id)
export const listMessages = (chatId) => db.prepare('SELECT * FROM messages WHERE chat_id = ? ORDER BY id').all(chatId).map(toMessage)

function addMessage(chatId, role, content, { tools = null, error = null, images = null } = {}) {
  const { lastInsertRowid } = db
    .prepare('INSERT INTO messages (chat_id, role, content, tools, error, images) VALUES (?, ?, ?, ?, ?, ?)')
    .run(chatId, role, content, tools ? JSON.stringify(tools) : null, error, images?.length ? JSON.stringify(images) : null)
  db.prepare('UPDATE chats SET updated_at = unixepoch() WHERE id = ?').run(chatId)
  return toMessage(db.prepare('SELECT * FROM messages WHERE id = ?').get(lastInsertRowid))
}

/** The earlier conversation as plain text, for starting a fresh Claude Code session that still knows what was said. */
function transcript(messages) {
  // Pictures can't be replayed as text: they are mentioned instead.
  const lines = messages
    .filter((m) => !m.error && (m.content || m.images.length))
    .map((m) => `${m.role === 'user' ? 'Learner' : 'Tutor'}: ${m.images.length ? `[sent ${m.images.length} picture(s), no longer visible] ` : ''}${m.content}`)
  if (!lines.length) return ''
  return `(Our conversation so far, for context:)\n\n${lines.join('\n\n')}\n\n(The learner's new message:)\n\n`
}

const running = new Map() // chatId → AbortController
/** How many replies are being written right now (the background server waits for them before handing over). */
export const activeReplies = () => running.size

/**
 * Adds the learner's message and streams the tutor's reply. `emit` receives { type: 'user', message }, { type: 'text', text },
 * { type: 'tool', name, input }, and finally { type: 'done', message } or { type: 'error', message }.
 */
// context: text Claude gets before the message (e.g. which exercise question the learner is on); it is not stored or shown.
// images: pictures sent with the message ([{ type, data (base64) }]), stored and shown with it.
export async function sendMessage(chatId, content, emit, signal, context = '', images = []) {
  const chat = getChat(chatId)
  if (!chat) throw new Error('No such chat.')
  if (running.has(chatId)) throw new Error('The tutor is still answering in this chat.')
  const controller = new AbortController()
  signal?.addEventListener('abort', () => controller.abort(), { once: true })
  running.set(chatId, controller)

  const earlier = listMessages(chatId)
  let pictures
  try {
    pictures = saveImages(images)
  } catch (err) {
    running.delete(chatId)
    throw err
  }
  if (!content && pictures.length) content = pictures.length === 1 ? '(a picture)' : `(${pictures.length} pictures)`
  const userMessage = addMessage(chatId, 'user', content, { images: pictures.map((p) => p.file) })
  emit({ type: 'user', message: userMessage })
  if (chat.title === 'New chat') {
    const title = content.replace(/\s+/g, ' ').trim().slice(0, 50)
    renameChat(chatId, title.length < content.trim().length ? `${title}…` : title)
  }

  const withContext = context ? `${context}\n\n[The learner's message:]\n${content}` : content
  let streamed = ''
  const tools = []
  const onEvent = (ev) => {
    if (ev.type === 'text') streamed += ev.text
    if (ev.type === 'tool') tools.push({ name: ev.name, input: ev.input, at: ev.at })
    emit(ev)
  }
  const attempt = (sessionId, resume, prompt) =>
    runClaude({ system: tutorPrompt(), prompt, sessionId, resume, chatId, onEvent, signal: controller.signal, images: pictures.map(({ mediaType, data }) => ({ mediaType, data })) })

  try {
    let result
    if (chat.session_id) {
      try {
        result = await attempt(chat.session_id, true, withContext)
      } catch (err) {
        if (err.kind !== 'no_session') throw err
        // Claude Code's copy of the conversation is gone: start a new session from our own copy.
        streamed = ''
        result = await attempt(randomUUID(), false, transcript(earlier) + withContext)
      }
    } else {
      result = await attempt(randomUUID(), false, transcript(earlier) + withContext)
    }
    db.prepare('UPDATE chats SET session_id = ? WHERE id = ?').run(result.sessionId, chatId)
    const message = addMessage(chatId, 'assistant', result.text, { tools: result.tools })
    emit({ type: 'done', message })
  } catch (err) {
    const lead = streamed.length - streamed.trimStart().length
    const message = addMessage(chatId, 'assistant', streamed.trim(), { tools: tools.map((t) => ({ ...t, at: Math.max(0, (t.at ?? 0) - lead) })), error: err.message })
    emit({ type: 'error', message })
  } finally {
    running.delete(chatId)
  }
}

export function stopReply(chatId) {
  running.get(chatId)?.abort()
}
