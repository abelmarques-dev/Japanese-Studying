import { useEffect, useRef, useState } from 'react'
import { api, sendMessage, testsApi, type Grade, type Kind, type Message, type Question, type Section, type Test, type TestSummary } from './api'
import { AudioClip } from './AudioClip'
import { Markdown } from './Markdown'
import { SpokenAnswer } from './Speaking'
import { useAutoGrow } from './autogrow'

const SECTION_LABEL: Record<string, string> = {
  reading: 'Reading 読解',
  grammar: 'Grammar 文法',
  vocabulary: 'Vocabulary 語彙',
  kanji: 'Kanji 漢字',
  listening: 'Listening 聴解',
  writing: 'Writing 作文',
  conversation: 'Conversation 会話',
  translation: 'Translation 翻訳',
  other: 'Other',
}

const STATUS_LABEL: Record<string, string> = {
  new: 'New',
  in_progress: 'In progress',
  grading: 'Being corrected…',
  graded: 'Corrected',
  grading_failed: 'Correction failed',
}

const day = (s: number) => new Date(s * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })

/** The Tests (kind test) or Practice (kind exercise) tab: the list on the left, the open one on the right. */
export function TestsPage({ kind, active, onSeen }: { kind: Kind; active: boolean; onSeen: () => void }) {
  const [list, setList] = useState<TestSummary[]>([])
  const [openId, setOpenId] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = async () => {
    try {
      setList(await testsApi.list(kind))
    } catch (e) {
      setError((e as Error).message)
    }
  }
  // Each time the tab is shown: refresh, then count everything listed as seen (the "new" marks stay visible until next time).
  useEffect(() => {
    if (!active) return
    load().then(() => testsApi.markSeen(kind).then(onSeen).catch(() => {}))
  }, [active])
  // While something is being corrected, keep the list fresh.
  useEffect(() => {
    if (!active || !list.some((t) => t.status === 'grading')) return
    const t = setInterval(load, 4000)
    return () => clearInterval(t)
  }, [active, list])

  const word = kind === 'test' ? 'test' : 'exercise'
  const items = (
    <>
      {list.map((t) => (
        <li key={t.id} className={t.id === openId ? 'active' : ''} onClick={() => setOpenId(t.id)}>
          <span className="title">
            {(t.isNew || t.newResult) && <span className="new-dot" title={t.isNew ? 'New' : 'Newly corrected'} />}
            {t.title}
          </span>
          <span className="meta">
            <span className={`status ${t.status}`}>{t.score ? `${t.score.total} / ${t.score.max}` : kind === 'exercise' ? '' : STATUS_LABEL[t.status]}</span>
            <span>{day(t.createdAt)}</span>
          </span>
        </li>
      ))}
    </>
  )
  return (
    <div className="tests-page">
      <aside className="test-list">
        <h3>{kind === 'test' ? 'Tests 試験' : 'Practice 練習'}</h3>
        {error && <p className="error small">{error}</p>}
        {list.length === 0 && (
          <p className="muted small">
            No {word}s yet. Ask the tutor, e.g. “Make me a {word} on Genki Lesson 4{kind === 'test' ? ', with a listening part' : ''}.”
          </p>
        )}
        <ul>
          {items}
        </ul>
      </aside>
      {openId != null ? (
        <TestView
          key={openId}
          id={openId}
          onChange={load}
          onDeleted={() => {
            setOpenId(null)
            load()
          }}
        />
      ) : (
        <div className="test-empty muted">
          <span className="desktop-only">{list.length ? `Pick a ${word}.` : ''}</span>
          {/* On a phone the side list is tucked behind ☰: with nothing open, the list is shown here instead. */}
          <div className="phone-only inline-list">
            <h3>{kind === 'test' ? 'Tests 試験' : 'Practice 練習'}</h3>
            {list.length === 0 && <p className="muted small">No {word}s yet. Ask the tutor to make one.</p>}
            <ul>{items}</ul>
          </div>
        </div>
      )}
    </div>
  )
}

function TestView({ id, onChange, onDeleted }: { id: number; onChange: () => void; onDeleted: () => void }) {
  const [test, setTest] = useState<Test | null>(null)
  const [answers, setAnswers] = useState<Record<string, string | number>>({})
  const [saved, setSaved] = useState<'saved' | 'saving' | 'unsaved'>('saved')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [focused, setFocused] = useState<string | null>(null)
  const [askOpen, setAskOpen] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingSave = useRef<Record<string, string | number>>({})

  const load = async () => {
    const t = await testsApi.get(id)
    setTest(t)
    setAnswers(t.answers)
    return t
  }
  useEffect(() => {
    load().catch((e) => setError(e.message))
  }, [id])
  // While the test is being corrected, look again every few seconds.
  useEffect(() => {
    if (test?.status !== 'grading') return
    const t = setInterval(async () => {
      const now = await load()
      if (now.status !== 'grading') onChange()
    }, 3000)
    return () => clearInterval(t)
  }, [test?.status])

  const isTest = test?.kind === 'test'
  const locked = isTest && !['new', 'in_progress', 'grading_failed'].includes(test?.status ?? '')

  // A started timed test: count down, and when time is up save the last answers and let the server hand it in.
  const [now, setNow] = useState(Date.now())
  const deadline = test?.content.timeLimit && test.startedAt ? (test.startedAt + test.content.timeLimit * 60) * 1000 : null
  useEffect(() => {
    if (!deadline || locked) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [deadline, locked])
  const left = deadline ? Math.max(0, Math.round((deadline - now) / 1000)) : null
  const timeIsUp = left === 0 && !locked
  useEffect(() => {
    if (!timeIsUp) return
    ;(async () => {
      await flush()
      await new Promise((r) => setTimeout(r, 6000)) // past the server's grace period
      const t = await testsApi.get(id)
      setTest(t)
      setAnswers(t.answers)
      onChange()
    })().catch(() => {})
  }, [timeIsUp])

  // Answers are saved as they're typed (a moment after the last key), so nothing is lost on closing the app.
  function answer(qid: string, value: string | number) {
    setAnswers((a) => ({ ...a, [qid]: value }))
    pendingSave.current[qid] = value
    setSaved('unsaved')
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(flush, 700)
  }
  async function flush() {
    const batch = pendingSave.current
    pendingSave.current = {}
    if (!Object.keys(batch).length) return
    setSaved('saving')
    try {
      await testsApi.saveAnswers(id, batch)
      setSaved('saved')
    } catch (e) {
      setError((e as Error).message)
      setSaved('unsaved')
    }
  }
  useEffect(() => () => void flush(), [])

  async function run(label: string, fn: () => Promise<Test>) {
    setBusy(label)
    setError(null)
    try {
      await flush()
      const t = await fn()
      setTest(t)
      setAnswers(t.answers)
      onChange()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  if (!test) return <div className="test-view">{error ? <p className="error">{error}</p> : <p className="muted">Loading…</p>}</div>

  const timed = isTest && !!test.content.timeLimit
  const waiting = timed && !test.startedAt && !locked // not started yet: the questions stay hidden
  const questions = test.content.sections.flatMap((s) => s.questions)
  const unanswered = questions.filter((q) => answers[q.id] == null || String(answers[q.id]).trim() === '').length
  const numberOf = (qid: string) => questions.findIndex((q) => q.id === qid) + 1

  return (
    <div className="test-wrap">
      <div className="test-view">
        <header className="test-head">
          <div>
            <h2>{test.title}</h2>
            {test.description && <p className="muted">{test.description}</p>}
          </div>
          <div className="test-head-side">
            {test.content.jlpt && <span className="jlpt">JLPT {test.content.jlpt}</span>}
            {isTest && <span className={`status ${test.status}`}>{STATUS_LABEL[test.status]}</span>}
            {!locked && <span className="muted small save-state">{saved === 'saved' ? 'Answers saved' : saved === 'saving' ? 'Saving…' : 'Typing…'}</span>}
            <button
              className="ghost"
              title="Delete"
              onClick={async () => {
                if (!confirm(`Delete “${test.title}”?`)) return
                await testsApi.remove(id)
                onDeleted()
              }}
            >
              Delete
            </button>
          </div>
        </header>

        {isTest && test.status === 'graded' && test.result && (
          <div className="score-box">
            <div className="score">
              {test.result.total} <span>/ {test.result.max}</span>
            </div>
            {test.result.summary && <Markdown text={test.result.summary} />}
          </div>
        )}
        {test.status === 'grading' && <div className="grading-box">Claude is correcting your answers… You can leave this page; the result will be waiting here.</div>}
        {test.status === 'grading_failed' && <div className="error banner">⚠ The correction failed: {test.error}. Your answers are kept; hand it in again to retry.</div>}

        {waiting && (
          <div className="start-box">
            <div className="start-time">
              ⏱ {test.content.timeLimit} minute{test.content.timeLimit === 1 ? '' : 's'}
            </div>
            <p>
              This test is timed{test.content.jlpt ? ` like the JLPT ${test.content.jlpt}` : ''}. The questions appear when you press Start, and the clock keeps
              running even if you close the app. When time is up, it is handed in with what you've written. Get paper ready first if you like.
            </p>
            <button className="primary" disabled={!!busy} onClick={() => run('start', () => testsApi.start(id))}>
              Start
            </button>
          </div>
        )}
        {timed && !waiting && !locked && left != null && (
          <div className={`timer ${left < 60 ? 'urgent' : left < 300 ? 'soon' : ''}`}>
            ⏱ {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')} left
          </div>
        )}

        {!waiting && test.content.sections.map((s, si) => (
          <SectionView
            key={si}
            testId={id}
            section={s}
            index={si}
            numberOf={numberOf}
            answers={answers}
            grades={test.result?.questions ?? {}}
            locked={locked}
            exercise={!isTest}
            busy={busy}
            focused={focused}
            onFocus={setFocused}
            onAnswer={answer}
            onCheck={(qid) => run(`check-${qid}`, () => testsApi.check(id, qid, answers[qid]))}
          />
        ))}

        {error && <div className="error">⚠ {error}</div>}
        {isTest && !locked && !waiting && (
          <div className="submit-row">
            <button
              className="primary"
              disabled={!!busy}
              onClick={() => {
                const note = unanswered ? `${unanswered} question${unanswered === 1 ? ' is' : 's are'} still empty. ` : ''
                if (confirm(`${note}Hand in the test for correction? You can't change the answers afterwards.`)) run('submit', () => testsApi.submit(id))
              }}
            >
              {busy === 'submit' ? 'Handing in…' : 'Hand in for correction'}
            </button>
            {unanswered > 0 && <span className="muted small">{unanswered} unanswered</span>}
          </div>
        )}
      </div>

      {!isTest && (
        <>
          {!askOpen && (
            <button className="ask-fab primary" onClick={() => setAskOpen(true)} title="Ask Claude about the question you're on">
              💬 Ask Claude{focused ? ` about Q${numberOf(focused)}` : ''}
            </button>
          )}
          {askOpen && <AskPanel testId={id} question={focused} questionNumber={focused ? numberOf(focused) : null} onClose={() => setAskOpen(false)} />}
        </>
      )}
    </div>
  )
}

function SectionView(props: {
  testId: number
  section: Section
  index: number
  numberOf: (qid: string) => number
  answers: Record<string, string | number>
  grades: Record<string, Grade>
  locked: boolean
  exercise: boolean
  busy: string | null
  focused: string | null
  onFocus: (qid: string) => void
  onAnswer: (qid: string, value: string | number) => void
  onCheck: (qid: string) => void
}) {
  const { section: s, testId, index } = props
  return (
    <section className={`test-section ${s.type}`}>
      <h3>
        <span className="section-type">{SECTION_LABEL[s.type] ?? s.type}</span> {s.title}
      </h3>
      {s.instructions && (
        <div className="instructions">
          <Markdown text={s.instructions} />
        </div>
      )}
      {s.passage && (
        <div className="passage" lang="ja">
          <Markdown text={s.passage} />
        </div>
      )}
      {s.hasAudio && (
        <div className="section-audio">
          <AudioClip load={() => testsApi.audio(testId, `s${index}`)} label="Listening audio" />
          {s.script && <Script lines={s.script} />}
        </div>
      )}
      {s.questions.map((q) => (
        <QuestionView key={q.id} {...props} q={q} />
      ))}
    </section>
  )
}

function Script({ lines }: { lines: { voice?: string; speaker?: string; text: string }[] }) {
  return (
    <details className="script">
      <summary>Script</summary>
      {lines.map((l, i) => (
        <p key={i} lang="ja">
          <span className="muted small">{l.speaker || l.voice}:</span> {l.text}
        </p>
      ))}
    </details>
  )
}

function QuestionView({
  q,
  testId,
  numberOf,
  answers,
  grades,
  locked,
  exercise,
  busy,
  focused,
  onFocus,
  onAnswer,
  onCheck,
}: Parameters<typeof SectionView>[0] & { q: Question }) {
  const value = answers[q.id]
  const grade = grades[q.id]
  const n = numberOf(q.id)
  return (
    <div className={`question ${focused === q.id ? 'focused' : ''} ${grade ? (grade.correct ? 'right' : 'wrong') : ''}`} onFocusCapture={() => onFocus(q.id)} onClick={() => onFocus(q.id)}>
      <div className="q-head">
        <span className="q-number">{n}</span>
        <div className="q-prompt">
          <Markdown text={q.prompt} />
        </div>
        <span className="q-points muted small">{grade ? `${grade.score} / ${grade.max}` : `${q.points} pt${q.points === 1 ? '' : 's'}`}</span>
      </div>
      {q.hasAudio && (
        <div className="q-audio">
          <AudioClip load={() => testsApi.audio(testId, q.id)} label="Listen" />
          {q.script && <Script lines={q.script} />}
        </div>
      )}

      {q.type === 'multiple_choice' && (
        <div className="choices">
          {q.choices?.map((c, i) => {
            const isKey = q.key && Number(q.key.answer) === i
            return (
              <label key={i} className={`choice ${Number(value) === i && value !== '' && value != null ? 'picked' : ''} ${isKey ? 'key' : ''}`}>
                <input type="radio" name={q.id} checked={value !== '' && value != null && Number(value) === i} disabled={locked} onChange={() => onAnswer(q.id, i)} />
                <span className="choice-letter">{'abcdefgh'[i]}</span>
                <span lang="ja">
                  <Markdown text={c} />
                </span>
              </label>
            )
          })}
        </div>
      )}
      {q.type === 'short_answer' && (
        <input className="answer-input" lang="ja" value={String(value ?? '')} disabled={locked} placeholder="Your answer" onChange={(e) => onAnswer(q.id, e.target.value)} />
      )}
      {q.type === 'speaking' && (
        <div className="answer-input spoken-wrap">
          <SpokenAnswer value={String(value ?? '')} disabled={locked} onAnswer={(text) => onAnswer(q.id, text)} />
        </div>
      )}
      {q.type === 'long_answer' && (
        <textarea className="answer-input long" lang="ja" value={String(value ?? '')} disabled={locked} rows={5} placeholder="Your answer" onChange={(e) => onAnswer(q.id, e.target.value)} />
      )}

      {exercise && (
        <div className="q-actions">
          <button disabled={!!busy || value == null || String(value).trim() === ''} onClick={() => onCheck(q.id)}>
            {busy === `check-${q.id}` ? 'Checking…' : grade ? 'Check again' : 'Check'}
          </button>
        </div>
      )}

      {grade && (
        <div className="q-result">
          <div className="verdict">{grade.correct ? '✓ Correct' : grade.score > 0 ? '◐ Partly correct' : '✗ Not quite'}</div>
          {grade.feedback && <Markdown text={grade.feedback} />}
          {q.key && !grade.correct && q.type !== 'multiple_choice' && (
            <div className="key">
              <span className="muted small">Answer:</span> <span lang="ja">{String(q.key.answer)}</span>
              {q.key.acceptable?.length ? <span className="muted small"> (also: {q.key.acceptable.join(', ')})</span> : null}
            </div>
          )}
          {q.key?.explanation && (
            <details className="explanation" open={!grade.correct}>
              <summary>Explanation</summary>
              <Markdown text={q.key.explanation} />
            </details>
          )}
        </div>
      )}
    </div>
  )
}

/** The exercise's chat with Claude, which is told (privately) which question the learner is on and its key. */
function AskPanel({ testId, question, questionNumber, onClose }: { testId: number; question: string | null; questionNumber: number | null; onClose: () => void }) {
  const [chatId, setChatId] = useState<number | null>(null)
  const [messages, setMessages] = useState<Message[]>([])
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const bottom = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  useAutoGrow(input, draft, 160)

  useEffect(() => {
    testsApi
      .chat(testId)
      .then(async ({ chatId }) => {
        setChatId(chatId)
        setMessages(await api.messages(chatId))
      })
      .catch((e) => setError(e.message))
    input.current?.focus()
  }, [testId])
  // Braces matter: newer Chromium returns a Promise from scrollIntoView, and an effect must not return anything but a cleanup.
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' })
  }, [messages])

  async function send() {
    const content = draft.trim()
    if (!content || busy || chatId == null) return
    setBusy(true)
    setError(null)
    setDraft('')
    const pending: Message = { role: 'assistant', content: '', tools: [], error: null }
    const update = (fn: (m: Message) => Message) => setMessages((ms) => [...ms.slice(0, -1), fn(ms[ms.length - 1])])
    try {
      await sendMessage(
        chatId,
        content,
        (ev) => {
          if (ev.type === 'user') setMessages((ms) => [...ms, { ...ev.message, content: questionNumber ? `(Q${questionNumber}) ${ev.message.content}` : ev.message.content }, pending])
          else if (ev.type === 'text') update((m) => ({ ...m, content: m.content + ev.text }))
          else if (ev.type === 'done' || ev.type === 'error') update(() => ev.message)
        },
        question ?? undefined,
      )
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
      input.current?.focus()
    }
  }

  return (
    <aside className="ask-panel">
      <header>
        <strong>Ask Claude</strong>
        <span className="muted small">{questionNumber ? `about question ${questionNumber}` : 'click a question to ask about it'}</span>
        <button className="ghost" onClick={onClose} title="Close">
          ×
        </button>
      </header>
      <div className="ask-messages">
        {messages.length === 0 && <p className="muted small">Stuck, or forgot a word? Ask here. Claude sees the question you're on, and won't give the answer away unless you ask for it.</p>}
        {messages.map((m, i) => (
          <div key={m.id ?? `p${i}`} className={`message ${m.role}`}>
            {m.role === 'user' ? <div className="user-text">{m.content}</div> : m.content ? <Markdown text={m.content} /> : busy && i === messages.length - 1 && <div className="thinking">Thinking…</div>}
            {m.error && <div className="error small">⚠ {m.error}</div>}
          </div>
        ))}
        <div ref={bottom} />
      </div>
      {error && <div className="error small">⚠ {error}</div>}
      <div className="ask-input">
        <textarea
          ref={input}
          rows={1}
          value={draft}
          placeholder={questionNumber ? `Ask about question ${questionNumber}…` : 'Ask anything…'}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              send()
            }
          }}
        />
        <button className="primary" disabled={busy || !draft.trim()} onClick={send}>
          {busy ? '…' : 'Send'}
        </button>
      </div>
    </aside>
  )
}
