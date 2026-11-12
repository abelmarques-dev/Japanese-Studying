import { useEffect, useState } from 'react'

type Status = {
  remote: boolean
  mode: string
  passwordSet: boolean
  keepRunning?: boolean
  autostart?: boolean
  devices?: { id: string; device: string; at: number; seen: number }[]
  tailscale?: { installed: boolean; running?: boolean; name?: string | null; served?: boolean; address?: string | null; state?: string | null }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error ?? res.statusText)
  return data
}
const when = (s: number) => new Date(s * 1000).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

/** Settings › Phone access: everything needed to use the app from the phone, in order. On the phone itself: just signing out. */
export function PhoneAccess({ remote, active }: { remote: boolean; active: boolean }) {
  const [status, setStatus] = useState<Status | null>(null)
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState<{ ok: boolean; text: string; link?: string | null } | null>(null)

  const load = () => call<Status>('GET', '/api/remote/status').then(setStatus).catch(() => {})
  useEffect(() => {
    if (active) load()
  }, [active])

  async function run(label: string, fn: () => Promise<{ ok: boolean; text: string; link?: string | null } | void>) {
    setBusy(label)
    setNote(null)
    try {
      const r = await fn()
      if (r) setNote(r)
      await load()
    } catch (e) {
      setNote({ ok: false, text: (e as Error).message })
    } finally {
      setBusy(null)
    }
  }

  if (remote) {
    return (
      <section className="card">
        <h3>Phone access</h3>
        <p className="muted small">This device is signed in to the app on the computer.</p>
        <div className="row">
          <button onClick={() => call('POST', '/api/remote/logout').then(() => location.reload())}>Sign out of this device</button>
        </div>
      </section>
    )
  }
  if (!status) return null
  const ts = status.tailscale

  return (
    <section className="card phone-access">
      <h3>Phone access</h3>
      <p className="muted small">
        Use the app from your phone while this computer is on. The phone reaches it privately through Tailscale (nothing is opened to the
        internet), and signs in once with a password you set here.
      </p>

      <ol className="steps">
        <li className={status.passwordSet ? 'done' : ''}>
          <b>Phone password</b> {status.passwordSet && <span className="good small">set</span>}
          <div className="row">
            <input type="password" placeholder={status.passwordSet ? 'New password (to change it)' : 'At least 6 characters'} value={password} onChange={(e) => setPassword(e.target.value)} />
            <button
              className="primary"
              disabled={!!busy || password.length < 6}
              onClick={() =>
                run('password', async () => {
                  await call('PUT', '/api/remote/password', { password })
                  setPassword('')
                  return { ok: true, text: 'Saved. Phones already signed in stay signed in; sign them out below if you want them to use the new one.' }
                })
              }
            >
              {status.passwordSet ? 'Change' : 'Set'}
            </button>
          </div>
        </li>

        <li className={ts?.served ? 'done' : ''}>
          <b>Tailscale</b>{' '}
          {!ts?.installed ? (
            <span className="muted small">not installed on this computer: install it from tailscale.com and sign in, on the computer and the phone.</span>
          ) : !ts.running ? (
            <span className="muted small">installed but not connected ({ts.state ?? 'stopped'}): open Tailscale and connect.</span>
          ) : ts.served ? (
            <span className="good small">ready</span>
          ) : (
            <span className="muted small">connected; the app isn't passed on to the phone yet.</span>
          )}
          {ts?.running && (
            <div className="row">
              {ts.address && (
                <span className="address">
                  <code>{ts.address}</code>
                  <button className="ghost" onClick={() => navigator.clipboard.writeText(ts.address!)} title="Copy">
                    Copy
                  </button>
                </span>
              )}
              {!ts.served && (
                <button
                  className="primary"
                  disabled={!!busy}
                  onClick={() =>
                    run('serve', async () => {
                      const r = await call<{ ok: boolean; said: string; link: string | null }>('POST', '/api/remote/tailscale/serve')
                      return r.ok
                        ? { ok: true, text: 'Done: open the address on the phone.' }
                        : { ok: false, text: r.link ? 'Tailscale needs HTTPS turned on for your network first: open this link, allow it, then try again.' : r.said, link: r.link }
                    })
                  }
                >
                  {busy === 'serve' ? 'Setting up…' : 'Pass the app on to the phone'}
                </button>
              )}
            </div>
          )}
          {ts?.served && <p className="muted small">On the phone, open the address in Chrome, sign in, then Chrome menu › Add to Home screen (or Install app).</p>}
        </li>

        <li className={status.keepRunning ? 'done' : ''}>
          <label className="check">
            <input
              type="checkbox"
              checked={!!status.keepRunning}
              disabled={!!busy || !status.passwordSet}
              onChange={(e) => {
                const on = e.target.checked
                run('keep', async () => {
                  const r = await call<{ autostart: boolean }>('POST', '/api/remote/keep-running', { on })
                  return { ok: true, text: on ? (r.autostart ? 'The app now keeps running for the phone, also after the computer restarts.' : 'Keeps running after the window closes.') : 'Closing the window now stops the app completely.' }
                })
              }}
            />
            <b>Keep running for the phone</b>
          </label>
          <p className="muted small">
            After you close the window, and after the computer starts (before you sign in to Windows), the app keeps running without a
            window so the phone can reach it. Turning it on asks Windows for permission once. File › Quit completely stops it for this
            session. {status.autostart && <span className="good">Starts with the computer.</span>}
          </p>
          {busy === 'keep' && <p className="small">Windows may ask "Do you want to allow…?": choose Yes.</p>}
        </li>
      </ol>

      {note && (
        <div className={`note ${note.ok ? 'good' : 'error'}`}>
          {note.text}
          {note.link && (
            <>
              {' '}
              <a href={note.link} target="_blank" rel="noreferrer">
                {note.link}
              </a>
            </>
          )}
        </div>
      )}

      <h4>Signed-in devices</h4>
      {status.devices?.length ? (
        <ul className="devices">
          {status.devices.map((d) => (
            <li key={d.id}>
              <span>{d.device}</span>
              <span className="muted small">
                signed in {when(d.at)} · last seen {when(d.seen)}
              </span>
              <button className="ghost" onClick={() => run('forget', async () => void (await call('POST', '/api/remote/devices/forget', { id: d.id })))}>
                Sign out
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted small">None yet.</p>
      )}
    </section>
  )
}
