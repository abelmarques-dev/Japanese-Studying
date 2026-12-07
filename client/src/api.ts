// Talking to the app's server.

// origin: the other app that asked for this chat (e.g. 'Japan Guide'), shown as a tag.
export type Chat = { id: number; title: string; updatedAt: number; running?: boolean; origin?: string | null }
// at: where in the reply's text it was used (older replies have none: their tools are shown above the text).
export type ToolCall = { name: string; input: Record<string, unknown>; at?: number }
export type Message = { id?: number; role: 'user' | 'assistant'; content: string; tools: ToolCall[]; images?: string[]; error: string | null; createdAt?: number }
/** A picture to send with a message: its type and its bytes as base64. */
export type Picture = { type: string; data: string; name?: string; preview?: string }
export type Book = { id: number; title: string; author: string | null; format: string; chars: number; chapters: number; addedAt: number }
export type Chapter = { chapter: number; title: string; chars: number; passages: number }
export type ChapterText = { title: string; totalPassages: number; passages: { passage: number; text: string }[] }
export type SearchHit = { bookId: number; book: string; chapter: number; chapterTitle: string; passage: number; snippet: string }
export type ImportResult = { file: string; book?: Book; error?: string }

const OFFLINE = 'No connection to the computer. Try again in a moment.'

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(path, {
      method,
      headers: body !== undefined && !(body instanceof FormData) ? { 'content-type': 'application/json' } : undefined,
      body: body instanceof FormData ? body : body !== undefined ? JSON.stringify(body) : undefined,
    })
  } catch {
    throw new Error(OFFLINE) // the phone lost its connection, or the computer is off
  }
  let data: { error?: string; kind?: string } | null
  try {
    data = await res.json()
  } catch {
    // Not an answer from the app (e.g. a proxy's error page while the computer is unreachable).
    if (!res.ok) throw new Error(OFFLINE)
    data = null
  }
  // This phone was signed out (on the computer, or the password changed): back to the sign-in.
  if (res.status === 401 && data?.kind === 'login') window.dispatchEvent(new Event('app:login'))
  if (!res.ok) throw new Error(data?.error ?? `${res.status} ${res.statusText}`)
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

// ---------- Plan usage, settings, audio ----------
export type LimitWindow = { utilization: number | null; resetsAt: number | null; status: string | null }
export type Limits = { at: number; status: string | null; session: LimitWindow | null; week: LimitWindow | null } | null
export type Settings = {
  azure: { region: string; hasKey: boolean; keyHint: string; eleven: { hasKey: boolean; keyHint: string; model: string } }
  voices: { id: string; label: string; engine: 'azure' | 'eleven'; role: string }[]
}
export type ElevenUsage = { used: number; limit: number; resetsAt: number | null; tier: string } | null
export type AudioLine = { voice?: string; speaker?: string; text: string }

export const settingsApi = {
  limits: () => request<Limits>('GET', '/api/claude/limits'),
  refreshLimits: () => request<Limits>('POST', '/api/claude/limits/refresh', {}),
  get: () => request<Settings>('GET', '/api/settings'),
  saveAzure: (s: { key?: string; region?: string; elevenKey?: string; elevenModel?: string }) => request<Settings['azure']>('PUT', '/api/settings/azure', s),
  elevenUsage: () => request<ElevenUsage>('GET', '/api/settings/eleven/usage'),
  tts: (lines: AudioLine[], speed = 'natural') => request<{ url: string }>('POST', '/api/tts', { lines, speed }),
}

// ---------- Tests and exercises ----------
export type Kind = 'test' | 'exercise'
export type QuestionType = 'multiple_choice' | 'short_answer' | 'long_answer' | 'speaking'
export type Question = {
  id: string
  type: QuestionType
  prompt: string
  choices?: string[]
  points: number
  hasAudio: boolean
  key?: { answer: string | number; acceptable?: string[]; explanation?: string }
  script?: AudioLine[]
}
export type Section = { title: string; type: string; instructions: string; passage: string; hasAudio: boolean; questions: Question[]; script?: AudioLine[] }
export type Grade = { score: number; max: number; correct: boolean; feedback: string; auto: boolean }
export type TestStatus = 'new' | 'in_progress' | 'grading' | 'graded' | 'grading_failed'
export type TestSummary = {
  id: number
  kind: Kind
  title: string
  description: string
  status: TestStatus
  isNew: boolean
  newResult: boolean
  score: { total: number; max: number } | null
  createdAt: number
}
export type Test = {
  id: number
  kind: Kind
  title: string
  description: string
  status: TestStatus
  error: string | null
  content: { sections: Section[]; timeLimit?: number; jlpt?: string }
  startedAt: number | null
  answers: Record<string, string | number>
  result: { questions: Record<string, Grade>; total?: number; max?: number; summary?: string } | null
}

export const testsApi = {
  list: (kind: Kind) => request<TestSummary[]>('GET', `/api/tests?kind=${kind}`),
  unseen: () => request<Record<Kind, number>>('GET', '/api/tests/unseen'),
  markSeen: (kind: Kind) => request<Record<Kind, number>>('POST', '/api/tests/seen', { kind }),
  get: (id: number) => request<Test>('GET', `/api/tests/${id}`),
  remove: (id: number) => request('DELETE', `/api/tests/${id}`),
  saveAnswers: (id: number, answers: Record<string, string | number>) => request('PUT', `/api/tests/${id}/answers`, { answers }),
  submit: (id: number) => request<Test>('POST', `/api/tests/${id}/submit`, {}),
  start: (id: number) => request<Test>('POST', `/api/tests/${id}/start`, {}),
  check: (id: number, question: string, answer: string | number | undefined) => request<Test>('POST', `/api/tests/${id}/check`, { question, answer }),
  audio: (id: number, part: string, speed = 'natural') => request<{ url: string }>('POST', `/api/tests/${id}/audio`, { part, speed }),
  chat: (id: number) => request<{ chatId: number }>('GET', `/api/tests/${id}/chat`),
}

// ---------- The learner ----------
export type Profile = { lesson: string; notes: string; updatedAt: number | null }
export type Mistake = {
  id: number
  testId: number | null
  testTitle: string | null
  questionId: string
  sectionType: string | null
  topic: string
  prompt: string
  given: string | null
  correct: string | null
  note: string | null
  status: 'open' | 'reviewed' | 'known'
  createdAt: number
}
export type Progress = {
  tests: { id: number; title: string; total: number; max: number; at: number }[]
  bySection: { type: string; score: number; max: number; questions: number }[]
  exerciseChecks: number
  openMistakes: number
}
export const learnerApi = {
  profile: () => request<Profile>('GET', '/api/learner/profile'),
  saveProfile: (p: Partial<Profile>) => request<Profile>('PUT', '/api/learner/profile', p),
  mistakes: (status?: string) => request<Mistake[]>('GET', `/api/learner/mistakes${status ? `?status=${status}` : ''}`),
  setStatus: (ids: number[], status: Mistake['status']) => request<{ open: number }>('POST', '/api/learner/mistakes/status', { ids, status }),
  describe: (ids: number[]) => request<{ text: string }>('POST', '/api/learner/mistakes/describe', { ids }),
  progress: () => request<Progress>('GET', '/api/progress'),
}

/** Hands a request to the tutor: the app opens the Tutor tab, starts a new chat and sends it (see Tutor and App). */
export function askTutor(text: string) {
  window.dispatchEvent(new CustomEvent('tutor:ask', { detail: { text } }))
}

export type StreamEvent =
  | { type: 'user'; message: Message }
  | { type: 'text'; text: string }
  | { type: 'tool'; name: string; input: Record<string, unknown>; at?: number }
  | { type: 'done'; message: Message }
  | { type: 'error'; message: Message }

/** Sends a message and calls onEvent for each event of the streamed reply. */
export async function sendMessage(chatId: number, content: string, onEvent: (ev: StreamEvent) => void, question?: string, images: Picture[] = []) {
  const res = await fetch(`/api/chats/${chatId}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content, question, images: images.map(({ type, data }) => ({ type, data })) }),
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
