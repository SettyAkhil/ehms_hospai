/* HospAI service worker.
 *
 * Patient data must never be stored in a browser cache (shared ward tablets), so:
 *   - the app shell and hashed build assets are cached;
 *   - every API / sync / AI call goes straight to the network and is NEVER stored;
 *   - only an explicit allow-list of non-patient reference data may be cached
 *     (stale-while-revalidate).
 * On sign-out the page sends CLEAR_CACHES and every cache is deleted.
 */
const VERSION = "v1"
const SHELL_CACHE = `hospai-shell-${VERSION}`
const ASSET_CACHE = `hospai-assets-${VERSION}`
const REF_CACHE = `hospai-ref-${VERSION}`
const KNOWN_CACHES = [SHELL_CACHE, ASSET_CACHE, REF_CACHE]

const SHELL_URLS = [
  "/",
  "/manifest.webmanifest",
  "/logo.png",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
]

// Reference data with no patient information. Matched after the /hms-api prefix is removed.
const REFERENCE_ALLOWLIST = [/^\/api\/ref\/(medicines|dictionaries|constants)(\/|$|\?)/]

// Never cached, never answered from a cache.
const NEVER_CACHE = [/^\/api\//, /^\/sync-api\//, /^\/vllm-api\//, /^\/keppler-ocr\//, /^\/healthz/, /^\/app-config\.json/]

const OFFLINE_HTML =
  '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  "<title>HospAI offline</title>" +
  '<body style="font-family:system-ui,sans-serif;background:#F0F2F5;color:#0F1624;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0">' +
  '<div style="max-width:360px;padding:24px;text-align:center"><h1 style="font-size:18px">You are offline</h1>' +
  '<p style="color:#64748B;font-size:14px">HospAI could not be loaded and nothing is saved on this device yet. ' +
  "Reconnect and reload. Patient data is never stored here.</p>" +
  '<button onclick="location.reload()" style="margin-top:8px;padding:10px 18px;border:0;border-radius:8px;background:#1B4FD8;color:#fff;font-size:14px">Retry</button></div></body>'

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      // One missing optional file must not block installing the whole worker.
      .then((cache) => Promise.all(SHELL_URLS.map((url) => cache.add(url).catch(() => undefined)))),
  )
  // Do NOT skipWaiting here: the page asks for it (SKIP_WAITING) when the user taps "Refresh",
  // so a new version never replaces the code under a half-filled form.
})

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys()
      await Promise.all(names.filter((n) => n.startsWith("hospai-") && !KNOWN_CACHES.includes(n)).map((n) => caches.delete(n)))
      await self.clients.claim()
    })(),
  )
})

self.addEventListener("message", (event) => {
  const type = event.data && event.data.type
  if (type === "SKIP_WAITING") {
    self.skipWaiting()
  } else if (type === "CLEAR_CACHES") {
    event.waitUntil(
      caches
        .keys()
        .then((names) => Promise.all(names.filter((n) => n.startsWith("hospai-")).map((n) => caches.delete(n))))
        .then(() => {
          if (event.ports && event.ports[0]) event.ports[0].postMessage({ type: "CACHES_CLEARED" })
        }),
    )
  }
})

function apiPath(pathname) {
  // The production web server proxies the backend under /hms-api.
  return pathname.startsWith("/hms-api/") ? pathname.slice("/hms-api".length) : pathname
}

self.addEventListener("fetch", (event) => {
  const req = event.request
  if (req.method !== "GET") return // writes are never intercepted
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return
  if (req.headers.has("range")) return

  const path = apiPath(url.pathname)

  if (REFERENCE_ALLOWLIST.some((re) => re.test(path + url.search))) {
    event.respondWith(staleWhileRevalidate(req, REF_CACHE))
    return
  }
  if (NEVER_CACHE.some((re) => re.test(path)) || url.pathname.startsWith("/hms-api/")) return

  if (req.mode === "navigate") {
    event.respondWith(networkFirstShell(req))
    return
  }
  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(cacheFirst(req, ASSET_CACHE)) // hashed file names: safe to keep forever
    return
  }
  if (SHELL_URLS.includes(url.pathname) || url.pathname.startsWith("/icons/")) {
    event.respondWith(staleWhileRevalidate(req, SHELL_CACHE))
  }
})

async function networkFirstShell(req) {
  try {
    const res = await fetch(req)
    if (res && res.ok) {
      const cache = await caches.open(SHELL_CACHE)
      cache.put("/", res.clone())
    }
    return res
  } catch {
    const cached = await caches.match("/")
    return cached || new Response(OFFLINE_HTML, { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } })
  }
}

async function cacheFirst(req, cacheName) {
  const cache = await caches.open(cacheName)
  const hit = await cache.match(req)
  if (hit) return hit
  const res = await fetch(req)
  if (res && res.ok) cache.put(req, res.clone())
  return res
}

async function staleWhileRevalidate(req, cacheName) {
  const cache = await caches.open(cacheName)
  const hit = await cache.match(req)
  const refresh = fetch(req)
    .then((res) => {
      if (res && res.ok) cache.put(req, res.clone())
      return res
    })
    .catch(() => undefined)
  return hit || (await refresh) || new Response("", { status: 504 })
}
