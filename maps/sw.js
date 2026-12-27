// Raasta Maps service worker: app shell offline, map tiles cached as you view them.
const SHELL = 'raasta-shell-v14', TILES = 'raasta-tiles-v2', MAX_TILES = 4000;
const FILES = ['./', 'index.html', 'app.js', 'style.css', 'dashcam.js', 'manifest.webmanifest', 'vendor/leaflet.js', 'vendor/leaflet.css', 'vendor/maplibre-gl.js', 'vendor/maplibre-gl.css', 'vendor/leaflet-maplibre-gl.js', 'icon-192.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== SHELL && k !== TILES).map(k => caches.delete(k)))).then(() => self.clients.claim())));
const isTile = u => /tile\.openstreetmap\.org|openfreemap\.org|arcgisonline\.com|opentopomap\.org/.test(u.hostname);
async function trim(c) { const ks = await c.keys(); for (let i = 0; i < ks.length - MAX_TILES; i++) await c.delete(ks[i]); }
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  // OpenFreeMap styles and tile indexes change between versions: always try the network first for those.
  if (/openfreemap\.org$/.test(u.hostname) && !/\.(pbf|png|webp|json)$/.test(u.pathname.replace(/\/styles\/.*/, '')) || /openfreemap\.org$/.test(u.hostname) && /^\/(styles|planet)\/?[^/]*$/.test(u.pathname)) {
    e.respondWith(fetch(e.request).then(r => { const cp = r.clone(); caches.open(TILES).then(c => c.put(e.request, cp)); return r; }).catch(() => caches.match(e.request)));
    return;
  }
  if (isTile(u)) {
    e.respondWith(caches.open(TILES).then(async c => {
      const hit = await c.match(e.request); if (hit) return hit;
      const r = await fetch(e.request); if (r.ok || r.type === 'opaque') { c.put(e.request, r.clone()); if (Math.random() < .02) trim(c); } return r;
    }));
  } else if (u.origin === location.origin) {
    // Serve the saved copy instantly and refresh it in the background (new version shows on next open).
    e.respondWith(caches.open(SHELL).then(async c => {
      const hit = await c.match(e.request, { ignoreSearch: true });
      const net = fetch(e.request).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; });
      if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
      return net;
    }));
  }
});
