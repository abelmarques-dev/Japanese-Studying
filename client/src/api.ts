// Talking to the app's server.

export type Chat = { id: number; title: string; updatedAt: number }
export type ToolCall = { name: string; input: Record<string, unknown> }
export type Message = { id?: number; role: 'user' | 'assistant'; content: string; tools: ToolCall[]; error: string | null; createdAt?: number }
export type Book = { id: number; title: string; author: string | null; format: string; chars: number; chapters: number; addedAt: number }
export type Chapter = { chapter: number; title: string; chars: number; passages: number }
export type ChapterText = { title: string; totalPassages: number; passages: { passage: number; text: string }[] }
export type SearchHit = { bookId: number; book: string; chapter: number; chapterTitle: string; passage: number; snippet: string }
export type ImportResult = { file: string; book?: Book; error?: string }

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body !== undefined && !(body instanceof FormData) ? { 'content-type': 'application/json' } : undefined,
    body: body instanceof FormData ? body : body !== undefined ? JSON.stringify(body) : undefined,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error ?? `${res.status} ${res.statusText}`)
  return data as T
}

export const api = {
  health: () => request<{ ok: boolean; model: string; claudeCode: string }>('GET', '/api/health'),
  chats: () => request<Chat[]>('GET', '/api/chats'),
  createChat: () => request<Chat>('POST', '/api/chats'),
  renameChat: (id: number, title: string) => request('PATCH', `/api/chats/${id}`, { title }),
  deleteChat: (id: number) => request('DELETE', `/api/chats/${id}`),
  messages: (id: number) => request<Message[]>('GET', `/api/chats/${id}/messages`),
  stop: (id: number) => request('POST', `/api/chats/${id}/stop`),
  books: () => request<Book[]>('GET', '/api/books'),
  importBooks: (files: File[]) => {
    const form = new FormData()
    for (const f of files) form.append('file', f, f.name)
    return request<ImportResult[]>('POST', '/api/books', form)
  },
  deleteBook: (id: number) => request('DELETE', `/api/books/${id}`),
  chapters: (bookId: number) => request<Chapter[]>('GET', `/api/books/${bookId}/chapters`),
  chapter: (bookId: number, chapter: number) => request<ChapterText>('GET', `/api/books/${bookId}/chapters/${chapter}`),
  search: (q: string, bookId?: number) => request<SearchHit[]>('GET', `/api/search?q=${encodeURIComponent(q)}${bookId ? `&book=${bookId}` : ''}`),
}

export type AnkiStatus = { connected: boolean; version?: number; profile?: string | null; error?: string; canLaunch?: boolean; pending: number; lastSync: SyncResult | null }
export type SyncResult = { ok: boolean; at: number; error?: string }
export type Deck = { id: number; name: string; new: number; learning: number; review: number; total: number }
export type AnkiNote = { id: number; noteType: string; fields: Record<string, string>; tags: string[]; decks: string[] }
export type AnkiChange = {
  type: 'add_note' | 'update_note' | 'delete_note' | 'move_note' | 'create_deck'
  deck?: string
  noteType?: string
  noteId?: number
  fields?: Record<string, string>
  tags?: string[]
  approved: boolean
  warning?: string
  result?: { ok: boolean; error?: string; noteId?: number }
}
export type ChangeEdit = { approved?: boolean; fields?: Record<string, string>; tags?: string[] }
export type Proposal = {
  id: number
  chatId: number | null
  summary: string
  changes: AnkiChange[]
  before: { notes?: Record<string, AnkiNote> }
  status: 'pending' | 'applied' | 'partial' | 'failed' | 'rejected' | 'undone'
  backupDir: string | null
  log: string[]
  createdAt: number
  decidedAt: number | null
}

export const ankiApi = {
  status: () => request<AnkiStatus>('GET', '/api/anki/status'),
  launch: () => request<AnkiStatus>('POST', '/api/anki/launch', {}),
  sync: () => request<SyncResult>('POST', '/api/anki/sync', {}),
  decks: () => request<Deck[]>('GET', '/api/anki/decks'),
  proposals: (chatId?: number) => request<Proposal[]>('GET', `/api/anki/proposals${chatId ? `?chat=${chatId}` : ''}`),
  apply: (id: number, edits: Record<number, ChangeEdit>) => request<Proposal>('POST', `/api/anki/proposals/${id}/apply`, { edits }),
  reject: (id: number) => request<Proposal>('POST', `/api/anki/proposals/${id}/reject`, {}),
  undo: (id: number) => request<Proposal>('POST', `/api/anki/proposals/${id}/undo`, {}),
}

export type StreamEvent =
  | { type: 'user'; message: Message }
  | { type: 'text'; text: string }
  | { type: 'tool'; name: string; input: Record<string, unknown> }
  | { type: 'done'; message: Message }
  | { type: 'error'; message: Message }

/** Sends a message and calls onEvent for each event of the streamed reply. */
export async function sendMessage(chatId: number, content: string, onEvent: (ev: StreamEvent) => void) {
  const res = await fetch(`/api/chats/${chatId}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content }),
  })
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}))
    throw new Error(data.error ?? `${res.status} ${res.statusText}`)
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += value
    let end
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const chunk = buffer.slice(0, end)
      buffer = buffer.slice(end + 2)
      const data = chunk.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n')
      if (data) onEvent(JSON.parse(data))
    }
  }
}
