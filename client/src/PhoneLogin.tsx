import { useEffect, useState } from 'react'

/** The phone's sign-in: once per device. The password is set on the computer (Settings › Phone access). */
export function PhoneLogin({ passwordSet }: { passwordSet: boolean }) {
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function signIn(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const res = await fetch('/api/remote/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error ?? 'Could not sign in.')
      location.reload()
    } catch (err) {
      setError(err instanceof TypeError ? 'No connection to the computer. Try again in a moment.' : (err as Error).message)
      setBusy(false)
    }
  }

  return (
    <main className="phone-login">
      <div className="logo-big">日本語</div>
      <h1>Japanese Studying</h1>
      {passwordSet ? (
        <form onSubmit={signIn}>
          <label>
            Phone password
            <input type="password" autoFocus autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
          <button className="primary" type="submit" disabled={busy || !password}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
          <p className="muted small">Once per device: this phone stays signed in afterwards.</p>
        </form>
      ) : (
        <p>Phone access is not set up yet. On the computer, open Settings › Phone access and set a phone password.</p>
      )}
      {error && <p className="error">{error}</p>}
    </main>
  )
}

/** The page could not reach the computer at all when it opened (the phone is offline, or the computer is off). */
export function PhoneOffline({ onRetry }: { onRetry: () => void }) {
  return (
    <main className="phone-login">
      <div className="logo-big">日本語</div>
      <h1>Japanese Studying</h1>
      <p>Can't reach the computer right now: the phone may have no connection, or the computer may be off or asleep.</p>
      <button className="primary" onClick={onRetry}>
        Try again
      </button>
    </main>
  )
}

/** A strip at the top while the computer can't be reached (a train in a tunnel); it goes away by itself. */
export function ConnectionBar() {
  const [down, setDown] = useState(false)
  const [checking, setChecking] = useState(false)
  const check = async () => {
    setChecking(true)
    try {
      const r = await fetch('/api/app/identity', { cache: 'no-store', signal: AbortSignal.timeout(6000) })
      setDown(!r.ok)
    } catch {
      setDown(true)
    } finally {
      setChecking(false)
    }
  }
  // Looks every 15 s, and right away when the phone says it's back online or the app comes back to the front.
  useEffect(() => {
    const t = setInterval(check, 15000)
    const offline = () => setDown(true)
    const visible = () => document.visibilityState === 'visible' && check()
    window.addEventListener('online', check)
    window.addEventListener('offline', offline)
    document.addEventListener('visibilitychange', visible)
    return () => {
      clearInterval(t)
      window.removeEventListener('online', check)
      window.removeEventListener('offline', offline)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [])
  if (!down) return null
  return (
    <div className="connection-bar">
      No connection to the computer. What you type stays here.
      <button disabled={checking} onClick={check}>
        {checking ? 'Trying…' : 'Try now'}
      </button>
    </div>
  )
}
