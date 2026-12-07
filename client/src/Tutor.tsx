import { Fragment, useEffect, useRef, useState } from 'react'
import { api, ankiApi, sendMessage, type Chat, type Message, type Proposal, type ToolCall } from './api'
import { Markdown, stripFurigana } from './Markdown'
import { ProposalCard } from './ProposalCard'
import { picturesIn, toPicture } from './pictures'
import { useAutoGrow } from './autogrow'
import { MicButton, transcribe } from './Speaking'
import type { Picture } from './api'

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

function ToolList({ tools }: { tools: ToolCall[] }) {
  return (
    <ul className="tools">
      {tools.map((t, j) => (
        <li key={j}>{toolLabel(t)}</li>
      ))}
    </ul>
  )
}

/**
 * A reply with its tool uses where they happened, between the paragraphs written before and after them (as in Claude Code).
 * Replies saved before positions were recorded show their tools above the text.
 */
function AssistantBody({ m }: { m: Message }) {
  if (!m.tools.length) return m.content ? <Markdown text={m.content} /> : null
  if (m.tools.some((t) => t.at == null))
    return (
      <>
        <ToolList tools={m.tools} />
        {m.content && <Markdown text={m.content} />}
      </>
    )
  const parts: ({ text: string } | { tools: ToolCall[] })[] = []
  let from = 0
  for (const tool of [...m.tools].sort((a, b) => a.at! - b.at!)) {
    const at = Math.min(Math.max(tool.at!, from), m.content.length)
    const text = m.content.slice(from, at)
    if (text.trim()) parts.push({ text })
    const last = parts[parts.length - 1]
    if (last && 'tools' in last) last.tools.push(tool)
    else parts.push({ tools: [tool] })
    from = at
  }
  const rest = m.content.slice(from)
  if (rest.trim()) parts.push({ text: rest })
  return (
    <>
      {parts.map((p, i) => ('tools' in p ? <ToolList key={i} tools={p.tools} /> : <Markdown key={i} text={p.text} />))}
    </>
  )
}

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

type Work = { started: number; lastAt: number; last: 'start' | 'text' | 'tool'; tool: ToolCall | null }

// What a running tool is doing, in the present tense (the finished line in the reply says what it did).
const DOING: Record<string, string> = {
  list_books: 'Looking at your library',
  list_chapters: 'Looking at a book',
  search_books: 'Searching your books',
  read_chapter: 'Reading a chapter',
  anki_decks: 'Looking at your Anki decks',
  anki_note_types: 'Looking at your note types',
  anki_find_notes: 'Searching Anki',
  anki_card_stats: 'Checking review stats',
  anki_propose_changes: 'Preparing Anki changes',
  create_test: 'Writing the test',
  update_learner_profile: 'Updating your profile',
}

/** Shown under the reply while the tutor works: a moving mark, how long it has been at it, and what it's doing right now. */
function WorkingIndicator({ work }: { work: { current: Work } }) {
  const [, tick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 400)
    return () => clearInterval(t)
  }, [])
  const w = work.current
  const now = Date.now()
  const seconds = Math.floor((now - w.started) / 1000)
  const quiet = now - w.lastAt
  // Text arriving: writing. Right after a tool started: that tool. Otherwise (between steps, or before the first word): thinking.
  const doing =
    w.last === 'text' && quiet < 1200
      ? 'Writing'
      : w.last === 'tool' && w.tool && quiet < 3000 // lookups finish in a second or two; after that it's thinking about the results
        ? `${DOING[w.tool.name] ?? 'Working'}${w.tool.name === 'anki_find_notes' || w.tool.name === 'search_books' ? `: ${String(w.tool.input.query ?? '').slice(0, 40)}` : ''}`
        : 'Thinking'
  return (
    <div className="working" aria-live="polite">
      <span className="working-mark" aria-hidden="true">✿</span>
      <span className="working-what">{doing}…</span>
      <span className="working-time">{seconds}s</span>
    </div>
  )
}

export function Tutor({ active, onPendingChange, onBusy }: { active: boolean; onPendingChange: () => void; onBusy?: (busy: boolean) => void }) {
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
  // The rail's 先生 button shows the tutor working, also from other tabs.
  useEffect(() => onBusy?.(busy), [busy])
  const [error, setError] = useState<string | null>(null)
  const [proposals, setProposals] = useState<Proposal[]>([])
  const [furigana, setFurigana] = useState(() => localStorage.getItem('furigana') !== 'off')
  const bottom = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  useAutoGrow(input, draft)
  // The chat a reply is streaming into: its messages live in state, so switching to it must not reload them over the stream.
  const streaming = useRef<number | null>(null)
  // What the tutor is doing right now (for the working indicator).
  const work = useRef<Work>({ started: 0, lastAt: 0, last: 'start', tool: null })
  // Pictures waiting to be sent with the next message (pasted, dropped or picked with 📎).
  const [pictures, setPictures] = useState<Picture[]>([])
  const [dragging, setDragging] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  async function addPictures(files: File[]) {
    try {
      const made = await Promise.all(files.map((f) => toPicture(f, f.name || 'screenshot')))
      setPictures((all) => {
        const next = [...all, ...made]
        if (next.length > 10) setError('At most 10 pictures per message: send these, then the rest.')
        return next.slice(0, 10)
      })
    } catch (e) {
      setError((e as Error).message)
    }
  }

  // The first time the list loads on a device that has no open chat remembered (e.g. the phone), the most recent conversation opens.
  const firstLoad = useRef(true)
  const loadChats = () =>
    api
      .chats()
      .then((list) => {
        setChats(list)
        const first = firstLoad.current
        firstLoad.current = false
        setCurrent((c) => {
          if (c != null && !list.some((x) => x.id === c)) return null // the remembered chat was deleted: the start screen
          if (c == null && first && list.length) return list[0].id
          return c
        })
      })
      .catch((e) => setError(e.message))
  // The phone and the computer share the same conversations: coming back to this page (or to the app) picks up what the other
  // device wrote meanwhile. Not while a reply is streaming here (it would be overwritten).
  const refresh = () => {
    if (streaming.current != null) return
    loadChats()
    if (current != null) api.messages(current).then(setMessages).catch(() => {})
  }
  const refreshRef = useRef(refresh)
  refreshRef.current = refresh
  useEffect(() => {
    if (active) refreshRef.current()
  }, [active])
  useEffect(() => {
    const onBack = () => document.visibilityState === 'visible' && refreshRef.current()
    document.addEventListener('visibilitychange', onBack)
    window.addEventListener('focus', onBack)
    return () => {
      document.removeEventListener('visibilitychange', onBack)
      window.removeEventListener('focus', onBack)
    }
  }, [])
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

  // Renaming happens in place (the title becomes a text field): the app's window has no prompt() dialog.
  const [renaming, setRenaming] = useState<{ id: number; title: string } | null>(null)
  async function finishRename(save: boolean) {
    const r = renaming
    setRenaming(null)
    const chat = chats.find((c) => c.id === r?.id)
    if (!r || !save || !chat || !r.title.trim() || r.title.trim() === chat.title) return
    setChats((all) => all.map((c) => (c.id === r.id ? { ...c, title: r.title.trim() } : c)))
    try {
      await api.renameChat(r.id, r.title.trim())
    } catch (e) {
      setError((e as Error).message)
    }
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
    // The pictures waiting in the tray go with a message typed here (not with requests from other pages).
    const withPictures = text === draft && !inNewChat ? pictures : []
    if (!content && !withPictures.length) return
    if (busy) return setError('The tutor is still answering. Try again when it has finished.')
    setError(null)
    setBusy(true)
    work.current = { started: Date.now(), lastAt: Date.now(), last: 'start', tool: null }
    if (text === draft && !inNewChat) setDraft('') // sending the draft (not a starter suggestion): clear it, and its saved copy
    if (withPictures.length) setPictures([])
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
        else if (ev.type === 'text') {
          work.current = { ...work.current, lastAt: Date.now(), last: 'text' }
          update((m) => ({ ...m, content: m.content + ev.text }))
        }
        else if (ev.type === 'tool') {
          work.current = { ...work.current, lastAt: Date.now(), last: 'tool', tool: { name: ev.name, input: ev.input } }
          update((m) => ({ ...m, tools: [...m.tools, { name: ev.name, input: ev.input, at: ev.at ?? m.content.length }] }))
        }
        else if (ev.type === 'done' || ev.type === 'error') update(() => ev.message)
      }, undefined, withPictures)
    } catch (e) {
      setError((e as Error).message)
      // Not sent: give the pictures back, so they aren't lost.
      if (withPictures.length) setPictures((p) => (p.length ? p : withPictures))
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

  // A reply running in this chat that this window isn't receiving (started before the window was reopened, or on the other device):
  // shown as in progress, and looked at every few seconds until it is done.
  const elsewhere = !busy && !!chats.find((c) => c.id === current)?.running
  useEffect(() => {
    if (!elsewhere || !active) return
    const t = setInterval(() => refreshRef.current(), 4000)
    return () => clearInterval(t)
  }, [elsewhere, active])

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

  return (
    <div className="tutor">
      <aside className="chat-list">
        <button className="primary wide" onClick={newChat} disabled={busy}>
          + New chat
        </button>
        <ul>
          {chats.map((c) => (
            <li key={c.id} className={c.id === current ? 'active' : ''} onClick={() => !busy && setCurrent(c.id)}>
              {renaming?.id === c.id ? (
                <input
                  className="rename"
                  autoFocus
                  value={renaming.title}
                  onClick={(e) => e.stopPropagation()}
                  onFocus={(e) => e.target.select()}
                  onChange={(e) => setRenaming({ id: c.id, title: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) finishRename(true)
                    if (e.key === 'Escape') finishRename(false)
                  }}
                  onBlur={() => finishRename(true)}
                />
              ) : (
                <span className="title" title={c.origin ? `Asked from ${c.origin}: ${c.title}` : c.title}>
                  {c.origin && <span className="origin">{c.origin}</span>}
                  {c.origin && c.title.startsWith(`${c.origin}:`) ? c.title.slice(c.origin.length + 1).trim() : c.title}
                </span>
              )}
              <span className="actions">
                <button title="Rename" onClick={(e) => (e.stopPropagation(), setRenaming({ id: c.id, title: c.title }))}>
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
              {m.role === 'user' && m.tools.length > 0 && <ToolList tools={m.tools} />}
              {m.images && m.images.length > 0 && (
                <div className="sent-pictures">
                  {m.images.map((f) => (
                    <a key={f} href={`/api/images/${f}`} target="_blank" rel="noreferrer" title="Open full size">
                      <img src={`/api/images/${f}`} alt="" />
                    </a>
                  ))}
                </div>
              )}
              {m.role === 'user' ? <div className="user-text">{m.content}</div> : <AssistantBody m={m} />}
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
          {busy && <WorkingIndicator work={work} />}
          {elsewhere && (
            <div className="working" aria-live="polite">
              <span className="working-mark" aria-hidden="true">
                ✿
              </span>
              <span className="working-what">Still writing a reply…</span>
              <span className="working-time">it appears here when it's done</span>
            </div>
          )}
          <div ref={bottom} />
        </div>

        {error && <div className="error banner">⚠ {error}</div>}
        {pictures.length > 0 && (
          <div className="picture-tray">
            {pictures.map((p, i) => (
              <span key={i} className="picture-thumb" title={p.name}>
                <img src={p.preview} alt={p.name} />
                <button type="button" title="Remove" onClick={() => setPictures((all) => all.filter((_, j) => j !== i))}>
                  ×
                </button>
              </span>
            ))}
            <span className="muted small">
              {pictures.length} picture{pictures.length === 1 ? '' : 's'} will be sent with your message
            </span>
          </div>
        )}
        <form
          className={`composer ${dragging ? 'dragging' : ''}`}
          onSubmit={(e) => {
            e.preventDefault()
            send()
          }}
          onDragOver={(e) => {
            if ([...e.dataTransfer.items].some((i) => i.type.startsWith('image/'))) {
              e.preventDefault()
              setDragging(true)
            }
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            const files = picturesIn(e.dataTransfer.items)
            if (!files.length) return
            e.preventDefault()
            setDragging(false)
            addPictures(files)
          }}
        >
          <button type="button" className="attach" title="Add pictures (or paste them with Ctrl+V, or drop them here)" onClick={() => picker.current?.click()}>
            📎
          </button>
          {/* Speak instead of typing: what was said is written into the box as 🎤「…」, to check (and fix) before sending. */}
          <span className="attach voice" title="Speak (Japanese): press, talk, press again. What you said appears in the box to check before sending.">
            <MicButton
              busyLabel="…"
              onDone={async (audio) => {
                const { text } = await transcribe(audio)
                if (!text.trim()) throw new Error('Nothing was heard.')
                setDraft((draft ? `${draft.trimEnd()} ` : '') + `🎤「${text.trim()}」`)
                input.current?.focus()
              }}
            />
          </span>
          <input
            ref={picker}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            multiple
            hidden
            onChange={(e) => {
              addPictures([...(e.target.files ?? [])])
              e.target.value = ''
            }}
          />
          <textarea
            ref={input}
            value={draft}
            placeholder="Message 先生…"
            title="Ask anything, or write Japanese to have it corrected. Enter sends, Shift+Enter starts a new line, Ctrl+V adds screenshots."
            onPaste={(e) => {
              const files = picturesIn(e.clipboardData?.items)
              if (files.length) {
                e.preventDefault()
                addPictures(files)
              }
            }}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              // Enter while composing Japanese with the IME confirms the conversion; it must not send.
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                send()
              }
            }}
            rows={1}
          />
          {busy && current != null ? (
            <button type="button" onClick={() => api.stop(current)}>
              Stop
            </button>
          ) : (
            <button className="primary" type="submit" disabled={!draft.trim() && !pictures.length}>
              Send
            </button>
          )}
        </form>
      </section>
    </div>
  )
}
