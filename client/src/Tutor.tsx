import { Fragment, useEffect, useRef, useState } from 'react'
import { api, ankiApi, sendMessage, type Chat, type Message, type Proposal, type ToolCall } from './api'
import { Markdown, stripFurigana } from './Markdown'
import { ProposalCard } from './ProposalCard'

const TOOL_LABELS: Record<string, (input: Record<string, unknown>) => string> = {
  list_books: () => 'Looked at your library',
  list_chapters: (i) => `Looked at the chapters of book ${i.book_id}`,
  search_books: (i) => `Searched your books for “${i.query}”`,
  anki_decks: () => 'Looked at your Anki decks',
  anki_note_types: () => 'Looked at your Anki note types',
  anki_find_notes: (i) => 'Searched Anki: ' + String(i.query),
  anki_card_stats: (i) => 'Checked review stats: ' + String(i.query),
  anki_propose_changes: () => 'Proposed Anki changes (see below)',
  create_test: (i) => `Made ${i.kind === 'exercise' ? 'an exercise (Practice tab)' : 'a test (Tests tab)'}: ${String(i.title ?? '')}`,
  read_chapter: (i) => `Read book ${i.book_id}, chapter ${i.chapter}`,
}
const toolLabel = (t: ToolCall) => TOOL_LABELS[t.name]?.(t.input) ?? `Used ${t.name}`

const STARTERS = [
  'Quiz me on Genki I Lesson 3 vocabulary, one word at a time.',
  'Explain the difference between は and が with simple examples.',
  'Check my sentence: わたしはきのう図書館に勉強しました。',
  'Which of my Anki cards am I struggling with most?',
]

// Remembered across restarts (in this window's storage): the open chat, and each chat's unsent draft.
const store = {
  get: (key: string) => {
    try {
      return localStorage.getItem(key)
    } catch {
      return null
    }
  },
  set: (key: string, value: string | null) => {
    try {
      if (value) localStorage.setItem(key, value)
      else localStorage.removeItem(key)
    } catch {
      // storage unavailable: just not remembered
    }
  },
}
const draftKey = (chatId: number | null) => `tutor.draft.${chatId ?? 'new'}`
const OPEN_CHAT = 'tutor.openChat'

export function Tutor({ active, onPendingChange }: { active: boolean; onPendingChange: () => void }) {
  const [chats, setChats] = useState<Chat[]>([])
  const [current, setCurrent] = useState<number | null>(() => Number(store.get(OPEN_CHAT)) || null)
  const [messages, setMessages] = useState<Message[]>([])
  const [draft, setDraftState] = useState(() => store.get(draftKey(Number(store.get(OPEN_CHAT)) || null)) ?? '')
  // Typing saves the draft for the open chat as it goes.
  const setDraft = (text: string) => {
    setDraftState(text)
    store.set(draftKey(current), text)
  }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [proposals, setProposals] = useState<Proposal[]>([])
  const [furigana, setFurigana] = useState(() => localStorage.getItem('furigana') !== 'off')
  const bottom = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  // The chat a reply is streaming into: its messages live in state, so switching to it must not reload them over the stream.
  const streaming = useRef<number | null>(null)

  const loadChats = () =>
    api
      .chats()
      .then((list) => {
        setChats(list)
        // The remembered chat was deleted: show the start screen instead.
        setCurrent((c) => (c != null && !list.some((x) => x.id === c) ? null : c))
      })
      .catch((e) => setError(e.message))
  // Anki proposals made in this chat, shown under the reply that made them.
  const loadProposals = (chatId: number | null) => {
    if (chatId == null) return setProposals([])
    ankiApi.proposals(chatId).then((ps) => setProposals(ps.reverse())).catch(() => {})
  }
  // Also on coming back to this page: a proposal may have been approved on the Anki page meanwhile.
  useEffect(() => {
    if (active) loadProposals(current)
  }, [current, active])

  useEffect(() => {
    loadChats()
  }, [])
  useEffect(() => {
    try {
      localStorage.setItem('furigana', furigana ? 'on' : 'off')
    } catch {
      // storage unavailable: the setting just isn't remembered
    }
  }, [furigana])
  // Switching chats: remember which one is open, and bring back its unsent draft.
  const shownChat = useRef(current)
  useEffect(() => {
    store.set(OPEN_CHAT, current != null ? String(current) : null)
    if (shownChat.current !== current) {
      shownChat.current = current
      setDraftState(store.get(draftKey(current)) ?? '')
    }
  }, [current])
  useEffect(() => {
    if (current == null) return setMessages([])
    if (streaming.current === current) return
    api.messages(current).then(setMessages).catch((e) => setError(e.message))
  }, [current])
  // Scroll to the newest message, also when coming back to this page (it keeps running while another page is shown).
  useEffect(() => {
    if (active) bottom.current?.scrollIntoView({ block: 'end' })
  }, [messages, active])

  async function newChat() {
    const chat = await api.createChat()
    setChats((c) => [chat, ...c])
    setCurrent(chat.id)
    input.current?.focus()
  }

  async function removeChat(id: number) {
    if (!confirm('Delete this chat?')) return
    await api.deleteChat(id)
    store.set(draftKey(id), null)
    if (current === id) setCurrent(null)
    loadChats()
  }

  async function renameChat(chat: Chat) {
    const title = prompt('Rename chat', chat.title)
    if (!title?.trim()) return
    await api.renameChat(chat.id, title.trim())
    loadChats()
  }

  // Requests from elsewhere in the app (e.g. "make Anki cards for these mistakes" on the Progress page) start a new chat here.
  const sendRef = useRef<(text: string, inNewChat?: boolean) => void>(() => {})
  useEffect(() => {
    const onAsk = (e: Event) => sendRef.current((e as CustomEvent<{ text: string }>).detail.text, true)
    window.addEventListener('tutor:ask', onAsk)
    return () => window.removeEventListener('tutor:ask', onAsk)
  }, [])

  async function send(text = draft, inNewChat = false) {
    const content = text.trim()
    if (!content) return
    if (busy) return setError('The tutor is still answering. Try again when it has finished.')
    setError(null)
    setBusy(true)
    if (text === draft && !inNewChat) setDraft('') // sending the draft (not a starter suggestion): clear it, and its saved copy
    let chatId = inNewChat ? null : current
    streaming.current = chatId
    try {
      if (chatId == null) {
        const chat = await api.createChat()
        chatId = chat.id
        streaming.current = chat.id
        setMessages([]) // a request from elsewhere may arrive while another chat is open
        setCurrent(chat.id)
      }
      const pending: Message = { role: 'assistant', content: '', tools: [], error: null }
      // Shows the reply as it streams; replaced by the stored message at the end.
      const update = (fn: (m: Message) => Message) => setMessages((ms) => [...ms.slice(0, -1), fn(ms[ms.length - 1])])
      await sendMessage(chatId, content, (ev) => {
        if (ev.type === 'user') {
          setMessages((ms) => [...ms, ev.message, pending])
          loadChats() // a new chat gets its title from this first message
        }
        else if (ev.type === 'text') update((m) => ({ ...m, content: m.content + ev.text }))
        else if (ev.type === 'tool') update((m) => ({ ...m, tools: [...m.tools, { name: ev.name, input: ev.input }] }))
        else if (ev.type === 'done' || ev.type === 'error') update(() => ev.message)
      })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
      streaming.current = null
      loadChats()
      loadProposals(chatId)
      onPendingChange()
      input.current?.focus()
    }
  }

  sendRef.current = send

  // Each proposal goes after the first reply that finished after it was made (the reply that made it); if none yet, at the end.
  const homeOf = (p: Proposal) => {
    const i = messages.findIndex((m) => m.role === 'assistant' && m.createdAt != null && m.createdAt >= p.createdAt)
    return i < 0 ? messages.length - 1 : i
  }
  const proposalsAfter = (i: number) => proposals.filter((p) => homeOf(p) === i)
  const updateProposal = (p: Proposal) => {
    setProposals((all) => all.map((x) => (x.id === p.id ? p : x)))
    onPendingChange()
  }

  const last = messages[messages.length - 1]
  const thinking = busy && last?.role === 'assistant' && !last.content

  return (
    <div className="tutor">
      <aside className="chat-list">
        <button className="primary wide" onClick={newChat} disabled={busy}>
          + New chat
        </button>
        <ul>
          {chats.map((c) => (
            <li key={c.id} className={c.id === current ? 'active' : ''} onClick={() => !busy && setCurrent(c.id)}>
              <span className="title" title={c.title}>
                {c.title}
              </span>
              <span className="actions">
                <button title="Rename" onClick={(e) => (e.stopPropagation(), renameChat(c))}>
                  ✎
                </button>
                <button title="Delete" onClick={(e) => (e.stopPropagation(), removeChat(c.id))}>
                  ×
                </button>
              </span>
            </li>
          ))}
        </ul>
      </aside>

      <section className={`conversation ${furigana ? '' : 'hide-furigana'}`}>
        <header className="bar">
          <h2>{chats.find((c) => c.id === current)?.title ?? 'Tutor'}</h2>
          <label className="toggle" title="Show readings above kanji">
            <input type="checkbox" checked={furigana} onChange={(e) => setFurigana(e.target.checked)} />
            <ruby>
              振<rt>ふ</rt>
            </ruby>
            <ruby>
              仮名<rt>がな</rt>
            </ruby>
          </label>
        </header>

        <div className="messages">
          {messages.length === 0 && (
            <div className="empty">
              <p className="hello">
                <ruby>
                  何<rt>なに</rt>
                </ruby>
                を
                <ruby>
                  勉強<rt>べんきょう</rt>
                </ruby>
                しましょうか？
              </p>
              <p className="muted">What would you like to study? Try one of these:</p>
              <div className="starters">
                {STARTERS.map((s) => (
                  <button key={s} onClick={() => send(s)} disabled={busy}>
                    {s}
                  </button>
                ))}
              </div>
            </div>
          )}
          {messages.map((m, i) => (
            <Fragment key={m.id ?? `p${i}`}>
            <div className={`message ${m.role}`}>
              {m.tools.length > 0 && (
                <ul className="tools">
                  {m.tools.map((t, j) => (
                    <li key={j}>🔎 {toolLabel(t)}</li>
                  ))}
                </ul>
              )}
              {m.role === 'user' ? <div className="user-text">{m.content}</div> : m.content && <Markdown text={m.content} />}
              {m.error && <div className="error">⚠ {m.error}</div>}
              {m.role === 'assistant' && m.content && !(busy && i === messages.length - 1) && (
                <button className="copy" title="Copy without furigana" onClick={() => navigator.clipboard.writeText(stripFurigana(m.content))}>
                  Copy
                </button>
              )}
            </div>
            {proposalsAfter(i).map((p) => (
              <ProposalCard key={p.id} proposal={p} onChange={updateProposal} />
            ))}
            </Fragment>
          ))}
          {thinking && <div className="thinking">Thinking…</div>}
          <div ref={bottom} />
        </div>

        {error && <div className="error banner">⚠ {error}</div>}
        <form
          className="composer"
          onSubmit={(e) => {
            e.preventDefault()
            send()
          }}
        >
          <textarea
            ref={input}
            value={draft}
            placeholder="Ask anything, or write in Japanese for corrections… (Enter to send, Shift+Enter for a new line)"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              // Enter while composing Japanese with the IME confirms the conversion; it must not send.
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                send()
              }
            }}
            rows={3}
          />
          {busy && current != null ? (
            <button type="button" onClick={() => api.stop(current)}>
              Stop
            </button>
          ) : (
            <button className="primary" type="submit" disabled={!draft.trim()}>
              Send
            </button>
          )}
        </form>
      </section>
    </div>
  )
}
