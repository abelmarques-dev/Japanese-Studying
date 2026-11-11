import { useEffect, useState } from 'react'
import { ankiApi, type AnkiStatus, type Deck, type Proposal } from './api'
import { ProposalCard } from './ProposalCard'

const ago = (ms: number) => {
  const s = Math.round((Date.now() - ms) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86400) return `${Math.round(s / 3600)} h ago`
  return new Date(ms).toLocaleString()
}

export function AnkiPage({ active, onPendingChange }: { active: boolean; onPendingChange: () => void }) {
  const [status, setStatus] = useState<AnkiStatus | null>(null)
  const [decks, setDecks] = useState<Deck[]>([])
  const [proposals, setProposals] = useState<Proposal[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState('')

  async function load() {
    setError(null)
    const s = await ankiApi.status()
    setStatus(s)
    setProposals(await ankiApi.proposals())
    if (s.connected) setDecks(await ankiApi.decks().catch(() => []))
  }
  // Refreshed each time the page is shown (it stays alive in the background, and proposals arrive from the chat).
  useEffect(() => {
    if (active) load().catch((e) => setError(e.message))
  }, [active])

  async function run(label: string, fn: () => Promise<unknown>) {
    setBusy(label)
    setError(null)
    try {
      await fn()
      await load()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  const pending = proposals.filter((p) => p.status === 'pending')
  const history = proposals.filter((p) => p.status !== 'pending')
  const shown = decks.filter((d) => d.name.toLowerCase().includes(filter.toLowerCase()))
  const totals = decks.reduce((t, d) => ({ due: t.due + d.review + d.learning, new: t.new + d.new, cards: t.cards + d.total }), { due: 0, new: 0, cards: 0 })

  const updated = (p: Proposal) => {
    setProposals((all) => all.map((x) => (x.id === p.id ? p : x)))
    onPendingChange()
    load().catch(() => {})
  }

  return (
    <div className="anki-page">
      <header className="bar">
        <h2>Anki</h2>
        {status?.connected ? (
          <span className="pill good">● {status.profile ?? 'connected'}</span>
        ) : (
          <span className="pill bad" title={status?.error}>
            ● Anki is not open
          </span>
        )}
        {status?.lastSync && (
          <span className={`muted small ${status.lastSync.ok ? '' : 'error'}`} title={status.lastSync.error}>
            {status.lastSync.ok ? `Synced ${ago(status.lastSync.at)}` : `Sync failed ${ago(status.lastSync.at)}`}
          </span>
        )}
        <span className="spacer" />
        {status && !status.connected && status.canLaunch && (
          <button className="primary" disabled={!!busy} onClick={() => run('launch', ankiApi.launch)}>
            {busy === 'launch' ? 'Opening Anki…' : 'Open Anki'}
          </button>
        )}
        {status?.connected && (
          <button disabled={!!busy} onClick={() => run('sync', ankiApi.sync)}>
            {busy === 'sync' ? 'Syncing…' : 'Sync now'}
          </button>
        )}
        <button disabled={!!busy} onClick={() => run('reload', load)} title="Reload">
          ↻
        </button>
      </header>
      {error && <div className="error banner">⚠ {error}</div>}

      <div className="anki-body">
        <section className="anki-proposals">
          <h3>Waiting for approval {pending.length > 0 && <span className="count">{pending.length}</span>}</h3>
          {pending.length === 0 && <p className="muted">Nothing to approve. Ask the tutor to add, fix or reorganize cards, and its proposals will show up here and in the chat.</p>}
          {pending.map((p) => (
            <ProposalCard key={p.id} proposal={p} onChange={updated} />
          ))}
          {history.length > 0 && (
            <>
              <h3>History</h3>
              {history.map((p) => (
                <ProposalCard key={p.id} proposal={p} onChange={updated} />
              ))}
            </>
          )}
        </section>

        <aside className="anki-decks">
          <h3>Decks</h3>
          {status?.connected ? (
            <>
              <p className="muted small">
                {decks.length} decks · {totals.cards} cards · {totals.due} due · {totals.new} new today
              </p>
              <input className="wide" placeholder="Filter decks…" value={filter} onChange={(e) => setFilter(e.target.value)} />
              <table className="decks">
                <thead>
                  <tr>
                    <th>Deck</th>
                    <th title="New today">New</th>
                    <th title="Learning + review due">Due</th>
                    <th>Cards</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((d) => (
                    <tr key={d.id}>
                      <td>{d.name}</td>
                      <td className="num new">{d.new || ''}</td>
                      <td className="num due">{d.review + d.learning || ''}</td>
                      <td className="num">{d.total}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          ) : (
            <p className="muted">Open Anki to see your decks. Anki needs the AnkiConnect add-on (code 2055492159).</p>
          )}
        </aside>
      </div>
    </div>
  )
}
