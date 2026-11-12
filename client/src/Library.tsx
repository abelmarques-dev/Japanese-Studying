import { useEffect, useRef, useState } from 'react'
import { api, type Book, type Chapter, type ChapterText, type SearchHit } from './api'
import { ReaderText, type ChapterWords } from './Reader'

const ACCEPT = '.epub,.pdf,.txt'

export function Library() {
  const [books, setBooks] = useState<Book[]>([])
  const [book, setBook] = useState<Book | null>(null)
  const [chapters, setChapters] = useState<Chapter[]>([])
  const [chapter, setChapter] = useState<number | null>(null)
  const [text, setText] = useState<ChapterText | null>(null)
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<SearchHit[] | null>(null)
  const [importing, setImporting] = useState(false)
  const [notes, setNotes] = useState<string[]>([])
  const [dragging, setDragging] = useState(false)
  const [highlight, setHighlight] = useState<number | null>(null)
  // The open chapter as clickable words with readings (loaded after the plain text, which shows meanwhile).
  const [words, setWords] = useState<ChapterWords | null>(null)
  const [furigana, setFurigana] = useState(() => {
    try {
      return localStorage.getItem('reader.furigana') === 'on'
    } catch {
      return false
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem('reader.furigana', furigana ? 'on' : 'off')
    } catch {
      // not remembered
    }
  }, [furigana])
  const fileInput = useRef<HTMLInputElement>(null)
  const reader = useRef<HTMLDivElement>(null)
  // The chapter to open once a newly picked book has loaded (when jumping to a search hit in another book).
  const pendingChapter = useRef<number | null>(null)

  const loadBooks = () => api.books().then(setBooks)
  useEffect(() => {
    loadBooks()
  }, [])
  useEffect(() => {
    setChapters([])
    setChapter(pendingChapter.current)
    pendingChapter.current = null
    setText(null)
    if (book) api.chapters(book.id).then(setChapters)
  }, [book])
  useEffect(() => {
    setText(null)
    setWords(null)
    if (book && chapter != null) {
      api.chapter(book.id, chapter).then(setText)
      fetch(`/api/books/${book.id}/chapters/${chapter}/words`)
        .then((r) => (r.ok ? r.json() : null))
        .then(setWords)
        .catch(() => {})
    }
  }, [book, chapter])
  // After jumping to a search hit, scroll the passage into view.
  useEffect(() => {
    if (text && highlight != null) reader.current?.querySelector(`[data-passage="${highlight}"]`)?.scrollIntoView({ block: 'center' })
    else reader.current?.scrollTo({ top: 0 })
  }, [text, highlight])

  async function importFiles(files: File[]) {
    if (!files.length) return
    setImporting(true)
    setNotes([])
    try {
      const results = await api.importBooks(files)
      setNotes(results.map((r) => (r.book ? `✓ Added “${r.book.title}” (${r.book.chapters} chapters)` : `✗ ${r.file}: ${r.error}`)))
      await loadBooks()
    } catch (e) {
      setNotes([`✗ ${(e as Error).message}`])
    } finally {
      setImporting(false)
    }
  }

  async function remove(b: Book) {
    if (!confirm(`Remove “${b.title}” from the library?`)) return
    await api.deleteBook(b.id)
    if (book?.id === b.id) setBook(null)
    loadBooks()
  }

  async function search(e?: React.FormEvent) {
    e?.preventDefault()
    if (!query.trim()) return setHits(null)
    setHits(await api.search(query.trim(), book?.id))
  }

  function openHit(hit: SearchHit) {
    const b = books.find((x) => x.id === hit.bookId)
    if (!b) return
    setHighlight(hit.passage)
    if (book?.id !== b.id) {
      pendingChapter.current = hit.chapter
      setBook(b)
    } else setChapter(hit.chapter)
    setHits(null)
  }

  return (
    <div
      className={`library ${dragging ? 'dragging' : ''}`}
      onDragOver={(e) => {
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={(e) => e.currentTarget === e.target && setDragging(false)}
      onDrop={(e) => {
        e.preventDefault()
        setDragging(false)
        importFiles([...e.dataTransfer.files])
      }}
    >
      <aside className="shelf">
        <button className="primary wide" onClick={() => fileInput.current?.click()} disabled={importing}>
          {importing ? 'Importing…' : '+ Add books'}
        </button>
        <input
          ref={fileInput}
          type="file"
          accept={ACCEPT}
          multiple
          hidden
          onChange={(e) => {
            importFiles([...(e.target.files ?? [])])
            e.target.value = ''
          }}
        />
        <p className="muted small">EPUB, PDF (with text) or TXT. You can also drop files anywhere here.</p>
        {notes.length > 0 && (
          <ul className="notes">
            {notes.map((n, i) => (
              <li key={i} className={n.startsWith('✗') ? 'bad' : 'good'}>
                {n}
              </li>
            ))}
          </ul>
        )}
        <ul className="books">
          {books.map((b) => (
            <li key={b.id} className={b.id === book?.id ? 'active' : ''} onClick={() => setBook(b)}>
              <span className="title">{b.title}</span>
              <span className="meta">
                {b.author ? `${b.author} · ` : ''}
                {b.format.toUpperCase()} · {b.chapters} ch · {b.chars.toLocaleString()} chars
              </span>
              <button className="remove" title="Remove" onClick={(e) => (e.stopPropagation(), remove(b))}>
                ×
              </button>
            </li>
          ))}
          {books.length === 0 && <li className="muted empty-shelf">No books yet.</li>}
        </ul>
      </aside>

      {book && (
        <nav className="chapters">
          <h3 title={book.title}>{book.title}</h3>
          <ol>
            {chapters.map((c) => (
              <li
                key={c.chapter}
                className={c.chapter === chapter ? 'active' : ''}
                onClick={() => {
                  setHighlight(null)
                  setChapter(c.chapter)
                }}
              >
                {c.title}
              </li>
            ))}
          </ol>
        </nav>
      )}

      <section className="reader-pane">
        <form className="bar search" onSubmit={search}>
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={book ? `Search in “${book.title}”…` : 'Search all books…'} />
          <button type="submit">Search</button>
          <label className="toggle" title="Show readings above kanji">
            <input type="checkbox" checked={furigana} onChange={(e) => setFurigana(e.target.checked)} />
            <ruby>
              振<rt>ふ</rt>
            </ruby>
            <ruby>
              仮名<rt>がな</rt>
            </ruby>
          </label>
          {hits && (
            <button type="button" onClick={() => setHits(null)}>
              Close
            </button>
          )}
        </form>
        <div className="reader" ref={reader}>
          {hits ? (
            <ul className="hits">
              {hits.length === 0 && <li className="muted">Nothing found.</li>}
              {hits.map((h, i) => (
                <li key={i} onClick={() => openHit(h)}>
                  <div className="where">
                    {h.book} › {h.chapterTitle}
                  </div>
                  <div className="snippet">{h.snippet}</div>
                </li>
              ))}
            </ul>
          ) : words && book ? (
            <ReaderText words={words} furigana={furigana} highlight={highlight} bookTitle={book.title} />
          ) : text ? (
            <article lang="ja">
              <h2>{text.title}</h2>
              {text.passages.map((p, n) => (
                <div key={p.passage} data-passage={p.passage} className={p.passage === highlight ? 'passage hit' : 'passage'}>
                  {/* The chapter's own heading line is already shown as the title above. */}
                  {(n === 0 ? p.text.split('\n').filter((line, i) => !(i === 0 && line.trim() === text.title.trim())) : p.text.split('\n')).map((line, i) => (
                    <p key={i}>{line}</p>
                  ))}
                </div>
              ))}
            </article>
          ) : (
            <div className="empty muted">
              <span className="desktop-only">{book ? 'Pick a chapter.' : books.length ? 'Pick a book.' : 'Add a book to get started.'}</span>
              {/* On a phone the shelf and chapter lists are tucked behind ☰: with nothing open, they're shown here instead. */}
              <div className="phone-only inline-list">
                {book ? (
                  <>
                    <h3>
                      {book.title}{' '}
                      <button className="link-button" onClick={() => setBook(null)}>
                        ‹ All books
                      </button>
                    </h3>
                    <ul>
                      {chapters.map((c) => (
                        <li
                          key={c.chapter}
                          onClick={() => {
                            setHighlight(null)
                            setChapter(c.chapter)
                          }}
                        >
                          <span className="title">{c.title}</span>
                        </li>
                      ))}
                    </ul>
                  </>
                ) : (
                  <>
                    <h3>Books</h3>
                    {books.length === 0 && <p className="muted small">No books yet. Add them from the computer, or with ☰ › + Add books.</p>}
                    <ul>
                      {books.map((b) => (
                        <li key={b.id} onClick={() => setBook(b)}>
                          <span className="title">{b.title}</span>
                          <span className="meta">
                            <span>{b.author ?? ''}</span>
                            <span>{b.chapters} ch</span>
                          </span>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  )
}
