import { useEffect, useState } from 'react'
import { askTutor, learnerApi, type Mistake, type Profile, type Progress } from './api'

const SECTION_LABEL: Record<string, string> = {
  reading: 'Reading 読解',
  grammar: 'Grammar 文法',
  vocabulary: 'Vocabulary 語彙',
  kanji: 'Kanji 漢字',
  listening: 'Listening 聴解',
  writing: 'Writing 作文',
  conversation: 'Conversation 会話',
  translation: 'Translation 翻訳',
  speaking: 'Speaking 話す',
  other: 'Other',
}
const pct = (score: number, max: number) => (max ? Math.round((score / max) * 100) : 0)
const day = (s: number) => new Date(s * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })

/** The Progress tab: what the app knows about the learner, their mistakes (and what to do with them), and how they're doing. */
export function ProgressPage({ active, onGo }: { active: boolean; onGo: () => void }) {
  const [profile, setProfile] = useState<Profile | null>(null)
  const [lesson, setLesson] = useState('')
  const [notes, setNotes] = useState('')
  const [mistakes, setMistakes] = useState<Mistake[]>([])
  const [filter, setFilter] = useState<Mistake['status']>('open')
  const [picked, setPicked] = useState<Set<number>>(new Set())
  const [progress, setProgress] = useState<Progress | null>(null)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = async () => {
    try {
      const [p, m, g] = await Promise.all([learnerApi.profile(), learnerApi.mistakes(filter), learnerApi.progress()])
      setProfile(p)
      setLesson(p.lesson)
      setNotes(p.notes)
      setMistakes(m)
      setProgress(g)
      setPicked(new Set())
    } catch (e) {
      setError((e as Error).message)
    }
  }
  useEffect(() => {
    if (active) load()
  }, [active, filter])

  async function saveProfile() {
    setProfile(await learnerApi.saveProfile({ lesson, notes }))
    setSaved(true)
    setTimeout(() => setSaved(false), 2000)
  }

  const ids = [...picked]
  const toggle = (id: number) =>
    setPicked((s) => {
      const n = new Set(s)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })

  /** Sends the picked mistakes to the tutor with a request, and marks them reviewed. */
  async function send(kind: 'anki' | 'exercise') {
    const { text } = await learnerApi.describe(ids)
    const ask =
      kind === 'anki'
        ? `Please propose Anki cards for these mistakes of mine, so I keep reviewing them. Put each card in the deck where it belongs and match that deck's card style. Skip any that I already have a card for.\n\n${text}`
        : `Please make me a short practice exercise (kind "exercise") on these mistakes of mine. Use new questions that test the same points, not the same questions again.\n\n${text}`
    await learnerApi.setStatus(ids, 'reviewed')
    askTutor(ask)
    onGo()
  }
  async function markKnown() {
    await learnerApi.setStatus(ids, 'known')
    load()
  }
  async function reopen() {
    await learnerApi.setStatus(ids, 'open')
    load()
  }

  const profileChanged = profile && (lesson !== profile.lesson || notes !== profile.notes)

  return (
    <div className="progress-page">
      <header className="bar">
        <h2>Progress 進歩</h2>
      </header>
      <div className="progress-body">
        {error && <div className="error">⚠ {error}</div>}

        <section className="card">
          <h3>About you</h3>
          <p className="muted small">The tutor reads this at the start of every conversation and keeps it up to date. You can edit it too.</p>
          <label className="field">
            <span>Lesson</span>
            <input value={lesson} placeholder="e.g. Genki I, Lesson 6" onChange={(e) => setLesson(e.target.value)} />
          </label>
          <label className="field top">
            <span>Notes</span>
            <textarea rows={6} value={notes} placeholder="What you've covered, what you struggle with, goals…" onChange={(e) => setNotes(e.target.value)} />
          </label>
          <div className="row">
            <button className="primary" disabled={!profileChanged} onClick={saveProfile}>
              Save
            </button>
            {saved && <span className="good small">Saved</span>}
            {profile?.updatedAt && <span className="muted small">Last changed {new Date(profile.updatedAt).toLocaleString()}</span>}
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <h3>Mistakes</h3>
            <div className="seg">
              {(['open', 'reviewed', 'known'] as const).map((s) => (
                <button key={s} className={filter === s ? 'on' : ''} onClick={() => setFilter(s)}>
                  {s === 'open' ? `To review${progress ? ` (${progress.openMistakes})` : ''}` : s === 'reviewed' ? 'Sent to practice' : 'Got it'}
                </button>
              ))}
            </div>
          </div>
          <p className="muted small">Every wrong answer from tests and exercises lands here. Pick some and turn them into Anki cards or a new exercise.</p>
          {mistakes.length > 0 && (
            <div className="row mistake-actions">
              <button onClick={() => setPicked(picked.size === mistakes.length ? new Set() : new Set(mistakes.map((m) => m.id)))}>
                {picked.size === mistakes.length ? 'Pick none' : 'Pick all'}
              </button>
              <span className="spacer" />
              {filter !== 'known' && (
                <>
                  <button className="primary" disabled={!picked.size} onClick={() => send('anki')}>
                    Make Anki cards
                  </button>
                  <button className="primary" disabled={!picked.size} onClick={() => send('exercise')}>
                    Make an exercise
                  </button>
                  <button disabled={!picked.size} onClick={markKnown}>
                    I've got it now
                  </button>
                </>
              )}
              {filter !== 'open' && (
                <button disabled={!picked.size} onClick={reopen}>
                  Back to review
                </button>
              )}
            </div>
          )}
          {mistakes.length === 0 && <p className="muted">{filter === 'open' ? 'Nothing to review. Nice!' : 'None.'}</p>}
          <ul className="mistakes">
            {mistakes.map((m) => (
              <li key={m.id} className={picked.has(m.id) ? 'picked' : ''} onClick={() => toggle(m.id)}>
                <input type="checkbox" checked={picked.has(m.id)} readOnly />
                <div className="m-body">
                  <div className="m-topic">{m.topic}</div>
                  <div className="m-detail" lang="ja">
                    <span className="muted small">You:</span> <span className="m-given">{m.given || '(nothing)'}</span>
                    <span className="muted small"> · Correct:</span> <span className="m-correct">{m.correct}</span>
                  </div>
                  <div className="muted small">
                    {SECTION_LABEL[m.sectionType ?? ''] ?? m.sectionType} {m.testTitle ? `· ${m.testTitle}` : ''} · {day(m.createdAt)}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>

        {progress && (
          <section className="card">
            <h3>How it's going</h3>
            <div className="tiles">
              <div className="tile">
                <div className="tile-value">{progress.tests.length}</div>
                <div className="tile-label">tests corrected</div>
              </div>
              <div className="tile">
                <div className="tile-value">{progress.exerciseChecks}</div>
                <div className="tile-label">exercise answers checked</div>
              </div>
              <div className="tile">
                <div className="tile-value">{progress.openMistakes}</div>
                <div className="tile-label">mistakes to review</div>
              </div>
            </div>

            <h4>Accuracy by kind of question</h4>
            {progress.bySection.length === 0 ? (
              <p className="muted small">Shown once something is corrected.</p>
            ) : (
              <div className="hbars" role="table" aria-label="Accuracy by kind of question">
                {[...progress.bySection]
                  .sort((a, b) => pct(a.score, a.max) - pct(b.score, b.max))
                  .map((s) => {
                    const p = pct(s.score, s.max)
                    return (
                      <div key={s.type} className="hbar-row" role="row" title={`${SECTION_LABEL[s.type] ?? s.type}: ${p}% (${s.score} of ${s.max} points, ${s.questions} questions)`}>
                        <span className="hbar-label" role="cell">
                          {SECTION_LABEL[s.type] ?? s.type}
                        </span>
                        <span className="hbar-track" role="cell">
                          <span className="hbar-fill" style={{ width: `${Math.max(p, 1)}%` }} />
                        </span>
                        <span className="hbar-value" role="cell">
                          {p}%
                        </span>
                      </div>
                    )
                  })}
              </div>
            )}

            <h4>Test scores</h4>
            {progress.tests.length === 0 ? (
              <p className="muted small">Shown once a test is corrected.</p>
            ) : (
              <>
                <div className="cols" aria-hidden="true">
                  {progress.tests.slice(-20).map((t) => {
                    const p = pct(t.total, t.max)
                    return (
                      <div key={t.id} className="col" title={`${t.title}: ${t.total} / ${t.max} (${p}%), ${day(t.at)}`}>
                        <span className="col-bar" style={{ height: `${Math.max(p, 2)}%` }} />
                      </div>
                    )
                  })}
                </div>
                <details className="table-view">
                  <summary>As a table</summary>
                  <table>
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Test</th>
                        <th>Score</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[...progress.tests].reverse().map((t) => (
                        <tr key={t.id}>
                          <td>{day(t.at)}</td>
                          <td>{t.title}</td>
                          <td>
                            {t.total} / {t.max} ({pct(t.total, t.max)}%)
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </details>
              </>
            )}
          </section>
        )}
      </div>
    </div>
  )
}
