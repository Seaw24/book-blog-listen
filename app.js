// Listen: PDF -> audiobook library. Upload goes to a private GitHub repo where an
// Actions job converts it (long books in parallel parts); the parts are pulled onto
// the phone and play as one book, offline.
// Library, folders, Now Playing, chapters and sleep timer follow BookPlayer's design
// (our own code). Read-along ideas from OpenReader (MIT, Richard Roberson).
{
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = s => { s = Math.max(0, Math.floor(s || 0)); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`; };
const fmtLong = s => { const m = Math.round((s || 0) / 60); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.max(1, m)} min`; };
const au = $('au');
let S = { token: '', repo: 'Seaw24/pdf-listen-data' };
let pollT = null, lastSave = 0;
const APP_VERSION = 19;
const VOICES = { am_michael: 'Michael', af_heart: 'Heart' };
const ICON = {
  more: '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>',
  folder: '<svg viewBox="0 0 24 24"><path d="M10 4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="M9 16.2L4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M6 19a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7H6zM19 4h-3.5l-1-1h-5l-1 1H5v2h14z"/></svg>',
  done: '<svg viewBox="0 0 24 24"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm-2 15l-5-5 1.4-1.4 3.6 3.6 7.6-7.6L19 8z"/></svg>',
  restart: '<svg viewBox="0 0 24 24"><path d="M12 5V2L7 6l5 4V7a6 6 0 1 1-6 6H4a8 8 0 1 0 8-8z"/></svg>',
  text: '<svg viewBox="0 0 24 24"><path d="M5 4v3h5.5v12h3V7H19V4z"/></svg>',
};

const msg = (t, keep) => { $('msg').textContent = t || ''; if (t && !keep) setTimeout(() => { if ($('msg').textContent === t) $('msg').textContent = ''; }, 6000); };

// ---------- GitHub ----------
const API = 'https://api.github.com';
async function gh(path, opt = {}) {
  if (!S.token) throw new Error('Add your GitHub token in Settings first.');
  const r = await fetch(`${API}/repos/${S.repo}/${path}`, {
    ...opt, cache: 'no-store',
    headers: { Authorization: `Bearer ${S.token}`, 'X-GitHub-Api-Version': '2022-11-28', Accept: opt.accept || 'application/vnd.github+json', ...(opt.headers || {}) }
  });
  if (r.status === 401) throw new Error('GitHub token is wrong or expired. Check Settings.');
  if (r.status === 403) throw new Error('GitHub token lacks access to ' + S.repo + '.');
  return r;
}
const raw = async path => {
  if (S.repo === 'demo') { const d = await fetch('demo/' + path.replace(/^library\//, ''), { cache: 'no-store' }); return d.ok ? d : null; }
  const r = await gh('contents/' + path, { accept: 'application/vnd.github.raw' });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`GitHub said ${r.status} for ${path}`);
  return r;
};
const b64 = buf => { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };

// ---------- books ----------
// A long PDF comes back as parts (book = upload id). Everything here works on books.
const bookKey = it => it.book || it.id;
const bookTitle = t => String(t || '').split(' · Part ')[0];
const playable = it => !!it.tl && it.status !== 'failed';

async function loadBooks() {
  const map = new Map();
  for (const it of await DB.all('items')) {
    const k = bookKey(it);
    let b = map.get(k);
    if (!b) map.set(k, b = { id: k, title: '', parts: [], items: [], ph: null, total: 1 });
    b.items.push(it);
    if (playable(it)) b.parts.push(it);
    else if (it.id === k && !it.part) b.ph = it;
  }
  const out = [];
  for (const b of map.values()) {
    b.parts.sort((x, y) => (x.part || 1) - (y.part || 1));
    const first = b.parts[0] || b.items[0];
    b.title = bookTitle(b.ph?.title || first.title);
    b.total = Math.max(1, ...b.items.map(i => i.parts || 1), b.parts.length);
    b.known = b.parts.reduce((s, p) => s + (p.duration || 0), 0);
    b.avg = b.parts.length ? b.known / b.parts.length : 0;
    b.est = b.known + b.avg * (b.total - b.parts.length);
    b.complete = b.parts.length >= b.total;
    b.saving = b.items.filter(i => i.status === 'downloading');
    b.status = b.parts.length ? 'ready' : b.ph?.status || (b.saving.length ? 'downloading' : 'converting');
    b.added = b.items.map(i => i.uploadedAt || i.added || '').filter(Boolean).sort()[0] || '';
    b.voice = b.parts[0]?.tl?.voice;
    b.figures = b.parts.reduce((s, p) => s + (p.figures || 0), 0);
    b.missing = b.parts.reduce((s, p) => s + (p.missing || 0), 0);
    out.push(b);
  }
  return out;
}
const getBook = async id => (await loadBooks()).find(b => b.id === id);
const partNo = p => p.part || 1;
// seconds before part number n starts (missing parts counted at the average length)
function offsetOf(b, n) {
  let s = 0;
  for (let k = 1; k < n; k++) { const p = b.parts.find(x => partNo(x) === k); s += p ? p.duration : b.avg; }
  return s;
}
function locate(b, abs) {
  for (let k = 1; k <= b.total; k++) {
    const p = b.parts.find(x => partNo(x) === k);
    const d = p ? p.duration : b.avg, o = offsetOf(b, k);
    if (abs < o + d || k === b.total) return { n: k, part: p, t: Math.max(0, abs - o) };
  }
}
async function getPos(b) {
  let p = await DB.get('kv', 'bpos:' + b.id);
  if (p) return p;
  // older versions saved a spot per part
  let best = null;
  for (const it of b.parts) { const q = await DB.get('kv', 'pos:' + it.id); if (q && (!best || (q.at || 0) > (best.at || 0))) best = { p: partNo(it), t: q.t, at: q.at }; }
  return best || { p: partNo(b.parts[0] || {}), t: 0 };
}
const getMeta = async id => (await DB.get('kv', 'bmeta:' + id)) || {};
const setMeta = async (id, patch) => { const m = { ...(await getMeta(id)), ...patch }; await DB.put('kv', m, 'bmeta:' + id); return m; };
const getFolders = async () => (await DB.get('kv', 'folders')) || [];
function progressOf(b, pos, meta) {
  if (!b.parts.length) return 0;
  if (meta.finished) return 100;
  const a = offsetOf(b, pos.p || 1) + (pos.t || 0);
  return b.est ? Math.min(100, Math.max(a > 10 ? 1 : 0, Math.round(a / b.est * 100))) : 0;
}

function chaptersOf(b) {
  const ch = [];
  for (let k = 1; k <= b.total; k++) {
    const p = b.parts.find(x => partNo(x) === k), o = offsetOf(b, k);
    if (!p) { ch.push({ title: `Part ${k}`, n: k, t: 0, abs: o, missing: true }); continue; }
    const hs = (p.tl.segments || []).filter(s => s.type === 'heading' && (s.text || '').trim()).map(s => ({ title: s.text.trim(), n: k, t: s.start, abs: o + s.start }));
    if (!hs.length || hs[0].t > 90) hs.unshift({ title: b.total > 1 ? `Part ${k}` : 'Beginning', n: k, t: 0, abs: o });
    else { hs[0].t = 0; hs[0].abs = o; }
    ch.push(...hs);
  }
  return ch;
}

// covers: a color from the title, BookPlayer-style tile
function hue(s) { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h % 360; }
const coverStyle = t => { const h = hue(t); return `background:linear-gradient(145deg,hsl(${h} 55% 46%),hsl(${(h + 50) % 360} 60% 28%))`; };
const coverHtml = (t, cls) => `<div class="cover ${cls}" style="${coverStyle(t)}" aria-hidden="true"><span>${esc(t)}</span></div>`;
const artCache = {};
function artwork(t) {
  if (artCache[t]) return artCache[t];
  try {
    const c = document.createElement('canvas'); c.width = c.height = 512;
    const x = c.getContext('2d'), h = hue(t), g = x.createLinearGradient(0, 0, 512, 512);
    g.addColorStop(0, `hsl(${h},55%,46%)`); g.addColorStop(1, `hsl(${(h + 50) % 360},60%,28%)`);
    x.fillStyle = g; x.fillRect(0, 0, 512, 512);
    x.fillStyle = '#fff'; x.font = 'bold 44px -apple-system,Helvetica,sans-serif';
    const words = t.split(/\s+/), lines = []; let line = '';
    for (const w of words) { const tryL = line ? line + ' ' + w : w; if (x.measureText(tryL).width > 440 && line) { lines.push(line); line = w; } else line = tryL; }
    if (line) lines.push(line);
    lines.slice(0, 6).forEach((l, i) => x.fillText(l, 36, 512 - 40 - (Math.min(6, lines.length) - 1 - i) * 54));
    return (artCache[t] = c.toDataURL('image/png'));
  } catch (_) { return 'icons/icon-512.png'; }
}

// ---------- library ----------
let shelf = 'all';
const SHELF_NAME = { all: 'All', progress: 'In progress', finished: 'Finished' };

let openGroup = null, pendingRender = false;
async function renderLib() {
  if (drag) { pendingRender = true; return; }
  renderGone();
  const books = await loadBooks(), folders = await getFolders();
  const groups = await getGroups(), gOf = {};
  for (const [gid, g] of Object.entries(groups)) for (const m of g.members) gOf[m] = gid;
  if (openGroup && !groups[openGroup]) openGroup = null;
  const rows = [];
  for (const b of books) { const pos = await getPos(b), meta = await getMeta(b.id); rows.push({ b, pos, meta, pct: progressOf(b, pos, meta) }); }
  const isFin = r => r.meta.finished || r.pct >= 99;
  const inShelf = (r, s) => s === 'all' ? true : s === 'progress' ? (r.pct > 0 && !isFin(r)) : s === 'finished' ? isFin(r) : r.meta.folder === s.slice(2);
  if (shelf.startsWith('f:') && !folders.includes(shelf.slice(2))) shelf = 'all';
  const count = s => rows.filter(r => inShelf(r, s)).length;
  $('shelves').innerHTML = ['all', 'progress', 'finished', ...folders.map(f => 'f:' + f)].map(s =>
    `<button class="shelf${s === shelf ? ' on' : ''}" role="tab" aria-selected="${s === shelf}" data-shelf="${esc(s)}">${s.startsWith('f:') ? esc(s.slice(2)) : SHELF_NAME[s]} <span class="n">${count(s)}</span></button>`).join('') +
    `<button class="shelf add" data-newfolder>${ICON.plus.replace('<svg', '<svg style="width:18px;height:18px"')}New folder</button>`;
  const byId = Object.fromEntries(rows.map(r => [r.b.id, r]));
  let list = rows.filter(r => inShelf(r, shelf)).sort((x, y) => (y.meta.last || 0) - (x.meta.last || 0) || y.b.added.localeCompare(x.b.added));
  document.body.classList.toggle('inGroup', !!openGroup);
  let html = '';
  if (openGroup) {
    // inside a group: its books in the order they were put together
    const g = groups[openGroup];
    list = g.members.map(m => byId[m]).filter(Boolean);
    html = `<li class="groupHead"><button class="iconBtn" data-closegroup aria-label="Back to library"><svg viewBox="0 0 24 24"><path d="M15.4 7.4L14 6l-6 6 6 6 1.4-1.4L10.8 12z"/></svg></button><h2>${esc(g.name)}</h2><button class="iconBtn more" data-gmore="${esc(openGroup)}" aria-label="Group options">${ICON.more}</button></li>` +
      `<li class="outZone" id="outZone">Drag a book here to take it out of the group</li>`;
  } else {
    // a group shows as one row, where its most recently played book would be
    const seen = new Set(), out = [];
    for (const r of list) {
      const gid = gOf[r.b.id];
      if (!gid) { out.push(r); continue; }
      if (seen.has(gid)) continue;
      seen.add(gid); out.push({ gid });
    }
    list = out;
  }
  const groupRow = gid => {
    const g = groups[gid], ms = g.members.map(m => byId[m]).filter(Boolean);
    const done = ms.filter(r => r.meta.finished || r.pct >= 99).length;
    const started = ms.filter(r => r.pct > 0).length;
    const covers = ms.slice(0, 4).map(r => `<i style="${coverStyle(r.b.title)}"></i>`).join('');
    const folder = byId[g.members[0]]?.meta.folder;
    const m = `${ms.length} item${ms.length === 1 ? '' : 's'}` + (done ? ` · ${done} finished` : started ? ` · ${started} started` : '') + (folder && shelf !== 'f:' + folder ? ` · ${esc(folder)}` : '');
    return `<li class="book group" data-gid="${esc(gid)}"><button class="tap" data-opengroup="${esc(gid)}"><div class="cover sm stack" aria-hidden="true">${covers}</div><div class="info"><div class="t">${esc(g.name)}</div><div class="m">${m}</div></div></button>` +
      `<button class="iconBtn more" data-gmore="${esc(gid)}" aria-label="Options for ${esc(g.name)}">${ICON.more}</button></li>`;
  };
  $('books').innerHTML = html + list.map(row => row.gid ? groupRow(row.gid) : (({ b, meta, pct }) => {
    let m;
    if (b.status === 'ready') {
      const fin = meta.finished || pct >= 99;
      m = `${b.complete ? '' : 'about '}${fmtLong(b.est)} · ${fin ? '<span class="done">Finished</span>' : pct ? pct + '%' : 'Not started'}`;
      if (!b.complete) m += ` · ${b.parts.length} of ${b.total} parts ready`;
      if (b.saving.length) m += ' · saving to phone…';
      if (meta.folder && shelf !== 'f:' + meta.folder) m += ` · ${esc(meta.folder)}`;
    } else if (b.status === 'failed') m = `<span class="badge">Failed</span>${esc(b.ph?.error || '')}`;
    else if (b.status === 'downloading') m = '<span class="badge">Saving to phone…</span>';
    else m = `<span class="badge">Converting</span>${esc(b.ph?.note || '')}`;
    const bar = b.status === 'ready' ? `<div class="bar"><i style="width:${meta.finished ? 100 : pct}%"></i></div>` : '';
    return `<li class="book" data-id="${esc(b.id)}"><button class="tap" data-open="${esc(b.id)}">${coverHtml(b.title, 'sm')}<div class="info"><div class="t">${esc(b.title)}</div><div class="m">${m}</div>${bar}</div></button>` +
      `<button class="iconBtn more" data-more="${esc(b.id)}" aria-label="Options for ${esc(b.title)}">${ICON.more}</button></li>`;
  })(row)).join('') + (shelf.startsWith('f:') && !openGroup ? `<li class="book"><button class="restore" data-renamefolder>Rename folder</button>&nbsp;<button class="restore" data-delfolder style="color:#e5484d">Delete folder</button></li>` : '');
  const e = $('empty');
  e.classList.toggle('hide', list.length > 0 || !!openGroup);
  e.innerHTML = !books.length ? '<b>No books yet</b>Send Claude a PDF and it shows up here.' :
    shelf === 'progress' ? '<b>Nothing in progress</b>Books you have started show up here.' :
    shelf === 'finished' ? '<b>Nothing finished yet</b>Books you finish show up here.' :
    shelf.startsWith('f:') ? `<b>${esc(shelf.slice(2))} is empty</b>Tap ⋯ on a book and pick Move to folder.` : '';
  paintMini();
}

$('shelves').addEventListener('click', async e => {
  const s = e.target.closest('[data-shelf]');
  if (s) { shelf = s.dataset.shelf; DB.put('kv', shelf, 'shelf'); return renderLib(); }
  if (e.target.closest('[data-newfolder]')) newFolderSheet();
});
$('books').addEventListener('click', async e => {
  if (suppressClick) { suppressClick = false; e.preventDefault(); e.stopPropagation(); return; }
  if (e.target.closest('[data-closegroup]')) { if (history.state?.group) history.back(); else { openGroup = null; renderLib(); } return; }
  const og = e.target.closest('[data-opengroup]');
  if (og) { openGroup = og.dataset.opengroup; history.pushState({ group: openGroup }, '', '#group'); scrollTo(0, 0); return renderLib(); }
  const gm = e.target.closest('[data-gmore]');
  if (gm) return groupSheet(gm.dataset.gmore);
  const mo = e.target.closest('[data-more]');
  if (mo) return bookSheet(mo.dataset.more);
  if (e.target.closest('[data-renamefolder]')) return renameFolderSheet(shelf.slice(2));
  if (e.target.closest('[data-delfolder]')) return delFolderSheet(shelf.slice(2));
  const op = e.target.closest('[data-open]');
  if (!op) return;
  const b = await getBook(op.dataset.open);
  if (!b) return;
  if (b.parts.length) openBook(b.id, true);
  else if (b.status === 'failed') msg('That PDF failed to convert. Delete it and try again.');
  else sync();
});

async function renderGone() {
  const g = ((await DB.get('kv', 'gone')) || []).filter(x => x && x.id);
  const by = new Map();
  for (const x of g) { const k = x.book || x.id; if (!by.has(k)) by.set(k, { id: k, title: bookTitle(x.title), duration: 0, n: 0 }); const y = by.get(k); y.duration += x.duration || 0; y.n++; }
  $('gone').classList.toggle('hide', !by.size);
  $('goneList').innerHTML = [...by.values()].map(x => `<li class="book"><div class="tap">${coverHtml(x.title, 'sm')}<div class="info"><div class="t">${esc(x.title)}</div><div class="m">${fmtLong(x.duration)}${x.n > 1 ? ` · ${x.n} parts` : ''}</div></div></div><button class="restore" data-restore="${esc(x.id)}">Restore</button></li>`).join('');
}
$('goneList').addEventListener('click', async e => {
  const b = e.target.closest('[data-restore]');
  if (!b) return;
  const id = b.dataset.restore;
  const g = (await DB.get('kv', 'gone')) || [];
  for (const x of g.filter(x => (x.book || x.id) === id)) await DB.del('kv', 'deleted:' + x.id);
  await DB.del('kv', 'deleted:' + id);
  await DB.put('kv', g.filter(x => (x.book || x.id) !== id), 'gone');
  b.disabled = true; b.textContent = 'Restoring…';
  msg('Restoring to this phone…', true);
  while (syncing) await new Promise(r => setTimeout(r, 300));
  await sync();
});

// ---------- groups (drag one book onto another, like iPhone folders) ----------
const getGroups = async () => (await DB.get('kv', 'groups')) || {};
const saveGroups = g => DB.put('kv', g, 'groups');
const groupIdOf = (g, id) => Object.keys(g).find(k => g[k].members.includes(id)) || null;
function groupName(a, b) {
  // the words both titles start with, like "A Philosophy of Software Design"
  const x = a.split(/\s+/), y = b.split(/\s+/); let k = 0;
  while (k < x.length && k < y.length && x[k].replace(/[:,.]$/, '').toLowerCase() === y[k].replace(/[:,.]$/, '').toLowerCase()) k++;
  const common = x.slice(0, k).join(' ').replace(/[:,.\-–—]+$/, '').trim();
  return common.split(/\s+/).length >= 2 ? common : (a.split(/[:(]/)[0].trim() || 'Group');
}
async function removeFromGroup(id) {
  const g = await getGroups(), gid = groupIdOf(g, id);
  if (!gid) return;
  g[gid].members = g[gid].members.filter(m => m !== id);
  if (g[gid].members.length < 2) delete g[gid];  // one book left: it goes back to being a normal book
  await saveGroups(g);
}
async function addToGroup(gid, id) {
  const g = await getGroups();
  for (const k of Object.keys(g)) if (k !== gid) { g[k].members = g[k].members.filter(m => m !== id); if (g[k].members.length < 2) delete g[k]; }
  if (!g[gid]) return;
  if (!g[gid].members.includes(id)) g[gid].members.push(id);
  await saveGroups(g);
  const folder = (await getMeta(g[gid].members[0])).folder || null;
  await setMeta(id, { folder });
}
async function groupBooks(targetId, dropId) {
  const g = await getGroups(), tg = groupIdOf(g, targetId);
  if (tg) return addToGroup(tg, dropId);
  const books = await loadBooks(), ta = books.find(b => b.id === targetId), da = books.find(b => b.id === dropId);
  const gid = 'g' + Date.now().toString(36);
  g[gid] = { name: groupName(ta?.title || '', da?.title || ''), members: [targetId], created: Date.now() };
  await saveGroups(g);
  await addToGroup(gid, dropId);
  return gid;
}
// groups that Claude set up for you on the server, applied once each
async function applyServerGroups(list) {
  const done = (await DB.get('kv', 'serverGroups')) || [];
  const have = new Set((await DB.all('items')).map(bookKey));
  let changed = false;
  for (const sg of list) {
    if (!sg || !sg.id || done.includes(sg.id) || !(sg.members || []).every(m => have.has(m))) continue;
    const g = await getGroups();
    const gid = 's-' + sg.id;
    if (!g[gid]) { g[gid] = { name: sg.name || 'Group', members: [], created: Date.now() }; await saveGroups(g); }
    for (const m of sg.members) await addToGroup(gid, m);
    done.push(sg.id); changed = true;
  }
  if (changed) await DB.put('kv', done, 'serverGroups');
}
async function groupSheet(gid) {
  const g = (await getGroups())[gid]; if (!g) return;
  openSheet(`<h3>${esc(g.name)}</h3><p class="hint">${g.members.length} items. Drag a book onto this group to add it.</p>` +
    `<button class="row" data-a="rename">${ICON.text}<span class="l">Rename group</span></button>` +
    `<button class="row" data-a="move">${ICON.folder}<span class="l">Move group to folder</span></button>` +
    `<div class="sep"></div><button class="row" data-a="ungroup">${ICON.restart}<span class="l">Ungroup</span><span class="r">books stay in your library</span></button>`,
  async a => {
    if (a === 'rename') return nameSheet('Rename group', g.name, 'Rename', async name => {
      const all = await getGroups(); if (all[gid]) { all[gid].name = name; await saveGroups(all); } closeSheet(); renderLib();
    });
    if (a === 'move') return groupFolderPick(gid);
    if (a === 'ungroup') {
      const all = await getGroups(); delete all[gid]; await saveGroups(all);
      if (openGroup === gid) { if (history.state?.group) history.back(); openGroup = null; }
      closeSheet(); renderLib();
    }
  });
}
async function groupFolderPick(gid) {
  const folders = await getFolders(), g = (await getGroups())[gid], cur = (await getMeta(g.members[0])).folder || null;
  openSheet(`<h3>Move group to folder</h3>` +
    `<button class="row${!cur ? ' on' : ''}" data-a="f:">${!cur ? ICON.check : '<svg></svg>'}<span class="l">No folder</span></button>` +
    folders.map(f => `<button class="row${cur === f ? ' on' : ''}" data-a="f:${esc(f)}">${cur === f ? ICON.check : ICON.folder}<span class="l">${esc(f)}</span></button>`).join(''),
  async a => {
    if (!a.startsWith('f:')) return;
    for (const m of g.members) await setMeta(m, { folder: a.slice(2) || null });
    closeSheet(); msg(a.slice(2) ? `Moved to ${a.slice(2)}.` : 'Removed from its folder.'); renderLib();
  });
}

// drag: press and hold a book (touch) or drag it (mouse), drop it on another book or a group
let drag = null, press = null, pressT = null, suppressClick = false;
function startDrag(row, x, y) {
  press = null;
  const r = row.getBoundingClientRect();
  const ghost = row.cloneNode(true);
  ghost.className = 'book dragGhost';
  Object.assign(ghost.style, { width: r.width + 'px', left: r.left + 'px', top: r.top + 'px' });
  document.body.appendChild(ghost);
  row.classList.add('dragSrc');
  document.body.classList.add('dragging');
  drag = { id: row.dataset.id, row, ghost, dx: x - r.left, dy: y - r.top, target: null };
  moveDrag(x, y);
}
function moveDrag(x, y) {
  if (!drag) return;
  drag.ghost.style.left = (x - drag.dx) + 'px'; drag.ghost.style.top = (y - drag.dy) + 'px';
  const hit = document.elementFromPoint(x, y);
  let t = hit && hit.closest('#books .book[data-id], #books .book[data-gid], #outZone');
  if (t && t.dataset.id === drag.id) t = null;
  if (t && openGroup && t.dataset.id) t = null;  // inside a group, the only drop spot is "take out"
  if (t !== drag.target) { drag.target?.classList.remove('dropOn'); t?.classList.add('dropOn'); drag.target = t; }
  drag.y = y;
  if (!drag.scroll) drag.scroll = setInterval(() => {
    if (!drag) return;
    if (drag.y < 90) scrollBy(0, -10); else if (drag.y > innerHeight - 110) scrollBy(0, 10);
  }, 30);
}
async function endDrag(cancel) {
  if (!drag) return;
  const d = drag; drag = null;
  clearInterval(d.scroll);
  d.ghost.remove(); d.row.classList.remove('dragSrc'); d.target?.classList.remove('dropOn');
  document.body.classList.remove('dragging');
  const t = cancel ? null : d.target;
  if (t?.id === 'outZone') { await removeFromGroup(d.id); msg('Taken out of the group.'); }
  else if (t?.dataset.gid) { await addToGroup(t.dataset.gid, d.id); msg('Added to the group.'); }
  else if (t?.dataset.id) { await groupBooks(t.dataset.id, d.id); msg('Grouped. Tap the group to open it.'); }
  pendingRender = false;
  renderLib();
}
const bookRow = el => !el.closest('[data-more], [data-gmore], [data-closegroup]') && el.closest('#books .book[data-id]');
$('books').addEventListener('touchstart', e => {
  if (e.touches.length !== 1) return;
  const row = bookRow(e.target); if (!row) return;
  const t = e.touches[0];
  press = { x: t.clientX, y: t.clientY, row };
  clearTimeout(pressT);
  pressT = setTimeout(() => { if (press) { row.classList.add('lifting'); startDrag(row, press.x, press.y); setTimeout(() => row.classList.remove('lifting'), 200); } }, 420);
}, { passive: true });
document.addEventListener('touchmove', e => {
  const t = e.touches[0];
  if (drag) { e.preventDefault(); moveDrag(t.clientX, t.clientY); return; }
  if (press && Math.hypot(t.clientX - press.x, t.clientY - press.y) > 10) { clearTimeout(pressT); press = null; }
}, { passive: false });
document.addEventListener('touchend', e => { clearTimeout(pressT); press = null; if (drag) { e.preventDefault(); suppressClick = true; setTimeout(() => { suppressClick = false; }, 400); endDrag(); } });
document.addEventListener('touchcancel', () => { clearTimeout(pressT); press = null; endDrag(true); });
document.addEventListener('contextmenu', e => { if (drag || press) e.preventDefault(); });
// mouse: start dragging once it moves a little
let mpress = null;
$('books').addEventListener('mousedown', e => { if (e.button !== 0) return; const row = bookRow(e.target); if (row) mpress = { x: e.clientX, y: e.clientY, row }; });
document.addEventListener('mousemove', e => {
  if (drag) { moveDrag(e.clientX, e.clientY); return; }
  if (mpress && Math.hypot(e.clientX - mpress.x, e.clientY - mpress.y) > 6) { const p = mpress; mpress = null; startDrag(p.row, e.clientX, e.clientY); }
});
document.addEventListener('mouseup', () => { mpress = null; if (drag) { suppressClick = true; setTimeout(() => { suppressClick = false; }, 400); endDrag(); } });

// ---------- sheets ----------
let sheetFn = null;
function openSheet(html, fn) {
  $('sheetBody').innerHTML = html; sheetFn = fn;
  $('scrim').classList.remove('hide'); $('sheet').classList.remove('hide');
  const inp = $('sheetBody').querySelector('input[type=text]'); if (inp) setTimeout(() => inp.focus(), 50);
}
function closeSheet() { $('scrim').classList.add('hide'); $('sheet').classList.add('hide'); $('sheetBody').innerHTML = ''; sheetFn = null; }
$('scrim').onclick = closeSheet;
addEventListener('keydown', e => { if (e.key === 'Escape' && !$('sheet').classList.contains('hide')) closeSheet(); });
$('sheetBody').addEventListener('click', e => { const t = e.target.closest('[data-a]'); if (t && sheetFn) sheetFn(t.dataset.a, t, e); });
$('sheetBody').addEventListener('input', e => { if (sheetFn) sheetFn('input', e.target, e); });
$('sheetBody').addEventListener('keydown', e => { if (e.key === 'Enter' && sheetFn) { e.preventDefault(); sheetFn('enter', e.target, e); } });

async function bookSheet(id) {
  const b = await getBook(id); if (!b) return;
  const meta = await getMeta(id), pos = await getPos(b), pct = progressOf(b, pos, meta);
  const fin = meta.finished || pct >= 99, inNp = !$('npView').classList.contains('hide');
  const gid = groupIdOf(await getGroups(), id);
  openSheet(`<h3>${esc(b.title)}</h3><p class="hint">${b.parts.length ? `${b.complete ? '' : 'about '}${fmtLong(b.est)}` : 'Not ready yet'}${b.total > 1 ? ` · ${b.parts.length} of ${b.total} parts on this phone` : ''}${b.voice ? ` · ${esc(VOICES[b.voice] || b.voice)} voice` : ''}${b.figures ? ` · ${b.figures} diagram${b.figures > 1 ? 's' : ''}` : ''}</p>` +
    `<button class="row" data-a="move">${ICON.folder}<span class="l">Move to folder</span><span class="r">${esc(meta.folder || 'None')}</span></button>` +
    (gid ? `<button class="row" data-a="ungroup">${ICON.folder}<span class="l">Take out of group</span></button>` : '') +
    (b.parts.length ? `<button class="row" data-a="fin">${ICON.done}<span class="l">${fin ? 'Mark as not finished' : 'Mark as finished'}</span></button>` +
      `<button class="row" data-a="restart">${ICON.restart}<span class="l">Start over</span></button>` : '') +
    (inNp ? `<div class="row">${ICON.text}<span class="l">Text size</span><span class="r"><button class="restore" data-a="fs-">A−</button> <button class="restore" data-a="fs+">A+</button></span></div>` : '') +
    `<div class="sep"></div><button class="row danger" data-a="del">${ICON.trash}<span class="l">Delete from this phone</span></button>`,
  async a => {
    if (a === 'move') return folderPick(id);
    if (a === 'ungroup') { await removeFromGroup(id); closeSheet(); msg('Taken out of the group.'); renderLib(); }
    if (a === 'fin') { await setMeta(id, { finished: !fin }); if (fin && pct >= 99) await DB.put('kv', { p: partNo(b.parts[0]), t: 0, at: Date.now() }, 'bpos:' + id); closeSheet(); renderLib(); }
    if (a === 'restart') { await setMeta(id, { finished: false }); await DB.put('kv', { p: partNo(b.parts[0]), t: 0, at: Date.now() }, 'bpos:' + id); closeSheet(); if (cur && cur.b.id === id) seekAbs(0); renderLib(); }
    if (a === 'fs-') setFs(fs - 2);
    if (a === 'fs+') setFs(fs + 2);
    if (a === 'del') delSheet(id);
  });
}

async function folderPick(id) {
  const folders = await getFolders(), meta = await getMeta(id);
  openSheet(`<h3>Move to folder</h3>` +
    `<button class="row${!meta.folder ? ' on' : ''}" data-a="f:">${!meta.folder ? ICON.check : '<svg></svg>'}<span class="l">No folder</span></button>` +
    folders.map(f => `<button class="row${meta.folder === f ? ' on' : ''}" data-a="f:${esc(f)}">${meta.folder === f ? ICON.check : ICON.folder}<span class="l">${esc(f)}</span></button>`).join('') +
    `<div class="sep"></div><button class="row" data-a="new">${ICON.plus}<span class="l">New folder</span></button>`,
  async (a, t) => {
    if (a === 'new') return newFolderSheet(id);
    if (a.startsWith('f:')) {
      const f = a.slice(2) || null;
      if ((meta.folder || null) !== f) await removeFromGroup(id);
      await setMeta(id, { folder: f }); closeSheet(); msg(f ? `Moved to ${f}.` : 'Removed from its folder.'); renderLib();
    }
  });
}

function nameSheet(title, val, btn, done) {
  openSheet(`<h3>${esc(title)}</h3><input type="text" id="fname" maxlength="40" placeholder="Like Self-help or Technology" value="${esc(val)}" autocomplete="off"><div class="btns"><button data-a="cancel">Cancel</button><button class="primary" data-a="ok">${esc(btn)}</button></div>`,
    async a => {
      if (a === 'cancel') return closeSheet();
      if (a !== 'ok' && a !== 'enter') return;
      const name = $('fname').value.trim().replace(/\s+/g, ' ');
      if (!name) return;
      await done(name);
    });
}
function newFolderSheet(moveId) {
  nameSheet('New folder', '', 'Create', async name => {
    const f = await getFolders();
    if (!f.includes(name)) { f.push(name); await DB.put('kv', f, 'folders'); }
    if (moveId) { await setMeta(moveId, { folder: name }); msg(`Moved to ${name}.`); }
    else shelf = 'f:' + name;
    closeSheet(); renderLib();
  });
}
function renameFolderSheet(old) {
  nameSheet('Rename folder', old, 'Rename', async name => {
    const f = (await getFolders()).map(x => x === old ? name : x);
    await DB.put('kv', [...new Set(f)], 'folders');
    for (const b of await loadBooks()) { const m = await getMeta(b.id); if (m.folder === old) await setMeta(b.id, { folder: name }); }
    shelf = 'f:' + name; closeSheet(); renderLib();
  });
}
function delFolderSheet(name) {
  openSheet(`<h3>Delete the folder ${esc(name)}?</h3><p class="hint">The books in it stay in your library, just without a folder.</p><div class="btns"><button data-a="cancel">Cancel</button><button class="primary" data-a="ok" style="background:#e5484d">Delete folder</button></div>`,
    async a => {
      if (a === 'cancel') return closeSheet();
      if (a !== 'ok') return;
      await DB.put('kv', (await getFolders()).filter(x => x !== name), 'folders');
      for (const b of await loadBooks()) { const m = await getMeta(b.id); if (m.folder === name) await setMeta(b.id, { folder: null }); }
      shelf = 'all'; closeSheet(); renderLib();
    });
}

async function delSheet(id) {
  const b = await getBook(id); if (!b) return;
  const canRemote = b.parts.length && S.token && S.repo !== 'demo' && navigator.onLine;
  openSheet(`<h3>Delete ${esc(b.title)}?</h3><p class="hint">It leaves this phone. A copy stays on GitHub, so you can restore it from the bottom of the library.</p>` +
    `<button class="row danger" data-a="here">${ICON.trash}<span class="l">Delete from this phone</span></button>` +
    (canRemote ? `<button class="row danger" data-a="both">${ICON.trash}<span class="l">Delete here and on GitHub</span></button>` : '') +
    `<div class="sep"></div><button class="row" data-a="cancel"><svg></svg><span class="l">Cancel</span></button>`,
  async a => {
    if (a === 'cancel') return closeSheet();
    if (a !== 'here' && a !== 'both') return;
    closeSheet();
    if (cur && cur.b.id === id) { if (!$('npView').classList.contains('hide')) history.back(); unload(); }
    for (const it of b.items) {
      for (const f of it.files || []) await DB.del('files', it.id + '/' + f);
      await DB.del('items', it.id); await DB.del('kv', 'pos:' + it.id);
      await DB.put('kv', true, 'deleted:' + it.id);
    }
    await DB.put('kv', true, 'deleted:' + id);
    await DB.del('kv', 'bpos:' + id);
    await removeFromGroup(id);
    if ((await DB.get('kv', 'lastBook')) === id) await DB.del('kv', 'lastBook');
    renderLib();
    if (a === 'both') deleteRemote(b.parts).then(() => msg('Deleted from GitHub too.')).catch(err => msg('Deleted here. GitHub copy stayed: ' + err.message, true));
    else msg('Deleted from this phone.');
  });
}

async function deleteRemote(parts) {
  const ids = new Set(parts.map(p => p.id));
  for (const it of parts) for (const f of it.files) {
    const r = await gh(`contents/library/${it.id}/${f}`);
    if (!r.ok) continue;
    const { sha } = await r.json();
    await gh(`contents/library/${it.id}/${f}`, { method: 'DELETE', body: JSON.stringify({ message: `delete ${it.id}/${f}`, sha }) });
  }
  for (let k = 0; k < 4; k++) {
    const r = await gh('contents/library/index.json');
    if (!r.ok) return;
    const j = await r.json();
    const idx = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(j.content.replace(/\n/g, '')), c => c.charCodeAt(0))));
    idx.items = idx.items.filter(x => !ids.has(x.id));
    const body = JSON.stringify({ message: `remove ${[...ids].length} item(s) from index`, sha: j.sha, content: b64(new TextEncoder().encode(JSON.stringify(idx, null, 1))) });
    if ((await gh('contents/library/index.json', { method: 'PUT', body })).ok) return;
  }
}

// ---------- upload ----------
$('file').addEventListener('change', async e => {
  const files = [...e.target.files];
  e.target.value = '';
  if (!S.token) { msg('Add your GitHub token in Settings first.', true); return showSet(); }
  try { navigator.storage?.persist?.(); } catch (_) {}
  for (const f of files) {
    const base = f.name.replace(/\.pdf$/i, '');
    const slug = base.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'pdf';
    const id = new Date().toISOString().slice(0, 10) + '-' + slug + '-' + Math.random().toString(36).slice(2, 6);
    msg(`Uploading ${f.name}…`, true);
    try {
      const content = b64(await f.arrayBuffer());
      await gh(`contents/inbox/${id}.json`, { method: 'PUT', body: JSON.stringify({ message: `name for ${id}`, content: b64(new TextEncoder().encode(JSON.stringify({ title: base }))) }) });
      const r = await gh(`contents/inbox/${id}.pdf`, { method: 'PUT', body: JSON.stringify({ message: `upload ${f.name}`, content }) });
      if (!r.ok) throw new Error(`GitHub said ${r.status}`);
      await DB.put('items', { id, title: base, status: 'converting', uploadedAt: new Date().toISOString() });
      if (shelf.startsWith('f:')) await setMeta(id, { folder: shelf.slice(2) });
      msg('Uploaded. Converting now. Long books come in parts, and part 1 plays first while the rest finish.', true);
    } catch (err) { msg('Upload failed: ' + err.message, true); }
  }
  renderLib(); schedulePoll();
});

// ---------- sync ----------
let syncing = false;
async function sync(quiet) {
  if (syncing) return;
  if (!S.token && S.repo !== 'demo') { if (!quiet) msg('Add your GitHub token in Settings first.', true); return; }
  if (!navigator.onLine) { if (!quiet) msg('Offline. Your saved audio still plays.'); return; }
  syncing = true;
  try {
    const r = await raw('library/index.json');
    const idx = r ? await r.json() : { items: [] };
    idx.items.sort((x, y) => bookKey(x).localeCompare(bookKey(y)) || (x.part || 0) - (y.part || 0));
    // the book you are listening to comes first
    if (cur) idx.items.sort((x, y) => (bookKey(y) === cur.b.id) - (bookKey(x) === cur.b.id));
    const fr = await raw('library/failed.json');
    const failed = fr ? await fr.json() : {};
    const local = Object.fromEntries((await DB.all('items')).map(i => [i.id, i]));
    let got = 0, failedDl = '';
    const gone = [];
    for (const id of Object.keys(failed)) {
      if (local[id] && local[id].status === 'converting') { local[id].status = 'failed'; local[id].error = 'The converter could not read it.'; await DB.put('items', local[id]); }
    }
    for (const l of Object.values(local)) {
      if (l.status !== 'converting' || l.part) continue;
      const ps = idx.items.filter(x => x.book === l.id);
      if (!ps.length) continue;
      if (ps.length >= ps[0].parts) await DB.del('items', l.id);
      else { l.note = `${ps.length} of ${ps[0].parts} parts ready`; await DB.put('items', l); }
    }
    for (const it of idx.items) {
      const l = local[it.id];
      // parts saved by older versions lack the book fields: add them so they fold into one book
      if (l && it.book && (l.book !== it.book || l.part !== it.part || l.parts !== it.parts || l.title !== it.title)) {
        Object.assign(l, { book: it.book, part: it.part, parts: it.parts, title: it.title });
        await DB.put('items', l);
      }
      if (l && l.status === 'ready' && (!it.added || l.added === it.added)) continue;
      if (!l && (await DB.get('kv', 'deleted:' + it.id) || (it.book && await DB.get('kv', 'deleted:' + it.book)))) { gone.push({ id: it.id, book: it.book, title: it.title, duration: it.duration }); continue; }
      try { await download(it, l); got++; }
      catch (err) {
        const x = await DB.get('items', it.id);
        if (x) { x.added = l?.added; x.status = l?.tl ? 'ready' : 'converting'; x.note = 'download stopped, tap to retry'; if (l?.tl) x.tl = l.tl; await DB.put('items', x); }
        failedDl = err.message; continue;
      }
      if (cur && bookKey(it) === cur.b.id) await refreshCur(it.id);
    }
    await DB.put('kv', gone, 'gone');
    await applyServerGroups(idx.groups || []);
    const waiting = (await DB.all('items')).filter(i => i.status === 'converting');
    if (waiting.length) await runNote(waiting);
    if (failedDl) msg(failedDl + ' Tap the refresh button to try again.', true);
    else if (!quiet || got) msg(got ? `Saved ${got} new part${got > 1 ? 's' : ''} to this phone. Plays offline now.` : waiting.length ? 'Still converting. I will check again.' : 'All caught up.');
  } catch (err) { if (!quiet) msg(err.message, true); }
  syncing = false;
  renderLib(); schedulePoll();
}

async function runNote(waiting) {
  if (S.repo === 'demo') return;
  try {
    const r = await gh('actions/runs?per_page=1');
    if (!r.ok) return;
    const run = (await r.json()).workflow_runs?.[0];
    if (!run) return;
    const mins = Math.max(0, Math.round((Date.now() - new Date(run.run_started_at || run.created_at)) / 60000));
    const note = run.status === 'completed' ? (run.conclusion === 'success' ? 'finishing up' : 'the converter hit an error; delete it and upload again') :
      run.status === 'queued' ? 'waiting for a GitHub computer' : `converting for ${mins} min`;
    for (const w of waiting) { w.note = /parts ready/.test(w.note || '') ? w.note.replace(/ · .*/, '') + ' · ' + note : note; await DB.put('items', w); }
  } catch (_) {}
}

// Read a response body with progress, giving up if no bytes arrive for 30 s.
async function readWithProgress(resp, total, onPct, ctl) {
  if (!resp.body || !resp.body.getReader) return await resp.blob();
  const rd = resp.body.getReader(), parts = [];
  let got = 0, stall;
  const arm = () => { clearTimeout(stall); stall = setTimeout(() => ctl.abort(), 30000); };
  arm();
  for (;;) {
    const { done, value } = await rd.read();
    if (done) break;
    parts.push(value); got += value.length; arm();
    if (total) onPct(Math.min(99, Math.round(got / total * 100)));
  }
  clearTimeout(stall);
  return new Blob(parts, { type: resp.headers.get('content-type') || 'application/octet-stream' });
}

// Big files come from GitHub's raw file server (fast), falling back to the API. 3 tries.
async function fetchFile(path, onPct) {
  if (S.repo === 'demo') { const r = await raw(path); if (!r) throw new Error('Missing ' + path); return await r.blob(); }
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    const ctl = new AbortController();
    try {
      const meta = await gh('contents/' + path);
      if (meta.status === 404) throw new Error('Missing ' + path);
      const j = await meta.json();
      let resp;
      if (j.download_url) resp = await fetch(j.download_url, { signal: ctl.signal, cache: 'no-store' });
      if (!resp || !resp.ok) resp = await gh('contents/' + path, { accept: 'application/vnd.github.raw', signal: ctl.signal });
      if (!resp.ok) throw new Error(`GitHub said ${resp.status}`);
      return await readWithProgress(resp, j.size, onPct, ctl);
    } catch (e) { last = e; await new Promise(r => setTimeout(r, 1500)); }
  }
  throw new Error('Download kept failing: ' + (last?.message || 'network'));
}

async function download(it, local) {
  const base = { ...(local || {}), id: it.id, title: it.title, book: it.book, part: it.part, parts: it.parts, duration: it.duration, files: it.files, figures: it.figures || 0, missing: it.missing_images || 0, added: it.added, uploadedAt: local?.uploadedAt || it.added, status: 'downloading' };
  await DB.put('items', base); renderLib();
  const blobs = {}, name = bookTitle(it.title) + (it.parts > 1 ? `, part ${it.part}` : '');
  let tl = null;
  for (const f of it.files) {
    const label = f === 'audio.mp3' ? 'audio' : f === 'timeline.json' ? 'text' : 'diagram';
    msg(`Saving ${name}: ${label}…`, true);
    const b = await fetchFile(`library/${it.id}/${f}`, p => msg(`Saving ${name}: ${label} ${p}%`, true));
    if (f === 'timeline.json') tl = JSON.parse(await b.text());
    else blobs[f] = f.endsWith('.mp3') && b.type !== 'audio/mpeg' ? new Blob([b], { type: 'audio/mpeg' }) : b;
  }
  // write only once everything arrived, so a half download never replaces a good copy
  for (const [f, b] of Object.entries(blobs)) await DB.put('files', b, it.id + '/' + f);
  base.tl = tl; base.status = 'ready';
  delete base.note;
  await DB.put('items', base);
}

function schedulePoll() {
  clearTimeout(pollT);
  DB.all('items').then(list => {
    if (list.some(i => i.status === 'converting') && document.visibilityState === 'visible')
      pollT = setTimeout(() => sync(true), 30000);
  });
}
$('syncBtn').onclick = () => sync();
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sync(true); else savePos(); });
addEventListener('online', () => sync(true));

// ---------- player ----------
// cur = { b: book, part: item, ch: chapters }
let cur = null, urls = [];
let SENTS = [], sI = -1, browsing = false, autoScrolling = false, undoT = null;
let scrubbing = false, scrubFrom = 0;
// cur.want: where the audio should be, until the audio element shows it got there.
// iPhone Safari can ignore a jump (more so before the part has loaded), so every jump is checked.
const curT = () => cur && cur.want != null ? cur.want : (au.currentTime || 0);
const absNow = () => cur && cur.part ? offsetOf(cur.b, partNo(cur.part)) + curT() : 0;
let loadSeq = 0;
const total = () => cur ? Math.max(cur.b.est, 1) : 1;
const chIndex = a => { let i = 0; cur.ch.forEach((c, k) => { if (c.abs <= a + 0.5) i = k; }); return i; };

async function openBook(id, open, autoplay) {
  if (cur && cur.b.id === id && au.src) { if (open) openNp(); if (autoplay && au.paused) toggle(); return; }
  const b = await getBook(id);
  if (!b || !b.parts.length) return;
  savePos();
  const pos = await getPos(b), meta = await getMeta(id);
  let part = b.parts.find(p => partNo(p) === pos.p), t = pos.t || 0;
  if (!part) {  // the part you were on isn't on this phone right now: start at the closest one, keep your saved spot
    part = [...b.parts].reverse().find(p => partNo(p) < (pos.p || 1)) || b.parts[0]; t = 0;
    if (open || autoplay) msg(`Part ${pos.p} isn't on this phone yet. Tap the refresh button to get it. Your spot is kept.`, true);
  }
  if (meta.finished || (b.complete && partNo(part) === partNo(b.parts[b.parts.length - 1]) && t > part.duration - 3)) { part = b.parts[0]; t = 0; }
  if (open || autoplay) { await setMeta(id, { last: Date.now() }); DB.put('kv', id, 'lastBook'); }
  cur = { b, part: null, ch: chaptersOf(b), wasFinished: !!meta.finished, want: null, touched: false };
  await loadPart(part, t, autoplay);
  if (open) openNp();
  paintMini();
}

async function loadPart(part, t, autoplay) {
  const my = ++loadSeq;
  au.pause();
  const audio = await DB.get('files', part.id + '/audio.mp3');
  if (my !== loadSeq) return false;  // a newer tap won
  if (!audio) { msg('Audio missing on this phone. Tap the refresh button to download it again.', true); return false; }
  urls.forEach(URL.revokeObjectURL); urls = [];
  cur.part = part;
  // give the audio its type: without it iPhone Safari may not let you jump around in it
  const u = URL.createObjectURL(audio.type === 'audio/mpeg' ? audio : new Blob([audio], { type: 'audio/mpeg' })); urls.push(u); cur.url = u;
  t = t > 0 && t < part.duration - 1 ? t : 0;
  cur.want = t || null; cur.reloaded = false;
  await renderText(part);
  if (my !== loadSeq) return false;
  // #t= makes Safari start the part at the right time itself
  au.src = t ? `${u}#t=${t.toFixed(2)}` : u;
  au.dataset.autoplay = autoplay ? 1 : 0;
  if (autoplay) au.play().catch(() => {});
  au.playbackRate = au.defaultPlaybackRate = speed;
  paintNp(); paintTime();
  highlight(t, true);
  if (t) setTimeout(checkWant, 1500);
  setMediaMeta();
  return true;
}

async function renderText(part) {
  const segs = part.tl.segments || [], figUrl = {};
  for (const sg of segs) if (sg.type === 'figure') {
    const b = await DB.get('files', part.id + '/' + sg.src);
    if (b) { figUrl[sg.src] = URL.createObjectURL(b); urls.push(figUrl[sg.src]); }
  }
  const sentHtml = (sg, i) => (sg.sents && sg.sents.length ? sg.sents : [{ t: sg.text, a: sg.start, b: sg.end }])
    .map((x, k) => `<span class="s" data-i="${i}" data-k="${k}">${esc(x.t)}</span>`).join(' ');
  $('npText').innerHTML = (cur.b.total > 1 ? `<div class="partHead">Part ${partNo(part)} of ${cur.b.total}</div>` : '') + segs.map((sg, i) => {
    if (sg.type === 'heading') return `<h3 class="seg" data-i="${i}">${sentHtml(sg, i)}</h3>`;
    if (sg.type === 'figure') return `<figure class="seg" data-i="${i}"><span class="s" data-i="${i}" data-k="0"></span>${figUrl[sg.src] ? `<img src="${figUrl[sg.src]}" alt="${esc(sg.text || 'Diagram')}">` : ''}<figcaption>${esc(sg.text || 'Diagram')} <span class="pg">Page ${sg.page}</span></figcaption></figure>`;
    if (sg.type === 'code') return `<pre class="seg code" data-i="${i}">${(sg.sents || []).map((x, k) => `<span class="s" data-i="${i}" data-k="${k}">${esc(x.t)}</span>`).join('\n')}</pre>`;
    if (sg.type === 'gap') return `<p class="seg gap" data-i="${i}"><span class="s" data-i="${i}" data-k="0">An image was here in the original, but it did not print into the PDF.</span> <span class="pg">Page ${sg.page}</span></p>`;
    return `<p class="seg" data-i="${i}">${sentHtml(sg, i)}</p>`;
  }).join('');
  SENTS = [];
  $('npText').querySelectorAll('.s').forEach(el => {
    const sg = segs[+el.dataset.i], k = +el.dataset.k;
    const x = sg.sents && sg.sents[k] ? sg.sents[k] : { a: sg.start, b: sg.end };
    SENTS.push({ a: x.a, b: x.b, el, seg: el.closest('.seg') });
  });
  SENTS.sort((p, q) => p.a - q.a);
  sI = -1; browsing = false; $('backToCur').classList.add('hide');
}

// a new or re-converted part of the open book arrived
async function refreshCur(changedId) {
  const b = await getBook(cur.b.id);
  if (!b) return;
  const t = curT(), wasPlaying = !au.paused;
  cur.b = b; cur.ch = chaptersOf(b);
  const fresh = b.parts.find(p => p.id === cur.part.id);
  if (changedId === cur.part.id && fresh) await loadPart(fresh, t, wasPlaying);
  else if (fresh) cur.part = fresh;
  paintNp(); paintTime(); paintMini();
}

function unload() { au.pause(); au.removeAttribute('src'); au.load(); urls.forEach(URL.revokeObjectURL); urls = []; cur = null; SENTS = []; paintMini(); }

function applyWant() {
  if (!cur || cur.want == null || au.readyState < 1) return;
  const d = isFinite(au.duration) && au.duration ? au.duration : cur.part.duration;
  if (cur.want > d - 0.3) cur.want = Math.max(0, d - 0.3);
  if (Math.abs(au.currentTime - cur.want) < 1.5) { cur.want = null; return; }
  if (!au.seeking) { try { au.currentTime = cur.want; } catch (e) {} }
}
// if the jump still didn't land, reload the part starting at that time
function checkWant() {
  if (!cur || cur.want == null) return;
  if (au.readyState >= 1 && Math.abs(au.currentTime - cur.want) < 1.5) { cur.want = null; return; }
  if (au.readyState < 1 && au.paused) return;  // not loaded yet: it starts at the right time on play
  if (cur.reloaded) return applyWant();
  reloadAt(cur.want);
}
// iPhone and iPad (iPadOS says it's a Mac): an in-place jump in saved audio is often ignored there,
// while starting a part at a time works, so a jump restarts the part at the new time.
const IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) || /[?&]ios=1/.test(location.search);
function reloadAt(t) {
  const playing = !au.paused || +au.dataset.autoplay;
  cur.want = t; cur.reloaded = true;
  au.src = `${cur.url}#t=${t.toFixed(2)}`;
  au.dataset.autoplay = playing ? 1 : 0;
  if (playing) au.play().catch(() => {});
  setTimeout(applyWant, 800);
}
function seekIn(t) {
  if (IOS && cur.url) return reloadAt(t);
  cur.want = t; cur.reloaded = false;
  if (au.readyState >= 1) { try { au.currentTime = t; } catch (e) {} }
  setTimeout(checkWant, 600); setTimeout(checkWant, 1800);
}
async function seekAbs(a, keepBrowse) {
  if (!cur) return;
  cur.touched = true;
  a = Math.max(0, Math.min(total() - 0.2, a));
  const L = locate(cur.b, a);
  if (!L.part) { msg(`Part ${L.n} is still converting. It shows up here when it's ready.`); flashNote(`Part ${L.n} is still converting`); return; }
  if (!keepBrowse) { browsing = false; $('backToCur').classList.add('hide'); }
  if (L.part.id !== cur.part.id) { const wasPlaying = !au.paused || +au.dataset.autoplay; await loadPart(L.part, L.t, wasPlaying); }
  else { seekIn(Math.min(L.t, L.part.duration - 0.3)); paintTime(); highlight(L.t, true); }
  savePos();
}
const toggle = () => {
  if (!cur) return;
  cur.touched = true;
  if (au.paused) { applyWant(); au.play().catch(err => msg('Could not play: ' + err.message)); } else au.pause();
};

au.addEventListener('loadedmetadata', () => {
  applyWant();
  paintTime();
  if (+au.dataset.autoplay) { au.dataset.autoplay = 0; if (au.paused) au.play().catch(() => { paintPlay(); flashNote('Tap play to continue'); }); }
});
for (const ev of ['canplay', 'playing', 'seeked']) au.addEventListener(ev, applyWant);
au.onplay = () => { if (cur) cur.touched = true; au.dataset.autoplay = 0; paintPlay(); if (cur?.wasFinished) { cur.wasFinished = false; setMeta(cur.b.id, { finished: false }); } };
au.onpause = () => { paintPlay(); savePos(); };
au.onended = async () => {
  savePos();
  const n = partNo(cur.part), next = cur.b.parts.find(p => partNo(p) === n + 1);
  if (next) { await loadPart(next, 0, true); savePos(); return; }
  if (n < cur.b.total) { flashNote(`Part ${n + 1} is still converting. Open the app online later to get it.`); paintPlay(); return; }
  await setMeta(cur.b.id, { finished: true });
  flashNote('Finished'); paintPlay(); renderLib();
};
au.ontimeupdate = () => {
  if (!cur) return;
  if (cur.want != null) applyWant();
  if (!scrubbing) paintTime();
  highlight(curT());
  checkSleep();
  if (Date.now() - lastSave > 5000) savePos();
};

function savePos() {
  // opening a book never overwrites its saved spot; only playing or jumping does
  if (!cur || !cur.part || !au.src || !cur.touched) return;
  lastSave = Date.now();
  DB.put('kv', { p: partNo(cur.part), t: curT(), at: Date.now() }, 'bpos:' + cur.b.id);
}
addEventListener('pagehide', savePos);

// ---------- now playing UI ----------
let lastCh = -1;
function paintTime() {
  if (!cur) return;
  const a = absNow(), T = total(), f = Math.min(1, a / T);
  $('cur').textContent = fmt(a); $('left').textContent = '-' + fmt(T - a);
  $('heard').style.width = (f * 100) + '%';
  if (!scrubbing) $('seek').value = Math.round(f * 1000);
  const i = chIndex(a), next = cur.ch[i + 1];
  $('chapLeft').textContent = next ? `${fmt(next.abs - a)} left in chapter` : '';
  if (i !== lastCh) { lastCh = i; $('npChapter').textContent = cur.ch[i]?.title || ''; $('miniSub').textContent = cur.ch[i]?.title || ''; setMediaMeta(); }
  $('prevCh').disabled = false; $('nextCh').disabled = !cur.ch.slice(i + 1).some(c => !c.missing);
  $('miniBar').style.width = (f * 100) + '%';
  if ('mediaSession' in navigator && navigator.mediaSession.setPositionState) {
    try { navigator.mediaSession.setPositionState({ duration: T, playbackRate: au.playbackRate || 1, position: Math.min(a, T) }); } catch (_) {}
  }
}
function paintNp() {
  if (!cur) return;
  const b = cur.b;
  $('npCover').outerHTML = coverHtml(b.title, 'lg').replace('class="cover lg"', 'class="cover lg" id="npCover"');
  $('npTitle').textContent = b.title;
  lastCh = -1;
  const bits = [];
  if (b.total > 1) bits.push(`Part ${partNo(cur.part)} of ${b.total}`);
  if (!b.complete) bits.push(`${b.parts.length} of ${b.total} parts on this phone`);
  if (b.voice) bits.push(`${VOICES[b.voice] || b.voice} voice`);
  $('npPartNote').textContent = bits.join(' · ');
  $('miniCover').outerHTML = coverHtml(b.title, 'sm').replace('class="cover sm"', 'class="cover sm" id="miniCover"');
  $('miniTitle').textContent = b.title;
}
let noteT = null;
function flashNote(t) { $('npPartNote').textContent = t; $('miniSub').textContent = t; clearTimeout(noteT); noteT = setTimeout(() => { if (cur) { paintNp(); paintTime(); } }, 8000); }
function paintPlay() {
  const p = !au.paused;
  $('icPlay').classList.toggle('hide', p); $('icPause').classList.toggle('hide', !p);
  $('play').setAttribute('aria-label', p ? 'Pause' : 'Play');
  $('miniPlay').innerHTML = p ? ICON.pause : ICON.play;
  $('miniPlay').setAttribute('aria-label', p ? 'Pause' : 'Play');
}
function paintMini() {
  const show = !!cur && $('npView').classList.contains('hide') && $('setView').classList.contains('hide');
  $('mini').classList.toggle('hide', !show);
  document.body.classList.toggle('hasMini', show);
  if (cur) paintPlay();
}
function setMediaMeta() {
  if (!cur || !('mediaSession' in navigator)) return;
  const ch = cur.ch[chIndex(absNow())];
  try { navigator.mediaSession.metadata = new MediaMetadata({ title: cur.b.title, artist: ch?.title || 'Listen', album: 'Listen', artwork: [{ src: artwork(cur.b.title), sizes: '512x512', type: 'image/png' }] }); } catch (_) {}
}

function openNp() {
  $('npView').classList.remove('hide');
  document.documentElement.style.overflow = 'hidden';
  if (history.state?.np !== 1) history.pushState({ np: 1 }, '', '#play');
  paintMini(); paintNp(); paintTime(); paintPlay();
  if (!$('npText').classList.contains('hide')) highlight(curT(), true);
}
function closeNp() {
  $('npView').classList.add('hide');
  document.documentElement.style.overflow = '';
  $('backToCur').classList.add('hide'); $('undoScrub').classList.add('hide');
  paintMini(); renderLib();
}
$('npClose').onclick = () => { if (history.state?.np) history.back(); else closeNp(); };
$('mini').addEventListener('click', e => { if (e.target.closest('#miniPlay')) { e.stopPropagation(); return toggle(); } openNp(); });
$('mini').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target === $('mini')) openNp(); });
$('npMore').onclick = () => cur && bookSheet(cur.b.id);
$('npChapter').onclick = () => chapterSheet();
$('chapBtn').onclick = () => chapterSheet();
function setTab(t) {
  $('tabPlayer').classList.toggle('on', t === 'p'); $('tabText').classList.toggle('on', t === 't');
  $('tabPlayer').setAttribute('aria-selected', t === 'p'); $('tabText').setAttribute('aria-selected', t === 't');
  $('npPlayer').classList.toggle('hide', t !== 'p'); $('npText').classList.toggle('hide', t !== 't');
  DB.put('kv', t, 'tab');
  if (t === 't') { browsing = false; $('backToCur').classList.add('hide'); highlight(curT(), true); }
  else $('backToCur').classList.add('hide');
}
$('tabPlayer').onclick = () => setTab('p');
$('tabText').onclick = () => setTab('t');

$('play').onclick = toggle;
$('back15').onclick = () => seekAbs(absNow() - 15);
$('fwd30').onclick = () => seekAbs(absNow() + 30);
function prevChapter() {
  if (!cur) return;
  const a = absNow(); let i = chIndex(a);
  if (a - cur.ch[i].abs < 3 && i > 0) i--;
  while (i > 0 && cur.ch[i].missing) i--;
  seekAbs(cur.ch[i].abs + 0.01);
}
function nextChapter() {
  if (!cur) return;
  const i = chIndex(absNow()), n = cur.ch.slice(i + 1).find(c => !c.missing);
  if (n) seekAbs(n.abs + 0.01);
}
$('prevCh').onclick = prevChapter;
$('nextCh').onclick = nextChapter;

// a heading like "6.2 Example" is a section of the chapter above it
const isSection = c => /^\d+(\.\d+)+\s/.test(c.title);
function chapterSheet(openK) {
  if (!cur) return;
  const a = absNow(), i = chIndex(a);
  const ch = cur.ch, nested = ch.length > 12 && ch.some(isSection) && ch.some(c => !isSection(c));
  const parentOf = k => { while (k > 0 && nested && isSection(ch[k])) k--; return k; };
  const here = parentOf(i), open = openK == null ? here : openK;
  const row = (c, k, sub) => `<button class="row chRow${sub ? ' chSub' : ''}${k === i ? ' on' : ''}${k < i ? ' played' : ''}" data-a="c${k}"${c.missing ? ' disabled style="opacity:.45"' : ''}><span class="l">${esc(c.title)}</span><span class="r">${c.missing ? 'converting' : fmt(c.abs)}</span></button>`;
  let html = `<h3>Chapters</h3><p class="hint">${esc(cur.b.title)} · now at ${esc(ch[i]?.title || '')}</p>`;
  ch.forEach((c, k) => {
    if (nested && isSection(c)) { if (parentOf(k) === open) html += row(c, k, true); return; }
    const n = nested ? ch.slice(k + 1).findIndex(x => !isSection(x)) : 0;
    const subs = nested ? (n < 0 ? ch.length - k - 1 : n) : 0;
    html += `<div class="chLine${k === here ? ' here' : ''}">${row(c, k)}${subs ? `<button class="chMore" data-a="x${k}" aria-label="${k === open ? 'Hide' : 'Show'} ${subs} sections">${k === open ? '−' : subs}</button>` : ''}</div>`;
  });
  openSheet(html, a2 => {
    if (a2[0] === 'x') { const k = +a2.slice(1), top = $('sheet').scrollTop; chapterSheet(k === open ? -1 : k); $('sheet').scrollTop = top; return; }
    if (a2[0] !== 'c') return;
    const c = ch[+a2.slice(1)];
    if (c && !c.missing) { closeSheet(); seekAbs(c.abs + 0.01); }
  });
  if (openK == null) requestAnimationFrame(() => { const on = $('sheetBody').querySelector('.row.on') || $('sheetBody').querySelector('.here'); if (on) on.scrollIntoView({ block: 'center' }); });
}

// speed, 0.5x to 3x
let speed = 1;
const spLabel = v => v.toFixed(v % 1 && (v * 10) % 1 ? 2 : 1) + 'x';
function setSpeed(v) {
  speed = Math.round(Math.min(3, Math.max(0.5, v)) * 100) / 100;
  au.playbackRate = au.defaultPlaybackRate = speed;
  $('speed').textContent = spLabel(speed);
  $('speed').classList.toggle('on', speed !== 1);
  DB.put('kv', speed, 'speedv');
}
$('speed').onclick = () => {
  const P = [0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3];
  openSheet(`<h3>Speed</h3><div class="speedBig" id="spBig">${spLabel(speed)}</div><input type="range" min="0.5" max="3" step="0.05" value="${speed}" aria-label="Speed"><div class="presets">${P.map(p => `<button data-a="p${p}" class="${p === speed ? 'on' : ''}">${spLabel(p)}</button>`).join('')}</div>`,
    (a, t) => {
      if (a === 'input') setSpeed(+t.value);
      else if (a[0] === 'p') setSpeed(+a.slice(1));
      else return;
      $('spBig').textContent = spLabel(speed);
      $('sheetBody').querySelector('input[type=range]').value = speed;
      $('sheetBody').querySelectorAll('.presets button').forEach(b => b.classList.toggle('on', +b.dataset.a.slice(1) === speed));
    });
};

// sleep timer
let sleep = null, sleepTick = null;
function setSleep(s) {
  sleep = s; clearInterval(sleepTick);
  if (s) sleepTick = setInterval(paintSleep, 1000);
  paintSleep();
}
function paintSleep() {
  const l = $('sleepLbl');
  $('sleepBtn').classList.toggle('on', !!sleep);
  if (!sleep) { l.textContent = 'Sleep'; return; }
  if (sleep.chapter) { l.textContent = 'End of chapter'; return; }
  const left = (sleep.until - Date.now()) / 1000;
  l.textContent = fmt(left);
  if (left <= 0) checkSleep();
}
function checkSleep() {
  if (!sleep || !cur) return;
  const hit = sleep.chapter ? chIndex(absNow()) !== sleep.ch : Date.now() >= sleep.until;
  if (!hit) return;
  au.pause();
  if (sleep.chapter) { const c = cur.ch[sleep.ch + 1]; if (c) { seekIn(Math.max(0, c.abs - offsetOf(cur.b, partNo(cur.part)) + 0.01)); } }
  setSleep(null); savePos();
  flashNote('Sleep timer stopped it');
}
$('sleepBtn').onclick = () => {
  const opts = [5, 10, 15, 30, 45, 60];
  openSheet(`<h3>Sleep timer</h3><p class="hint">Pauses the book for you.</p>` +
    (sleep ? `<button class="row on" data-a="off">${ICON.check}<span class="l">Turn off</span><span class="r">${esc($('sleepLbl').textContent)}</span></button>` : '') +
    opts.map(m => `<button class="row" data-a="m${m}"><span class="l">${m} minutes</span></button>`).join('') +
    `<button class="row" data-a="ch"><span class="l">End of this chapter</span></button>`,
  a => {
    if (a === 'off') setSleep(null);
    else if (a === 'ch') setSleep({ chapter: true, ch: chIndex(absNow()) });
    else if (a[0] === 'm') setSleep({ until: Date.now() + +a.slice(1) * 60000 });
    else return;
    closeSheet();
  });
};

// scrubber across the whole book, with undo
$('seek').addEventListener('pointerdown', () => { scrubbing = true; scrubFrom = absNow(); });
$('seek').addEventListener('input', e => {
  if (!cur) return;
  if (!scrubbing) { scrubbing = true; scrubFrom = absNow(); }
  const a = e.target.value / 1000 * total();
  $('cur').textContent = fmt(a); $('heard').style.width = (e.target.value / 10) + '%';
  $('chapLeft').textContent = cur.ch[chIndex(a)]?.title || '';
});
$('seek').addEventListener('change', async e => {
  if (!cur) return;
  const a = e.target.value / 1000 * total();
  scrubbing = false;
  if (Math.abs(a - scrubFrom) > 20) {
    const back = scrubFrom;
    $('undoScrub').classList.remove('hide');
    $('undoScrub').onclick = () => { $('undoScrub').classList.add('hide'); seekAbs(back); };
    clearTimeout(undoT); undoT = setTimeout(() => $('undoScrub').classList.add('hide'), 10000);
  }
  await seekAbs(a);
  paintTime();
});

// read-along: tap a sentence to jump, scroll by hand to browse
$('npText').addEventListener('click', e => {
  const el = e.target.closest('.s') || e.target.closest('.seg')?.querySelector('.s');
  if (!el || !cur) return;
  const x = SENTS.find(z => z.el === el);
  if (!x) return;
  browsing = false; $('backToCur').classList.add('hide');
  cur.touched = true; seekIn(x.a + 0.01); highlight(x.a + 0.01, true); paintTime();
  if (au.paused) toggle();
});
const userScroll = () => { if (!autoScrolling && cur && !$('npText').classList.contains('hide')) { browsing = true; $('backToCur').classList.remove('hide'); } };
$('npText').addEventListener('touchmove', userScroll, { passive: true });
$('npText').addEventListener('wheel', userScroll, { passive: true });
$('backToCur').onclick = () => { browsing = false; $('backToCur').classList.add('hide'); highlight(curT(), true); };
const sentAt = t => { let i = -1; for (let k = 0; k < SENTS.length; k++) { if (SENTS[k].a <= t + 0.05) i = k; else break; } return i; };
function highlight(t, force) {
  if (!cur || !SENTS.length) return;
  const i = sentAt(t);
  if (i === sI && !force) return;
  if (sI >= 0 && SENTS[sI]) { SENTS[sI].el.classList.remove('on'); SENTS[sI].seg?.classList.remove('on'); }
  sI = i;
  if (i < 0) return;
  const x = SENTS[i];
  x.el.classList.add('on'); x.seg?.classList.add('on');
  if (!browsing && document.visibilityState === 'visible' && !$('npView').classList.contains('hide') && !$('npText').classList.contains('hide')) {
    autoScrolling = true;
    x.el.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    setTimeout(() => { autoScrolling = false; }, 700);
  }
}

// text size
let fs = 18;
const setFs = v => { fs = Math.max(14, Math.min(28, v)); document.documentElement.style.setProperty('--fs', fs + 'px'); DB.put('kv', fs, 'fs'); };

if ('mediaSession' in navigator) {
  const h = {
    play: () => au.play(), pause: () => au.pause(),
    seekbackward: () => seekAbs(absNow() - 15), seekforward: () => seekAbs(absNow() + 30),
    seekto: e => seekAbs(e.seekTime),
    previoustrack: prevChapter, nexttrack: nextChapter,
  };
  for (const k in h) { try { navigator.mediaSession.setActionHandler(k, h[k]); } catch (_) {} }
}

// ---------- settings + navigation ----------
function showSet() {
  $('libView').classList.add('hide'); $('setView').classList.remove('hide');
  if (history.state?.set !== 1) history.pushState({ set: 1 }, '', '#settings');
  paintMini(); storageNote();
}
function hideSet() { $('setView').classList.add('hide'); $('libView').classList.remove('hide'); paintMini(); renderLib(); }
$('setBtn').onclick = showSet;
$('setBack').onclick = () => { if (history.state?.set) history.back(); else hideSet(); };
addEventListener('popstate', () => {
  if (!$('sheet').classList.contains('hide')) closeSheet();
  if (!$('npView').classList.contains('hide')) { savePos(); closeNp(); }
  else if (!$('setView').classList.contains('hide')) hideSet();
  else if (openGroup && !history.state?.group) { openGroup = null; renderLib(); }
});
$('saveSet').onclick = async () => {
  S.token = $('token').value.trim(); S.repo = $('repo').value.trim() || S.repo;
  await DB.put('kv', S, 'settings');
  msg('Saved.'); if (history.state?.set) history.back(); else hideSet();
  sync();
};
async function storageNote() {
  let t = `App version ${APP_VERSION}.`;
  try { const e = await navigator.storage.estimate(); t += ` Using ${(e.usage / 1e6).toFixed(0)} MB on this phone.`; } catch (_) {}
  $('storage').textContent = t;
}

// ---------- updates ----------
// On every online launch, ask the server which version is live. If it is newer
// than this copy, drop the offline copy and reload once, so updates land right away.
async function checkVersion(regP) {
  if (!navigator.onLine) return;
  try {
    const r = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' });
    const live = (await r.json()).v;
    if (!(live > APP_VERSION) || sessionStorage.getItem('upd') == String(live)) return;
    sessionStorage.setItem('upd', String(live));
    while (!au.paused) await new Promise(res => setTimeout(res, 5000));
    msg('Updating the app…', true);
    const reg = await regP;
    try { await reg?.update(); } catch (_) {}
    for (const k of await caches.keys()) await caches.delete(k);
    location.reload();
  } catch (_) {}
}

// ---------- boot ----------
(async () => {
  const s = await DB.get('kv', 'settings');
  if (s) S = { ...S, ...s };
  const f = await DB.get('kv', 'fs'); if (f) setFs(f);
  setSpeed(+((await DB.get('kv', 'speedv')) || 1));
  shelf = (await DB.get('kv', 'shelf')) || 'all';
  if ((await DB.get('kv', 'tab')) === 't') setTab('t');
  $('token').value = S.token; $('repo').value = S.repo;
  if (location.hash) history.replaceState(null, '', location.pathname);
  await renderLib();
  const last = await DB.get('kv', 'lastBook');
  if (last) await openBook(last, false, false);
  if (!S.token && S.repo !== 'demo') msg('First time: tap the gear and add your GitHub token.', true);
  else sync(true);
  if ('serviceWorker' in navigator) {
    const reg = navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(r => { r.update().catch(() => {}); return r; }).catch(() => null);
    checkVersion(reg);
    let had = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && au.paused) location.reload(); had = true; });
    if (!navigator.serviceWorker.controller && navigator.onLine) msg('Saving the app for offline. Close it and open it again once, then it works with no signal.', true);
  }
})();
}
