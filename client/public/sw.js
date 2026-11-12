// The phone app's service worker: keeps the page itself (HTML, scripts, styles, fonts, icons) so the app opens from the home screen
// even with no connection, and then says it cannot reach the computer instead of showing Chrome's error page. Everything else
// (chats, tests, audio, everything under /api) always comes from the computer and is never kept here.
const CACHE = 'jpstudy-shell-v1'
const LIVE = /^\/(api|avatars|music|portraits|socket\.io)(\/|$)/

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

// The network first (so a rebuilt app is picked up at once); the kept copy only when the network fails.
self.addEventListener('fetch', (event) => {
  const req = event.request
  const url = new URL(req.url)
  if (req.method !== 'GET' || url.origin !== location.origin || LIVE.test(url.pathname)) return
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone()
          caches.open(CACHE).then((c) => c.put(req.mode === 'navigate' ? '/' : req, copy))
        }
        return res
      })
      .catch(() => caches.match(req.mode === 'navigate' ? '/' : req).then((hit) => hit ?? Response.error())),
  )
})
