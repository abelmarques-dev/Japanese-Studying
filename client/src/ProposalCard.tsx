import { useState } from 'react'
import { ankiApi, type AnkiChange, type AnkiNote, type ChangeEdit, type Proposal } from './api'

const STATUS_LABEL: Record<Proposal['status'], string> = {
  pending: 'Waiting for your approval',
  applied: 'Applied',
  partial: 'Partly applied',
  failed: 'Failed',
  rejected: 'Rejected',
  undone: 'Undone',
}

/** What a proposal does, in one line: "Add 12 cards to Lesson 3 Vocabulary · Edit 2 cards". */
function overview(changes: AnkiChange[]) {
  const groups = new Map<string, number>()
  const cards = (n: number) => `${n} card${n === 1 ? '' : 's'}`
  for (const c of changes) {
    const key =
      c.type === 'add_note'
        ? `add|${c.deck}`
        : c.type === 'move_note'
          ? `move|${c.deck}`
          : c.type === 'create_deck'
            ? `deck|${c.deck}`
            : c.type
    groups.set(key, (groups.get(key) ?? 0) + 1)
  }
  return [...groups]
    .map(([key, n]) => {
      const [kind, deck] = key.split('|')
      if (kind === 'add') return `Add ${cards(n)} to ${deck}`
      if (kind === 'move') return `Move ${cards(n)} to ${deck}`
      if (kind === 'deck') return `New deck ${deck}`
      if (kind === 'update_note') return `Edit ${cards(n)}`
      if (kind === 'delete_note') return `Delete ${cards(n)}`
      return `${n} × ${kind}`
    })
    .join(' · ')
}

const plain = (html: string | undefined) =>
  String(html ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim()

/** One Anki proposal: what would change, with ticks and editable fields while pending; the outcome and Undo afterwards. */
export function ProposalCard({ proposal, onChange }: { proposal: Proposal; onChange: (p: Proposal) => void }) {
  const [edits, setEdits] = useState<Record<number, ChangeEdit>>({})
  // Folded: a one-line count instead of every change. Big proposals and finished ones start folded.
  const [open, setOpen] = useState(proposal.changes.length <= 3 && proposal.status === 'pending')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const p = proposal
  const pending = p.status === 'pending'
  const notes = p.before.notes ?? {}

  const approved = (i: number) => edits[i]?.approved ?? p.changes[i].approved
  const fieldsOf = (i: number) => edits[i]?.fields ?? p.changes[i].fields ?? {}
  const count = p.changes.filter((_, i) => approved(i)).length
  const edit = (i: number, e: ChangeEdit) => setEdits((all) => ({ ...all, [i]: { ...all[i], ...e } }))

  /** needsAnki: open Anki first if it's closed (showing that it's doing so), so the change can be made. */
  async function act(label: string, fn: () => Promise<Proposal>, needsAnki = false) {
    setError(null)
    // Checking whether Anki is open can take a couple of seconds on Windows when it's closed: show something meanwhile.
    setBusy('checking')
    try {
      if (needsAnki && !(await ankiApi.status()).connected) {
        setBusy('opening')
        await ankiApi.launch()
      }
      setBusy(label)
      onChange(await fn())
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className={`proposal ${p.status}`}>
      <div className="proposal-head">
        <span className="badge">Anki #{p.id}</span>
        <span className={`status ${p.status}`}>{STATUS_LABEL[p.status]}</span>
      </div>
      <p className="summary">{p.summary}</p>
      <div className="proposal-fold">
        <span className="muted small">{overview(p.changes)}</span>
        <button className="link-button" onClick={() => setOpen((o) => !o)}>
          {open ? 'Hide the changes ▾' : 'Show the changes ▸'}
        </button>
      </div>
      {open && (
      <ul className="changes">
        {p.changes.map((c, i) => (
          <li key={i} className={approved(i) ? '' : 'off'}>
            <div className="change-title">
              <span className="mark">{!c.approved ? '–' : pending ? '•' : c.result?.ok ? '✓' : c.result ? '✗' : '·'}</span>
              <ChangeTitle change={c} note={c.noteId ? notes[c.noteId] : undefined} />
            </div>
            {/* A change Anki flagged (e.g. a duplicate) is left out; the rest of the proposal goes ahead as one. */}
            {c.warning && (
              <div className="warning">
                ⚠ {c.warning}
                {!c.approved && ' (this one will be skipped)'}
              </div>
            )}
            {c.result?.error && <div className="error">✗ {c.result.error}</div>}
            <ChangeBody change={c} note={c.noteId ? notes[c.noteId] : undefined} fields={fieldsOf(i)} editable={pending && approved(i)} onFields={(f) => edit(i, { fields: f })} />
          </li>
        ))}
      </ul>
      )}
      {p.log.length > 0 && (
        <details className="log">
          <summary>What happened</summary>
          <ul>
            {p.log.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
          {p.backupDir && <div className="muted small">Backup: {p.backupDir}</div>}
        </details>
      )}
      {error && <div className="error">⚠ {error}</div>}
      <div className="proposal-actions">
        {pending && (
          <>
            <button className="primary" disabled={!!busy || count === 0} onClick={() => act('apply', () => ankiApi.apply(p.id, edits), true)}>
              {busy === 'checking' ? 'Working…' : busy === 'opening' ? 'Opening Anki to make the changes…' : busy === 'apply' ? 'Backing up, applying, syncing…' : count === 1 ? 'Approve' : `Approve all ${count}`}
            </button>
            <button disabled={!!busy} onClick={() => act('reject', () => ankiApi.reject(p.id))}>
              {count > 1 ? 'Reject all' : 'Reject'}
            </button>
          </>
        )}
        {(p.status === 'applied' || p.status === 'partial') && (
          <button
            disabled={!!busy}
            onClick={() => confirm('Undo these changes in Anki? (A new backup is made first.)') && act('undo', () => ankiApi.undo(p.id), true)}
          >
            {busy === 'checking' ? 'Working…' : busy === 'opening' ? 'Opening Anki to make the changes…' : busy === 'undo' ? 'Undoing…' : 'Undo'}
          </button>
        )}
      </div>
    </div>
  )
}

function ChangeTitle({ change: c, note }: { change: AnkiChange; note?: AnkiNote }) {
  const front = note ? plain(Object.values(note.fields)[0]) || plain(Object.values(note.fields)[1]) : `note ${c.noteId}`
  switch (c.type) {
    case 'create_deck':
      return (
        <span>
          <b>New deck</b> “{c.deck}”
        </span>
      )
    case 'add_note':
      return (
        <span>
          <b>Add card</b> to “{c.deck}” <span className="muted">({c.noteType})</span>
        </span>
      )
    case 'update_note':
      return (
        <span>
          <b>Edit</b> “{front}”
        </span>
      )
    case 'move_note':
      return (
        <span>
          <b>Move</b> “{front}” from “{note?.decks.join(', ')}” to “{c.deck}”
        </span>
      )
    case 'delete_note':
      return (
        <span>
          <b>Delete</b> “{front}” <span className="muted">from “{note?.decks.join(', ')}”</span>
        </span>
      )
  }
}

function ChangeBody({
  change: c,
  note,
  fields,
  editable,
  onFields,
}: {
  change: AnkiChange
  note?: AnkiNote
  fields: Record<string, string>
  editable: boolean
  onFields: (f: Record<string, string>) => void
}) {
  if (c.type === 'add_note' || c.type === 'update_note') {
    return (
      <table className="fields">
        <tbody>
          {Object.entries(fields).map(([name, value]) => (
            <tr key={name}>
              <th>{name}</th>
              <td>
                {c.type === 'update_note' && note && <div className="was">{plain(note.fields[name]) || '(empty)'}</div>}
                {editable ? (
                  <input value={value} onChange={(e) => onFields({ ...fields, [name]: e.target.value })} />
                ) : (
                  <div className="now">{plain(value) || '(empty)'}</div>
                )}
              </td>
            </tr>
          ))}
          {c.tags && (
            <tr>
              <th>Tags</th>
              <td>
                {c.type === 'update_note' && note && <div className="was">{note.tags.join(' ') || '(none)'}</div>}
                <div className="now">{c.tags.join(' ') || '(none)'}</div>
              </td>
            </tr>
          )}
        </tbody>
      </table>
    )
  }
  if (c.type === 'delete_note' && note) {
    return (
      <table className="fields deleting">
        <tbody>
          {Object.entries(note.fields).map(([name, value]) => (
            <tr key={name}>
              <th>{name}</th>
              <td>{plain(value) || '(empty)'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    )
  }
  return null
}
