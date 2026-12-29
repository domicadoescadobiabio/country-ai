// Itera Nation's service worker (rilis-tanpa-error R4, 29 Dec). Minimal on purpose.
// - It handles ONLY page navigations to /, /index.html and /map.html, always from the network first. When the network
//   fails, or the server answers 502, 503 or 504 (a release restarting it), it shows the offline page kept at install:
//   "Itera Nation is updating", which asks /api/health every 2 s and loads the page again when the republic is back.
// - It never caches the API, scripts, styles or the normal pages, so it can never show an old version of the site.
//   The only things it keeps are the offline page's own three files, under a name that changes with VERSION.
// - Switching it off: set ENABLED = false below. On their next visit every browser drops this worker and its cache (the
//   pages register it with updateViaCache 'none', so a new sw.js is always read from the server).
const ENABLED = true;
const VERSION = 'v2'; // (a change to the offline page's files: a new name, so the old copy is dropped)
const CACHE = `itera-offline-${VERSION}`;
const OFFLINE = ['/offline.html', '/offline.css', '/offline.js'];
const PAGES = new Set(['/', '/index.html', '/map.html']);

self.addEventListener('install', e => {
  self.skipWaiting();
  if (ENABLED) e.waitUntil(caches.open(CACHE).then(c => c.addAll(OFFLINE.map(u => new Request(u, { cache: 'reload' })))).catch(() => { /* no offline page: navigations still go to the network */ }));
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (!ENABLED || k !== CACHE) await caches.delete(k);
    if (!ENABLED) { await self.registration.unregister(); return; }
    await self.clients.claim();
  })());
});

if (ENABLED) self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.mode === 'navigate' && PAGES.has(url.pathname)) { e.respondWith(page(req)); return; }
  // the offline page's own files (only while it is on screen they are asked for)
  if (OFFLINE.includes(url.pathname) && url.pathname !== '/offline.html') e.respondWith(caches.match(url.pathname).then(r => r || fetch(req)));
  // everything else: not touched, straight to the network
});

// a page: the network's answer, unless there is none or it is a 502/503/504 (the server restarting)
async function page(req) {
  try {
    const r = await fetch(req);
    if (r.status !== 502 && r.status !== 503 && r.status !== 504) return r;
  } catch { /* offline, or the server is between two versions */ }
  const off = await caches.match('/offline.html');
  if (off) return off;
  return new Response('Itera Nation is updating. Back in a few seconds: reload the page.', { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '3', 'cache-control': 'no-store' } });
}
