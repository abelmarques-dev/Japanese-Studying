import { useEffect, useState } from 'react'
import { askTutor } from './api'

export type Word = { t: string; base?: string; pos?: string; pre?: string; k?: string; r?: string; post?: string; reading?: string }
export type ChapterWords = { title: string; passages: { passage: number; lines: Word[][] }[] }
type Entry = { written: string[]; readings: string[]; senses: { pos: string[]; gloss: string[] }[] }
type Picked = { word: Word; sentence: string; x: number; y: number }

const POS_LABEL: Record<string, string> = { 名詞: 'noun', 動詞: 'verb', 形容詞: 'i-adjective', 副詞: 'adverb', 助詞: 'particle', 助動詞: 'auxiliary', 連体詞: 'pre-noun', 接続詞: 'conjunction', 感動詞: 'interjection', 接頭詞: 'prefix' }

/** The sentence a word is in (cut at 。！？ on either side), for asking about the word in context. */
function sentenceAround(line: Word[], index: number) {
  let start = index
  let end = index
  while (start > 0 && !/[。！？!?]$/.test(line[start - 1].t)) start--
  while (end < line.length - 1 && !/[。！？!?]$/.test(line[end].t)) end++
  return line
    .slice(start, end + 1)
    .map((w) => w.t)
    .join('')
}

/** A chapter as clickable words, with optional furigana. Clicking a word shows its reading and meanings. */
export function ReaderText({ words, furigana, highlight, bookTitle }: { words: ChapterWords; furigana: boolean; highlight: number | null; bookTitle: string }) {
  const [picked, setPicked] = useState<Picked | null>(null)
  return (
    <article lang="ja" className={furigana ? '' : 'hide-furigana'} onClick={() => setPicked(null)}>
      <h2>{words.title}</h2>
      {words.passages.map((p, n) => (
        <div key={p.passage} data-passage={p.passage} className={p.passage === highlight ? 'passage hit' : 'passage'}>
          {p.lines
            // The chapter's own heading line is already shown as the title above.
            .filter((line, i) => !(n === 0 && i === 0 && line.map((w) => w.t).join('').trim() === words.title.trim()))
            .map((line, i) => (
              <p key={i}>
                {line.map((w, j) =>
                  w.base ? (
                    <span
                      key={j}
                      className="w"
                      onClick={(e) => {
                        e.stopPropagation()
                        const box = (e.currentTarget as HTMLElement).getBoundingClientRect()
                        setPicked({ word: w, sentence: sentenceAround(line, j), x: box.left, y: box.bottom })
                      }}
                    >
                      <WordText w={w} />
                    </span>
                  ) : (
                    <WordText key={j} w={w} />
                  ),
                )}
              </p>
            ))}
        </div>
      ))}
      {picked && <WordCard picked={picked} bookTitle={bookTitle} onClose={() => setPicked(null)} />}
    </article>
  )
}

function WordText({ w }: { w: Word }) {
  if (!w.r || !w.k) return <>{w.t}</>
  return (
    <>
      {w.pre}
      <ruby>
        {w.k}
        <rt>{w.r}</rt>
      </ruby>
      {w.post}
    </>
  )
}

function WordCard({ picked, bookTitle, onClose }: { picked: Picked; bookTitle: string; onClose: () => void }) {
  const { word, sentence } = picked
  const [entries, setEntries] = useState<Entry[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    setEntries(null)
    setError(null)
    const q = new URLSearchParams({ word: word.t, base: word.base ?? word.t, reading: word.reading ?? '' })
    fetch(`/api/dictionary?${q}`)
      .then(async (r) => {
        const data = await r.json()
        if (!r.ok) throw new Error(data.error ?? 'Lookup failed')
        setEntries(data)
      })
      .catch((e) => setError(e.message))
  }, [word])

  const left = Math.min(picked.x, window.innerWidth - 360)
  const top = Math.min(picked.y + 6, window.innerHeight - 280)
  const dictForm = word.base && word.base !== word.t ? word.base : null

  return (
    <div className="word-card" style={{ left, top }} onClick={(e) => e.stopPropagation()}>
      <div className="wc-head">
        <span className="wc-word" lang="ja">
          {word.t}
        </span>
        {word.reading && <span className="wc-reading">{word.reading}</span>}
        <button className="ghost" onClick={onClose} title="Close">
          ×
        </button>
      </div>
      <div className="muted small">
        {POS_LABEL[word.pos ?? ''] ?? word.pos}
        {dictForm && (
          <>
            {' '}
            · dictionary form <span lang="ja">{dictForm}</span>
          </>
        )}
      </div>
      <div className="wc-body">
        {error && <div className="error small">{error}</div>}
        {!entries && !error && <div className="muted small">Looking up… (the first time, the dictionary is downloaded)</div>}
        {entries?.length === 0 && <div className="muted small">Not in the dictionary of common words. Ask the tutor.</div>}
        {entries?.map((e, i) => (
          <div key={i} className="wc-entry">
            <div lang="ja" className="wc-forms">
              {[...e.written.slice(0, 2), ...e.readings.slice(0, 2)].join('・')}
            </div>
            <ol>
              {e.senses.map((s, j) => (
                <li key={j}>{s.gloss.join('; ')}</li>
              ))}
            </ol>
          </div>
        ))}
      </div>
      <div className="wc-actions">
        <button
          onClick={() => {
            askTutor(`From the book "${bookTitle}": 「${sentence}」\nWhat does 「${word.t}」 mean here, and how is it used in this sentence?`)
            onClose()
          }}
        >
          Ask the tutor
        </button>
        <button
          className="primary"
          onClick={() => {
            askTutor(
              `Please propose an Anki card for the word 「${word.base ?? word.t}」${word.reading ? ` (${word.reading})` : ''}, which I met in this sentence from "${bookTitle}": 「${sentence}」. Check that I don't already have it, put it in the deck where it belongs and match that deck's style.`,
            )
            onClose()
          }}
        >
          Make an Anki card
        </button>
      </div>
      <div className="wc-credit muted">Dictionary: JMdict (EDRDG, CC BY-SA 4.0)</div>
    </div>
  )
}
