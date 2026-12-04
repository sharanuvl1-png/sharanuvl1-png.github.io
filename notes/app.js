/* Mehitha Notes — offline-first notes with GitHub sync.
   Data lives in localStorage on each device. Optional sync keeps one JSON file
   (notes.json) in the user's own private GitHub repo, merged note-by-note. */
(() => {
'use strict';

// ---------- Storage ----------
const KEY = 'mnotes.v1', CFG = 'mnotes.cfg', SYNC = 'mnotes.sync';
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const now = () => Date.now();
const uid = () => now().toString(36) + Math.random().toString(36).slice(2, 8);
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => localStorage.setItem(k, JSON.stringify(v));

let db = load(KEY, null);
if (!db) {
  db = { notes: {}, folders: {} };
  const t = now();
  const welcome = { id: 'welcome', title: 'Welcome to Mehitha Notes 👋', folder: null, pinned: true, archived: false, trashed: false, color: 'orange', createdAt: t, updatedAt: t,
    body: `Your notes live on this device and work offline. Turn on **Sync** (bottom of the menu) to continue on your phone or computer.

## Try these
- [ ] Tap 🎙 and speak a note
- [ ] Make a checklist with the ☑ button
- [ ] Add a \`#tag\` anywhere in a note
- [ ] Pin important notes with 📌
- [ ] Press 👁 to switch between reading and editing

## Handy formatting
**bold**, *italic*, ~~strike~~, \`code\`, > quotes, and links like https://example.com

#welcome` };
  db.notes[welcome.id] = welcome;
  save(KEY, db);
}
let cfg = load(CFG, { theme: 'system', view: 'grid', sort: 'updated', lang: 'en-IN', mode: 'edit' });
let syncCfg = load(SYNC, null); // { repo:'owner/name', token, path, lastSync, device }

const persist = () => save(KEY, db);
const saveCfg = () => save(CFG, cfg);

// ---------- State ----------
let view = { kind: 'all', id: null }; // all | pinned | tasks | folder | tag | archive | trash | unfiled
let query = '';
let currentId = null;
let selectedCardIdx = -1;

const FOLDER_ICONS = ['📁'];
const COLORS = ['', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink', 'grey'];
const IST = { timeZone: 'Asia/Kolkata' };

// ---------- Helpers ----------
const esc = s => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const liveNotes = () => Object.values(db.notes).filter(n => !n.deleted);
const liveFolders = () => Object.values(db.folders).filter(f => !f.deleted).sort((a, b) => a.name.localeCompare(b.name));
const TAG_RE = /(^|[\s(])#([\p{L}\p{N}_-]{1,40})/gu;
function tagsOf(n) {
  const out = new Set(); let m; TAG_RE.lastIndex = 0;
  const text = (n.title + '\n' + n.body).replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
  while ((m = TAG_RE.exec(text))) if (!/^\d+$/.test(m[2])) out.add(m[2].toLowerCase());
  return [...out];
}
function tasksOf(n) {
  const items = []; const lines = n.body.split('\n');
  lines.forEach((l, i) => { const m = l.match(/^\s*[-*+] \[( |x|X)\] (.*)$/); if (m) items.push({ line: i, done: m[1] !== ' ', text: m[2] }); });
  return items;
}
function displayTitle(n) {
  if (n.title.trim()) return n.title.trim();
  const first = n.body.split('\n').find(l => l.trim());
  return first ? first.replace(/^[#>*\-+\s]+|\[[ xX]\]\s*/g, '').slice(0, 80) : 'Untitled';
}
function plainSnippet(n) {
  let b = n.body;
  if (!n.title.trim()) { const lines = b.split('\n'); const i = lines.findIndex(l => l.trim()); if (i >= 0) lines.splice(i, 1); b = lines.join('\n'); }
  return b.replace(/```[\s\S]*?```/g, '[code]').replace(/^#{1,6}\s+/gm, '').replace(/^(\s*#[\p{L}\p{N}_-]+)+\s*$/gmu, '').replace(/\*\*|__|~~|`/g, '').replace(/^\s*[-*+] \[[ xX]\] .*$/gm, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 400);
}
function fmtWhen(t) {
  const d = new Date(t), diff = (now() - t) / 1000;
  if (diff < 60) return 'just now';
  if (diff < 3600) return Math.floor(diff / 60) + ' min ago';
  const today = new Date().toLocaleDateString('en-IN', IST);
  if (d.toLocaleDateString('en-IN', IST) === today) return d.toLocaleTimeString('en-IN', { ...IST, hour: 'numeric', minute: '2-digit' });
  const y = new Date(now() - 864e5).toLocaleDateString('en-IN', IST);
  if (d.toLocaleDateString('en-IN', IST) === y) return 'Yesterday';
  const sameYear = d.toLocaleDateString('en-IN', { ...IST, year: 'numeric' }) === new Date().toLocaleDateString('en-IN', { ...IST, year: 'numeric' });
  return d.toLocaleDateString('en-IN', { ...IST, day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
}
const fmtFull = t => new Date(t).toLocaleString('en-IN', { ...IST, day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
const todayTitle = () => new Date().toLocaleDateString('en-IN', { ...IST, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const isMobile = () => matchMedia('(max-width:820px)').matches;

// ---------- Markdown (small, safe) ----------
function inline(s) {
  s = esc(s);
  const codes = [];
  s = s.replace(/`([^`]+)`/g, (_, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000`; });
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<]+[^\s<.,;:!?)'"])/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
  s = s.replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, (_, a, b) => `<strong>${a || b}</strong>`);
  s = s.replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?!\*)/g, '$1<em>$2</em>').replace(/(^|[^_\w])_([^_\s][^_]*?)_(?!\w)/g, '$1<em>$2</em>');
  s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  s = s.replace(/(^|[\s(])#([\p{L}\p{N}_-]{1,40})/gu, (m, p, t) => /^\d+$/.test(t) ? m : `${p}<span class="tag" data-tag="${t.toLowerCase()}">#${t}</span>`);
  s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[i]}</code>`);
  return s;
}
function renderMd(src) {
  const lines = src.split('\n'); let html = '', i = 0, para = [];
  const flush = () => { if (para.length) { html += `<p>${para.map(inline).join('<br>')}</p>`; para = []; } };
  while (i < lines.length) {
    const l = lines[i];
    if (/^```/.test(l)) { flush(); const buf = []; i++; while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]); i++; html += `<pre><code>${esc(buf.join('\n'))}</code></pre>`; continue; }
    let m;
    if ((m = l.match(/^(#{1,3})\s+(.*)$/))) { flush(); html += `<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`; i++; continue; }
    if (/^\s*([-*_])\s*\1\s*\1[\s\1]*$/.test(l)) { flush(); html += '<hr>'; i++; continue; }
    if (/^>\s?/.test(l)) { flush(); const buf = []; while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, '')); html += `<blockquote>${buf.map(inline).join('<br>')}</blockquote>`; continue; }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(l)) {
      flush(); const ordered = /^\s*\d+[.)]/.test(l); html += ordered ? '<ol>' : '<ul>';
      while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
        const t = lines[i].match(/^\s*[-*+] \[( |x|X)\] (.*)$/);
        if (t) { const done = t[1] !== ' '; html += `<li class="task${done ? ' done' : ''}"><input type="checkbox" data-line="${i}"${done ? ' checked' : ''}><span>${inline(t[2])}</span></li>`; }
        else html += `<li>${inline(lines[i].replace(/^\s*([-*+]|\d+[.)])\s+/, ''))}</li>`;
        i++;
      }
      html += ordered ? '</ol>' : '</ul>'; continue;
    }
    if (!l.trim()) { flush(); i++; continue; }
    para.push(l); i++;
  }
  flush();
  return html || '<p class="empty-note">Empty note. Tap to write.</p>';
}

// ---------- Theme ----------
function applyTheme() {
  const dark = cfg.theme === 'dark' || (cfg.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.dataset.accent = cfg.accent || 'tangerine';
  $$('meta[name="theme-color"]').forEach(m => m.content = dark ? '#16161a' : '#f7f5f0');
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);

// ---------- Sidebar ----------
function counts() {
  const c = { all: 0, pinned: 0, tasks: 0, archive: 0, trash: 0, unfiled: 0, folders: {}, tags: {} };
  for (const n of liveNotes()) {
    if (n.trashed) { c.trash++; continue; }
    if (n.archived) { c.archive++; continue; }
    c.all++; if (n.pinned) c.pinned++;
    if (tasksOf(n).some(t => !t.done)) c.tasks++;
    if (n.folder && db.folders[n.folder] && !db.folders[n.folder].deleted) c.folders[n.folder] = (c.folders[n.folder] || 0) + 1; else c.unfiled++;
    for (const t of tagsOf(n)) c.tags[t] = (c.tags[t] || 0) + 1;
  }
  return c;
}
function renderSidebar() {
  const c = counts();
  const items = [['all', '🗒', 'All notes', c.all], ['pinned', '📌', 'Pinned', c.pinned], ['tasks', '☑', 'To-dos', c.tasks], ['unfiled', '📥', 'Unfiled', c.unfiled], ['archive', '🗄', 'Archive', c.archive], ['trash', '🗑', 'Trash', c.trash]];
  $('#navMain').innerHTML = items.map(([k, ico, label, n]) =>
    `<button data-kind="${k}" class="${view.kind === k ? 'active' : ''}"><span class="n-ico">${ico}</span>${label}<span class="n-count">${n || ''}</span></button>`).join('');
  $('#navFolders').innerHTML = liveFolders().map(f =>
    `<button data-kind="folder" data-id="${f.id}" class="${view.kind === 'folder' && view.id === f.id ? 'active' : ''}"><span class="n-ico">📁</span>${esc(f.name)}<span class="n-count">${c.folders[f.id] || ''}</span></button>`).join('') ||
    '<div class="muted small" style="padding:2px 10px">No folders yet</div>';
  const tags = Object.entries(c.tags).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  $('#navTags').innerHTML = tags.map(([t]) => `<button data-kind="tag" data-id="${esc(t)}" class="${view.kind === 'tag' && view.id === t ? 'active' : ''}">#${esc(t)}</button>`).join('') ||
    '<div class="muted small" style="padding:2px 4px">Type #word in a note</div>';
}
function setView(kind, id = null) {
  view = { kind, id }; selectedCardIdx = -1;
  $('#app').classList.remove('drawer');
  renderSidebar(); renderList();
}
$('#sidebar').addEventListener('click', e => {
  const b = e.target.closest('button[data-kind]'); if (!b) return;
  setView(b.dataset.kind, b.dataset.id || null);
});
$('#sidebar').addEventListener('contextmenu', e => {
  const b = e.target.closest('button[data-kind="folder"]'); if (!b) return;
  e.preventDefault(); folderMenu(b.dataset.id, e.clientX, e.clientY);
});
let pressTimer;
$('#navFolders').addEventListener('touchstart', e => {
  const b = e.target.closest('button[data-kind="folder"]'); if (!b) return;
  const t = e.touches[0]; pressTimer = setTimeout(() => folderMenu(b.dataset.id, t.clientX, t.clientY), 550);
}, { passive: true });
['touchend', 'touchmove'].forEach(ev => $('#navFolders').addEventListener(ev, () => clearTimeout(pressTimer), { passive: true }));

function folderMenu(id, x, y) {
  const f = db.folders[id];
  openMenu(x, y, [
    { label: '✏️ Rename folder', fn: () => promptModal('Rename folder', f.name, name => { if (name.trim()) { f.name = name.trim(); f.updatedAt = now(); commit(); } }) },
    { label: '🗑 Delete folder (keeps notes)', cls: 'danger', fn: () => {
      for (const n of liveNotes()) if (n.folder === id) { n.folder = null; n.updatedAt = now(); }
      f.deleted = true; f.updatedAt = now(); if (view.id === id) view = { kind: 'all', id: null }; commit(); toast('Folder deleted. Notes moved to Unfiled.'); } }
  ]);
}
$('#addFolder').onclick = () => promptModal('New folder', '', name => {
  name = name.trim(); if (!name) return;
  const f = { id: uid(), name, updatedAt: now() }; db.folders[f.id] = f; commit(); setView('folder', f.id);
});

// ---------- List ----------
function filtered() {
  let ns = liveNotes();
  const k = view.kind;
  ns = ns.filter(n => k === 'trash' ? n.trashed : k === 'archive' ? (n.archived && !n.trashed) : (!n.trashed && !n.archived));
  if (k === 'pinned') ns = ns.filter(n => n.pinned);
  if (k === 'tasks') ns = ns.filter(n => tasksOf(n).some(t => !t.done));
  if (k === 'folder') ns = ns.filter(n => n.folder === view.id);
  if (k === 'unfiled') ns = ns.filter(n => !n.folder || !db.folders[n.folder] || db.folders[n.folder].deleted);
  if (k === 'tag') ns = ns.filter(n => tagsOf(n).includes(view.id));
  if (query) {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    ns = ns.filter(n => { const hay = (n.title + '\n' + n.body + '\n' + (db.folders[n.folder]?.name || '')).toLowerCase(); return words.every(w => hay.includes(w)); });
  }
  const s = cfg.sort;
  ns.sort((a, b) => s === 'title' ? displayTitle(a).localeCompare(displayTitle(b)) : s === 'created' ? b.createdAt - a.createdAt : b.updatedAt - a.updatedAt);
  return ns;
}
function hl(text) {
  if (!query) return esc(text);
  let out = esc(text);
  for (const w of query.split(/\s+/).filter(Boolean)) out = out.replace(new RegExp('(' + esc(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'gi'), '<mark>$1</mark>');
  return out;
}
function greeting() {
  const h = +new Date().toLocaleString('en-IN', { ...IST, hour: 'numeric', hour12: false });
  return h < 5 ? 'Late night thoughts 🌙' : h < 12 ? 'Good morning ☀️' : h < 17 ? 'Good afternoon 🌤' : h < 21 ? 'Good evening 🌆' : 'Good night 🌙';
}
const todayShort = () => new Date().toLocaleDateString('en-IN', { ...IST, weekday: 'long', day: 'numeric', month: 'long' });
const dayKey = t => new Date(t).toLocaleDateString('en-CA', IST);
function statsHtml() {
  const ns = liveNotes().filter(n => !n.trashed);
  const open = ns.filter(n => !n.archived).reduce((a, n) => a + tasksOf(n).filter(t => !t.done).length, 0);
  const days = new Set(); ns.forEach(n => { days.add(dayKey(n.createdAt)); days.add(dayKey(n.updatedAt)); });
  let streak = 0, d = now();
  if (!days.has(dayKey(d))) d -= 864e5;
  while (days.has(dayKey(d))) { streak++; d -= 864e5; }
  const week = ns.filter(n => now() - n.updatedAt < 7 * 864e5).length;
  const tile = (v, l) => `<div class="stat"><b>${v}</b><span>${l}</span></div>`;
  return tile(ns.filter(n => !n.archived).length, 'notes') + tile(open, 'to-dos') + tile(week, 'this week') + tile(streak + '🔥', 'streak');
}
function cardHtml(n, i = 0) {
  const tasks = tasksOf(n), tags = tagsOf(n);
  const done = tasks.filter(t => t.done).length;
  const snip = plainSnippet(n);
  const taskList = tasks.length ? `<ul class="tasks">${tasks.slice(0, 4).map(t => `<li class="${t.done ? 'done' : ''}"><input type="checkbox" data-line="${t.line}"${t.done ? ' checked' : ''}${n.trashed ? ' disabled' : ''}><span>${hl(t.text.replace(/\*\*|~~|`/g, ''))}</span></li>`).join('')}${tasks.length > 4 ? `<li class="muted">+ ${tasks.length - 4} more</li>` : ''}</ul>` : '';
  const folder = n.folder && db.folders[n.folder] && !db.folders[n.folder].deleted && view.kind !== 'folder' ? `<span>📁 ${esc(db.folders[n.folder].name)}</span>` : '';
  return `<div class="card ${n.color ? 'c-' + n.color : ''} ${n.id === currentId ? 'sel' : ''}" data-id="${n.id}" tabindex="0" style="--i:${Math.min(i, 12)}">
    ${n.pinned && !n.trashed ? '<span class="pin">📌</span>' : ''}
    <h3>${hl(displayTitle(n))}</h3>
    ${snip ? `<div class="snip">${hl(snip)}</div>` : ''}${taskList}
    <div class="foot"><span>${fmtWhen(n.updatedAt)}</span>${folder}${tags.slice(0, 3).map(t => `<span class="tag">#${esc(t)}</span>`).join('')}${tasks.length ? `<span class="prog"><span class="bar"><i style="width:${Math.round(done / tasks.length * 100)}%"></i></span>${done}/${tasks.length}</span>` : ''}</div>
  </div>`;
}
function renderList() {
  const ns = filtered();
  const titles = { all: 'All notes', pinned: 'Pinned', tasks: 'To-dos', archive: 'Archive', trash: 'Trash', unfiled: 'Unfiled' };
  const home = view.kind === 'all' && !query;
  const kickers = { pinned: 'Smart list', tasks: 'Smart list', archive: 'Stored away', trash: 'Kept for 30 days', unfiled: 'Smart list', folder: 'Folder', tag: 'Tag', all: 'Search' };
  $('#hero').className = 'hero' + (home ? ' home' : '');
  $('#heroKicker').textContent = home ? todayShort() : (query ? `Results for “${query}”` : kickers[view.kind]);
  $('#listTitle').textContent = home ? greeting() : view.kind === 'folder' ? (db.folders[view.id]?.name || 'Folder') : view.kind === 'tag' ? '#' + view.id : titles[view.kind];
  $('#listCount').textContent = home ? '' : ns.length ? `${ns.length} note${ns.length > 1 ? 's' : ''}` : '';
  $('#stats').innerHTML = home ? statsHtml() : '';
  $('#capture').classList.toggle('hidden', view.kind === 'trash' || view.kind === 'archive');
  $$('#tabbar [data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === view.kind));
  $('#emptyTrash').classList.toggle('hidden', !(view.kind === 'trash' && ns.length));
  $('#quickBar').classList.toggle('hidden', view.kind === 'trash' || view.kind === 'archive');
  const list = $('#notesList');
  list.className = 'notes ' + cfg.view;
  $('#viewBtn').textContent = cfg.view === 'grid' ? '≣' : '▦';
  let html = '';
  const showGroups = !['pinned', 'trash', 'archive'].includes(view.kind) && !query;
  const pinned = showGroups ? ns.filter(n => n.pinned) : [];
  const rest = showGroups ? ns.filter(n => !n.pinned) : ns;
  let k = 0; const ch = n => cardHtml(n, k++);
  if (pinned.length) html += '<div class="group-label">📌 Pinned</div>' + pinned.map(ch).join('') + (rest.length ? '<div class="group-label">Recent</div>' : '');
  html += rest.map(ch).join('');
  list.innerHTML = html;
  const empty = $('#emptyState');
  empty.classList.toggle('hidden', ns.length > 0);
  if (!ns.length) empty.innerHTML = query ? `<div class="big">🔍</div>No notes match “${esc(query)}”.`
    : view.kind === 'trash' ? '<div class="big">🗑</div>Trash is empty. Deleted notes stay here for 30 days.'
    : view.kind === 'archive' ? '<div class="big">🗄</div>Nothing archived.'
    : view.kind === 'tasks' ? '<div class="big">✅</div>All to-dos done. Nice!'
    : '<div class="big">📝</div>No notes here yet. Tap ＋ to write one.';
}
$('#notesList').addEventListener('click', e => {
  const cb = e.target.closest('input[type=checkbox]');
  const card = e.target.closest('.card'); if (!card) return;
  if (cb) { e.stopPropagation(); toggleTask(card.dataset.id, +cb.dataset.line); if (cb.checked) burst(e.clientX, e.clientY); return; }
  openNote(card.dataset.id);
});
$('#notesList').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.classList.contains('card')) openNote(e.target.dataset.id); });
$('#notesList').addEventListener('contextmenu', e => {
  const card = e.target.closest('.card'); if (!card) return;
  e.preventDefault(); noteMenu(card.dataset.id, e.clientX, e.clientY);
});
$('#emptyTrash').onclick = () => confirmModal('Empty trash?', 'These notes will be deleted forever on every device.', 'Delete forever', () => {
  for (const n of liveNotes()) if (n.trashed) purge(n);
  commit(); toast('Trash emptied');
});
let searchTimer;
$('#search').addEventListener('input', e => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { query = e.target.value.trim(); renderList(); }, 120); });
$('#search').addEventListener('keydown', e => {
  if (e.key === 'Escape') { e.target.value = ''; query = ''; renderList(); e.target.blur(); }
  if (e.key === 'Enter') { const first = $('.card'); if (first) openNote(first.dataset.id); }
});
$('#viewBtn').onclick = () => { cfg.view = cfg.view === 'grid' ? 'list' : 'grid'; saveCfg(); renderList(); };
$('#sortBtn').onclick = e => {
  const r = e.currentTarget.getBoundingClientRect();
  const opt = (k, l) => ({ label: (cfg.sort === k ? '✓ ' : ' ') + l, fn: () => { cfg.sort = k; saveCfg(); renderList(); } });
  openMenu(r.left, r.bottom + 4, [opt('updated', 'Last edited'), opt('created', 'Date created'), opt('title', 'Title A to Z')]);
};

function purge(n) { // keep a tombstone so other devices delete it too
  db.notes[n.id] = { id: n.id, deleted: true, updatedAt: now() };
}

// ---------- Notes CRUD ----------
function newNote(opts = {}) {
  const t = now();
  const n = { id: uid(), title: opts.title || '', body: opts.body || '', folder: view.kind === 'folder' ? view.id : null, pinned: false, archived: false, trashed: false, color: '', createdAt: t, updatedAt: t };
  if (view.kind === 'tag' && !opts.body) n.body = '\n\n#' + view.id;
  db.notes[n.id] = n;
  if (['archive', 'trash', 'pinned', 'tasks'].includes(view.kind) && !opts.keepView) view = { kind: 'all', id: null };
  commit(false);
  openNote(n.id, { focus: opts.focus ?? 'title', cursor: opts.cursor, mode: 'edit' });
  return n;
}
function touch(n) { n.updatedAt = now(); }
function commit(rerender = true) {
  persist(); renderSidebar(); renderList(); if (rerender && currentId) refreshEditorMeta();
  scheduleSync();
}
function toggleTask(id, line) {
  const n = db.notes[id]; if (!n || n.trashed) return;
  const lines = n.body.split('\n');
  lines[line] = lines[line].replace(/\[( |x|X)\]/, (_, c) => c === ' ' ? '[x]' : '[ ]');
  n.body = lines.join('\n'); touch(n); persist();
  if (id === currentId) { $('#bodyIn').value = n.body; if (modeNow === 'read') renderPreview(); }
  renderList(); renderSidebar(); scheduleSync();
}
function noteMenu(id, x, y) {
  const n = db.notes[id];
  if (n.trashed) {
    return openMenu(x, y, [
      { label: '↩️ Restore', fn: () => { n.trashed = false; touch(n); commit(); toast('Note restored'); } },
      { label: '🗑 Delete forever', cls: 'danger', fn: () => confirmModal('Delete forever?', 'This removes the note from every device.', 'Delete', () => { purge(n); if (currentId === id) closeEditor(); commit(); }) }
    ]);
  }
  openMenu(x, y, [
    { html: `<div class="colors">${COLORS.map(c => `<button class="swatch ${c ? 'c-' + c : ''} ${n.color === c ? 'cur' : ''}" data-color="${c}" title="${c || 'No colour'}" aria-label="${c || 'No colour'}"></button>`).join('')}</div>`, onclick: e => {
      const s = e.target.closest('.swatch'); if (!s) return false; n.color = s.dataset.color; touch(n); commit(); applyEditorColor(); return true; } },
    { sep: true },
    { label: n.pinned ? '📌 Unpin' : '📌 Pin to top', fn: () => { n.pinned = !n.pinned; touch(n); commit(); updatePinBtn(); } },
    { label: '📁 Move to folder…', fn: () => moveModal(n) },
    { label: n.archived ? '📤 Unarchive' : '🗄 Archive', fn: () => { n.archived = !n.archived; touch(n); commit(); toast(n.archived ? 'Archived' : 'Moved back to notes', () => { n.archived = !n.archived; touch(n); commit(); }); if (n.archived && currentId === id && isMobile()) closeEditor(); } },
    { label: '📄 Duplicate', fn: () => { const c = { ...n, id: uid(), title: (n.title || displayTitle(n)) + ' (copy)', createdAt: now(), updatedAt: now(), pinned: false }; db.notes[c.id] = c; commit(); openNote(c.id); } },
    { label: '📤 Share or copy text', fn: () => shareNote(n) },
    { label: '⬇️ Download as .md', fn: () => download((displayTitle(n).replace(/[^\w\- ]+/g, '').trim() || 'note') + '.md', (n.title ? `# ${n.title}\n\n` : '') + n.body, 'text/markdown') },
    { sep: true },
    { label: '🗑 Move to trash', cls: 'danger', fn: () => trashNote(n) }
  ]);
}
function trashNote(n) {
  n.trashed = true; n.pinned = false; touch(n);
  if (currentId === n.id) closeEditor();
  commit();
  toast('Moved to trash', () => { n.trashed = false; touch(n); commit(); });
}
async function shareNote(n) {
  const text = (n.title ? n.title + '\n\n' : '') + n.body;
  if (navigator.share) { try { await navigator.share({ title: displayTitle(n), text }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  try { await navigator.clipboard.writeText(text); toast('Copied to clipboard'); } catch { toast('Could not copy'); }
}
function moveModal(n) {
  const fs = liveFolders();
  openModal('Move to folder', `<div class="nav">${[{ id: '', name: 'No folder (Unfiled)' }, ...fs].map(f => `<button data-f="${f.id}" class="${(n.folder || '') === f.id ? 'active' : ''}"><span class="n-ico">${f.id ? '📁' : '📥'}</span>${esc(f.name)}</button>`).join('')}
    <button data-new="1"><span class="n-ico">＋</span>New folder…</button></div>`, body => {
    body.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.new) { closeModal(); return promptModal('New folder', '', name => { if (!name.trim()) return; const f = { id: uid(), name: name.trim(), updatedAt: now() }; db.folders[f.id] = f; n.folder = f.id; touch(n); commit(); fillFolderSel(); }); }
      n.folder = b.dataset.f || null; touch(n); commit(); fillFolderSel(); closeModal(); toast('Moved');
    });
  });
}

// ---------- Editor ----------
const titleIn = $('#titleIn'), bodyIn = $('#bodyIn'), preview = $('#preview');
function openNote(id, opts = {}) {
  const n = db.notes[id]; if (!n || n.deleted) return;
  stopVoice();
  currentId = id;
  $('#noSel').classList.add('hidden'); $('#editor').classList.remove('hidden');
  titleIn.value = n.title; bodyIn.value = n.body;
  const ro = !!n.trashed;
  titleIn.readOnly = bodyIn.readOnly = ro;
  fillFolderSel(); updatePinBtn(); applyEditorColor(); refreshEditorMeta();
  setMode(ro ? 'read' : (opts.mode || (n.body.trim() ? 'read' : 'edit')), false);
  $('#app').classList.add('editing');
  if (isMobile() && history.state?.ed !== 1) history.pushState({ ed: 1 }, '');
  $$('.card.sel').forEach(c => c.classList.remove('sel'));
  $(`.card[data-id="${id}"]`)?.classList.add('sel');
  $('#edScroll').scrollTop = 0;
  requestAnimationFrame(() => {
    autoGrow();
    if (opts.focus === 'title') titleIn.focus();
    else if (opts.focus === 'body') { bodyIn.focus(); const c = opts.cursor ?? bodyIn.value.length; bodyIn.setSelectionRange(c, c); }
  });
}
function closeEditor(fromPop) {
  stopVoice();
  const n = db.notes[currentId];
  if (n && !n.deleted && !n.title.trim() && !n.body.trim()) { delete db.notes[currentId]; persist(); renderSidebar(); renderList(); } // discard empty new note
  currentId = null;
  $('#app').classList.remove('editing');
  $('#editor').classList.add('hidden'); $('#noSel').classList.remove('hidden');
  $$('.card.sel').forEach(c => c.classList.remove('sel'));
  if (!fromPop && history.state?.ed === 1) history.back();
}
window.addEventListener('popstate', () => { if ($('#app').classList.contains('editing') && isMobile()) closeEditor(true); else if ($('#app').classList.contains('drawer')) $('#app').classList.remove('drawer'); });
$('#backBtn').onclick = () => closeEditor();

function refreshEditorMeta() {
  const n = db.notes[currentId]; if (!n || n.deleted) return;
  const words = (n.title + ' ' + n.body).trim().split(/\s+/).filter(Boolean).length;
  $('#edMeta').textContent = `${n.trashed ? 'In trash · ' : n.archived ? 'Archived · ' : ''}Edited ${fmtFull(n.updatedAt)} · ${words} word${words === 1 ? '' : 's'}`;
  $('#edTags').innerHTML = tagsOf(n).map(t => `<span>#${esc(t)}</span>`).join('');
}
function fillFolderSel() {
  const n = db.notes[currentId]; if (!n) return;
  $('#folderSel').innerHTML = `<option value="">📥 No folder</option>` + liveFolders().map(f => `<option value="${f.id}">📁 ${esc(f.name)}</option>`).join('') + `<option value="__new">＋ New folder…</option>`;
  $('#folderSel').value = n.folder && db.folders[n.folder] && !db.folders[n.folder].deleted ? n.folder : '';
}
$('#folderSel').onchange = e => {
  const n = db.notes[currentId]; const v = e.target.value;
  if (v === '__new') { fillFolderSel(); return promptModal('New folder', '', name => { if (!name.trim()) return; const f = { id: uid(), name: name.trim(), updatedAt: now() }; db.folders[f.id] = f; n.folder = f.id; touch(n); commit(); fillFolderSel(); }); }
  n.folder = v || null; touch(n); commit();
};
function updatePinBtn() { const n = db.notes[currentId]; $('#pinBtn').classList.toggle('on', !!n?.pinned); }
$('#pinBtn').onclick = () => { const n = db.notes[currentId]; if (!n || n.trashed) return; n.pinned = !n.pinned; touch(n); commit(); updatePinBtn(); toast(n.pinned ? 'Pinned' : 'Unpinned'); };
$('#moreBtn').onclick = e => { const r = e.currentTarget.getBoundingClientRect(); noteMenu(currentId, r.right - 220, r.bottom + 4); };
function applyEditorColor() {
  const n = db.notes[currentId]; const ed = $('#editorPane');
  ed.className = 'editor-pane' + (n?.color ? ' c-' + n.color : '');
  $('#toolbar').className = 'toolbar' + (n?.color ? ' c-' + n.color : '');
}
let saveTimer;
function onEdit() {
  const n = db.notes[currentId]; if (!n || n.trashed) return;
  n.title = titleIn.value; n.body = bodyIn.value; touch(n);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { persist(); renderList(); renderSidebar(); refreshEditorMeta(); scheduleSync(); }, 350);
}
titleIn.addEventListener('input', onEdit);
titleIn.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); setMode('edit'); bodyIn.focus(); bodyIn.setSelectionRange(0, 0); } });
bodyIn.addEventListener('input', () => { autoGrow(); onEdit(); });
function autoGrow() { bodyIn.style.height = 'auto'; bodyIn.style.height = Math.max(bodyIn.scrollHeight, window.innerHeight * 0.5) + 'px'; }
window.addEventListener('resize', () => currentId && autoGrow());

// Smart list continuation on Enter, Tab indent
bodyIn.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    const { selectionStart: s, selectionEnd: en, value: v } = bodyIn;
    if (s !== en) return;
    const ls = v.lastIndexOf('\n', s - 1) + 1, line = v.slice(ls, s);
    const m = line.match(/^(\s*)([-*+] \[[ xX]\] |[-*+] |(\d+)([.)]) |> )/);
    if (!m) return;
    e.preventDefault();
    if (line.trim() === m[2].trim()) { setRange(ls, s, ''); return; } // empty item ends the list
    let next = m[1] + m[2];
    if (/\[[xX]\]/.test(m[2])) next = m[1] + m[2].replace(/\[[xX]\]/, '[ ]');
    if (m[3]) next = m[1] + (parseInt(m[3], 10) + 1) + m[4] + ' ';
    setRange(s, s, '\n' + next);
  } else if (e.key === 'Tab') {
    e.preventDefault();
    const { selectionStart: s, value: v } = bodyIn; const ls = v.lastIndexOf('\n', s - 1) + 1;
    if (e.shiftKey) { if (v.slice(ls, ls + 2) === '  ') { bodyIn.setSelectionRange(ls, ls + 2); setRange(ls, ls + 2, ''); bodyIn.setSelectionRange(s - 2, s - 2); } }
    else { setRange(ls, ls, '  '); bodyIn.setSelectionRange(s + 2, s + 2); }
  }
});
function setRange(a, b, text) {
  bodyIn.focus(); bodyIn.setSelectionRange(a, b);
  if (!document.execCommand('insertText', false, text)) { bodyIn.setRangeText(text, a, b, 'end'); }
  bodyIn.dispatchEvent(new Event('input'));
}

// Toolbar
function wrap(pre, post = pre, ph = 'text') {
  const { selectionStart: s, selectionEnd: e, value: v } = bodyIn;
  const sel = v.slice(s, e) || ph;
  setRange(s, e, pre + sel + post);
  bodyIn.setSelectionRange(s + pre.length, s + pre.length + sel.length);
}
function prefixLines(p, toggleRe) {
  const { selectionStart: s, selectionEnd: e, value: v } = bodyIn;
  const ls = v.lastIndexOf('\n', s - 1) + 1; let le = v.indexOf('\n', e); if (le < 0) le = v.length;
  const block = v.slice(ls, le).split('\n');
  const all = block.every(l => toggleRe.test(l));
  const out = block.map((l, i) => all ? l.replace(toggleRe, '') : (typeof p === 'function' ? p(i) : p) + l.replace(/^(\s*)([-*+] \[[ xX]\] |[-*+] |\d+[.)] |> |#{1,3} )/, '$1')).join('\n');
  setRange(ls, le, out);
  const end = ls + out.length; bodyIn.setSelectionRange(end, end);
}
$('#toolbar').addEventListener('mousedown', e => e.preventDefault());
$('#toolbar').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  const n = db.notes[currentId]; if (!n || n.trashed) return;
  if (modeNow === 'read') setMode('edit');
  const k = b.dataset.md;
  if (k === 'b') wrap('**');
  else if (k === 'i') wrap('*');
  else if (k === 's') wrap('~~');
  else if (k === 'code') { const sel = bodyIn.value.slice(bodyIn.selectionStart, bodyIn.selectionEnd); sel.includes('\n') ? wrap('```\n', '\n```', 'code') : wrap('`', '`', 'code'); }
  else if (k === 'h') prefixLines('## ', /^#{1,3} /);
  else if (k === 'ul') prefixLines('- ', /^- (?!\[)/);
  else if (k === 'ol') prefixLines(i => (i + 1) + '. ', /^\d+[.)] /);
  else if (k === 'task') prefixLines('- [ ] ', /^[-*+] \[[ xX]\] /);
  else if (k === 'quote') prefixLines('> ', /^> /);
  else if (k === 'link') { const { selectionStart: s, selectionEnd: en, value: v } = bodyIn; const sel = v.slice(s, en) || 'link'; setRange(s, en, `[${sel}](https://)`); const p = s + sel.length + 3; bodyIn.setSelectionRange(p, p + 8); }
  else if (k === 'hr') { const s = bodyIn.selectionStart; setRange(s, s, '\n---\n'); }
  else if (k === 'date') { const s = bodyIn.selectionStart; setRange(s, s, new Date().toLocaleString('en-IN', { ...IST, day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })); }
});

// Read / edit mode
function setMode(m, remember = true) {
  if (remember) { cfg.mode = m; saveCfg(); }
  const read = m === 'read';
  bodyIn.classList.toggle('hidden', read); preview.classList.toggle('hidden', !read);
  $('#modeBtn').textContent = read ? '✏️' : '👁';
  $('#modeBtn').title = read ? 'Edit (Ctrl E)' : 'Read view (Ctrl E)';
  if (read) renderPreview(); else autoGrow();
  modeNow = m;
}
let modeNow = 'edit';
function renderPreview() { const n = db.notes[currentId]; if (n) preview.innerHTML = renderMd(n.body); }
$('#modeBtn').onclick = () => { const n = db.notes[currentId]; if (n?.trashed) return; setMode(modeNow === 'read' ? 'edit' : 'read'); if (modeNow === 'edit') bodyIn.focus(); };
preview.addEventListener('click', e => {
  const cb = e.target.closest('input[type=checkbox]');
  if (cb) { toggleTask(currentId, +cb.dataset.line); if (cb.checked) burst(e.clientX, e.clientY); return; }
  const tag = e.target.closest('.tag'); if (tag) { setView('tag', tag.dataset.tag); if (isMobile()) closeEditor(); return; }
  if (e.target.closest('a')) return;
  if (getSelection().toString()) return;
  if (db.notes[currentId]?.trashed) return;
  setMode('edit'); bodyIn.focus();
});

// little celebration when a to-do is ticked
function burst(x, y) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  for (let i = 0; i < 10; i++) {
    const p = document.createElement('i'); p.className = 'spark';
    const a = (Math.PI * 2 * i) / 10, d = 26 + Math.random() * 18;
    p.style.cssText = `left:${x}px;top:${y}px;--dx:${Math.cos(a) * d}px;--dy:${Math.sin(a) * d}px;--h:${i * 36}`;
    document.body.appendChild(p); setTimeout(() => p.remove(), 650);
  }
}

// ---------- Voice typing ----------
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null, voiceOn = false;
const isAndroid = /Android/i.test(navigator.userAgent);
function speechFix(t) {
  return t.replace(/\s*\b(new paragraph)\b\s*/gi, '\n\n').replace(/\s*\b(new line|next line)\b\s*/gi, '\n')
    .replace(/\s*\bfull stop\b/gi, '.').replace(/\s*\bcomma\b/gi, ',').replace(/\s*\bquestion mark\b/gi, '?').replace(/\s*\bexclamation mark\b/gi, '!')
    .replace(/\s*\b(new item|next item)\b\s*/gi, '\n- [ ] ');
}
function startVoice() {
  if (!SR) { toast('Voice typing needs Chrome or Edge.'); return; }
  const n = db.notes[currentId]; if (!n || n.trashed) return;
  if (modeNow === 'read') setMode('edit');
  voiceOn = true; $('#micBtn').classList.add('on'); $('#voiceBar').classList.remove('hidden'); $('#voiceText').textContent = 'Listening… speak now';
  bodyIn.focus();
  const run = () => {
    rec = new SR(); rec.lang = cfg.lang || 'en-IN'; rec.interimResults = true; rec.continuous = !isAndroid; rec.maxAlternatives = 1;
    rec.onresult = ev => {
      let interim = '';
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const r = ev.results[i];
        if (r.isFinal) insertSpoken(r[0].transcript); else interim += r[0].transcript;
      }
      $('#voiceText').textContent = interim || 'Listening…';
    };
    rec.onerror = ev => {
      if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') { toast('Microphone permission is blocked. Allow it in the browser settings.'); stopVoice(); }
      else if (ev.error === 'network') { toast('Voice typing needs internet.'); stopVoice(); }
    };
    rec.onend = () => { if (voiceOn) { try { run(); } catch { stopVoice(); } } };
    try { rec.start(); } catch { /* already started */ }
  };
  run();
}
function insertSpoken(text) {
  text = speechFix(text.trim()); if (!text) return;
  const { selectionStart: s, value: v } = bodyIn;
  const before = v.slice(0, s);
  const needSpace = before && !/[\s\n]$/.test(before) && !/^[.,?!\n]/.test(text);
  const atSentenceStart = !before.trim() || /[.?!\n]\s*$/.test(before);
  if (atSentenceStart && /^[a-z]/.test(text)) text = text[0].toUpperCase() + text.slice(1);
  setRange(s, s, (needSpace ? ' ' : '') + text);
}
function stopVoice() {
  if (!voiceOn && !rec) return;
  voiceOn = false; try { rec && rec.stop(); } catch {} rec = null;
  $('#micBtn').classList.remove('on'); $('#voiceBar').classList.add('hidden');
}
$('#micBtn').onclick = () => voiceOn ? stopVoice() : startVoice();
$('#voiceStop').onclick = stopVoice;

// ---------- Quick actions ----------
function todayNote() {
  const title = todayTitle();
  const ex = liveNotes().find(n => !n.trashed && n.title === title);
  if (ex) { if (ex.archived) { ex.archived = false; touch(ex); commit(); } openNote(ex.id, { focus: 'body', mode: 'edit' }); return; }
  const body = '## Plan\n- [ ] \n\n## Notes\n\n\n#daily';
  newNote({ title, body, focus: 'body', cursor: body.indexOf('- [ ] ') + 6 });
}
$('#qTodayBtn').onclick = todayNote;
$('#qListBtn').onclick = () => { newNote({ body: '- [ ] ', focus: 'title' }); };
const voiceNote = () => { newNote({ focus: 'body' }); setTimeout(startVoice, 150); };
$('#qVoiceBtn').onclick = voiceNote;
$('#capMic').onclick = voiceNote;
$('#qIdeaBtn').onclick = () => newNote({ title: '💡 ', body: '**The idea in one line:** \n\n## Why it could work\n- \n\n## Risks\n- \n\n## Next steps\n- [ ] \n\n#idea', focus: 'title' });
$('#qMeetBtn').onclick = () => newNote({ title: 'Meeting · ' + new Date().toLocaleDateString('en-IN', { ...IST, day: 'numeric', month: 'short' }), body: '**With:** \n\n## Notes\n- \n\n## Decisions\n- \n\n## Action items\n- [ ] \n\n#meeting', focus: 'body', cursor: 10 });
$('#capIn').addEventListener('keydown', e => {
  if (e.key !== 'Enter' || e.isComposing) return;
  const v = e.target.value.trim(); if (!v) return;
  e.preventDefault();
  const t = now();
  const isTask = /^(\[\]|\[ \]|todo:?|- \[ \])\s*/i.test(v);
  const n = { id: uid(), title: '', body: isTask ? '- [ ] ' + v.replace(/^(\[\]|\[ \]|todo:?|- \[ \])\s*/i, '') : v, folder: view.kind === 'folder' ? view.id : null, pinned: false, archived: false, trashed: false, color: '', createdAt: t, updatedAt: t };
  db.notes[n.id] = n; e.target.value = ''; commit();
  const c = $(`.card[data-id="${n.id}"]`); c && c.classList.add('pop');
  toast('Saved ✓', null, ['Open', () => openNote(n.id, { focus: 'body' })]);
});
$('#tabbar').addEventListener('click', e => {
  const b = e.target.closest('button[data-tab]'); if (!b) return;
  const t = b.dataset.tab;
  if (t === 'drawer') { $('#menuBtn').click(); return; }
  if (t === 'settings') { openSettings(); return; }
  if (currentId) closeEditor();
  setView(t); $('#listPane').scrollTop = 0;
});
$('#fab').onclick = () => newNote();
$('#sbNew').onclick = () => newNote();
$('#menuBtn').onclick = () => { $('#app').classList.add('drawer'); history.pushState({ dr: 1 }, ''); };
$('#scrim').onclick = () => { $('#app').classList.remove('drawer'); if (history.state?.dr) history.back(); };
$('#themeBtn').onclick = () => { cfg.theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; saveCfg(); applyTheme(); };
$('#settingsBtn').onclick = () => openSettings();
$('#syncPill').onclick = () => syncCfg ? syncNow(true) : openSettings('sync');

// Keyboard shortcuts
document.addEventListener('keydown', e => {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); if (isMobile() && currentId) closeEditor(); $('#search').focus(); $('#search').select(); }
  else if (e.altKey && e.key.toLowerCase() === 'n') { e.preventDefault(); newNote(); }
  else if (mod && e.key.toLowerCase() === 'e' && currentId) { e.preventDefault(); $('#modeBtn').click(); }
  else if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); persist(); syncNow(false); toast('Saved'); }
  else if (mod && e.key.toLowerCase() === 'b' && document.activeElement === bodyIn) { e.preventDefault(); wrap('**'); }
  else if (mod && e.key.toLowerCase() === 'i' && document.activeElement === bodyIn) { e.preventDefault(); wrap('*'); }
  else if (e.key === 'Escape') {
    if (!$('#modal').classList.contains('hidden')) closeModal();
    else if (!$('#menu').classList.contains('hidden')) closeMenu();
    else if (voiceOn) stopVoice();
    else if (currentId && isMobile()) closeEditor();
    else if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  }
});

// ---------- Menu / modal / toast ----------
function openMenu(x, y, items) {
  const m = $('#menu');
  m.innerHTML = items.map((it, i) => it.sep ? '<div class="sep"></div>' : it.html ? `<div data-i="${i}">${it.html}</div>` : `<button data-i="${i}" class="${it.cls || ''}">${it.label}</button>`).join('');
  m.classList.remove('hidden');
  const w = m.offsetWidth, h = m.offsetHeight;
  m.style.left = Math.max(8, Math.min(x, innerWidth - w - 8)) + 'px';
  m.style.top = Math.max(8, Math.min(y, innerHeight - h - 8)) + 'px';
  m.onclick = e => {
    const el = e.target.closest('[data-i]'); if (!el) return;
    const it = items[+el.dataset.i];
    if (it.onclick) { if (it.onclick(e)) closeMenu(); return; }
    closeMenu(); it.fn && it.fn();
  };
  setTimeout(() => document.addEventListener('pointerdown', outside), 0);
}
function outside(e) { if (!e.target.closest('#menu')) closeMenu(); }
function closeMenu() { $('#menu').classList.add('hidden'); document.removeEventListener('pointerdown', outside); }
function openModal(title, html, setup) {
  $('#modalTitle').textContent = title; $('#modalBody').innerHTML = html;
  $('#modal').classList.remove('hidden'); setup && setup($('#modalBody'));
}
function closeModal() { $('#modal').classList.add('hidden'); $('#modalBody').innerHTML = ''; }
$('#modalClose').onclick = closeModal;
$('#modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });
function promptModal(title, val, cb) {
  openModal(title, `<div class="field"><input id="pIn" value="${esc(val)}" maxlength="60" enterkeyhint="done"></div><div class="row" style="justify-content:flex-end"><button class="btn-secondary" id="pCancel">Cancel</button><button class="btn-primary" id="pOk">Save</button></div>`, b => {
    const i = $('#pIn', b); i.focus(); i.select();
    const ok = () => { const v = i.value; closeModal(); cb(v); };
    $('#pOk', b).onclick = ok; $('#pCancel', b).onclick = closeModal;
    i.onkeydown = e => { if (e.key === 'Enter') ok(); };
  });
}
function confirmModal(title, text, btn, cb) {
  openModal(title, `<p>${esc(text)}</p><div class="row" style="justify-content:flex-end"><button class="btn-secondary" id="cNo">Cancel</button><button class="btn-danger" id="cYes">${esc(btn)}</button></div>`, b => {
    $('#cNo', b).onclick = closeModal; $('#cYes', b).onclick = () => { closeModal(); cb(); };
  });
}
let toastTimer;
function toast(text, undo, action) {
  $('#toastText').textContent = text;
  const fn = undo || action?.[1];
  const b = $('#toastBtn'); b.classList.toggle('hidden', !fn); b.textContent = action ? action[0] : 'Undo';
  b.onclick = () => { fn && fn(); $('#toast').classList.add('hidden'); };
  $('#toast').classList.remove('show'); void $('#toast').offsetWidth; $('#toast').classList.add('show');
  $('#toast').classList.remove('hidden');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => $('#toast').classList.add('hidden'), fn ? 5000 : 2200);
}
function download(name, text, type = 'application/json') {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ---------- Sync (GitHub private repo) ----------
const API = 'https://api.github.com';
let syncing = false, syncAgain = false, syncTimer, lastErr = '';
function setSyncUi(state, text) {
  const p = $('#syncPill'); p.className = 'sync-pill ' + state; $('#syncText').textContent = text;
}
function syncLabel() {
  if (!syncCfg) return setSyncUi('', 'Sync off · tap to set up');
  if (lastErr) return setSyncUi('err', lastErr);
  setSyncUi('ok', syncCfg.lastSync ? 'Synced ' + fmtWhen(syncCfg.lastSync) : 'Sync on');
}
function scheduleSync(delay = 2500) { if (!syncCfg) return; clearTimeout(syncTimer); syncTimer = setTimeout(() => syncNow(false), delay); }
async function gh(path, opts = {}, token = syncCfg?.token) {
  const r = await fetch(API + path, { ...opts, cache: 'no-store', headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + token, 'X-GitHub-Api-Version': '2022-11-28', ...(opts.body ? { 'Content-Type': 'application/json' } : {}) } });
  return r;
}
const b64enc = str => { const bytes = new TextEncoder().encode(str); let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(bin); };
const b64dec = b64 => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, '')), c => c.charCodeAt(0)));
async function readRemote() {
  const p = `/repos/${syncCfg.repo}/contents/${syncCfg.path || 'notes.json'}`;
  const r = await gh(p + '?t=' + now());
  if (r.status === 404) return { sha: null, data: null };
  if (!r.ok) throw httpErr(r);
  const j = await r.json();
  let text;
  if (j.content && j.encoding === 'base64') text = b64dec(j.content);
  else { const b = await gh(`/repos/${syncCfg.repo}/git/blobs/${j.sha}`); if (!b.ok) throw httpErr(b); text = b64dec((await b.json()).content); }
  return { sha: j.sha, data: JSON.parse(text) };
}
function httpErr(r) { const e = new Error('HTTP ' + r.status); e.status = r.status; return e; }
function mergeInto(remote) {
  let changed = false;
  if (!remote) return false;
  for (const rn of remote.notes || []) {
    const ln = db.notes[rn.id];
    if (!ln || rn.updatedAt > ln.updatedAt) { db.notes[rn.id] = rn; changed = true; }
  }
  for (const rf of remote.folders || []) {
    const lf = db.folders[rf.id];
    if (!lf || rf.updatedAt > lf.updatedAt) { db.folders[rf.id] = rf; changed = true; }
  }
  return changed;
}
function sameAsRemote(remote) {
  if (!remote) return false;
  const rm = new Map((remote.notes || []).map(n => [n.id, n.updatedAt]));
  const rf = new Map((remote.folders || []).map(f => [f.id, f.updatedAt]));
  const ns = Object.values(db.notes), fs = Object.values(db.folders);
  return ns.length === rm.size && fs.length === rf.size && ns.every(n => rm.get(n.id) === n.updatedAt) && fs.every(f => rf.get(f.id) === f.updatedAt);
}
async function syncNow(manual) {
  if (!syncCfg) return;
  if (!navigator.onLine) { lastErr = ''; setSyncUi('', 'Offline · will sync later'); return; }
  if (syncing) { syncAgain = true; return; }
  syncing = true; setSyncUi('busy', 'Syncing…');
  // flush any pending edit first
  if (currentId && db.notes[currentId] && !db.notes[currentId].trashed && !db.notes[currentId].deleted) { clearTimeout(saveTimer); persist(); }
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      const { sha, data } = await readRemote();
      const editingBefore = currentId ? db.notes[currentId]?.updatedAt : null;
      const changed = mergeInto(data);
      if (changed) { persist(); afterRemoteChange(editingBefore); }
      if (sameAsRemote(data)) break;
      // purge old tombstones (90 days) and trash older than 30 days
      cleanup();
      const payload = { app: 'mehitha-notes', version: 1, savedAt: now(), notes: Object.values(db.notes), folders: Object.values(db.folders) };
      const r = await gh(`/repos/${syncCfg.repo}/contents/${syncCfg.path || 'notes.json'}`, { method: 'PUT', body: JSON.stringify({ message: `Sync from ${syncCfg.device || 'device'}`, content: b64enc(JSON.stringify(payload)), ...(sha ? { sha } : {}) }) });
      if (r.ok) break;
      if (r.status === 409 || r.status === 422) continue; // someone else wrote; re-read and merge
      throw httpErr(r);
    }
    lastErr = ''; syncCfg.lastSync = now(); save(SYNC, syncCfg);
    if (manual) toast('All synced');
  } catch (e) {
    lastErr = e.status === 401 ? 'Sync key expired · tap' : e.status === 403 || e.status === 404 ? 'No access to notes repo' : 'Sync failed · will retry';
    if (manual) toast(lastErr);
    if (!e.status || e.status >= 500) scheduleSync(30000);
  } finally {
    syncing = false; syncLabel();
    if (syncAgain) { syncAgain = false; scheduleSync(500); }
  }
}
function cleanup() {
  const t = now();
  for (const n of Object.values(db.notes)) {
    if (n.deleted && t - n.updatedAt > 90 * 864e5) delete db.notes[n.id];
    else if (!n.deleted && n.trashed && t - n.updatedAt > 30 * 864e5) purge(n);
  }
}
function afterRemoteChange(editingBefore) {
  renderSidebar(); renderList();
  if (!currentId) return;
  const n = db.notes[currentId];
  if (!n || n.deleted) { closeEditor(); toast('This note was deleted on another device'); return; }
  if (n.updatedAt !== editingBefore) {
    const focused = document.activeElement === bodyIn || document.activeElement === titleIn;
    const pos = bodyIn.selectionStart;
    titleIn.value = n.title; bodyIn.value = n.body;
    if (focused) bodyIn.setSelectionRange(Math.min(pos, n.body.length), Math.min(pos, n.body.length));
    fillFolderSel(); updatePinBtn(); applyEditorColor(); refreshEditorMeta(); autoGrow();
    if (modeNow === 'read') renderPreview();
  }
}
window.addEventListener('online', () => scheduleSync(500));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') scheduleSync(300); else if (syncCfg) { persist(); syncNow(false); } });
setInterval(() => { if (document.visibilityState === 'visible') syncNow(false); }, 45000);
setInterval(() => { if (syncCfg && !syncing) syncLabel(); }, 30000);

// Linking a device via URL fragment (#link=...)
function deviceLink() {
  const payload = btoa(JSON.stringify({ r: syncCfg.repo, t: syncCfg.token, p: syncCfg.path || 'notes.json' })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return location.origin + location.pathname + '#link=' + payload;
}
function readLinkFromHash() {
  const m = location.hash.match(/#link=([\w-]+)/); if (!m) return;
  history.replaceState(null, '', location.pathname);
  try {
    const j = JSON.parse(atob(m[1].replace(/-/g, '+').replace(/_/g, '/')));
    if (!j.r || !j.t) throw 0;
    connect(j.r, j.t, j.p, true);
  } catch { toast('That sync link is not valid'); }
}
async function connect(repo, token, path, fromLink) {
  repo = repo.trim().replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/$/, '');
  token = token.trim();
  setSyncUi('busy', 'Checking…');
  try {
    const r = await gh(`/repos/${repo}`, {}, token);
    if (r.status === 401) throw new Error('That key is not valid. Copy it again from GitHub.');
    if (r.status === 404 || r.status === 403) throw new Error(`The key can’t see ${repo}. When creating the key, choose “Only select repositories” and pick ${repo.split('/')[1]}.`);
    if (!r.ok) throw new Error('GitHub said ' + r.status + '. Try again.');
    const info = await r.json();
    if (!info.private) throw new Error(`${repo} is public. Make it private first so your notes stay private.`);
    if (info.permissions && !info.permissions.push) throw new Error('The key can only read. Set “Contents” to “Read and write”.');
    syncCfg = { repo, token, path: path || 'notes.json', lastSync: 0, device: deviceName() };
    save(SYNC, syncCfg); lastErr = '';
    toast(fromLink ? 'This device is now linked. Syncing…' : 'Sync is on. Syncing…');
    await syncNow(false);
    if (!$('#modal').classList.contains('hidden')) openSettings('sync');
    return true;
  } catch (e) {
    syncLabel();
    if (fromLink) toast(e.message); else { const el = $('#syncErr'); if (el) { el.textContent = e.message; el.classList.remove('hidden'); } }
    return false;
  }
}
function deviceName() {
  const ua = navigator.userAgent;
  return /Android/.test(ua) ? 'Android phone' : /iPhone|iPad/.test(ua) ? 'iPhone' : /Windows/.test(ua) ? 'Windows PC' : /Mac/.test(ua) ? 'Mac' : 'device';
}

// ---------- Settings ----------
let installEvt = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; });
function openSettings(section) {
  const tokenUrl = 'https://github.com/settings/personal-access-tokens/new?name=Mehitha+Notes+sync&description=Lets+Mehitha+Notes+save+notes+to+your+private+notes+repo&expires_in=none&contents=write';
  const newRepoUrl = 'https://github.com/new?name=mehitha-notes-data&visibility=private&description=Private+storage+for+Mehitha+Notes';
  const standalone = matchMedia('(display-mode: standalone)').matches;
  const syncHtml = syncCfg ? `
    <div class="note-box">✅ Syncing with <b>${esc(syncCfg.repo)}</b> (private).<br>Last sync: ${syncCfg.lastSync ? fmtFull(syncCfg.lastSync) : 'not yet'}${lastErr ? `<br>⚠️ ${esc(lastErr)}` : ''}</div>
    <div class="row"><button class="btn-primary" id="sNow">Sync now</button><button class="btn-secondary" id="sLink">Link my phone or another computer</button></div>
    <div id="linkBox" class="hidden" style="margin-top:12px">
      <p class="small">On your other device, <b>scan this code with the camera</b>, or open the link there. It signs that device in to the same notes.</p>
      <div class="qr" id="qrBox"></div>
      <div class="row" style="margin-top:8px"><button class="btn-secondary" id="sCopy">Copy link</button></div>
      <p class="muted small">Keep this code private: it opens your notes.</p>
    </div>
    <div class="row" style="margin-top:10px"><button class="link-btn" id="sOff">Turn off sync on this device</button></div>`
  : `
    <p class="small">Notes sync through a <b>private GitHub repository</b> that only you can see. It’s free. You set it up once on one device, then link the others with a QR code.</p>
    <ol class="steps">
      <li><b>Create your private notes storage.</b><br><a class="link-btn" style="padding:0" href="${newRepoUrl}" target="_blank" rel="noopener">Open GitHub → Create repository</a><br><span class="muted small">The name and “Private” are filled in. Just press “Create repository”.</span></li>
      <li><b>Create a sync key.</b><br><a class="link-btn" style="padding:0" href="${tokenUrl}" target="_blank" rel="noopener">Open GitHub → New key</a><br><span class="muted small">Under “Repository access” choose <b>Only select repositories</b> → <b>mehitha-notes-data</b>. Everything else is filled in. Press “Generate token” and copy it.</span></li>
      <li><b>Paste it here.</b>
        <div class="field"><label for="sRepo">Notes repository</label><input id="sRepo" value="${esc(guessRepo())}" autocomplete="off" spellcheck="false"></div>
        <div class="field"><label for="sTok">Sync key</label><input id="sTok" type="password" placeholder="github_pat_…" autocomplete="off" spellcheck="false"></div>
        <p id="syncErr" class="note-box hidden" style="color:#d0453a"></p>
        <button class="btn-primary" id="sGo">Turn on sync</button>
      </li>
    </ol>
    <p class="muted small">Already set up on another device? Open “Link my phone” there and scan the code. The key stays on your devices and is only sent to GitHub.</p>`;
  openModal('Settings', `
    <h3>Sync between phone and computer</h3>${syncHtml}
    <h3>Appearance</h3>
    <div class="seg" id="sTheme">${['system', 'light', 'dark'].map(t => `<button data-t="${t}" class="${cfg.theme === t ? 'on' : ''}">${t[0].toUpperCase() + t.slice(1)}</button>`).join('')}</div>
    <h3>Accent colour</h3>
    <div class="accents" id="sAccent">${[['tangerine', 'Tangerine'], ['ocean', 'Ocean'], ['forest', 'Forest'], ['grape', 'Grape'], ['rose', 'Rose'], ['ink', 'Ink']].map(([k, l]) => `<button data-a="${k}" class="acc acc-${k} ${(cfg.accent || 'tangerine') === k ? 'on' : ''}" title="${l}" aria-label="${l}"></button>`).join('')}</div>
    <h3>Voice typing language</h3>
    <div class="field"><select id="sLang">${[['en-IN', 'English (India)'], ['hi-IN', 'Hindi'], ['kn-IN', 'Kannada'], ['mr-IN', 'Marathi'], ['te-IN', 'Telugu'], ['ta-IN', 'Tamil'], ['en-US', 'English (US)'], ['en-GB', 'English (UK)']].map(([v, l]) => `<option value="${v}" ${cfg.lang === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    <p class="muted small">Say “new line”, “full stop”, “comma”, or “next item” (adds a checklist item) while dictating.</p>
    <h3>Install</h3>
    ${standalone ? '<p class="small">✅ Installed as an app.</p>' : `<p class="small">Install to get an app icon and open it like any app, even offline.</p><button class="btn-secondary" id="sInstall">Install app</button><p class="muted small">On iPhone: Share → Add to Home Screen.</p>`}
    <h3>Backup</h3>
    <div class="row"><button class="btn-secondary" id="sExport">Export all notes</button><button class="btn-secondary" id="sImport">Import backup</button><input type="file" id="sFile" accept=".json,application/json" hidden></div>
    <p class="muted small">Mehitha Notes · ${liveNotes().filter(n => !n.trashed).length} notes on this device</p>
  `, b => {
    $('#sTheme', b).onclick = e => { const t = e.target.closest('button')?.dataset.t; if (!t) return; cfg.theme = t; saveCfg(); applyTheme(); $$('#sTheme button', b).forEach(x => x.classList.toggle('on', x.dataset.t === t)); };
    $('#sAccent', b).onclick = e => { const a = e.target.closest('button')?.dataset.a; if (!a) return; cfg.accent = a; saveCfg(); applyTheme(); $$('#sAccent button', b).forEach(x => x.classList.toggle('on', x.dataset.a === a)); };
    $('#sLang', b).onchange = e => { cfg.lang = e.target.value; saveCfg(); };
    const inst = $('#sInstall', b);
    if (inst) inst.onclick = async () => { if (installEvt) { installEvt.prompt(); await installEvt.userChoice; installEvt = null; closeModal(); } else toast('Use the browser menu → “Install app” or “Add to Home screen”.'); };
    $('#sExport', b).onclick = () => download(`mehitha-notes-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify({ app: 'mehitha-notes', version: 1, notes: Object.values(db.notes), folders: Object.values(db.folders) }, null, 1));
    $('#sImport', b).onclick = () => $('#sFile', b).click();
    $('#sFile', b).onchange = async e => {
      const f = e.target.files[0]; if (!f) return;
      try { const j = JSON.parse(await f.text()); if (!Array.isArray(j.notes)) throw 0; const before = liveNotes().length; mergeInto(j); commit(); toast(`Imported. ${liveNotes().length - before} new notes.`); closeModal(); }
      catch { toast('That file is not a Mehitha Notes backup'); }
    };
    if (syncCfg) {
      $('#sNow', b).onclick = () => syncNow(true);
      $('#sLink', b).onclick = () => {
        $('#linkBox', b).classList.remove('hidden');
        try { const q = qrcode(0, 'L'); q.addData(deviceLink()); q.make(); $('#qrBox', b).innerHTML = q.createSvgTag({ cellSize: 4, margin: 2, scalable: true }); } catch { $('#qrBox', b).textContent = 'QR not available. Use Copy link.'; }
        $('#linkBox', b).scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      };
      $('#sCopy', b).onclick = async () => { try { await navigator.clipboard.writeText(deviceLink()); toast('Link copied. Open it on your other device.'); } catch { toast('Could not copy'); } };
      $('#sOff', b).onclick = () => confirmModal('Turn off sync here?', 'Notes stay on this device. Other devices keep syncing.', 'Turn off', () => { syncCfg = null; localStorage.removeItem(SYNC); lastErr = ''; syncLabel(); });
    } else {
      $('#sGo', b).onclick = async () => {
        const btn = $('#sGo', b); btn.disabled = true; btn.textContent = 'Checking…';
        const ok = await connect($('#sRepo', b).value, $('#sTok', b).value);
        if (!ok && $('#sGo')) { $('#sGo').disabled = false; $('#sGo').textContent = 'Turn on sync'; }
      };
    }
    if (section === 'sync') setTimeout(() => (syncCfg ? $('#sNow', b) : $('#sRepo', b))?.scrollIntoView({ block: 'nearest' }), 50);
  });
}
function guessRepo() { return 'sharanuvl1-png/mehitha-notes-data'; }

// ---------- Boot ----------
applyTheme();
cleanup(); persist();
renderSidebar(); renderList(); syncLabel();
readLinkFromHash();
if (syncCfg) syncNow(false);
// Share target / shortcuts: ?new=1, ?voice=1, ?today=1, ?text=...
(() => {
  const p = new URLSearchParams(location.search);
  if ([...p.keys()].length) history.replaceState(null, '', location.pathname + location.hash);
  const shared = [p.get('title'), p.get('text'), p.get('url')].filter(Boolean);
  if (shared.length) newNote({ title: p.get('title') || '', body: [p.get('text'), p.get('url')].filter(Boolean).join('\n'), focus: 'body' });
  else if (p.has('voice')) voiceNote();
  else if (p.has('today')) todayNote();
  else if (p.has('new')) newNote();
})();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
