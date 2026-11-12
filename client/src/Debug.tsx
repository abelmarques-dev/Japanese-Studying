import { useEffect, useState } from 'react'

type DebugInfo = {
  dataDir: string
  builtAt: number | null
  claudeCode: string
  model: string
  backups: { file: string; size: number }[]
  ankiBackups: number
  audio: { files: number; bytes: number }
  library: { files: number; bytes: number }
}

const mb = (b: number) => `${(b / 1024 / 1024).toFixed(1)} MB`
async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error ?? res.statusText)
  return data
}

/** Maintenance, kept apart from the everyday controls: backups, folders, re-recording audio, rebuilding. */
export function DebugPage({ active }: { active: boolean }) {
  const [info, setInfo] = useState<DebugInfo | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const load = () => call<DebugInfo>('GET', '/api/debug').then(setInfo).catch((e) => setNote(e.message))
  useEffect(() => {
    if (active) load()
  }, [active])

  async function run(label: string, fn: () => Promise<string>) {
    setBusy(label)
    setNote(null)
    try {
      setNote(await fn())
      await load()
    } catch (e) {
      setNote(`⚠ ${(e as Error).message}`)
    } finally {
      setBusy(null)
    }
  }
  const open = (what: string) => run(`open-${what}`, async () => (await call('POST', '/api/debug/open', { what }), 'Opened.'))

  return (
    <div className="settings-page">
      <header className="bar">
        <h2>Debug</h2>
      </header>
      <div className="settings-body">
        {note && <div className="card small">{note}</div>}
        {info && (
          <>
            <section className="card">
              <h3>The app</h3>
              <dl className="facts">
                <dt>Built</dt>
                <dd>{info.builtAt ? new Date(info.builtAt).toLocaleString() : 'running from the source folder (npm)'}</dd>
                <dt>Model</dt>
                <dd>{info.model}</dd>
                <dt>Claude Code</dt>
                <dd className="mono">{info.claudeCode}</dd>
                <dt>Data folder</dt>
                <dd className="mono">{info.dataDir}</dd>
              </dl>
              <div className="row">
                <button onClick={() => open('data')}>Open the data folder</button>
                <button
                  disabled={!info.builtAt || !!busy}
                  onClick={() => confirm('Rebuild the app from its source and restart it? It closes now and opens again when the build is done.') && run('rebuild', async () => (await call('POST', '/api/app/rebuild'), 'Rebuilding… the app will close and reopen.'))}
                >
                  Rebuild and restart
                </button>
              </div>
            </section>

            <section className="card">
              <h3>Backups</h3>
              <p className="muted small">
                A copy of the database is made every day (the last 14 are kept). Anki changes have their own backups ({info.ankiBackups} so far), made before each change.
              </p>
              <ul className="backup-list">
                {info.backups.map((b) => (
                  <li key={b.file}>
                    <span className="mono">{b.file}</span> <span className="muted small">{mb(b.size)}</span>
                  </li>
                ))}
                {info.backups.length === 0 && <li className="muted">None yet.</li>}
              </ul>
              <div className="row">
                <button disabled={!!busy} onClick={() => run('backup', async () => ((await call<{ file: string | null }>('POST', '/api/debug/backup')).file ? 'Today’s backup is there.' : '⚠ The backup failed.'))}>
                  Make today’s backup
                </button>
                <button onClick={() => open('backups')}>Open the backups folder</button>
              </div>
            </section>

            <section className="card">
              <h3>Audio and books</h3>
              <dl className="facts">
                <dt>Audio clips</dt>
                <dd>
                  {info.audio.files} ({mb(info.audio.bytes)})
                </dd>
                <dt>Book files</dt>
                <dd>
                  {info.library.files} ({mb(info.library.bytes)})
                </dd>
              </dl>
              <div className="row">
                <button
                  disabled={!!busy}
                  title="Records any test audio that couldn't be recorded when the test was made (for example before a key was set)"
                  onClick={() => run('audio', async () => `Checked ${(await call<{ tests: number }>('POST', '/api/debug/audio')).tests} tests with audio.`)}
                >
                  {busy === 'audio' ? 'Recording…' : 'Record missing test audio'}
                </button>
                <button onClick={() => open('audio')}>Open the audio folder</button>
              </div>
            </section>
          </>
        )}
      </div>
    </div>
  )
}
