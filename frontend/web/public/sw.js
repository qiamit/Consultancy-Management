/* Consultancy Pro: minimal app-shell service worker.
 * Keeps the app's own files, so it opens fast and says "You are offline" instead of the browser's error page.
 * Never touches /auth, /rest, /functions, /storage or other API responses, nor anything on another host.
 */
const CACHE = 'consultancy-pro-shell-v2'
const PRECACHE = ['/', '/manifest.webmanifest', '/brand/qe-logo.png', '/brand/qi-logo.png']
/** Every release brings new file names under /assets/: about two releases are kept, then the oldest files go. */
const MAX_ASSETS = 500

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(PRECACHE).catch(() => undefined)),
  )
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))),
    ),
  )
  self.clients.claim()
})

function isApiPath(pathname) {
  return (
    pathname.startsWith('/auth/v1') ||
    pathname.startsWith('/rest') ||
    pathname.startsWith('/functions') ||
    pathname.startsWith('/storage') ||
    pathname.startsWith('/api/')
  )
}

/** The app's HTML answered under a script's or picture's name must never be kept as that file. */
function isFile(res) {
  return res.ok && !(res.headers.get('content-type') || '').includes('text/html')
}

async function dropOldAssets(cache) {
  const assets = (await cache.keys()).filter((req) => new URL(req.url).pathname.startsWith('/assets/'))
  await Promise.all(assets.slice(0, Math.max(0, assets.length - MAX_ASSETS)).map((req) => cache.delete(req)))
}

/** Screens: always the current release from the server; the kept copy only when there is no connection. */
async function screen(event) {
  try {
    const res = await fetch(event.request)
    if (res.ok) {
      const copy = res.clone()
      event.waitUntil(caches.open(CACHE).then((cache) => cache.put('/', copy)).catch(() => undefined))
    }
    return res
  } catch {
    const cached = await caches.match('/')
    return (
      cached ||
      new Response(
        '<!doctype html><title>Offline</title><body style="font-family:system-ui;padding:2rem"><h1>You are offline</h1><p>Consultancy Pro needs a network connection for this page.</p></body>',
        { headers: { 'Content-Type': 'text/html; charset=utf-8' } },
      )
    )
  }
}

/** /assets/ names contain a content hash, so a kept copy is always right. */
async function asset(event) {
  const cache = await caches.open(CACHE)
  const cached = await cache.match(event.request)
  if (cached) return cached
  const res = await fetch(event.request)
  if (isFile(res)) {
    const copy = res.clone()
    event.waitUntil(
      cache
        .put(event.request, copy)
        .then(() => dropOldAssets(cache))
        .catch(() => undefined),
    )
  }
  return res
}

/** Logos and the manifest keep their name when they change: answer from the copy and refresh it in the background. */
async function brandFile(event) {
  const cache = await caches.open(CACHE)
  const cached = await cache.match(event.request)
  const fresh = fetch(event.request).then(async (res) => {
    if (isFile(res)) await cache.put(event.request, res.clone()).catch(() => undefined)
    return res
  })
  if (!cached) return fresh
  event.waitUntil(fresh.catch(() => undefined))
  return cached
}

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return
  const url = new URL(event.request.url)
  if (url.origin !== self.location.origin || isApiPath(url.pathname)) return

  if (event.request.mode === 'navigate') event.respondWith(screen(event))
  else if (url.pathname.startsWith('/assets/')) event.respondWith(asset(event))
  else if (url.pathname.startsWith('/brand/') || url.pathname.endsWith('.webmanifest')) {
    event.respondWith(brandFile(event))
  }
})
