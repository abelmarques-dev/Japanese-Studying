import { useEffect, useState } from 'react'
import { api, ankiApi } from './api'
import { AnkiPage } from './AnkiPage'
import { Library } from './Library'
import { Tutor } from './Tutor'

type Page = 'tutor' | 'library' | 'anki'
const PAGES: { id: Page; label: string; jp: string }[] = [
  { id: 'tutor', label: 'Tutor', jp: '先生' },
  { id: 'library', label: 'Library', jp: '本棚' },
  { id: 'anki', label: 'Anki', jp: '暗記' },
]

export function App() {
  const [page, setPage] = useState<Page>(() => (localStorage.getItem('page') as Page) || 'tutor')
  const [model, setModel] = useState<string | null>(null)
  const [offline, setOffline] = useState(false)
  // Anki proposals waiting for approval (badge on the Anki button). Checked now and then, and whenever a proposal changes.
  const [pending, setPending] = useState(0)
  const checkPending = () => ankiApi.status().then((s) => setPending(s.pending)).catch(() => {})
  useEffect(() => {
    checkPending()
    const t = setInterval(checkPending, 15000)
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
            {p.id === 'anki' && pending > 0 && <span className="dot">{pending}</span>}
          </button>
        ))}
        <div className="spacer" />
        <div className="status" title={offline ? 'The app server is not running' : `Using ${model} through your Claude subscription`}>
          {offline ? '● offline' : model ? '● ' + model.replace('claude-', '') : '…'}
        </div>
      </nav>
      <main>{page === 'tutor' ? <Tutor onPendingChange={checkPending} /> : page === 'library' ? <Library /> : <AnkiPage onPendingChange={checkPending} />}</main>
    </div>
  )
}
