import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource/noto-sans-jp/400.css'
import '@fontsource/noto-sans-jp/700.css'
import './styles.css'
import './features.css'
import './progress.css'
import './phone.css'
import { App } from './App'
import { ConnectionBar, PhoneLogin, PhoneOffline } from './PhoneLogin'

const root = createRoot(document.getElementById('root')!)

// The phone (reaching the computer through Tailscale) signs in once; the computer's own window never has to.
async function start() {
  let status: { remote: boolean; signedIn: boolean; passwordSet: boolean }
  try {
    status = await fetch('/api/remote/status').then((r) => r.json())
  } catch {
    // Opened from the home screen with no connection: the page itself came from the phone's cache (see public/sw.js).
    root.render(<PhoneOffline onRetry={() => location.reload()} />)
    return
  }
  if (status.remote && !status.signedIn) {
    root.render(<PhoneLogin passwordSet={status.passwordSet} />)
    return
  }
  // Signed out later (the password changed, or this phone was signed out on the computer): back to the sign-in.
  window.addEventListener('app:login', () => location.reload(), { once: true })
  document.documentElement.classList.toggle('remote', status.remote)
  root.render(
    <StrictMode>
      {status.remote && <ConnectionBar />}
      <App remote={status.remote} />
    </StrictMode>,
  )
}
void start()

// The phone's app (added to the home screen) keeps the page itself, so it opens even without a connection. Only over HTTPS, which
// is how the phone reaches the computer; the computer's own window never uses it.
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('/sw.js').catch(() => undefined)
}
