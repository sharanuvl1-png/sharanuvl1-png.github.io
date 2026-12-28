/* Raasta Maps: a free, no-login map for India built on OpenStreetMap data.
   Search (Photon / Nominatim), nearest places (Overpass), directions (OSRM),
   speed breaker alerts, and administrative boundaries. No API keys, no tracking. */
'use strict';

const INDIA = [[6.5, 68], [37.1, 97.5]];
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
const NOMINATIM = 'https://nominatim.openstreetmap.org';
const PHOTON = 'https://photon.komoot.io/api/';
const $ = s => document.querySelector(s);
const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem('raasta.' + k)) ?? d; } catch { return d; } },
  set: (k, v) => localStorage.setItem('raasta.' + k, JSON.stringify(v))
};

/* ---------- map and layers ---------- */
const map = L.map('map', { zoomControl: false, preferCanvas: true, maxBounds: [[-5, 55], [45, 110]], worldCopyJump: false })
  .fitBounds(INDIA);
// Street maps are OpenFreeMap vector maps (OpenStreetMap data, no key, no usage limits), drawn sharp at any zoom
// with MapLibre. If the phone can't draw them (no WebGL) or the server fails, we fall back to OSM's own tiles.
const OFM = 'https://tiles.openfreemap.org/styles/';
const OSM_ATTR = '© OpenStreetMap contributors';
const hasGL = (() => { try { const c = document.createElement('canvas'); return !!(window.maplibregl && L.maplibreGL && (c.getContext('webgl2') || c.getContext('webgl'))); } catch { return false; } })();
const osmTiles = () => L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: OSM_ATTR });
function vector(style) {
  if (!hasGL) return osmTiles();
  const lyr = L.maplibreGL({ style: OFM + style, attribution: '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> © OpenMapTiles ' + OSM_ATTR });
  lyr.on('add', () => {
    const gl = lyr.getMaplibreMap?.(); if (!gl || gl.__raasta) return; gl.__raasta = true;
    let ok = false; gl.once('load', () => (ok = true));
    gl.on('error', e => { if (!ok && !vector.failed) { vector.failed = true; useFallback(); } });
    setTimeout(() => { if (!ok && !gl.loaded() && !vector.failed) { vector.failed = true; useFallback(); } }, 12000);
  });
  return lyr;
}
function useFallback() {
  if (!['Street', 'Hills', 'Night'].includes(layerName)) return;
  toast('Switched to the backup map', 3000);
  map.removeLayer(LAYERS[layerName]); LAYERS[layerName] = layerName === 'Hills' ? L.layerGroup([osmTiles(), hillshade()]) : osmTiles(); LAYERS[layerName].addTo(map);
}
map.createPane('hill').style.zIndex = 250;
const hillshade = () => L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Elevation/World_Hillshade/MapServer/tile/{z}/{y}/{x}', { pane: 'hill', maxZoom: 20, maxNativeZoom: 16, opacity: .3, className: 'hillshade', attribution: 'Hillshade © Esri' });
const LAYERS = {
  Street: vector('liberty'),
  Hills: L.layerGroup([vector('liberty'), hillshade()]),
  Satellite: L.layerGroup([
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: 'Imagery © Esri' }),
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19 })
  ]),
  Night: vector('dark'),
  Terrain: L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', { maxZoom: 17, attribution: '© OpenStreetMap, SRTM | © OpenTopoMap' }),
  OSM: osmTiles()
};
let layerName = store.get('layer', 'Street');
if (!LAYERS[layerName]) layerName = 'Street';
LAYERS[layerName].addTo(map);
function setLayer(n) { map.removeLayer(LAYERS[layerName]); layerName = n; LAYERS[n].addTo(map); store.set('layer', n); }

const placesLayer = L.featureGroup().addTo(map);
const routeLayer = L.featureGroup().addTo(map);
const bumpLayer = L.layerGroup().addTo(map);
const boundaryLayer = L.featureGroup().addTo(map);
let pickMarker = null;

/* ---------- helpers ---------- */
function toast(msg, ms = 2600, err = false) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false; t.classList.toggle('err', err);
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), ms);
}
// Everything that waits on the network goes through work(): a moving bar at the top and a
// "Loading…" pill show while it runs, so it's always clear the app is doing something.
const jobs = new Map(); let jobId = 0;
function paintBusy() {
  $('#busy').hidden = !jobs.size;
  const last = [...jobs.values()].pop();
  $('#status').hidden = !last; if (last) $('#status').textContent = last;
}
async function work(label, fn) {
  const id = ++jobId; jobs.set(id, label); paintBusy();
  try { return await fn(); } finally { jobs.delete(id); paintBusy(); }
}
const slowNet = () => toast(navigator.onLine ? 'The map service is slow right now. Try again.' : 'You are offline. Check your internet.', 3500, true);
window.addEventListener('offline', () => toast('You are offline. Saved map areas still show.', 4000, true));
window.addEventListener('online', () => toast('Back online'));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function dist(a, b) { // metres, haversine
  const R = 6371000, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function bearing(a, b) {
  const r = Math.PI / 180, y = Math.sin((b.lng - a.lng) * r) * Math.cos(b.lat * r);
  const x = Math.cos(a.lat * r) * Math.sin(b.lat * r) - Math.sin(a.lat * r) * Math.cos(b.lat * r) * Math.cos((b.lng - a.lng) * r);
  return (Math.atan2(y, x) / r + 360) % 360;
}
const fmtDist = m => m < 1000 ? Math.round(m / 10) * 10 + ' m' : (m / 1000).toFixed(m < 10000 ? 1 : 0) + ' km';
function fmtTime(s) { const t = Math.max(1, Math.round(s / 60)), h = Math.floor(t / 60), m = t % 60; return h ? `${h} h ${m} min` : `${m} min`; }
function say(text) {
  if (!('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(text); u.lang = 'en-IN'; speechSynthesis.cancel(); speechSynthesis.speak(u);
}
async function getJSON(url, opts = {}, ms = 15000) {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), ms);
  opts.signal?.addEventListener('abort', () => ac.abort());
  try {
    const r = await fetch(url, { ...opts, signal: ac.signal });
    if (!r.ok) throw new Error(r.status + ' ' + url.split('?')[0]);
    return await r.json();
  } finally { clearTimeout(t); }
}
// Ask both Overpass servers at once and use whichever answers first.
async function overpass(q, ms = 20000) {
  const body = 'data=' + encodeURIComponent(`[out:json][timeout:${Math.round(ms / 1000)}];` + q);
  const race = async () => {
    const ac = new AbortController();
    try { return await Promise.any(OVERPASS.map(ep => getJSON(ep, { method: 'POST', body, signal: ac.signal, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }, ms))); }
    catch (e) { throw e.errors?.[0] || e; }
    finally { ac.abort(); }
  };
  try { return await race(); }
  catch { await new Promise(r => setTimeout(r, 2000)); return race(); } // servers often say "busy, retry shortly"
}
const errBox = (msg, retryId) => `<p class="warn">${msg}</p>${retryId ? `<button class="retry primary" id="${retryId}">↻ Try again</button>` : ''}`;
const sheet = $('#sheet');
function showSheet(html) { $('#sheetBody').innerHTML = html; sheet.classList.remove('min'); fitFabs(); $('#sheetBody').scrollTop = 0; }
function fitFabs() { requestAnimationFrame(() => document.documentElement.style.setProperty('--sheet', sheet.offsetHeight + 'px')); }
$('.grip').onclick = () => { sheet.classList.toggle('min'); fitFabs(); };
const homeHTML = $('#sheetBody').innerHTML;
function home() { showSheet(homeHTML); bindHome(); }
function bindHome() {
  $('#driveBtn').onclick = () => startDrive();
  $('#savedBtn').onclick = showSaved;
  $('#musicBtn').onclick = showMusic;
  $('#helpBtn').onclick = showGuide;
}
bindHome(); fitFabs();
window.addEventListener('resize', fitFabs);

/* ---------- my location ---------- */
let me = null, meMarker = null, meCircle = null;
function updateMe(pos) {
  me = L.latLng(pos.coords.latitude, pos.coords.longitude);
  if (!meMarker) {
    meMarker = L.marker(me, { icon: L.divIcon({ className: 'me', iconSize: [16, 16] }), zIndexOffset: 1000 }).addTo(map);
    meCircle = L.circle(me, { radius: pos.coords.accuracy, weight: 0, fillOpacity: .08 }).addTo(map);
  } else { meMarker.setLatLng(me); meCircle.setLatLng(me).setRadius(pos.coords.accuracy); }
}
// Quick network/Wi-Fi fix first (about a second), then sharpen with GPS in the background.
function locate(fly = true) {
  if (!navigator.geolocation) { toast('Location is not available on this device', 3000, true); return Promise.reject(); }
  const get = o => new Promise((res, rej) => navigator.geolocation.getCurrentPosition(res, rej, o));
  return work('Finding your location…', async () => {
    let p;
    try { p = await get({ enableHighAccuracy: false, timeout: 6000, maximumAge: 300000 }); }
    catch (e) {
      if (e.code === 1) { toast('Allow location for this site in Chrome settings', 4000, true); throw e; }
      try { p = await get({ enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 }); }
      catch (e2) { toast('Could not get your location. Turn on location (GPS).', 4000, true); throw e2; }
    }
    updateMe(p); if (fly) map.flyTo(me, Math.max(map.getZoom(), 15));
    if (p.coords.accuracy > 100) get({ enableHighAccuracy: true, timeout: 20000, maximumAge: 0 }).then(updateMe).catch(() => {});
    return me;
  });
}
$('#locBtn').onclick = () => locate().catch(() => {});

/* ---------- search ---------- */
let searchTimer;
$('#q').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(search, 350); });
$('#searchForm').addEventListener('submit', e => { e.preventDefault(); search(true); });
document.addEventListener('click', e => { if (!e.target.closest('#top')) $('#results').hidden = true; });

function photonLabel(p) {
  return [p.street && (p.housenumber ? p.housenumber + ' ' : '') + p.street, p.district || p.locality, p.city || p.county, p.state, p.postcode].filter(Boolean).join(', ');
}
/* ---------- built-in place names, matched with spelling forgiveness ---------- */
// Common English spellings of Indian names vary (Tirupathi/Tirupati, Kodaikenal/Kodaikanal), so names are
// reduced to a rough sound key before comparing, and up to 1-2 letters may still differ.
const soundKey = w => w.toLowerCase().normalize('NFD').replace(/[^a-z0-9 ]/g, ' ')
  .replace(/(th|dh)/g, 't').replace(/bh/g, 'b').replace(/kh|q/g, 'k').replace(/gh/g, 'g').replace(/ph/g, 'f').replace(/(sh|zh|ch)/g, 's').replace(/w/g, 'v').replace(/z/g, 'j').replace(/y/g, 'i')
  .replace(/(ee|ii|ie)/g, 'i').replace(/(oo|uu|ou)/g, 'u').replace(/aa/g, 'a').replace(/([a-z])\1+/g, '$1').replace(/h(?= |$)/g, '').replace(/\s+/g, ' ').trim();
function editDist(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]; let low = i;
    for (let j = 1; j <= b.length; j++) { cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); low = Math.min(low, cur[j]); }
    if (low > max) return max + 1; prev = cur;
  }
  return prev[b.length];
}
let gazetteer;
function loadGazetteer() {
  gazetteer ??= getJSON('data/places.json', {}, 20000).then(d => d.p.map(r => {
    const names = [r[0], ...(r[4] ? r[4].split('|') : [])];
    return { name: r[0], lat: r[1], lng: r[2], kind: r[3], keys: names.map(soundKey) };
  })).catch(() => (gazetteer = undefined, []));
  return gazetteer;
}
const KIND_LABEL = { c: 'City', t: 'Town', s: 'Area', p: 'Place' };
async function localMatches(q, c) {
  const list = await loadGazetteer(); if (!list.length) return [];
  const k = soundKey(q); if (k.length < 3) return [];
  const max = k.length <= 4 ? 0 : k.length <= 7 ? 1 : 2;
  const hits = [];
  for (const p of list) {
    let best = 9;
    for (const key of p.keys) {
      if (key === k) { best = 0; break; }
      if (k.length >= 4 && key.startsWith(k)) { best = Math.min(best, key.length - k.length <= 2 ? 0.3 : 0.8); continue; }
      const whole = editDist(k, key, max);                       // whole name misspelt
      const start = key.length > k.length ? editDist(k, key.slice(0, k.length), max) + 0.6 : 9; // first part typed, misspelt
      best = Math.min(best, whole <= max ? whole : 9, start <= max + 0.6 && k.length >= 5 ? start : 9);
    }
    if (best < 9) hits.push({ name: p.name, sub: KIND_LABEL[p.kind] || 'Place', lat: p.lat, lng: p.lng, best, score: best + ({ c: 0, t: .2, s: .4, p: .3 }[p.kind] || .5) + Math.min(dist(c, p) / 2e6, .5), tags: { type: p.kind } });
  }
  // "abbey fals coorg": nothing for the whole phrase, so try it without the last word (often a town or area).
  if (!hits.length && k.split(' ').length >= 3) return localMatches(q.trim().replace(/\s+\S+$/, ''), c);
  return hits.sort((a, b) => a.score - b.score).slice(0, 6);
}
async function photonSearch(q, c) {
  const url = `${PHOTON}?q=${encodeURIComponent(q)}&limit=8&lang=en&bbox=68,6.5,97.5,37.1&lat=${c.lat}&lon=${c.lng}`;
  for (let i = 0; i < 2; i++) {
    try {
      const d = await getJSON(url, {}, 6000);
      return d.features.map(f => ({ name: f.properties.name || photonLabel(f.properties), sub: photonLabel(f.properties), lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0], osm: f.properties.osm_type && (f.properties.osm_type + f.properties.osm_id), tags: { type: f.properties.osm_value, key: f.properties.osm_key } }));
    } catch { if (i === 0) await new Promise(r => setTimeout(r, 400)); }
  }
  throw new Error('photon');
}
async function search(pickFirst) {
  const q = $('#q').value.trim(); const ul = $('#results');
  if (q.length < 2) { ul.hidden = true; return; }
  const c = me || map.getCenter();
  // A "lat, lon" pasted in goes straight there.
  const m = q.match(/^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/);
  if (m) { ul.hidden = true; return openPlace({ name: q, lat: +m[1], lng: +m[2] }); }
  let items = [];
  await work('Searching…', async () => {
    const local = localMatches(q, c).catch(() => []);
    let online = [], failed = false;
    try { online = await photonSearch(q, c); }
    catch {
      try {
        const d = await getJSON(`${NOMINATIM}/search?format=jsonv2&countrycodes=in&limit=8&viewbox=${c.lng - 3},${c.lat + 3},${c.lng + 3},${c.lat - 3}&q=${encodeURIComponent(q)}`, {}, 8000);
        online = d.map(r => ({ name: r.name || r.display_name.split(',')[0], sub: r.display_name, lat: +r.lat, lng: +r.lon, tags: { type: r.type } }));
      } catch { failed = true; /* the built-in list may still have it */ }
    }
    const mine = await local;
    // Rank everything by how closely its name matches the words typed (sound-alike), keeping each
    // service's own order within the same closeness; built-in cities and towns win ties.
    const k = soundKey(q);
    const closeness = n => { const key = soundKey(n); if (key === k) return 0; if (key.startsWith(k)) return key.length - k.length <= 2 ? 0.3 : 0.8;
      const w = editDist(k, key, 3), pre = key.length > k.length ? editDist(k, key.slice(0, k.length), 3) + 0.6 : 9; return Math.min(w, pre, 4); };
    const extra = mine.filter(m => !online.some(o => dist(o, m) < 3000 && soundKey(o.name) === soundKey(m.name)));
    const localScore = m => Math.min(closeness(m.name), m.best) - ({ c: 0.3, t: 0.2 }[m.tags.type] || 0) + Math.min(dist(c, m) / 2e6, 0.4);
    const twin = o => mine.find(m => dist(o, m) < 3000 && soundKey(o.name) === soundKey(m.name));
    // A road named after a place ("Nandi Hills Road") comes after the place itself, unless a road was asked for.
    const wantsRoad = /\b(road|rd|street|st|marg|main|cross|highway|nh)\b/i.test(q);
    const roadPenalty = o => !wantsRoad && (o.tags?.key === 'highway' || /\b(road|rd|street|marg)\b/i.test(o.name) && !/\b(road|rd|street|marg)\b/i.test(q)) ? 0.7 : 0;
    const ranked = [...online.map((o, i) => { const t = twin(o); return { o, s: Math.min(closeness(o.name), t ? localScore(t) : 9) + roadPenalty(o) + Math.min(dist(c, o) / 2e6, 0.4) + i * 0.01 }; }),
      ...extra.map((m, i) => ({ o: m, s: localScore(m) + i * 0.01 }))];
    items = ranked.sort((a, b) => Math.round(a.s) - Math.round(b.s) || a.s - b.s).map(r => r.o);
    items = items.slice(0, 10);
    if (failed && !items.length) slowNet();
  });
  if (q !== $('#q').value.trim()) return;
  items.forEach(i => (i.d = dist(c, i)));
  ul.innerHTML = items.length ? '' : '<li>No match in India. Try another spelling.</li>';
  items.forEach(i => {
    const li = document.createElement('li');
    li.innerHTML = `<b>${esc(i.name)}</b><small>${esc(i.sub)} · ${fmtDist(i.d)}</small>`;
    li.onclick = () => { ul.hidden = true; $('#q').blur(); openPlace(i); };
    ul.appendChild(li);
  });
  ul.hidden = false;
  if (pickFirst && items[0]) { ul.hidden = true; openPlace(items[0]); }
}

// Voice search (Indian English)
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
if (!SR) $('#micBtn').hidden = true;
$('#micBtn').onclick = () => {
  const r = new SR(); r.lang = 'en-IN'; r.interimResults = false;
  r.onresult = e => { $('#q').value = e.results[0][0].transcript; search(true); };
  r.onerror = () => toast('Did not catch that. Try again.');
  toast('Listening…', 4000); r.start();
};

/* ---------- a place ---------- */
let current = null;
function placeAddress(t) {
  return [t['addr:housenumber'], t['addr:street'], t['addr:suburb'] || t['addr:place'], t['addr:city'], t['addr:postcode']].filter(Boolean).join(', ');
}
function openPlace(p, keepView) {
  current = p;
  placesLayer.clearLayers();
  L.marker([p.lat, p.lng], { icon: L.divIcon({ className: 'pin', html: '📍', iconSize: [22, 22], iconAnchor: [11, 22] }) }).addTo(placesLayer);
  if (!keepView) map.flyTo([p.lat, p.lng], Math.max(map.getZoom(), 16));
  const t = p.tags || {};
  const d = me ? fmtDist(dist(me, p)) + ' from you' : '';
  const saved = store.get('saved', []).some(s => s.lat === p.lat && s.lng === p.lng);
  showSheet(`<h2>${esc(p.name)}</h2>
    <p class="muted">${esc(p.sub || placeAddress(t))}${d ? ' · ' + d : ''}</p>
    ${t.opening_hours ? `<p>🕘 ${esc(t.opening_hours)}</p>` : ''}
    ${t.phone || t['contact:phone'] ? `<p>📞 <a href="tel:${esc(t.phone || t['contact:phone'])}">${esc(t.phone || t['contact:phone'])}</a></p>` : ''}
    <div class="row">
      <button class="primary" id="goBtn">➜ Directions</button>
      <button id="saveBtn">${saved ? '★ Saved' : '☆ Save'}</button>
      <button id="shareBtn">↗ Share</button>
      <button id="bndHere">⬚ Boundary</button>
    </div>
    <div class="row"><button id="bumpHere">〰️ Mark speed breaker here</button></div>
    <p class="muted" style="margin-top:10px">${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}</p>`);
  $('#goBtn').onclick = () => directions(p);
  $('#saveBtn').onclick = () => toggleSave(p);
  $('#shareBtn').onclick = () => sharePlace(p);
  $('#bndHere').onclick = () => showBoundary(L.latLng(p.lat, p.lng));
  $('#bumpHere').onclick = () => addMyBump(L.latLng(p.lat, p.lng));
}
function toggleSave(p) {
  let s = store.get('saved', []);
  const i = s.findIndex(x => x.lat === p.lat && x.lng === p.lng);
  if (i >= 0) { s.splice(i, 1); toast('Removed from saved'); } else { s.unshift({ name: p.name, sub: p.sub, lat: p.lat, lng: p.lng }); toast('Saved'); }
  store.set('saved', s); openPlace(p, true);
}
function sharePlace(p) {
  const url = `${location.origin}${location.pathname}#p=${p.lat.toFixed(6)},${p.lng.toFixed(6)},${encodeURIComponent(p.name)}`;
  if (navigator.share) navigator.share({ title: p.name, text: p.name, url }).catch(() => {});
  else navigator.clipboard.writeText(url).then(() => toast('Link copied'));
}
function showSaved() {
  const s = store.get('saved', []);
  showSheet(`<h2>⭐ Saved places</h2>${s.length ? '<ul class="list" id="savedList"></ul>' : '<p class="muted">Nothing saved yet. Open a place and tap Save.</p>'}<div class="row"><button id="back">← Back</button></div>`);
  s.forEach(p => {
    const li = document.createElement('li');
    li.innerHTML = `<div class="t"><b>${esc(p.name)}</b><small>${esc(p.sub || '')}</small></div>${me ? `<span class="dist">${fmtDist(dist(me, p))}</span>` : ''}`;
    li.onclick = () => openPlace(p);
    $('#savedList').appendChild(li);
  });
  $('#back').onclick = home;
}

// Long-press (or right-click) anywhere picks that spot.
map.on('contextmenu', async e => {
  const p = { name: 'Dropped pin', lat: +e.latlng.lat.toFixed(6), lng: +e.latlng.lng.toFixed(6) };
  openPlace(p, true);
  try {
    const r = await work('Getting address…', () => getJSON(`${NOMINATIM}/reverse?format=jsonv2&zoom=18&lat=${p.lat}&lon=${p.lng}`, {}, 8000));
    if (current === p && r.display_name) { p.name = r.name || r.display_name.split(',')[0]; p.sub = r.display_name; openPlace(p, true); }
  } catch { /* keep the pin */ }
});

/* ---------- nearest places ---------- */
const CATS = {
  hospital: ['🏥', 'nw["amenity"~"^(hospital|clinic|doctors)$"]'],
  fuel: ['⛽', 'nw["amenity"="fuel"]'],
  atm: ['🏧', 'nw["amenity"="atm"];nw["amenity"="bank"]["atm"="yes"]'],
  pharmacy: ['💊', 'nw["amenity"="pharmacy"]'],
  ev: ['🔌', 'nw["amenity"="charging_station"]'],
  toilets: ['🚻', 'nw["amenity"="toilets"]'],
  food: ['🍛', 'nw["amenity"~"^(restaurant|fast_food|cafe|food_court)$"]'],
  topfood: ['⭐', 'nw["amenity"="restaurant"]["name"]'],
  police: ['🚓', 'nw["amenity"="police"]'],
  bus: ['🚌', 'nw["highway"="bus_stop"];nw["amenity"="bus_station"]'],
  rail: ['🚉', 'nw["railway"~"^(station|halt)$"]'],
  temple: ['🛕', 'nw["amenity"="place_of_worship"]'],
  parking: ['🅿️', 'nw["amenity"="parking"]']
};
// Second source for nearest places when Overpass is overloaded: Nominatim's amenity search in a box around you.
const NOMI_AMENITY = { hospital: 'hospital', fuel: 'fuel', atm: 'atm', pharmacy: 'pharmacy', ev: 'charging_station', toilets: 'toilets', food: 'restaurant', topfood: 'restaurant', police: 'police', bus: 'bus_station', rail: 'station', temple: 'temple', parking: 'parking' };
async function nominatimNearby(cat, c, radius) {
  const dLat = radius / 111000, dLng = radius / (111000 * Math.cos(c.lat * Math.PI / 180));
  const vb = [c.lng - dLng, c.lat + dLat, c.lng + dLng, c.lat - dLat].map(v => v.toFixed(5)).join(',');
  const d = await getJSON(`${NOMINATIM}/search?format=jsonv2&amenity=${NOMI_AMENITY[cat]}&viewbox=${vb}&bounded=1&limit=40&extratags=1&addressdetails=1`, {}, 12000);
  return d.map(r => {
    const a = r.address || {}, x = r.extratags || {};
    const tags = { ...x, 'addr:street': a.road, 'addr:suburb': a.suburb || a.neighbourhood, 'addr:city': a.city || a.town || a.village, 'addr:postcode': a.postcode };
    return { lat: +r.lat, lng: +r.lon, tags, name: r.name || x.brand || catLabel(cat) };
  });
}
const catLabel = k => k === 'topfood' ? 'Restaurants' : document.querySelector(`#chips [data-cat="${k}"]`).textContent.replace(/^\S+\s/, '');
document.querySelectorAll('#chips button').forEach(b => (b.onclick = () => nearest(b.dataset.cat)));

async function nearest(cat) {
  document.querySelectorAll('#chips button').forEach(b => b.classList.toggle('on', b.dataset.cat === cat));
  const [emoji, sel] = CATS[cat];
  const title = `<h2>${emoji} Nearest ${esc(catLabel(cat).toLowerCase())}</h2>`;
  showSheet(`${title}<p class="muted"><span class="spin"></span>Finding your location…</p>`);
  let c = me;
  if (!c) { try { c = await locate(false); } catch { c = map.getCenter(); toast('Showing near the map centre'); } }
  showSheet(`${title}<p class="muted"><span class="spin"></span>Searching nearby…</p>`);
  let found = [];
  const t0 = Date.now();
  for (const radius of [3000, 12000]) {
    const parts = sel.split(';').map(s => `${s}(around:${radius},${c.lat},${c.lng});`).join('');
    // Overpass has the richest data but is often busy; if it hasn't answered in 4 s, Nominatim races it.
    const fromOverpass = overpass(`(${parts});out center tags 80;`, 12000).then(d => d.elements.map(e => ({
      lat: e.lat ?? e.center?.lat, lng: e.lon ?? e.center?.lon, tags: e.tags || {},
      name: e.tags?.name || e.tags?.brand || e.tags?.operator || catLabel(cat)
    })).filter(p => p.lat != null));
    const fromNominatim = new Promise(r => setTimeout(r, 2000)).then(() => nominatimNearby(cat, c, radius)).then(l => { if (!l.length) throw new Error('empty'); return l; });
    try { found = await work(`Finding ${catLabel(cat).toLowerCase()} within ${radius / 1000} km…`, () => Promise.any([fromOverpass, fromNominatim])); }
    catch (e) {
      if (e.errors?.every(x => x.message === 'empty')) found = [];
      else { showSheet(title + errBox(navigator.onLine ? 'The places services are busy right now.' : 'You are offline.', 'retryNear')); $('#retryNear').onclick = () => nearest(cat); return; }
    }
    if (found.length >= 3) break;
    showSheet(`${title}<p class="muted"><span class="spin"></span>Only ${found.length} close by. Looking further…</p>`);
  }
  console.log('nearest', cat, Date.now() - t0, 'ms');
  found.forEach(p => { p.d = dist(c, p); p.sub = placeAddress(p.tags); });
  found.sort((a, b) => a.d - b.d); found = found.slice(0, 25);
  placesLayer.clearLayers();
  found.forEach(p => L.marker([p.lat, p.lng], { icon: L.divIcon({ className: 'pin', html: emoji, iconSize: [22, 22], iconAnchor: [11, 11] }) })
    .on('click', () => openPlace(p, true)).addTo(placesLayer));
  if (!found.length) { showSheet(`${title}<p class="muted">None mapped within 12 km.</p>`); return; }
  map.fitBounds(L.latLngBounds([c, ...found.slice(0, 5).map(p => [p.lat, p.lng])]).pad(0.2));
  showSheet(`${title}<p class="muted">${found.length} found, closest first${cat === 'topfood' ? '. Free map data has no star ratings, so tap Reviews to see Google ratings.' : ''}</p><ul class="list" id="nearList"></ul>`);
  found.forEach(p => {
    const li = document.createElement('li');
    const veg = p.tags['diet:vegetarian'] === 'only' ? '<span class="tag">Pure veg</span>' : '';
    const info = cat.endsWith('food') ? [p.tags.cuisine?.replace(/[;_]/g, ', '), p.tags.opening_hours].filter(Boolean).join(' · ') : (p.sub || p.tags.opening_hours || '');
    li.innerHTML = `<span class="dist">${fmtDist(p.d)}</span><div class="t"><b>${esc(p.name)}${veg}</b><small>${esc(info)}</small></div>${cat === 'topfood' ? '<button class="rv">Reviews</button>' : ''}<button class="go">Go</button>`;
    li.querySelector('.t').onclick = () => openPlace(p);
    const rv = li.querySelector('.rv'); if (rv) rv.onclick = () => window.open(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(p.name + ' ' + p.lat.toFixed(5) + ',' + p.lng.toFixed(5))}`, '_blank', 'noopener');
    li.querySelector('.go').onclick = () => { current = p; directions(p); };
    $('#nearList').appendChild(li);
  });
}

/* ---------- speed breakers ---------- */
const BUMP_Q = 'node["traffic_calming"~"^(bump|hump|table|cushion|rumble_strip|dip|yes)$"]';
const CELL = 0.05; // ~5 km grid; each cell is fetched once per session
let bumpsOn = store.get('bumpsOn', true);
let bumpCache = new Map(); // id -> latlng
const loadedCells = new Set();
const myBumps = () => store.get('bumps', []);
const bumpStyle = { radius: 6, color: '#fff', weight: 2, fillColor: '#f59e0b', fillOpacity: 1, interactive: false };
function drawBumps() {
  bumpLayer.clearLayers();
  if (!bumpsOn || map.getZoom() < 13) return;
  const b = map.getBounds().pad(0.1);
  bumpCache.forEach(ll => { if (b.contains(ll)) L.circleMarker(ll, bumpStyle).addTo(bumpLayer); });
  myBumps().forEach(ll => L.circleMarker(ll, { ...bumpStyle, fillColor: '#dc2626', interactive: true })
    .bindPopup('Your speed breaker <button onclick="removeMyBump(' + ll.lat + ',' + ll.lng + ')">Remove</button>').addTo(bumpLayer));
}
// Fetch speed breakers for the grid cells covering bounds that aren't loaded yet. Returns how many cells were fetched.
// Speed breakers and toll plazas for India are stored with the app (maps/data/hz, 1-degree cells, built from
// OpenStreetMap by a GitHub workflow), so they load fast and offline. Overpass is only the fallback.
let hzIndex; const hzCells = new Map(); const tollCache = new Map();
const hzKey = (lat, lng) => `${Math.floor(lat)}_${Math.floor(lng)}`;
async function hzLoadIndex() {
  if (hzIndex === undefined) hzIndex = getJSON('data/hz/index.json', {}, 10000).catch(() => null);
  return hzIndex;
}
async function hzCell(key) {
  if (!hzCells.has(key)) hzCells.set(key, (async () => {
    const idx = await hzLoadIndex();
    if (!idx?.cells?.[key]) return { b: [], t: [] };
    const d = await getJSON(`data/hz/${key}.json`, {}, 15000);
    d.b.forEach((p, i) => bumpCache.set(key + ':' + i, L.latLng(p[0], p[1])));
    d.t.forEach((p, i) => tollCache.set(key + ':' + i, { ll: L.latLng(p[0], p[1]), name: p[2] }));
    return d;
  })().catch(e => { hzCells.delete(key); throw e; }));
  return hzCells.get(key);
}
async function loadBumps(bounds) {
  if (await hzLoadIndex()) {
    const keys = new Set();
    for (let y = Math.floor(bounds.getSouth()); y <= Math.floor(bounds.getNorth()); y++)
      for (let x = Math.floor(bounds.getWest()); x <= Math.floor(bounds.getEast()); x++) keys.add(`${y}_${x}`);
    await Promise.all([...keys].map(hzCell));
    return keys.size;
  }
  const cells = [];
  for (let y = Math.floor(bounds.getSouth() / CELL); y <= Math.floor(bounds.getNorth() / CELL); y++)
    for (let x = Math.floor(bounds.getWest() / CELL); x <= Math.floor(bounds.getEast() / CELL); x++)
      if (!loadedCells.has(y + ',' + x)) cells.push([y, x]);
  if (!cells.length) return 0;
  const ys = cells.map(c => c[0]), xs = cells.map(c => c[1]);
  const s = Math.min(...ys) * CELL, n = (Math.max(...ys) + 1) * CELL, w = Math.min(...xs) * CELL, e = (Math.max(...xs) + 1) * CELL;
  const d = await overpass(`(${BUMP_Q}(${s},${w},${n},${e}););out skel 5000;`, 20000);
  d.elements.forEach(el => bumpCache.set(el.id, L.latLng(el.lat, el.lon)));
  cells.forEach(([y, x]) => loadedCells.add(y + ',' + x));
  return cells.length;
}
let bumpTimer, bumpBusy = false;
map.on('moveend', () => {
  drawBumps();
  if (!bumpsOn || map.getZoom() < (hzIndex ? 13 : 15) || bumpBusy) return;
  clearTimeout(bumpTimer);
  bumpTimer = setTimeout(() => {
    bumpBusy = true;
    work('Loading speed breakers…', () => loadBumps(map.getBounds())).then(drawBumps).catch(() => {}).finally(() => (bumpBusy = false));
  }, 700);
});
function setBumpsBtn() { $('#bumpsBtn').classList.toggle('on', bumpsOn); }
setBumpsBtn();
$('#bumpsBtn').onclick = () => {
  bumpsOn = !bumpsOn; store.set('bumpsOn', bumpsOn); setBumpsBtn(); map.fire('moveend');
  toast(bumpsOn ? (map.getZoom() < 13 ? 'Speed breakers on. Zoom in on a road to see them (orange dots).' : 'Speed breakers on (orange dots)') : 'Speed breakers hidden', 3500);
};
function addMyBump(ll) {
  const b = myBumps(); b.push({ lat: +ll.lat.toFixed(6), lng: +ll.lng.toFixed(6) }); store.set('bumps', b);
  drawBumps(); toast('Speed breaker marked. You will be warned here.');
}
window.removeMyBump = (lat, lng) => { store.set('bumps', myBumps().filter(b => !(b.lat === lat && b.lng === lng))); map.closePopup(); drawBumps(); };

/* ---------- boundaries ---------- */
// Nominatim reverse at different zoom levels returns the state, district and village/ward polygons.
// Coarser levels are simplified more so the state outline stays small and quick to download.
const LEVELS = [['State', 5, '#7c3aed', 0.01], ['District', 8, '#2563eb', 0.003], ['Taluk / city', 10, '#0891b2', 0.001], ['Village / ward', 14, '#dc2626', 0.0001]];
async function showBoundary(ll) {
  ll = ll || map.getCenter();
  boundaryLayer.clearLayers(); $('#boundaryBtn').classList.add('on');
  const title = '<h2>⬚ Boundaries here</h2>';
  showSheet(title + '<p class="muted"><span class="spin"></span>Looking up state, district, taluk and village…</p>');
  const res = await work('Loading boundaries…', () => Promise.allSettled(LEVELS.map(([, z, , th], i) =>
    new Promise(r => setTimeout(r, i * 250)).then(() =>
      getJSON(`${NOMINATIM}/reverse?format=jsonv2&lat=${ll.lat}&lon=${ll.lng}&zoom=${z}&polygon_geojson=1&polygon_threshold=${th}`, {}, 15000)))));
  const rows = []; const seen = new Set();
  res.forEach((x, i) => {
    const [label, z, color] = LEVELS[i]; const r = x.value;
    if (!r || !r.geojson || seen.has(r.osm_id) || !/Polygon/.test(r.geojson.type)) return;
    seen.add(r.osm_id);
    const lyr = L.geoJSON(r.geojson, { style: { color, weight: z > 10 ? 3 : 2, fillOpacity: z > 10 ? .08 : 0, dashArray: z < 8 ? '6 4' : null }, interactive: false }).addTo(boundaryLayer);
    rows.push({ label, color, name: r.name || r.display_name.split(',')[0], area: geoArea(r.geojson), lyr });
  });
  if (!rows.length) {
    const failed = res.every(x => x.status === 'rejected');
    showSheet(title + errBox(failed ? (navigator.onLine ? 'The boundary service is slow right now.' : 'You are offline.') : 'No boundary is mapped here.', 'retryBnd'));
    $('#retryBnd').onclick = () => showBoundary(ll); return;
  }
  showSheet(`<h2>⬚ Boundaries here</h2><ul class="list" id="bndList"></ul>
    <p class="muted">From OpenStreetMap. Good for orientation, not a legal survey record. For land plot boundaries use your state's Bhunaksha or land records site.</p>
    <div class="row"><button id="clearBnd">Clear</button></div>`);
  rows.forEach(r => {
    const li = document.createElement('li');
    li.innerHTML = `<span style="width:12px;height:12px;border-radius:3px;background:${r.color};flex:none"></span><div class="t"><b>${esc(r.name)}</b><small>${r.label} · ${fmtArea(r.area)}</small></div><button>Show</button>`;
    li.querySelector('button').onclick = () => map.fitBounds(r.lyr.getBounds());
    $('#bndList').appendChild(li);
  });
  $('#clearBnd').onclick = () => { boundaryLayer.clearLayers(); $('#boundaryBtn').classList.remove('on'); home(); };
  map.fitBounds(rows[rows.length - 1].lyr.getBounds().pad(0.1));
}
function ringArea(c) { // spherical excess approximation, m²
  const R = 6378137, r = Math.PI / 180; let a = 0;
  for (let i = 0; i < c.length - 1; i++) a += (c[i + 1][0] - c[i][0]) * r * (2 + Math.sin(c[i][1] * r) + Math.sin(c[i + 1][1] * r));
  return Math.abs(a * R * R / 2);
}
function geoArea(g) {
  const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
  return polys.reduce((s, p) => s + ringArea(p[0]) - p.slice(1).reduce((h, ring) => h + ringArea(ring), 0), 0);
}
function fmtArea(m2) {
  if (m2 > 1e6) return (m2 / 1e6).toLocaleString('en-IN', { maximumFractionDigits: 1 }) + ' sq km';
  return (m2 / 4046.86).toLocaleString('en-IN', { maximumFractionDigits: 2 }) + ' acres';
}
$('#boundaryBtn').onclick = () => {
  if ($('#boundaryBtn').classList.contains('on')) { boundaryLayer.clearLayers(); $('#boundaryBtn').classList.remove('on'); home(); }
  else showBoundary(me && map.getBounds().contains(me) ? me : map.getCenter());
};

/* ---------- map type ---------- */
$('#layersBtn').onclick = () => {
  showSheet(`<h2>🗺️ Map type</h2><div class="seg">${Object.keys(LAYERS).map(n => `<button data-l="${n}" class="${n === layerName ? 'on' : ''}">${n}</button>`).join('')}</div><div class="row"><button id="back">← Back</button></div>`);
  document.querySelectorAll('[data-l]').forEach(b => (b.onclick = () => { setLayer(b.dataset.l); $('#layersBtn').onclick(); }));
  $('#back').onclick = home;
};

/* ---------- directions ---------- */
// Valhalla (FOSSGIS server) routes cars and motorbikes separately, can favour highways, and gives
// spoken instructions. OSRM is the fallback for cars if Valhalla is down.
const VALHALLA = 'https://valhalla1.openstreetmap.de/route';
const MODES = [['car', '🚗 Car'], ['moto', '🏍️ Bike / scooter'], ['foot', '🚶 Walk']];
const NH_RE = /\b(NH|AH|NE)[\s-]?\d+|national highway|expressway/i;
let route = null;
let preferNH = store.get('preferNH', true);

function decode6(str) { // Valhalla polyline, precision 6 -> [[lng, lat]]
  const out = []; let i = 0, lat = 0, lng = 0;
  while (i < str.length) {
    for (const k of [0, 1]) {
      let b, shift = 0, res = 0;
      do { b = str.charCodeAt(i++) - 63; res |= (b & 31) << shift; shift += 5; } while (b >= 32);
      const v = res & 1 ? ~(res >> 1) : res >> 1;
      if (k === 0) lat += v; else lng += v;
    }
    out.push([lng / 1e6, lat / 1e6]);
  }
  return out;
}
function fromValhalla(trip) {
  const coords = [], steps = [];
  trip.legs.forEach(leg => {
    const base = coords.length ? coords.length - 1 : 0;
    const c = decode6(leg.shape); coords.push(...(coords.length ? c.slice(1) : c));
    leg.maneuvers.forEach(m => steps.push({
      text: m.instruction, pre: m.verbal_pre_transition_instruction || m.instruction,
      alert: m.verbal_transition_alert_instruction || m.verbal_pre_transition_instruction || m.instruction,
      distance: m.length * 1000, idx: base + m.begin_shape_index, type: m.type,
      names: (m.street_names || []).join(' '), toll: !!m.toll
    }));
  });
  return { coords, steps, distance: trip.summary.length * 1000, duration: trip.summary.time, hasToll: !!trip.summary.has_toll, src: 'valhalla' };
}
function osrmStepText(s) {
  const m = s.maneuver, road = s.name ? ` onto ${s.name}` : '', mod = m.modifier || '';
  switch (m.type) {
    case 'depart': return `Head ${['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][Math.round(m.bearing_after / 45) % 8]}${s.name ? ' on ' + s.name : ''}`;
    case 'arrive': return 'You have arrived';
    case 'roundabout': case 'rotary': return `At the roundabout take exit ${m.exit || ''}${road}`;
    case 'merge': return `Merge${road}`;
    case 'fork': return `Keep ${mod}${road}`;
    case 'on ramp': return `Take the ramp${road}`;
    case 'off ramp': return `Take the exit${road}`;
    case 'continue': case 'new name': return `Continue${road}`;
    default: return mod === 'straight' ? `Go straight${road}` : `Turn ${mod}${road}`;
  }
}
function fromOSRM(r) {
  const coords = r.geometry.coordinates; const steps = [];
  let j = 0;
  r.legs[0].steps.forEach(s => {
    const loc = s.maneuver.location; // find the shape index of this manoeuvre
    while (j < coords.length - 1 && !(coords[j][0] === loc[0] && coords[j][1] === loc[1])) j++;
    const t = osrmStepText(s);
    steps.push({ text: t, pre: t, alert: t, distance: s.distance, idx: Math.min(j, coords.length - 1), type: s.maneuver.type, names: [s.name, s.ref].filter(Boolean).join(' ') });
  });
  return { coords, steps, distance: r.distance, duration: r.duration, src: 'osrm' };
}
async function fetchRoutes(from, dest, mode) {
  const costing = { car: ['auto'], moto: ['motorcycle', 'motor_scooter'], foot: ['pedestrian'] }[mode];
  const opts = { auto: { use_highways: preferNH ? 1 : 0.5 }, motorcycle: { use_highways: preferNH ? 1 : 0.5 }, motor_scooter: { use_highways: preferNH ? 1 : 0.5 } };
  for (const c of costing) {
    const q = { locations: [{ lat: from.lat, lon: from.lng }, { lat: dest.lat, lon: dest.lng }], costing: c, costing_options: opts[c] ? { [c]: opts[c] } : undefined, alternates: mode === 'foot' ? 0 : 2, units: 'kilometers', language: 'en-US' };
    try {
      const d = await getJSON(`${VALHALLA}?json=${encodeURIComponent(JSON.stringify(q))}`, {}, 20000);
      if (d.trip) return [d.trip, ...(d.alternates || []).map(a => a.trip)].map(fromValhalla);
    } catch { /* try next */ }
  }
  if (mode === 'foot') throw new Error('no route');
  const d = await getJSON(`https://routing.openstreetmap.de/routed-car/route/v1/driving/${from.lng},${from.lat};${dest.lng},${dest.lat}?overview=full&geometries=geojson&steps=true&alternatives=3`, {}, 20000);
  if (!d.routes?.length) throw new Error('no route');
  return d.routes.map(fromOSRM);
}
function nhShare(r) {
  const nh = r.steps.filter(s => NH_RE.test(s.names)).reduce((a, s) => a + s.distance, 0);
  const refs = [...new Set(r.steps.map(s => (s.names.match(/\b(NH|AH|NE)[\s-]?\d+[A-Z]?/i) || [])[0]).filter(Boolean).map(x => x.toUpperCase().replace(/^(NH|AH|NE)[\s-]?/, '$1 ')))];
  return { pct: r.distance ? Math.round(nh / r.distance * 100) : 0, refs: refs.slice(0, 4) };
}
function sampleLine(coords, n) { const k = Math.max(1, Math.ceil(coords.length / n)); const out = coords.filter((_, i) => i % k === 0); out.push(coords[coords.length - 1]); return out; }
// Speed breakers and toll plazas along each route, from OpenStreetMap.
async function routeHazards(routes) {
  if (await hzLoadIndex()) {
    const keys = new Set(); routes.forEach(r => r.coords.forEach(c => keys.add(hzKey(c[1], c[0]))));
    await Promise.all([...keys].map(hzCell));
    const mine = myBumps().map(x => L.latLng(x.lat, x.lng));
    const all = [...bumpCache.values(), ...mine], tolls = [...tollCache.values()];
    routes.forEach(r => {
      const b = L.latLngBounds(r.coords.map(c => [c[1], c[0]])).pad(0.01);
      r.bumps = all.filter(p => b.contains(p) && nearLine(p, r.coords, 18));
      const ts = tolls.filter(t => b.contains(t.ll) && nearLine(t.ll, r.coords, 80));
      r.tolls = ts.filter((t, i) => !ts.slice(0, i).some(o => dist(o.ll, t.ll) < 600));
    });
    return;
  }
  const parts = routes.map(r => {
    const line = sampleLine(r.coords, 140).map(c => `${c[1].toFixed(5)},${c[0].toFixed(5)}`).join(',');
    return `node["traffic_calming"~"^(bump|hump|table|cushion|rumble_strip|dip|yes)$"](around:40,${line});node["barrier"="toll_booth"](around:80,${line});way["barrier"="toll_booth"](around:80,${line});`;
  }).join('');
  const d = await overpass(`(${parts});out center tags 3000;`, 18000);
  const els = d.elements.map(e => ({ ll: L.latLng(e.lat ?? e.center.lat, e.lon ?? e.center.lon), toll: e.tags?.barrier === 'toll_booth', name: e.tags?.name, id: e.id }));
  els.filter(e => !e.toll).forEach(e => bumpCache.set(e.id, e.ll));
  const mine = myBumps().map(x => L.latLng(x.lat, x.lng));
  routes.forEach(r => {
    r.bumps = [...els.filter(e => !e.toll).map(e => e.ll), ...mine].filter(p => nearLine(p, r.coords, 18));
    const tolls = els.filter(e => e.toll && nearLine(e.ll, r.coords, 80));
    // Booths on both carriageways of one plaza sit close together: count a plaza once.
    r.tolls = tolls.filter((t, i) => !tolls.slice(0, i).some(o => dist(o.ll, t.ll) < 600));
  });
}
function nearLine(p, coords, tol) { return lineDist(p, coords).d < tol; }
function lineDist(p, coords, from = 0, to = coords.length - 1) { // closest point on polyline: distance (m) and segment index
  let best = { d: Infinity, i: from };
  const kx = 111320 * Math.cos(p.lat * Math.PI / 180), ky = 110540;
  for (let i = from; i < to; i++) {
    const a = coords[i], b = coords[i + 1];
    const ax = (a[0] - p.lng) * kx, ay = (a[1] - p.lat) * ky, bx = (b[0] - p.lng) * kx, by = (b[1] - p.lat) * ky;
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
    const d = Math.hypot(ax + t * dx, ay + t * dy);
    if (d < best.d) best = { d, i, t };
  }
  return best;
}
// Sharp curves and ghat sections, worked out from the route's shape. They say nothing about
// whether a vehicle is coming: every warning tells the driver to assume one is.
function findCurves(r) {
  const cum = cumulative(r.coords), total = cum[cum.length - 1];
  const STEP = 10, pts = []; // resample every 10 m
  let j = 0;
  for (let d = 0; d <= total; d += STEP) {
    while (j < cum.length - 2 && cum[j + 1] < d) j++;
    const seg = cum[j + 1] - cum[j] || 1, t = Math.min(1, Math.max(0, (d - cum[j]) / seg));
    const a = r.coords[j], b = r.coords[j + 1] || a;
    pts.push({ ll: L.latLng(a[1] + (b[1] - a[1]) * t, a[0] + (b[0] - a[0]) * t), d });
  }
  const turnAt = r.steps.filter(s => s.type !== 1 && s.type !== 'depart').map(s => cum[Math.min(s.idx, cum.length - 1)]);
  const W = 4; // 40 m each side
  const delta = pts.map((p, i) => {
    if (i < W || i >= pts.length - W) return 0;
    const b1 = bearing(pts[i - W].ll, p.ll), b2 = bearing(p.ll, pts[i + W].ll);
    return ((b2 - b1 + 540) % 360) - 180; // + right, - left
  });
  const curves = [];
  for (let i = 0; i < pts.length; i++) {
    if (Math.abs(delta[i]) < 55) continue;
    let k = i, best = i;
    while (k < pts.length && Math.abs(delta[k]) >= 40 && Math.sign(delta[k]) === Math.sign(delta[i])) { if (Math.abs(delta[k]) > Math.abs(delta[best])) best = k; k++; }
    const at = pts[best].d;
    if (!turnAt.some(t => Math.abs(t - at) < 40)) // a junction turn is a manoeuvre, not a curve
      curves.push({ d: at, ll: pts[best].ll, angle: Math.round(Math.abs(delta[best])), dir: delta[best] > 0 ? 'right' : 'left', kind: Math.abs(delta[best]) >= 110 ? 'hairpin' : 'sharp' });
    i = k;
  }
  // Ghat section: 4 or more sharp curves within 2 km, merged into stretches.
  const ghats = [];
  curves.forEach((c, i) => {
    const n = curves.filter(o => o.d >= c.d && o.d <= c.d + 2000).length;
    if (n < 4) return;
    const end = curves.filter(o => o.d <= c.d + 2000).pop().d;
    const last = ghats[ghats.length - 1];
    if (last && c.d <= last.end + 500) last.end = Math.max(last.end, end); else ghats.push({ start: c.d, end });
  });
  ghats.forEach(g => (g.count = curves.filter(c => c.d >= g.start && c.d <= g.end).length));
  r.curves = curves; r.ghats = ghats;
}
const curveSay = c => c.kind === 'hairpin'
  ? `Hairpin bend ${c.dir === 'left' ? 'to the left' : 'to the right'} ahead. Slow down, keep left, sound your horn. Expect oncoming traffic.`
  : `Sharp ${c.dir} curve ahead. Slow down, keep left, sound your horn.`;
function cumulative(coords) { const c = [0]; for (let i = 1; i < coords.length; i++) c.push(c[i - 1] + dist(L.latLng(coords[i - 1][1], coords[i - 1][0]), L.latLng(coords[i][1], coords[i][0]))); return c; }

// With the user's TomTom key, ask TomTom for the travel time with today's live traffic.
async function liveETA(from, dest, mode, routes) {
  try {
    const d = await work('Checking live traffic…', () => getJSON(`https://api.tomtom.com/routing/1/calculateRoute/${from.lat},${from.lng}:${dest.lat},${dest.lng}/json?key=${encodeURIComponent(trafficKey)}&traffic=true&travelMode=${mode === 'moto' ? 'motorcycle' : 'car'}`, {}, 15000));
    const s = d.routes?.[0]?.summary; if (!s || route?.routes !== routes) return;
    routes.live = { time: s.travelTimeInSeconds, delay: s.trafficDelayInSeconds, km: s.lengthInMeters / 1000 };
    drawRoute(true);
  } catch { /* no live time */ }
}
async function directions(dest, mode = store.get('mode', 'car')) {
  if (mode === 'bike') mode = 'moto';
  store.set('mode', mode);
  let from = me;
  const title = `<h2>➜ ${esc(dest.name)}</h2>`;
  showSheet(`${title}<p class="muted"><span class="spin"></span>Finding your location…</p>`);
  if (!from) { try { from = await locate(false); } catch { showSheet(title + errBox('Directions need your location. Turn on location and try again.', 'retryRoute')); $('#retryRoute').onclick = () => directions(dest, mode); return; } }
  showSheet(`${title}<p class="muted"><span class="spin"></span>Finding the best ${mode === 'moto' ? 'bike' : mode === 'foot' ? 'walking' : 'car'} route…</p>`);
  let routes;
  const osrmCar = mode === 'foot' ? null : getJSON(`https://routing.openstreetmap.de/routed-car/route/v1/driving/${from.lng},${from.lat};${dest.lng},${dest.lat}?overview=false`, {}, 12000).catch(() => null);
  try { routes = await work('Finding the best route…', () => fetchRoutes(from, dest, mode)); }
  catch {
    const far = mode === 'foot' && dist(from, dest) > 50000;
    const modes = `<div class="seg">${MODES.map(([k, l]) => `<button data-m="${k}" class="${k === mode ? 'on' : ''}">${l}</button>`).join('')}</div>`;
    showSheet(title + modes + errBox(far ? 'Too far for a walking route. Try car or bike.' : navigator.onLine ? 'The route service is slow right now.' : 'You are offline.', far ? null : 'retryRoute') + '<div class="row"><button id="back">← Back</button></div>');
    document.querySelectorAll('[data-m]').forEach(b => (b.onclick = () => directions(dest, b.dataset.m)));
    if (!far) $('#retryRoute').onclick = () => directions(dest, mode);
    $('#back').onclick = home;
    return;
  }
  // Travel time: on Indian roads Valhalla tends to run long and OSRM short, so the estimate is the
  // average of the two engines for the same trip, applied to every route option.
  const o = await osrmCar;
  // Bikes: there is no second bike engine, so the car time is used with 15% added (bikes are a little slower
  // on highways and can't use expressways).
  if (routes[0].src === 'valhalla' && o?.routes?.[0]) {
    const other = o.routes[0].duration * (mode === 'car' ? 1 : 1.15);
    const v = Math.min(...routes.map(r => r.duration)), f = Math.min(1.2, Math.max(0.6, (v + other) / 2 / v));
    routes.forEach(r => { r.duration *= f; r.blended = true; });
  }
  routes.forEach(r => { r.nh = nhShare(r); if (mode !== 'foot') findCurves(r); });
  // Pick: fastest, or with "prefer National Highways" the route with most NH that's at most 20% slower.
  const fastest = Math.min(...routes.map(r => r.duration));
  let pick = routes.findIndex(r => r.duration === fastest);
  const shortest = Math.min(...routes.map(r => r.distance));
  if (preferNH && mode !== 'foot') routes.forEach((r, i) => { if (r.duration <= fastest * 1.2 && r.distance <= shortest * 1.15 && r.nh.pct > routes[pick].nh.pct + 10) pick = i; });
  route = { dest, mode, routes, pick, fastest };
  drawRoute();
  if (trafficKey && mode !== 'foot') liveETA(from, dest, mode, routes);
  if (mode !== 'foot' && routes[0].distance > 180000 && !(await hzLoadIndex())) routes.forEach(r => (r.longTrip = true));
  else if (mode !== 'foot') {
    try { await work('Checking speed breakers and tolls on the route…', () => routeHazards(routes)); }
    catch { routes.forEach(r => (r.hazardFail = true)); }
    if (route && route.routes === routes) drawRoute(true);
  }
}
const ARROW = t => ({ 1: '⬆', 2: '⬆', 3: '⬆', 4: '🏁', 5: '🏁', 6: '🏁', 9: '↗', 10: '↱', 11: '↱', 12: '↩', 13: '↩', 14: '↰', 15: '↰', 16: '↖', 18: '↗', 19: '↖', 20: '↗', 21: '↖', 23: '↗', 24: '↖', 26: '⟳', 27: '⟳', depart: '⬆', arrive: '🏁', roundabout: '⟳', rotary: '⟳' }[t] || '⬆');
function drawRoute(keepView) {
  const { dest, mode, routes, pick, fastest } = route; const r = routes[pick];
  routeLayer.clearLayers();
  routes.forEach((x, i) => { if (i !== pick) L.polyline(x.coords.map(c => [c[1], c[0]]), { color: '#94a3b8', weight: 6, opacity: .85 }).on('click', () => { route.pick = i; drawRoute(true); }).addTo(routeLayer); });
  const main = L.polyline(r.coords.map(c => [c[1], c[0]]), { color: '#0f766e', weight: 7 }).addTo(routeLayer);
  (r.bumps || []).forEach(p => L.circleMarker(p, bumpStyle).addTo(routeLayer));
  (r.curves || []).forEach(c => L.marker(c.ll, { icon: L.divIcon({ className: 'curve ' + c.kind, html: c.dir === 'left' ? '↶' : '↷', iconSize: [20, 20], iconAnchor: [10, 10] }), interactive: false }).addTo(routeLayer));
  (r.tolls || []).forEach(t => L.marker(t.ll, { icon: L.divIcon({ className: 'pin', html: '🛂', iconSize: [22, 22], iconAnchor: [11, 11] }) }).bindPopup(esc(t.name || 'Toll plaza')).addTo(routeLayer));
  if (!keepView) map.fitBounds(main.getBounds().pad(0.15));
  const hz = r.hazardFail ? '<p class="muted">Could not check speed breakers and tolls right now. Drive mode still warns about speed breakers as you go.</p>' : r.longTrip ? '<p class="muted">Long trip: speed breakers are checked as you drive, a few kilometres ahead.</p>' : '';
  const loading = mode !== 'foot' && !r.bumps && !r.hazardFail && !r.longTrip;
  const tollLine = r.tolls ? (r.tolls.length ? `<p>🛂 <b>${r.tolls.length} toll plaza${r.tolls.length > 1 ? 's' : ''}</b>${(n => n.length ? ', including ' + n.map(esc).join(', ') : '')([...new Set(r.tolls.map(t => t.name).filter(Boolean))])}. <span class="muted">Toll amounts aren't in the free map data; FASTag deducts them.</span></p>` : '<p>🛂 No toll plazas mapped on this route.</p>') : (r.hasToll ? '<p>🛂 This route has tolls.</p>' : '');
  showSheet(`<h2>➜ ${esc(dest.name)}</h2>
    <div class="seg">${MODES.map(([k, l]) => `<button data-m="${k}" class="${k === mode ? 'on' : ''}">${l}</button>`).join('')}</div>
    ${routes.live ? `<p class="live">🚦 <b>${fmtTime(routes.live.time)}</b> with live traffic${routes.live.delay > 120 ? `, ${fmtTime(routes.live.delay)} of delays` : ', little delay from traffic'} <span class="muted">(TomTom, its own best route, ${Math.round(routes.live.km)} km)</span></p>` : ''}
    <div class="stat"><div><b>${fmtTime(r.duration)}</b><small>${r.blended ? 'estimate from 2 route engines, ' : 'estimate, '}no traffic</small></div><div><b>${fmtDist(r.distance)}</b><small>distance</small></div>
    ${mode !== 'foot' ? `${r.longTrip ? '' : `<div><b>${r.bumps ? r.bumps.length : loading ? '<span class="spin"></span>' : '?'}</b><small>speed breakers</small></div>`}<div><b>${r.nh.pct}%</b><small>on highways</small></div>` : ''}</div>
    ${r.nh.refs.length ? `<p class="muted">Via ${r.nh.refs.map(esc).join(', ')}</p>` : ''}
    ${r.curves?.length ? `<p>〽️ <b>${r.curves.length} sharp curve${r.curves.length > 1 ? 's' : ''}</b>${r.curves.filter(c => c.kind === 'hairpin').length ? ` (${r.curves.filter(c => c.kind === 'hairpin').length} of them hairpin bends)` : ''}${r.ghats.length ? `. ⛰️ Ghat road: ${r.ghats.map(g => `${fmtDist(g.end - g.start)} with ${g.count} curves, starting after ${fmtDist(g.start)}`).join('; ')}` : ''}. <span class="muted">You'll hear a warning before each one.</span></p>` : ''}
    ${tollLine}${hz}
    ${routes.length > 1 ? `<div class="seg wrap">${routes.map((x, i) => `<button data-r="${i}" class="${i === pick ? 'on' : ''}">Route ${i + 1}: ${fmtTime(x.duration)}${x.duration === fastest ? ' ⚡ fastest' : ''}${x.nh.pct >= 30 ? ' · ' + x.nh.pct + '% highway' : ''}${x.tolls ? ' · ' + x.tolls.length + ' tolls' : ''}</button>`).join('')}</div>` : ''}
    ${mode !== 'foot' ? `<label class="check"><input type="checkbox" id="nhPref" ${preferNH ? 'checked' : ''}> Prefer National Highways</label>` : ''}
    <div class="row"><button class="primary" id="startNav">▶ Start navigation</button><button id="gmaps">Open in Google Maps</button><button id="back">✕ Close</button></div>
    <ol class="steps">${r.steps.map(s => `<li>${ARROW(s.type)} ${esc(s.text)} <small class="muted">${s.distance > 0 ? fmtDist(s.distance) : ''}</small></li>`).join('')}</ol>`);
  document.querySelectorAll('[data-m]').forEach(b => (b.onclick = () => directions(dest, b.dataset.m)));
  document.querySelectorAll('[data-r]').forEach(b => (b.onclick = () => { route.pick = +b.dataset.r; drawRoute(true); }));
  const nh = $('#nhPref'); if (nh) nh.onchange = () => { preferNH = nh.checked; store.set('preferNH', preferNH); directions(dest, mode); };
  $('#startNav').onclick = () => startDrive(route);
  $('#gmaps').onclick = () => window.open(`https://www.google.com/maps/dir/?api=1&destination=${dest.lat},${dest.lng}&travelmode=${{ car: 'driving', moto: 'two-wheeler', foot: 'walking' }[mode]}`, '_blank', 'noopener');
  $('#back').onclick = () => { routeLayer.clearLayers(); route = null; home(); };
}

/* ---------- drive mode: turn-by-turn and speed breaker alerts ---------- */
let bumpDataOK = null;
let watchId = null, lastPos = null, heading = null, warned = new Set(), lastFetch = null, wakeLock = null;
let nav = null; // { dest, mode, r, cum, stepCum, step, said:Set, off, rerouting }
function setupNav(rt) {
  const r = rt.routes[rt.pick];
  const cum = cumulative(r.coords);
  nav = { dest: rt.dest, mode: rt.mode, r, cum, stepCum: r.steps.map(s => cum[Math.min(s.idx, cum.length - 1)]), step: 1, said: new Set(), off: 0, seg: 0 };
}
async function startDrive(rt) {
  if (!navigator.geolocation) return toast('Location is not available on this device', 3000, true);
  nav = null; if (rt) setupNav(rt);
  document.body.classList.add('driving'); $('#drivebar').hidden = false; $('#navbar').hidden = !nav;
  if (!bumpsOn) { bumpsOn = true; setBumpsBtn(); }
  say(nav ? `Starting navigation to ${nav.dest.name}. ${nav.r.steps[0]?.pre || ''}` : 'Drive mode on. I will warn you before speed breakers.');
  if (nav) paintNav(0);
  $('#nextBump').textContent = 'Waiting for GPS…';
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* optional */ }
  watchId = navigator.geolocation.watchPosition(onDrive, e => toast(e.code === 1 ? 'Allow location to navigate' : 'Waiting for GPS…', 3000, e.code === 1), { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
}
function stopDrive() {
  if (watchId != null) navigator.geolocation.clearWatch(watchId);
  watchId = null; lastPos = null; heading = null; warned.clear(); nav = null; bumpDataOK = null;
  document.body.classList.remove('driving', 'peek'); $('#drivebar').hidden = true; $('#navbar').hidden = true; $('#curveWarn').hidden = true; $('#drivebar').classList.remove('alert');
  wakeLock?.release?.(); wakeLock = null; speechSynthesis?.cancel(); fitFabs();
}
$('#stopDrive').onclick = () => { window.dashcam?.on && dashcam.stop(); stopDrive(); };
// Food on the way: restaurants within about 600 m of the road ahead (next 30 km), nearest first.
$('#foodBtn').onclick = () => foodAhead();
function closePeek() { document.body.classList.remove('peek'); placesLayer.clearLayers(); }
async function foodAhead() {
  document.body.classList.add('peek');
  const title = '<h2>🍽 Food on the way</h2>', back = '<div class="row"><button id="back">✕ Close</button></div>';
  const show = html => { showSheet(title + html + back); $('#back').onclick = closePeek; };
  if (!me) return show('<p class="muted">Waiting for GPS…</p>');
  show('<p class="muted"><span class="spin"></span>Looking along the road ahead…</p>');
  let pts = [];
  if (nav) {
    const c = nav.r.coords, start = nav.cum[nav.seg] || 0;
    for (let i = nav.seg; i < c.length; i++) { const d = nav.cum[i] - start; if (d > 30000) break; if (!pts.length || d - pts.at(-1).d >= 1000) pts.push({ d, lat: c[i][1], lng: c[i][0] }); }
  }
  const ahead = pts.length > 1;
  if (!ahead) pts = [{ d: 0, lat: me.lat, lng: me.lng }];
  const line = pts.map(p => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`).join(',');
  const fromOverpass = overpass(`(nwr["amenity"~"^(restaurant|fast_food|food_court)$"](around:${ahead ? 600 : 3000},${line}););out center tags 150;`, 12000)
    .then(d => d.elements.map(e => ({ lat: e.lat ?? e.center?.lat, lng: e.lon ?? e.center?.lon, tags: e.tags || {}, name: e.tags?.name || e.tags?.brand || 'Restaurant' })).filter(p => p.lat != null));
  const fromNominatim = new Promise(r => setTimeout(r, 2500)).then(() => Promise.all(pts.filter((_, i) => i % 8 === 0).slice(0, 4).map(p => nominatimNearby('topfood', p, ahead ? 1500 : 3000).catch(() => []))))
    .then(l => { l = l.flat(); if (!l.length) throw new Error('empty'); return l; });
  let found;
  try { found = await work('Finding food on the way…', () => Promise.any([fromOverpass, fromNominatim])); }
  catch { return show(errBox(navigator.onLine ? 'The places services are busy right now.' : 'You are offline.', 'retryFood')), ($('#retryFood').onclick = foodAhead); }
  // How far along the road each place is (distance to the nearest route point ahead, plus that point's distance).
  found.forEach(p => { let best = Infinity; for (const q of pts) { const x = q.d + dist(q, p); if (dist(q, p) < 1500 && x < best) best = x; } p.d = Number.isFinite(best) ? best : dist(me, p); });
  const seen = new Set(); found = found.filter(p => { const k = p.name + Math.round(p.lat * 1e3) + Math.round(p.lng * 1e3); if (seen.has(k)) return false; seen.add(k); return true; });
  found.sort((a, b) => a.d - b.d); found = found.slice(0, 25);
  if (!found.length) return show(`<p class="muted">No restaurants mapped ${ahead ? 'along the next 30 km' : 'within 3 km'}.</p>`);
  placesLayer.clearLayers();
  found.forEach(p => L.marker([p.lat, p.lng], { icon: L.divIcon({ className: 'pin', html: '🍽', iconSize: [22, 22], iconAnchor: [11, 11] }) }).addTo(placesLayer));
  show(`<p class="muted">${found.length} ${ahead ? 'along the road ahead' : 'near you'}, nearest first. Free map data has no star ratings: tap Reviews for Google ratings.</p><ul class="list" id="foodList"></ul>`);
  found.forEach(p => {
    const li = document.createElement('li');
    const veg = p.tags['diet:vegetarian'] === 'only' ? '<span class="tag">Pure veg</span>' : '';
    li.innerHTML = `<span class="dist">${fmtDist(p.d)}</span><div class="t"><b>${esc(p.name)}${veg}</b><small>${esc([p.tags.cuisine?.replace(/[;_]/g, ', '), p.tags.opening_hours].filter(Boolean).join(' · '))}</small></div><button class="rv">Reviews</button><button class="go">Go</button>`;
    li.querySelector('.rv').onclick = () => window.open(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(p.name + ' ' + p.lat.toFixed(5) + ',' + p.lng.toFixed(5))}`, '_blank', 'noopener');
    li.querySelector('.go').onclick = () => { closePeek(); window.dashcam?.on && dashcam.stop(); stopDrive(); current = p; directions(p); };
    $('#foodList').appendChild(li);
  });
}
$('#dcBtn').onclick = () => window.dashcam?.toggle();
$('#dcClose').onclick = () => window.dashcam?.stop();
$('#hornBtn').onclick = () => window.dashcam?.horn();
window.say = say; window.toast = toast;
$('#reportBtn').onclick = () => { if (me) { addMyBump(me); say('Speed breaker saved'); } else toast('Waiting for GPS…'); };
function paintNav(along) {
  const s = nav.r.steps[nav.step] || nav.r.steps[nav.r.steps.length - 1];
  const toTurn = Math.max(0, (nav.stepCum[nav.step] ?? nav.cum[nav.cum.length - 1]) - along);
  const left = Math.max(0, nav.cum[nav.cum.length - 1] - along);
  const eta = nav.r.duration * (left / Math.max(1, nav.r.distance));
  $('#navArrow').textContent = ARROW(s.type);
  $('#navDist').textContent = fmtDist(toTurn);
  $('#navText').textContent = [4, 5, 6, 'arrive'].includes(s.type) && toTurn > 200 ? 'Continue to your destination' : s.text;
  $('#navLeft').textContent = `${fmtDist(left)} · ${fmtTime(eta)} left · arrive ${new Date(Date.now() + eta * 1000).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}`;
  return toTurn;
}
async function reroute() {
  if (nav.rerouting) return; nav.rerouting = true;
  say('Re-routing'); toast('Off route. Finding a new route…', 3000);
  try {
    const routes = await work('Re-routing…', () => fetchRoutes(me, nav.dest, nav.mode));
    routes.forEach(r => { r.nh = nhShare(r); findCurves(r); });
    route = { dest: nav.dest, mode: nav.mode, routes, pick: 0, fastest: routes[0].duration };
    routeLayer.clearLayers(); L.polyline(routes[0].coords.map(c => [c[1], c[0]]), { color: '#0f766e', weight: 7 }).addTo(routeLayer);
    setupNav(route);
  } catch { toast('Could not re-route. Keep going, I will try again.', 3000, true); if (nav) nav.rerouting = false; }
}
function onDrive(pos) {
  updateMe(pos);
  let spd = pos.coords.speed != null ? pos.coords.speed * 3.6 : lastPos ? dist(lastPos.ll, me) / Math.max(1, (pos.timestamp - lastPos.t) / 1000) * 3.6 : 0;
  if (!(spd >= 0 && spd < 250)) spd = 0; // ignore GPS jumps
  $('#speed').textContent = Math.round(spd);
  if (pos.coords.heading != null && !isNaN(pos.coords.heading) && spd > 5) heading = pos.coords.heading;
  else if (lastPos && dist(lastPos.ll, me) > 8) heading = bearing(lastPos.ll, me);
  if (!lastPos || dist(lastPos.ll, me) > 8) lastPos = { ll: me, t: pos.timestamp };
  map.setView(me, Math.max(map.getZoom(), 16), { animate: true });

  // Turn-by-turn
  if (nav) {
    const c = nav.r.coords;
    // Search near where we were last time so loops in the road don't confuse us.
    const near = lineDist(me, c, Math.max(0, nav.seg - 5), Math.min(c.length - 1, nav.seg + 400));
    if (near.d > 60 && pos.coords.accuracy < 50) { if (++nav.off >= 3) reroute(); }
    else {
      nav.off = 0; nav.seg = near.i;
      const along = nav.cum[near.i] + (nav.cum[near.i + 1] - nav.cum[near.i]) * (near.t || 0);
      nav.along = along;
      while (nav.step < nav.r.steps.length - 1 && nav.stepCum[nav.step] < along + 5) nav.step++;
      const toTurn = paintNav(along), s = nav.r.steps[nav.step], key = nav.step;
      const far = Math.max(300, spd * 12);
      if (toTurn < far && toTurn > 120 && !nav.said.has(key + 'a')) { nav.said.add(key + 'a'); say(`In ${fmtDist(Math.round(toTurn / 50) * 50).replace('km', 'kilometres').replace(' m', ' metres')}, ${s.alert}`); }
      if (toTurn <= Math.max(40, spd * 3) && !nav.said.has(key + 'b')) { nav.said.add(key + 'b'); say(s.pre); }
      if (nav.step === nav.r.steps.length - 1 && toTurn < 25 && !nav.said.has('done')) { nav.said.add('done'); say('You have arrived'); toast('You have arrived 🏁', 5000); }
    }
  }

  // Curves and ghat sections ahead (navigation only: needs the route's shape)
  if (nav && nav.along != null) {
    const look = Math.max(180, Math.min(450, spd * 9));
    const c = (nav.r.curves || []).find(c => c.d > nav.along && c.d - nav.along < look);
    if (c) {
      const key = 'c' + c.d;
      $('#curveWarn').hidden = false;
      $('#curveWarn').innerHTML = `<b>${c.kind === 'hairpin' ? '⚠️ Hairpin bend' : '⚠️ Sharp ' + c.dir + ' curve'}</b> in ${fmtDist(c.d - nav.along)}<small>Slow down · keep left · horn · expect oncoming traffic</small>`;
      if (!nav.said.has(key)) { nav.said.add(key); setTimeout(() => say(curveSay(c)), speechSynthesis?.speaking ? 2500 : 0); navigator.vibrate?.([120, 80, 120]); }
    } else $('#curveWarn').hidden = true;
    (nav.r.ghats || []).forEach(g => {
      const key = 'g' + g.start;
      if (g.start - nav.along < 1500 && g.start - nav.along > 0 && !nav.said.has(key)) { nav.said.add(key); say(`Ghat road ahead for ${fmtDist(g.end - g.start).replace('km', 'kilometres')}, with ${g.count} sharp curves. Drive slowly, stay in your lane, and use your horn at blind turns.`); }
    });
  }

  // Speed breakers ahead
  if (!lastFetch || dist(lastFetch, me) > 1500) { lastFetch = me; work('Loading speed breakers nearby…', () => loadBumps(me.toBounds(5000))).then(() => { bumpDataOK = true; drawBumps(); }).catch(() => { lastFetch = null; bumpDataOK = false; }); }
  const look = Math.max(150, Math.min(400, spd * 8));
  let next = null;
  [...bumpCache.entries(), ...myBumps().map(b => ['m' + b.lat + ',' + b.lng, L.latLng(b.lat, b.lng)])].forEach(([id, ll]) => {
    const dd = dist(me, ll); if (dd > look) return;
    if (heading != null) { const diff = Math.abs(((bearing(me, ll) - heading) + 540) % 360 - 180); if (diff > 35) return; }
    else if (dd > 60) return;
    if (nav && !nearLine(ll, nav.r.coords, 20)) return;
    if (!next || dd < next.dd) next = { id, dd };
  });
  const bar = $('#drivebar');
  if (next) {
    $('#nextBump').textContent = `Speed breaker in ${fmtDist(next.dd)}`; bar.classList.add('alert');
    if (!warned.has(next.id)) { warned.add(next.id); say(`Speed breaker in ${Math.round(next.dd / 10) * 10} metres`); navigator.vibrate?.([200, 100, 200]); }
  } else if (bumpDataOK === false) { $('#nextBump').textContent = '⚠️ Speed breaker data didn\'t load: no bump warnings right now'; bar.classList.remove('alert'); if (!warned.has('nodata')) { warned.add('nodata'); say('Speed breaker data did not load. I can\'t warn you about bumps right now.'); } }
  else { $('#nextBump').textContent = bumpDataOK ? 'No mapped bump ahead' : 'Loading bumps…'; bar.classList.remove('alert'); if (bumpDataOK) warned.delete('nodata'); }
}

/* ---------- live traffic (TomTom, needs the user's own free key) ---------- */
let trafficKey = store.get('tomtomKey', '');
let trafficLayer = null;
function trafficOn() {
  if (trafficLayer) map.removeLayer(trafficLayer);
  trafficLayer = L.layerGroup([
    L.tileLayer(`https://api.tomtom.com/traffic/map/4/tile/flow/relative0/{z}/{x}/{y}.png?key=${encodeURIComponent(trafficKey)}&tileSize=256`, { maxZoom: 20, opacity: .9, attribution: 'Traffic © TomTom' }),
    L.tileLayer(`https://api.tomtom.com/traffic/map/4/tile/incidents/s3/{z}/{x}/{y}.png?key=${encodeURIComponent(trafficKey)}`, { maxZoom: 20 })
  ]).addTo(map);
  trafficLayer.getLayers()[0].on('tileerror', () => { if (!trafficOn.warned) { trafficOn.warned = true; toast('Traffic did not load. Check your TomTom key.', 4000, true); } });
  $('#trafficBtn').classList.add('on'); store.set('trafficOn', true);
}
function trafficOff() { if (trafficLayer) map.removeLayer(trafficLayer); trafficLayer = null; $('#trafficBtn').classList.remove('on'); store.set('trafficOn', false); }
function trafficSetup() {
  showSheet(`<h2>🚦 Live traffic</h2>
    <p>Live traffic comes from TomTom. It's free for 200,000 map tiles a month and needs no card, but you need your own key.</p>
    <ol><li>Sign up at <a href="https://developer.tomtom.com" target="_blank" rel="noopener">developer.tomtom.com</a></li><li>Copy the API key from your dashboard</li><li>Paste it here</li></ol>
    <input id="ttKey" class="field" placeholder="Paste your TomTom API key" value="${esc(trafficKey)}" autocomplete="off">
    <p class="muted">The key is saved only on this phone. Green roads are moving, orange are slow, red are jammed.</p>
    <div class="row"><button class="primary" id="ttSave">Turn on traffic</button>${trafficKey ? '<button id="ttForget">Remove key</button>' : ''}<button id="back">← Back</button></div>`);
  $('#ttSave').onclick = () => { trafficKey = $('#ttKey').value.trim(); if (!trafficKey) return toast('Paste the key first', 2500, true); store.set('tomtomKey', trafficKey); trafficOn.warned = false; trafficOn(); toast('Traffic on: green moving, red jammed', 3500); home(); };
  const f = $('#ttForget'); if (f) f.onclick = () => { trafficKey = ''; store.set('tomtomKey', ''); trafficOff(); trafficSetup(); };
  $('#back').onclick = home;
}
$('#trafficBtn').onclick = () => { if (trafficLayer) { trafficOff(); toast('Traffic hidden'); } else if (trafficKey) { trafficOn(); toast('Traffic on: green moving, red jammed', 3500); } else trafficSetup(); };
if (trafficKey && store.get('trafficOn', false)) trafficOn();

/* ---------- music: open YouTube / YouTube Music, or play inside with controls ---------- */
let yt = null, ytReady = null;
function loadYT() {
  if (ytReady) return ytReady;
  ytReady = new Promise((res, rej) => {
    window.onYouTubeIframeAPIReady = res;
    const s = document.createElement('script'); s.src = 'https://www.youtube.com/iframe_api'; s.onerror = rej; document.head.appendChild(s);
    setTimeout(() => rej(new Error('timeout')), 15000);
  });
  return ytReady;
}
function parseYT(url) {
  try {
    const u = new URL(url.trim());
    const list = u.searchParams.get('list');
    let v = u.searchParams.get('v');
    if (!v && /youtu\.be$/.test(u.hostname)) v = u.pathname.slice(1);
    if (!v && u.pathname.startsWith('/shorts/')) v = u.pathname.split('/')[2];
    return (v || list) ? { v, list } : null;
  } catch { return null; }
}
async function playYT(src, video) {
  $('#player').hidden = false; $('#player').classList.toggle('video', !!video);
  $('#ytTitle').textContent = 'Loading music…';
  try { await work('Loading player…', loadYT); }
  catch { $('#ytTitle').textContent = 'Could not load YouTube'; return; }
  const vars = { autoplay: 1, playsinline: 1, rel: 0 };
  if (src.list) { vars.listType = 'playlist'; vars.list = src.list; }
  const ev = {
    onReady: e => { e.target.playVideo(); },
    onStateChange: e => { const d = e.target.getVideoData?.(); if (d?.title) $('#ytTitle').textContent = d.title; $('#ytPlay').textContent = e.data === 1 ? '⏸' : '▶'; },
    onError: () => { $('#ytTitle').textContent = 'This song cannot play here. Try Open in app.'; }
  };
  if (yt) { if (src.list) yt.loadPlaylist({ list: src.list, listType: 'playlist' }); else yt.loadVideoById(src.v); return; }
  yt = new YT.Player('ytFrame', { videoId: src.v || undefined, playerVars: vars, events: ev, width: '100%', height: '180' });
}
$('#ytPlay').onclick = () => { if (!yt?.getPlayerState) return; yt.getPlayerState() === 1 ? yt.pauseVideo() : yt.playVideo(); };
$('#ytNext').onclick = () => yt?.nextVideo?.();
$('#ytPrev').onclick = () => yt?.previousVideo?.();
$('#ytClose').onclick = () => { yt?.stopVideo?.(); $('#player').hidden = true; };
$('#ytTitle').onclick = () => $('#player').classList.toggle('video');
function showMusic() {
  const last = store.get('ytLast', '');
  showSheet(`<h2>🎵 Music</h2>
    <div class="row">
      <a class="primary" style="text-decoration:none;padding:9px 14px;border-radius:999px;background:linear-gradient(135deg,#dc2626,#f43f5e);color:#fff;font-weight:600" href="https://music.youtube.com/" target="_blank" rel="noopener">▶ Open YouTube Music</a>
      <a style="text-decoration:none;padding:9px 14px;border-radius:999px;border:1px solid #d5e0dc;color:inherit" href="https://www.youtube.com/" target="_blank" rel="noopener">▶ Open YouTube</a>
    </div>
    <p style="margin-top:14px"><b>Play inside Raasta</b> with controls on the map. Paste a YouTube or YouTube Music song or playlist link:</p>
    <input id="ytUrl" class="field" placeholder="https://music.youtube.com/playlist?list=…" value="${esc(last)}">
    <div class="row"><button class="primary" id="ytGo">▶ Play here</button><button id="ytVid">Play with video</button><button id="back">← Back</button></div>
    <p class="muted">Raasta can open the YouTube apps but can't control them; its own player has play, pause, next and previous. Inside Raasta, music stops if the screen turns off (drive mode keeps the screen on).</p>`);
  const go = video => { const src = parseYT($('#ytUrl').value); if (!src) return toast('That is not a YouTube link', 2500, true); store.set('ytLast', $('#ytUrl').value.trim()); playYT(src, video); };
  $('#ytGo').onclick = () => go(false); $('#ytVid').onclick = () => go(true);
  $('#back').onclick = home;
}
$('#driveMusic').onclick = () => { const last = parseYT(store.get('ytLast', '')); if (last) playYT(last); else { stopDrive(); showMusic(); } };

/* ---------- guide ---------- */
function showGuide() {
  showSheet(`<h2>❔ What each button does</h2><ul class="guide">
    <li><span>📍</span><div><b>Me</b><br>Jump to where you are.</div></li>
    <li><span>🚧</span><div><b>Bumps</b><br>Show speed breakers as orange dots (zoom in on a road). Red dots are ones you marked.</div></li>
    <li><span>🚦</span><div><b>Traffic</b><br>Live traffic from TomTom. Needs your free key the first time.</div></li>
    <li><span><svg class="ind" viewBox="0 0 32 31" aria-hidden="true"><path d="M1.2,13.3 L3.2,16.1 L5.8,18.0 L6.5,21.2 L7.9,24.2 L9.3,27.5 L10.5,28.9 L11.2,28.1 L12.9,26.7 L13.3,23.7 L13.1,21.1 L15.3,20.4 L17.9,17.7 L19.9,16.2 L21.2,15.3 L22.0,15.0 L21.6,10.7 L25.0,10.2 L27.6,9.4 L30.3,8.8 L29.1,7.6 L24.6,9.2 L21.8,9.7 L21.1,10.2 L18.8,10.4 L13.9,8.4 L12.1,6.1 L11.8,4.5 L12.8,1.5 L10.8,1.5 L7.4,2.2 L6.9,3.3 L7.6,5.0 L8.4,6.7 L6.4,8.0 L4.0,9.1 L2.5,10.3 L3.6,12.0 Z" fill="#e7f5ef" stroke="#0f766e" stroke-width="1.6" stroke-dasharray="2.4 1.4" stroke-linejoin="round"/></svg></span><div><b>Borders</b><br>Outline the state, district, taluk and village where the map is centred, with area.</div></li>
    <li><span>🛰️</span><div><b>Map type</b><br>Street, Hills (street map with mountains shaded), satellite or terrain.</div></li>
    <li><span>📷</span><div><b>Dashcam</b> (in drive mode)<br>Mount the phone facing the road. It spots cars, trucks, buses and bikes, and warns when one is coming towards you or getting closer. At night it warns about headlights ahead. It can't see round a bend.</div></li>
    <li><span>👂</span><div><b>Horn listener</b> (in drive mode, experiment)<br>Warns when it hears a horn nearby, which on ghat roads often means a vehicle at the next bend. It can't tell which direction.</div></li>
    <li><span>〽️</span><div><b>Curve warnings</b><br>While navigating, a spoken warning before sharp curves, hairpin bends and ghat roads. It can't see other vehicles, so always assume one is coming.</div></li>
    <li><span>⭐</span><div><b>Good food</b><br>Sit-down restaurants near you; tap Reviews to see Google ratings.</div></li>
    <li><span>🚗</span><div><b>Drive mode</b><br>Speed, and a spoken warning before each speed breaker. With a route, it also speaks every turn.</div></li>
    <li><span>➜</span><div><b>Directions</b><br>Car, bike/scooter or walk. Shows highways, toll plazas and speed breakers on each route.</div></li>
  </ul><div class="row"><button id="about">ⓘ About and data</button><button id="back">← Back</button></div>`);
  $('#back').onclick = home; $('#about').onclick = showAbout;
}

/* ---------- about ---------- */
function showAbout() {
  showSheet(`<h2>About Raasta Maps</h2>
  <p>A free map for India. No login, no ads, no tracking. Your saved places and speed breakers stay on this phone.</p>
  <ul>
    <li><b>Speed breaker alerts</b> by voice while driving, plus a count of speed breakers on every route.</li>
    <li><b>Mark your own</b> speed breakers with one tap; you get warned there next time.</li>
    <li><b>Boundaries</b>: state, district, taluk and village or ward outlines with area.</li>
    <li><b>Nearest</b> hospital, petrol pump, ATM, EV charger, toilet and more, sorted by distance.</li>
    <li>Car, bike and walking routes with alternatives. Street, satellite and terrain maps.</li>
  </ul>
  <p class="warn">Limits: no live traffic, and speed breaker data comes from OpenStreetMap volunteers, so some roads have none mapped yet. Map data © OpenStreetMap contributors; search by Photon and Nominatim; routes by OSRM; satellite © Esri.</p>
  <div class="row"><button id="back">← Back</button></div>`);
  $('#back').onclick = home;
}

/* ---------- start ---------- */
const hp = location.hash.match(/^#p=(-?[\d.]+),(-?[\d.]+),?(.*)$/);
if (hp) openPlace({ name: decodeURIComponent(hp[3] || 'Shared place'), lat: +hp[1], lng: +hp[2] });
else if (navigator.permissions) navigator.permissions.query({ name: 'geolocation' }).then(s => { if (s.state === 'granted') locate().catch(() => {}); }).catch(() => {});
if ('serviceWorker' in navigator) {
  // When a new version takes over, reload once so the phone never keeps running an old copy.
  const hadSW = !!navigator.serviceWorker.controller; let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadSW && !reloaded && !watchId) { reloaded = true; location.reload(); } });
  navigator.serviceWorker.register('sw.js').then(r => { r.update(); document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && r.update()); }).catch(() => {});
}
