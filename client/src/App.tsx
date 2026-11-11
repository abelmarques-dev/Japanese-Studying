import { useEffect, useState } from 'react'
import { api, ankiApi, settingsApi, testsApi, type Kind, type Limits } from './api'
import { AnkiPage } from './AnkiPage'
import { Library } from './Library'
import { SettingsPage, UsageMeter } from './Settings'
import { TestsPage } from './Tests'
import { Tutor } from './Tutor'

type Page = 'tutor' | 'tests' | 'practice' | 'library' | 'anki' | 'settings'
const PAGES: { id: Page; label: string; jp: string }[] = [
  { id: 'tutor', label: 'Tutor', jp: '先生' },
  { id: 'tests', label: 'Tests', jp: '試験' },
  { id: 'practice', label: 'Practice', jp: '練習' },
  { id: 'library', label: 'Library', jp: '本棚' },
  { id: 'anki', label: 'Anki', jp: '暗記' },
]

export function App() {
  const [page, setPage] = useState<Page>(() => {
    try {
      return (localStorage.getItem('page') as Page) || 'tutor'
    } catch {
      return 'tutor'
    }
  })
  const [model, setModel] = useState<string | null>(null)
  const [offline, setOffline] = useState(false)
  // Badges: Anki proposals waiting for approval; tests and exercises not looked at yet (new, or newly corrected).
  const [pending, setPending] = useState(0)
  const [unseen, setUnseen] = useState<Record<Kind, number>>({ test: 0, exercise: 0 })
  const [limits, setLimits] = useState<Limits>(null)
  const checkPending = () => ankiApi.status().then((s) => setPending(s.pending)).catch(() => {})
  const checkUnseen = () => testsApi.unseen().then(setUnseen).catch(() => {})
  const checkLimits = () => settingsApi.limits().then(setLimits).catch(() => {})
  // After each reply: the tutor may have made a test or proposed Anki changes, and the plan usage has moved.
  const afterReply = () => {
    checkPending()
    checkUnseen()
    checkLimits()
  }
  useEffect(() => {
    afterReply()
    const t = setInterval(afterReply, 15000)
    return () => clearInterval(t)
  }, [])

  useEffect(() => {
    api
      .health()
      .then((h) => setModel(h.model))
      .catch(() => setOffline(true))
  }, [])
  useEffect(() => {
    try {
      localStorage.setItem('page', page)
    } catch {
      // not remembered
    }
  }, [page])

  const badge = (id: Page) => (id === 'anki' ? pending : id === 'tests' ? unseen.test : id === 'practice' ? unseen.exercise : 0)

  return (
    <div className="app">
      <nav className="rail">
        <div className="logo" title="Japanese Studying">
          日本語
        </div>
        {PAGES.map((p) => (
          <button key={p.id} className={page === p.id ? 'active' : ''} onClick={() => setPage(p.id)}>
            <span className="jp">{p.jp}</span>
            <span className="label">{p.label}</span>
            {badge(p.id) > 0 && <span className="dot">{badge(p.id)}</span>}
          </button>
        ))}
        <div className="spacer" />
        <UsageMeter limits={limits} onClick={() => setPage('settings')} />
        <button className={`gear ${page === 'settings' ? 'active' : ''}`} onClick={() => setPage('settings')} title="Settings">
          ⚙
        </button>
        <div className="status" title={offline ? 'The app server is not running' : `Using ${model} through your Claude subscription`}>
          {offline ? '● offline' : model ? '● ' + model.replace('claude-', '') : '…'}
        </div>
      </nav>
      {/* Every page stays alive while another is shown, so an open chat, a half-typed message or a reply being written
          is still there when you come back. */}
      <main className={page === 'tutor' ? '' : 'hidden'}>
        <Tutor active={page === 'tutor'} onPendingChange={afterReply} />
      </main>
      <main className={page === 'tests' ? '' : 'hidden'}>
        <TestsPage kind="test" active={page === 'tests'} onSeen={checkUnseen} />
      </main>
      <main className={page === 'practice' ? '' : 'hidden'}>
        <TestsPage kind="exercise" active={page === 'practice'} onSeen={checkUnseen} />
      </main>
      <main className={page === 'library' ? '' : 'hidden'}>
        <Library />
      </main>
      <main className={page === 'anki' ? '' : 'hidden'}>
        <AnkiPage active={page === 'anki'} onPendingChange={checkPending} />
      </main>
      <main className={page === 'settings' ? '' : 'hidden'}>
        <SettingsPage limits={limits} onLimits={setLimits} />
      </main>
    </div>
  )
}
