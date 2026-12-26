/* Raasta Maps: a free, no-login map for India built on OpenStreetMap data.
   Search (Photon / Nominatim), nearest places (Overpass), directions (OSRM),
   speed breaker alerts, and administrative boundaries. No API keys, no tracking. */
'use strict';

const INDIA = [[6.5, 68], [37.1, 97.5]];
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
const NOMINATIM = 'https://nominatim.openstreetmap.org';
const PHOTON = 'https://photon.komoot.io/api/';
const ROUTER = { car: 'routed-car', bike: 'routed-bike', foot: 'routed-foot' };
const $ = s => document.querySelector(s);
const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem('raasta.' + k)) ?? d; } catch { return d; } },
  set: (k, v) => localStorage.setItem('raasta.' + k, JSON.stringify(v))
};

/* ---------- map and layers ---------- */
const map = L.map('map', { zoomControl: false, maxBounds: [[-5, 55], [45, 110]], worldCopyJump: false })
  .fitBounds(INDIA);
const LAYERS = {
  Street: L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap contributors' }),
  Satellite: L.layerGroup([
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: 'Imagery © Esri' }),
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19 })
  ]),
  Terrain: L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', { maxZoom: 17, attribution: '© OpenStreetMap, SRTM | © OpenTopoMap' })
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
function toast(msg, ms = 2600) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), ms);
}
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
function fmtTime(s) { const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60); return h ? `${h} h ${m} min` : `${m} min`; }
function say(text) {
  if (!('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(text); u.lang = 'en-IN'; speechSynthesis.cancel(); speechSynthesis.speak(u);
}
async function getJSON(url, opts) {
  const r = await fetch(url, opts); if (!r.ok) throw new Error(r.status + ' ' + url.split('?')[0]); return r.json();
}
async function overpass(q) {
  let err;
  for (const ep of OVERPASS) {
    try { return await getJSON(ep, { method: 'POST', body: 'data=' + encodeURIComponent('[out:json][timeout:25];' + q) , headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }); }
    catch (e) { err = e; }
  }
  throw err;
}
const sheet = $('#sheet');
function showSheet(html) { $('#sheetBody').innerHTML = html; sheet.classList.remove('min'); fitFabs(); $('#sheetBody').scrollTop = 0; }
function fitFabs() { requestAnimationFrame(() => document.documentElement.style.setProperty('--sheet', sheet.offsetHeight + 'px')); }
$('.grip').onclick = () => { sheet.classList.toggle('min'); fitFabs(); };
const homeHTML = $('#sheetBody').innerHTML;
function home() { showSheet(homeHTML); bindHome(); }
function bindHome() {
  $('#driveBtn').onclick = () => startDrive();
  $('#savedBtn').onclick = showSaved;
  $('#aboutBtn').onclick = showAbout;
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
function locate(fly = true) {
  return new Promise((res, rej) => {
    if (!navigator.geolocation) { toast('Location is not available on this device'); return rej(); }
    navigator.geolocation.getCurrentPosition(p => { updateMe(p); if (fly) map.flyTo(me, Math.max(map.getZoom(), 15)); res(me); },
      e => { toast(e.code === 1 ? 'Allow location access to use this' : 'Could not get your location'); rej(e); },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 20000 });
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
async function search(pickFirst) {
  const q = $('#q').value.trim(); const ul = $('#results');
  if (q.length < 2) { ul.hidden = true; return; }
  const c = me || map.getCenter();
  // A "lat, lon" pasted in goes straight there.
  const m = q.match(/^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/);
  if (m) { ul.hidden = true; return openPlace({ name: q, lat: +m[1], lng: +m[2] }); }
  let items = [];
  try {
    const d = await getJSON(`${PHOTON}?q=${encodeURIComponent(q)}&limit=8&lang=en&bbox=68,6.5,97.5,37.1&lat=${c.lat}&lon=${c.lng}`);
    items = d.features.map(f => ({ name: f.properties.name || photonLabel(f.properties), sub: photonLabel(f.properties), lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0], osm: f.properties.osm_type && (f.properties.osm_type + f.properties.osm_id), tags: { type: f.properties.osm_value } }));
  } catch { /* fall back below */ }
  if (!items.length) {
    try {
      const d = await getJSON(`${NOMINATIM}/search?format=jsonv2&countrycodes=in&limit=8&q=${encodeURIComponent(q)}`);
      items = d.map(r => ({ name: r.name || r.display_name.split(',')[0], sub: r.display_name, lat: +r.lat, lng: +r.lon, tags: { type: r.type } }));
    } catch { toast('Search is offline. Check your internet.'); }
  }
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
  $('#goBtn').onclick = () => directions(p, 'car');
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
    const r = await getJSON(`${NOMINATIM}/reverse?format=jsonv2&zoom=18&lat=${p.lat}&lon=${p.lng}`);
    if (current === p && r.display_name) { p.name = r.name || r.display_name.split(',')[0]; p.sub = r.display_name; openPlace(p, true); }
  } catch { /* keep the pin */ }
});

/* ---------- nearest places ---------- */
const CATS = {
  hospital: ['🏥', 'nwr["amenity"~"^(hospital|clinic|doctors)$"]'],
  fuel: ['⛽', 'nwr["amenity"="fuel"]'],
  atm: ['🏧', 'nwr["amenity"="atm"];nwr["amenity"="bank"]["atm"="yes"]'],
  pharmacy: ['💊', 'nwr["amenity"="pharmacy"]'],
  ev: ['🔌', 'nwr["amenity"="charging_station"]'],
  toilets: ['🚻', 'nwr["amenity"="toilets"]'],
  food: ['🍛', 'nwr["amenity"~"^(restaurant|fast_food|cafe|food_court)$"]'],
  police: ['🚓', 'nwr["amenity"="police"]'],
  bus: ['🚌', 'nwr["highway"="bus_stop"];nwr["amenity"="bus_station"]'],
  rail: ['🚉', 'nwr["railway"~"^(station|halt)$"]'],
  temple: ['🛕', 'nwr["amenity"="place_of_worship"]'],
  parking: ['🅿️', 'nwr["amenity"="parking"]']
};
const catLabel = k => document.querySelector(`#chips [data-cat="${k}"]`).textContent.replace(/^\S+\s/, '');
document.querySelectorAll('#chips button').forEach(b => (b.onclick = () => nearest(b.dataset.cat)));

async function nearest(cat) {
  document.querySelectorAll('#chips button').forEach(b => b.classList.toggle('on', b.dataset.cat === cat));
  let c = me;
  if (!c) { try { c = await locate(false); } catch { c = map.getCenter(); toast('Showing near the map centre'); } }
  const [emoji, sel] = CATS[cat];
  showSheet(`<h2>${emoji} Nearest ${esc(catLabel(cat).toLowerCase())}</h2><p class="muted">Searching…</p>`);
  let found = [];
  for (const radius of [1500, 5000, 15000]) {
    const parts = sel.split(';').map(s => `${s}(around:${radius},${c.lat},${c.lng});`).join('');
    try {
      const d = await overpass(`(${parts});out center tags 60;`);
      found = d.elements.map(e => ({
        lat: e.lat ?? e.center?.lat, lng: e.lon ?? e.center?.lon, tags: e.tags || {},
        name: e.tags?.name || e.tags?.brand || e.tags?.operator || catLabel(cat)
      })).filter(p => p.lat != null);
    } catch { showSheet(`<h2>${emoji} Nearest ${esc(catLabel(cat).toLowerCase())}</h2><p class="warn">The places service is busy. Try again in a minute.</p>`); return; }
    if (found.length >= 3) break;
  }
  found.forEach(p => { p.d = dist(c, p); p.sub = placeAddress(p.tags); });
  found.sort((a, b) => a.d - b.d); found = found.slice(0, 25);
  placesLayer.clearLayers();
  found.forEach(p => L.marker([p.lat, p.lng], { icon: L.divIcon({ className: 'pin', html: emoji, iconSize: [22, 22], iconAnchor: [11, 11] }) })
    .on('click', () => openPlace(p, true)).addTo(placesLayer));
  if (!found.length) { showSheet(`<h2>${emoji} Nearest ${esc(catLabel(cat).toLowerCase())}</h2><p class="muted">None mapped within 15 km.</p>`); return; }
  map.fitBounds(L.latLngBounds([c, ...found.slice(0, 5).map(p => [p.lat, p.lng])]).pad(0.2));
  showSheet(`<h2>${emoji} Nearest ${esc(catLabel(cat).toLowerCase())}</h2><ul class="list" id="nearList"></ul>`);
  found.forEach(p => {
    const li = document.createElement('li');
    li.innerHTML = `<span class="dist">${fmtDist(p.d)}</span><div class="t"><b>${esc(p.name)}</b><small>${esc(p.sub || p.tags.opening_hours || '')}</small></div><button>Go</button>`;
    li.querySelector('.t').onclick = () => openPlace(p);
    li.querySelector('button').onclick = () => { current = p; directions(p, 'car'); };
    $('#nearList').appendChild(li);
  });
}

/* ---------- speed breakers ---------- */
const BUMP_Q = 'node["traffic_calming"~"^(bump|hump|table|cushion|rumble_strip|dip|yes)$"]';
let bumpsOn = store.get('bumpsOn', true);
let bumpCache = new Map(); // id -> latlng
const myBumps = () => store.get('bumps', []);
function drawBumps() {
  bumpLayer.clearLayers();
  if (!bumpsOn) return;
  const b = map.getBounds().pad(0.1);
  bumpCache.forEach(ll => { if (b.contains(ll)) L.marker(ll, { icon: L.divIcon({ className: 'bump', iconSize: [14, 14] }), interactive: false }).addTo(bumpLayer); });
  myBumps().forEach(ll => L.marker(ll, { icon: L.divIcon({ className: 'bump mine', iconSize: [14, 14] }) })
    .bindPopup('Your speed breaker <button onclick="removeMyBump(' + ll.lat + ',' + ll.lng + ')">Remove</button>').addTo(bumpLayer));
}
async function loadBumps(bounds) {
  const s = bounds.getSouth(), w = bounds.getWest(), n = bounds.getNorth(), e = bounds.getEast();
  const d = await overpass(`(${BUMP_Q}(${s},${w},${n},${e}););out 2000;`);
  d.elements.forEach(el => bumpCache.set(el.id, L.latLng(el.lat, el.lon)));
  return d.elements.length;
}
let bumpTimer;
map.on('moveend', () => {
  drawBumps();
  if (!bumpsOn || map.getZoom() < 14) return;
  clearTimeout(bumpTimer);
  bumpTimer = setTimeout(() => loadBumps(map.getBounds()).then(drawBumps).catch(() => {}), 600);
});
function setBumpsBtn() { $('#bumpsBtn').classList.toggle('on', bumpsOn); }
setBumpsBtn();
$('#bumpsBtn').onclick = () => {
  bumpsOn = !bumpsOn; store.set('bumpsOn', bumpsOn); setBumpsBtn(); map.fire('moveend');
  toast(bumpsOn ? (map.getZoom() < 14 ? 'Speed breakers on. Zoom in to see them.' : 'Speed breakers on') : 'Speed breakers hidden');
};
function addMyBump(ll) {
  const b = myBumps(); b.push({ lat: +ll.lat.toFixed(6), lng: +ll.lng.toFixed(6) }); store.set('bumps', b);
  drawBumps(); toast('Speed breaker marked. You will be warned here.');
}
window.removeMyBump = (lat, lng) => { store.set('bumps', myBumps().filter(b => !(b.lat === lat && b.lng === lng))); map.closePopup(); drawBumps(); };

/* ---------- boundaries ---------- */
// Nominatim reverse at different zoom levels returns the state, district and village/ward polygons.
const LEVELS = [['State', 5, '#7c3aed'], ['District', 8, '#2563eb'], ['Taluk / city', 10, '#0891b2'], ['Village / ward', 14, '#dc2626']];
async function showBoundary(ll) {
  ll = ll || map.getCenter();
  boundaryLayer.clearLayers(); $('#boundaryBtn').classList.add('on');
  showSheet('<h2>⬚ Boundaries here</h2><p class="muted">Looking up…</p>');
  const rows = []; const seen = new Set();
  for (const [label, z, color] of LEVELS) {
    try {
      const r = await getJSON(`${NOMINATIM}/reverse?format=jsonv2&lat=${ll.lat}&lon=${ll.lng}&zoom=${z}&polygon_geojson=1&polygon_threshold=0.0003`);
      if (!r.geojson || seen.has(r.osm_id) || !/Polygon/.test(r.geojson.type)) continue;
      seen.add(r.osm_id);
      const lyr = L.geoJSON(r.geojson, { style: { color, weight: z > 10 ? 3 : 2, fillOpacity: z > 10 ? .08 : 0, dashArray: z < 8 ? '6 4' : null } }).addTo(boundaryLayer);
      const area = geoArea(r.geojson);
      rows.push({ label, color, name: r.name || r.display_name.split(',')[0], area, lyr });
    } catch { /* skip level */ }
  }
  if (!rows.length) { showSheet('<h2>⬚ Boundaries here</h2><p class="warn">No boundary found here, or the service is busy.</p>'); return; }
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
let route = null;
function stepText(s) {
  const m = s.maneuver, road = s.name ? ` onto ${s.name}` : '';
  const mod = m.modifier || '';
  switch (m.type) {
    case 'depart': return `Head ${['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][Math.round(m.bearing_after / 45) % 8]}${s.name ? ' on ' + s.name : ''}`;
    case 'arrive': return 'Arrive at destination';
    case 'roundabout': case 'rotary': return `At the roundabout take exit ${m.exit || ''}${road}`;
    case 'merge': return `Merge${road}`;
    case 'fork': return `Keep ${mod}${road}`;
    case 'on ramp': return `Take the ramp${road}`;
    case 'off ramp': return `Take the exit${road}`;
    case 'continue': case 'new name': return `Continue${road}`;
    default: return mod === 'straight' ? `Go straight${road}` : `Turn ${mod}${road}`;
  }
}
function nearLine(p, coords, tol) { // is point p within tol metres of the polyline?
  for (let i = 0; i < coords.length - 1; i++) {
    const a = coords[i], b = coords[i + 1];
    const kx = 111320 * Math.cos(p.lat * Math.PI / 180), ky = 110540;
    const ax = (a[0] - p.lng) * kx, ay = (a[1] - p.lat) * ky, bx = (b[0] - p.lng) * kx, by = (b[1] - p.lat) * ky;
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
    if (Math.hypot(ax + t * dx, ay + t * dy) < tol) return true;
  }
  return false;
}
async function directions(dest, mode) {
  let from = me;
  if (!from) { try { from = await locate(false); } catch { toast('Need your location for directions'); return; } }
  showSheet(`<h2>➜ ${esc(dest.name)}</h2><p class="muted">Finding the best route…</p>`);
  let d;
  try {
    d = await getJSON(`https://routing.openstreetmap.de/${ROUTER[mode]}/route/v1/driving/${from.lng},${from.lat};${dest.lng},${dest.lat}?overview=full&geometries=geojson&steps=true&alternatives=true`);
  } catch { showSheet(`<h2>➜ ${esc(dest.name)}</h2><p class="warn">The route service is busy. Try again in a minute.</p>`); return; }
  if (!d.routes?.length) { showSheet(`<h2>➜ ${esc(dest.name)}</h2><p class="warn">No route found.</p>`); return; }
  // Count speed breakers on each route (driving and riding only, routes under ~150 km).
  const routes = d.routes;
  if (mode !== 'foot' && routes[0].distance < 150000) {
    try {
      const b = L.geoJSON(routes[0].geometry).getBounds().pad(0.05);
      routes.slice(1).forEach(r => b.extend(L.geoJSON(r.geometry).getBounds()));
      await loadBumps(b);
      const all = [...bumpCache.values(), ...myBumps().map(x => L.latLng(x.lat, x.lng))];
      routes.forEach(r => { r.bumps = all.filter(p => b.contains(p) && nearLine(p, r.geometry.coordinates, 18)); });
    } catch { /* bumps unknown */ }
  }
  route = { dest, mode, routes, pick: 0 };
  drawRoute();
}
function drawRoute() {
  const { dest, mode, routes, pick } = route; const r = routes[pick];
  routeLayer.clearLayers();
  routes.forEach((x, i) => { if (i !== pick) L.geoJSON(x.geometry, { style: { color: '#94a3b8', weight: 6, opacity: .8 } }).on('click', () => { route.pick = i; drawRoute(); }).addTo(routeLayer); });
  const main = L.geoJSON(r.geometry, { style: { color: '#0f766e', weight: 7 } }).addTo(routeLayer);
  (r.bumps || []).forEach(p => L.circleMarker(p, { radius: 6, color: '#fff', weight: 2, fillColor: '#f59e0b', fillOpacity: 1 }).addTo(routeLayer));
  map.fitBounds(main.getBounds().pad(0.15));
  const steps = r.legs[0].steps;
  const fastest = Math.min(...routes.map(x => x.duration));
  showSheet(`<h2>➜ ${esc(dest.name)}</h2>
    <div class="seg">${[['car', '🚗 Car'], ['bike', '🛵 Bike'], ['foot', '🚶 Walk']].map(([k, l]) => `<button data-m="${k}" class="${k === mode ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="stat"><div><b>${fmtTime(r.duration)}</b><small>no live traffic</small></div><div><b>${fmtDist(r.distance)}</b><small>distance</small></div>
    ${r.bumps ? `<div><b>${r.bumps.length}</b><small>speed breakers</small></div>` : ''}</div>
    ${routes.length > 1 ? `<div class="seg">${routes.map((x, i) => `<button data-r="${i}" class="${i === pick ? 'on' : ''}">Route ${i + 1}: ${fmtTime(x.duration)}${x.bumps ? ' · ' + x.bumps.length + ' bumps' : ''}${x.duration === fastest ? ' ⚡' : ''}</button>`).join('')}</div>` : ''}
    <div class="row"><button class="primary" id="startNav">▶ Start with bump alerts</button><button id="gmaps">Open in Google Maps</button><button id="back">✕</button></div>
    <ol class="steps">${steps.map(s => `<li>${esc(stepText(s))} <small class="muted">${s.distance ? fmtDist(s.distance) : ''}</small></li>`).join('')}</ol>`);
  document.querySelectorAll('[data-m]').forEach(b => (b.onclick = () => directions(dest, b.dataset.m)));
  document.querySelectorAll('[data-r]').forEach(b => (b.onclick = () => { route.pick = +b.dataset.r; drawRoute(); }));
  $('#startNav').onclick = () => startDrive(r);
  $('#gmaps').onclick = () => window.open(`https://www.google.com/maps/dir/?api=1&destination=${dest.lat},${dest.lng}&travelmode=${{ car: 'driving', bike: 'two-wheeler', foot: 'walking' }[mode]}`, '_blank', 'noopener');
  $('#back').onclick = () => { routeLayer.clearLayers(); route = null; home(); };
}

/* ---------- drive mode: speed breaker voice alerts ---------- */
let watchId = null, lastPos = null, heading = null, warned = new Set(), lastFetch = null, wakeLock = null, driveRoute = null;
async function startDrive(r) {
  if (!navigator.geolocation) return toast('Location is not available on this device');
  driveRoute = r || null;
  document.body.classList.add('driving'); $('#drivebar').hidden = false;
  if (!bumpsOn) { bumpsOn = true; setBumpsBtn(); }
  say('Drive mode on. I will warn you before speed breakers.');
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* optional */ }
  watchId = navigator.geolocation.watchPosition(onDrive, () => toast('Waiting for GPS…'), { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
}
function stopDrive() {
  if (watchId != null) navigator.geolocation.clearWatch(watchId);
  watchId = null; lastPos = null; heading = null; warned.clear(); driveRoute = null;
  document.body.classList.remove('driving'); $('#drivebar').hidden = true; $('#drivebar').classList.remove('alert');
  wakeLock?.release?.(); wakeLock = null; fitFabs();
}
$('#stopDrive').onclick = stopDrive;
$('#reportBtn').onclick = () => { if (me) { addMyBump(me); say('Speed breaker saved'); } };
function onDrive(pos) {
  updateMe(pos);
  const spd = pos.coords.speed != null ? pos.coords.speed * 3.6 : lastPos ? dist(lastPos.ll, me) / Math.max(1, (pos.timestamp - lastPos.t) / 1000) * 3.6 : 0;
  $('#speed').textContent = Math.round(spd);
  if (pos.coords.heading != null && !isNaN(pos.coords.heading) && spd > 5) heading = pos.coords.heading;
  else if (lastPos && dist(lastPos.ll, me) > 8) heading = bearing(lastPos.ll, me);
  if (!lastPos || dist(lastPos.ll, me) > 8) lastPos = { ll: me, t: pos.timestamp };
  map.setView(me, Math.max(map.getZoom(), 16), { animate: true });
  // Refresh bumps around us every ~1.5 km.
  if (!lastFetch || dist(lastFetch, me) > 1500) { lastFetch = me; loadBumps(me.toBounds(5000)).then(drawBumps).catch(() => {}); }
  const look = Math.max(150, Math.min(400, spd * 8)); // warn earlier at higher speed
  let next = null;
  [...bumpCache.entries(), ...myBumps().map(b => ['m' + b.lat + ',' + b.lng, L.latLng(b.lat, b.lng)])].forEach(([id, ll]) => {
    const dd = dist(me, ll); if (dd > look) return;
    if (heading != null) { const diff = Math.abs(((bearing(me, ll) - heading) + 540) % 360 - 180); if (diff > 35) return; }
    else if (dd > 60) return;
    if (driveRoute && !nearLine(ll, driveRoute.geometry.coordinates, 20)) return;
    if (!next || dd < next.dd) next = { id, dd };
  });
  const bar = $('#drivebar');
  if (next) {
    $('#nextBump').textContent = `Speed breaker in ${fmtDist(next.dd)}`; bar.classList.add('alert');
    if (!warned.has(next.id)) { warned.add(next.id); say(`Speed breaker in ${Math.round(next.dd / 10) * 10} metres`); navigator.vibrate?.([200, 100, 200]); }
  } else { $('#nextBump').textContent = 'No speed breaker ahead'; bar.classList.remove('alert'); }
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
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
