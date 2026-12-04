// Mehitha Notes service worker: app shell offline, network-first for fresh code.
const CACHE = 'mnotes-v2';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'qr.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png', 'fonts/jakarta.woff2', 'fonts/fraunces.woff2'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return; // never touch GitHub API calls
  const isPage = e.request.mode === 'navigate';
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const r = await fetch(e.request);
      if (r.ok) cache.put(isPage ? 'index.html' : e.request, r.clone());
      return r;
    } catch {
      return (await cache.match(isPage ? 'index.html' : e.request, { ignoreSearch: true })) || (await cache.match('./')) || Response.error();
    }
  })());
});
