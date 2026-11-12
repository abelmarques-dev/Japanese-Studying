import { useEffect, useState } from 'react'
import { api, ankiApi, settingsApi, testsApi, type Kind, type Limits } from './api'
import { AnkiPage } from './AnkiPage'
import { Library } from './Library'
import { SettingsPage, UsageMeter } from './Settings'
import { TestsPage } from './Tests'
import { ProgressPage } from './Progress'
import { HelpPage } from './Help'
import { DebugPage } from './Debug'
import { Tutor } from './Tutor'

type Page = 'tutor' | 'tests' | 'practice' | 'progress' | 'library' | 'anki' | 'settings' | 'help' | 'debug'
const PAGES: { id: Page; label: string; jp: string }[] = [
  { id: 'tutor', label: 'Tutor', jp: '先生' },
  { id: 'tests', label: 'Tests', jp: '試験' },
  { id: 'practice', label: 'Practice', jp: '練習' },
  { id: 'progress', label: 'Progress', jp: '進歩' },
  { id: 'library', label: 'Library', jp: '本棚' },
  { id: 'anki', label: 'Anki', jp: '暗記' },
]

export function App({ remote = false }: { remote?: boolean }) {
  // Phone screens: the side lists (chats, tests, books…) slide in as a drawer from the ☰ button.
  const [lists, setLists] = useState(false)
  // The tutor is writing a reply (the 先生 button pulses, also while another tab is open).
  const [tutorBusy, setTutorBusy] = useState(false)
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
  const [outdated, setOutdated] = useState(false)
  // Every 30 s: has the code changed since this exe was built? (Only the packaged app can say.)
  useEffect(() => {
    const check = () => fetch('/api/app/build').then((r) => r.json()).then((b) => setOutdated(!!b.outdated)).catch(() => {})
    check()
    const t = setInterval(check, 30000)
    return () => clearInterval(t)
  }, [])
  // Whenever a page hands something to the tutor (Progress, the Library's word card…), show the Tutor.
  useEffect(() => {
    const go = () => setPage('tutor')
    window.addEventListener('tutor:ask', go)
    return () => window.removeEventListener('tutor:ask', go)
  }, [])
  // The window menu (Help, Debug) switches pages through this event.
  useEffect(() => {
    const go = (e: Event) => setPage((e as CustomEvent<Page>).detail)
    window.addEventListener('app:page', go)
    return () => window.removeEventListener('app:page', go)
  }, [])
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
    <div
      className={`app ${lists ? "lists-open" : ""}`}
      onClickCapture={(e) => {
        // Picking something in a drawer list closes the drawer.
        // (Not the buttons and fields inside a row, like rename ✎ and delete ×: those act on the row and keep the drawer open.)
        const target = e.target as HTMLElement
        const inRow = target.closest('.chat-list li, .test-list li, .books li, .chapters li') && !target.closest('li button, li input')
        if (lists && (inRow || target.closest('.chat-list .primary'))) setTimeout(() => setLists(false), 0)
      }}
    >
      <nav className="rail">
        <div className="logo" title="Japanese Studying">
          日本語
        </div>
        {PAGES.map((p) => (
          <button
            key={p.id}
            className={page === p.id ? 'active' : ''}
            onClick={() => {
              setPage(p.id)
              setLists(false)
            }}
          >
            <span className="jp">{p.jp}</span>
            <span className="label">{p.label}</span>
            {badge(p.id) > 0 && <span className="dot">{badge(p.id)}</span>}
            {p.id === 'tutor' && tutorBusy && <span className="busy-dot" title="先生 is working" />}
          </button>
        ))}
        <button className={`lists-toggle ${lists ? "active" : ""}`} onClick={() => setLists((v) => !v)} title="Lists">
          ☰
        </button>
        <div className="spacer" />
        <UsageMeter limits={limits} onClick={() => setPage('settings')} />
        <div className="rail-pair">
          <button className={`gear ${page === 'settings' ? 'active' : ''}`} onClick={() => setPage('settings')} title="Settings">
            ⚙
          </button>
          <button className={`gear ${page === 'help' ? 'active' : ''}`} onClick={() => setPage('help')} title="Help: what every button does">
            ?
          </button>
        </div>
        <div className="status" title={offline ? 'The app server is not running' : `Using ${model} through your Claude subscription`}>
          {offline ? '● offline' : model ? '● ' + model.replace('claude-', '') : '…'}
        </div>
      </nav>
      {/* Every page stays alive while another is shown, so an open chat, a half-typed message or a reply being written
          is still there when you come back. */}
      <main className={page === 'tutor' ? '' : 'hidden'}>
        <Tutor active={page === 'tutor'} onPendingChange={afterReply} onBusy={setTutorBusy} />
      </main>
      <main className={page === 'tests' ? '' : 'hidden'}>
        <TestsPage kind="test" active={page === 'tests'} onSeen={checkUnseen} />
      </main>
      <main className={page === 'practice' ? '' : 'hidden'}>
        <TestsPage kind="exercise" active={page === 'practice'} onSeen={checkUnseen} />
      </main>
      <main className={page === 'progress' ? '' : 'hidden'}>
        <ProgressPage active={page === 'progress'} onGo={() => setPage('tutor')} />
      </main>
      <main className={page === 'library' ? '' : 'hidden'}>
        <Library />
      </main>
      <main className={page === 'anki' ? '' : 'hidden'}>
        <AnkiPage active={page === 'anki'} onPendingChange={checkPending} />
      </main>
      <main className={page === 'settings' ? '' : 'hidden'}>
        <SettingsPage limits={limits} onLimits={setLimits} remote={remote} active={page === 'settings'} />
      </main>
      <main className={page === 'help' ? '' : 'hidden'}>
        <HelpPage onDebug={() => setPage('debug')} />
      </main>
      <main className={page === 'debug' ? '' : 'hidden'}>
        <DebugPage active={page === 'debug'} />
      </main>

      {/* The packaged app's code changed since it was built: offer to rebuild it. */}
      {outdated && (
        <div className="rebuild-banner">
          <span>The app’s code has changed since this version was built.</span>
          <button
            className="primary"
            onClick={() => {
              if (!confirm('Rebuild the app and restart it? It closes now, rebuilds in a console window, and opens again.')) return
              fetch('/api/app/rebuild', { method: 'POST' })
                .then(async (r) => r.ok || alert((await r.json()).error))
                .catch(() => {})
            }}
          >
            Rebuild and restart
          </button>
          <button className="ghost" onClick={() => setOutdated(false)} title="Hide until the next check">
            ×
          </button>
        </div>
      )}
    </div>
  )
}
