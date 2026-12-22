// Listen: PDF -> audio library. Upload goes to a private GitHub repo where an
// Actions job converts it; finished audio is pulled onto the phone and plays offline.
{
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = s => { s = Math.max(0, Math.floor(s || 0)); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`; };
const au = $('au');
let S = { token: '', repo: 'Seaw24/pdf-listen-data' };
let cur = null, urls = [], pollT = null, lastSave = 0;
const APP_VERSION = 9;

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

// ---------- library ----------
// newest first; parts of one book stay together, part 1 at the top
const sortKey = i => (i.book ? i.added : (i.uploadedAt || i.added)) || '';
async function items() { return (await DB.all('items')).sort((a, b) => sortKey(b).localeCompare(sortKey(a)) || (a.part || 0) - (b.part || 0)); }

async function renderGone() {
  const g = ((await DB.get('kv', 'gone')) || []).filter(x => x && x.id);
  $('gone').classList.toggle('hide', !g.length);
  $('goneList').innerHTML = g.map(x => `<li><div class="info"><div class="t">${esc(x.title)}</div><div class="m">${Math.round((x.duration || 0) / 60)} min</div></div><button class="restore" data-restore="${esc(x.id)}">Restore</button></li>`).join('');
}
$('goneList').addEventListener('click', async e => {
  const b = e.target.closest('[data-restore]');
  if (!b) return;
  const id = b.dataset.restore;
  await DB.del('kv', 'deleted:' + id);
  const g = ((await DB.get('kv', 'gone')) || []).filter(x => x.id !== id);
  await DB.put('kv', g, 'gone');
  b.disabled = true; b.textContent = 'Restoring…';
  msg('Restoring to this phone…', true);
  while (syncing) await new Promise(r => setTimeout(r, 300));
  await sync();
});

async function renderLib() {
  renderGone();
  const list = await items();
  const pos = {};
  for (const it of list) pos[it.id] = (await DB.get('kv', 'pos:' + it.id)) || {};
  $('empty').classList.toggle('hide', list.length > 0);
  $('lib').innerHTML = list.map(it => {
    let meta, pct = 0;
    if (it.status === 'ready') {
      pct = it.duration ? Math.min(100, Math.round((pos[it.id].t || 0) / it.duration * 100)) : 0;
      const vn = { am_michael: 'Michael', af_heart: 'Heart' }[it.tl?.voice] || it.tl?.voice || '';
      meta = `${Math.round(it.duration / 60)} min${vn ? ' · ' + esc(vn) + ' voice' : ''} · ${pct >= 98 ? 'finished' : pct ? pct + '% listened' : 'not started'}` +
        (it.figures ? ` · ${it.figures} diagram${it.figures > 1 ? 's' : ''}` : '') +
        (it.missing ? ` · ${it.missing} image${it.missing > 1 ? 's' : ''} missing from PDF` : '');
    } else if (it.status === 'failed') meta = `<span class="badge">Failed</span> ${esc(it.error || '')}`;
    else if (it.status === 'downloading') meta = '<span class="badge">Saving to phone…</span>';
    else meta = `<span class="badge">Converting…</span> ${esc(it.note || '')}`;
    return `<li data-id="${esc(it.id)}"><div class="info"><div class="t">${esc(it.title)}</div><div class="m">${meta}</div>` +
      (it.status === 'ready' ? `<div class="prog"><i style="width:${pct}%"></i></div>` : '') +
      `</div><button class="del" data-del="${esc(it.id)}" aria-label="Delete ${esc(it.title)}">Delete</button></li>`;
  }).join('');
}

$('lib').addEventListener('click', async e => {
  const d = e.target.closest('[data-del]');
  if (d) return remove(d.dataset.del);
  const li = e.target.closest('li');
  if (!li) return;
  const it = await DB.get('items', li.dataset.id);
  if (it && it.status === 'ready') openItem(it.id);
  else if (it && it.status === 'failed') msg('That PDF failed to convert. Delete it and try again.');
  else sync();
});

async function remove(id) {
  const it = await DB.get('items', id);
  if (!it || !confirm(`Delete "${it.title}" from this phone?`)) return;
  const remote = it.status === 'ready' && S.token && navigator.onLine && confirm('Also delete it from GitHub? (Cancel keeps a copy there.)');
  for (const f of it.files || []) await DB.del('files', id + '/' + f);
  await DB.del('items', id);
  await DB.del('kv', 'pos:' + id);
  await DB.put('kv', true, 'deleted:' + id);
  renderLib();
  if (remote) deleteRemote(it).then(() => msg('Deleted from GitHub too.')).catch(err => msg('Deleted here. GitHub copy stayed: ' + err.message, true));
}

async function deleteRemote(it) {
  for (const f of it.files) {
    const r = await gh(`contents/library/${it.id}/${f}`);
    if (!r.ok) continue;
    const { sha } = await r.json();
    await gh(`contents/library/${it.id}/${f}`, { method: 'DELETE', body: JSON.stringify({ message: `delete ${it.id}/${f}`, sha }) });
  }
  for (let k = 0; k < 3; k++) {
    const r = await gh('contents/library/index.json');
    if (!r.ok) return;
    const j = await r.json();
    const idx = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(j.content.replace(/\n/g, '')), c => c.charCodeAt(0))));
    idx.items = idx.items.filter(x => x.id !== it.id);
    const body = JSON.stringify({ message: `remove ${it.id} from index`, sha: j.sha, content: b64(new TextEncoder().encode(JSON.stringify(idx, null, 1))) });
    const p = await gh('contents/library/index.json', { method: 'PUT', body });
    if (p.ok) return;
  }
}

// ---------- upload ----------
$('file').addEventListener('change', async e => {
  const files = [...e.target.files];
  e.target.value = '';
  if (!S.token) { msg('Add your GitHub token in Settings first.', true); return show('set'); }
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
      msg(`Uploaded. Converting now. You can lock your phone; open the app later to save it for offline.`, true);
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
    const fr = await raw('library/failed.json');
    const failed = fr ? await fr.json() : {};
    const local = Object.fromEntries((await items()).map(i => [i.id, i]));
    let got = 0;
    const gone = [];
    let failedDl = '';
    for (const [id, f] of Object.entries(failed)) {
      if (local[id] && local[id].status === 'converting') { local[id].status = 'failed'; local[id].error = 'The converter could not read it.'; await DB.put('items', local[id]); }
    }
    // a book uploaded as one PDF comes back as parts: show progress on its upload row
    for (const l of Object.values(local)) {
      if (l.status !== 'converting') continue;
      const ps = idx.items.filter(x => x.book === l.id);
      if (!ps.length) continue;
      if (ps.length >= ps[0].parts) await DB.del('items', l.id);
      else { l.note = `${ps.length} of ${ps[0].parts} parts ready, keep listening while the rest convert`; l.added = ps[0].added; await DB.put('items', l); }
    }
    for (const it of idx.items) {
      const l = local[it.id];
      if (l && l.status === 'ready' && (!it.added || l.added === it.added)) continue;
      if (!l && await DB.get('kv', 'deleted:' + it.id)) { gone.push({ id: it.id, title: it.title, duration: it.duration }); continue; }
      try { await download(it, l); got++; }
      catch (err) {
        const x = await DB.get('items', it.id);
        if (x) { x.added = l?.added; x.status = l?.tl ? 'ready' : 'converting'; x.note = 'download stopped, tap to retry'; if (l?.tl) x.tl = l.tl; await DB.put('items', x); }
        failedDl = err.message; continue;
      }
      if (cur && cur.id === it.id) { const wasOpen = !$('playView').classList.contains('hide'); cleanup(); if (wasOpen) openItem(it.id); }
    }
    await DB.put('kv', gone, 'gone');
    const waiting = (await items()).filter(i => i.status === 'converting');
    if (waiting.length) await runNote(waiting);
    if (failedDl) msg(failedDl + ' Tap "Check for new audio" to try again.', true);
    else if (!quiet || got) msg(got ? `Saved ${got} new audio to this phone. Plays offline now.` : waiting.length ? 'Still converting. I will check again.' : 'All caught up.');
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
    const note = run.status === 'completed' ? (run.conclusion === 'success' ? 'finishing up' : 'converter hit an error, retrying won\u2019t help; delete and re-upload') :
      run.status === 'queued' ? 'waiting for a GitHub runner' : `running for ${mins} min`;
    for (const w of waiting) { w.note = note; await DB.put('items', w); }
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

// Big files: GitHub's raw file server (fast CDN, short-lived link from the API),
// falling back to the API's raw endpoint. Retries up to 3 times.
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
  const blobs = {};
  for (const f of it.files) {
    const label = f === 'audio.mp3' ? 'audio' : f === 'timeline.json' ? 'text' : 'diagram';
    msg(`Saving "${it.title}": ${label}…`, true);
    const b = await fetchFile(`library/${it.id}/${f}`, p => msg(`Saving "${it.title}": ${label} ${p}%`, true));
    if (f === 'timeline.json') base.tl = JSON.parse(await b.text());
    else blobs[f] = b;
  }
  // write everything only once all files arrived, so a half download never replaces a good copy
  for (const [f, b] of Object.entries(blobs)) await DB.put('files', b, it.id + '/' + f);
  base.status = 'ready';
  delete base.note;
  await DB.put('items', base);
}

function schedulePoll() {
  clearTimeout(pollT);
  items().then(list => {
    if (list.some(i => i.status === 'converting') && document.visibilityState === 'visible')
      pollT = setTimeout(() => sync(true), 30000);
  });
}
$('syncBtn').onclick = () => sync();
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { sync(true); } else savePos(); });
addEventListener('online', () => sync(true));

// ---------- player ----------
// Read-along player. Ideas from OpenReader (MIT, Richard Roberson): sentence
// highlight, follow-or-browse with a "back to current" chip, sentence skip,
// top-edge scrubber with undo, 0.5x-3x speed panel, Media Session controls.
let SENTS = [];   // flat list: {a, b, el, seg}
let sI = -1, browsing = false, autoScrolling = false, undoT = null;

async function openItem(id) {
  const it = await DB.get('items', id);
  if (!it || !it.tl) return;
  if (cur && cur.id === id && au.src) { $('topTitle').textContent = it.title; show('play'); history.pushState({ play: id }, '', '#play'); return; }
  cleanup();
  cur = it;
  const audio = await DB.get('files', id + '/audio.mp3');
  if (!audio) { msg('Audio file missing on this phone. Delete it and check for new audio again.', true); return; }
  const u = URL.createObjectURL(audio); urls.push(u);
  const segs = it.tl.segments;
  const figUrl = {};
  for (const sg of segs) if (sg.type === 'figure') {
    const b = await DB.get('files', id + '/' + sg.src);
    if (b) { figUrl[sg.src] = URL.createObjectURL(b); urls.push(figUrl[sg.src]); }
  }
  const sentHtml = (sg, i) => (sg.sents && sg.sents.length ? sg.sents : [{ t: sg.text, a: sg.start, b: sg.end }])
    .map((x, k) => `<span class="s" data-i="${i}" data-k="${k}">${esc(x.t)}</span>`).join(' ');
  $('text').innerHTML = segs.map((sg, i) => {
    if (sg.type === 'heading') return `<h3 class="seg" data-i="${i}">${sentHtml(sg, i)}</h3>`;
    if (sg.type === 'figure') return `<figure class="seg" data-i="${i}"><span class="s" data-i="${i}" data-k="0"></span>${figUrl[sg.src] ? `<img src="${figUrl[sg.src]}" alt="${esc(sg.text || 'Diagram')}">` : ''}<figcaption>${esc(sg.text || 'Diagram')} <span class="pg">Page ${sg.page}</span></figcaption></figure>`;
    if (sg.type === 'gap') return `<p class="seg gap" data-i="${i}"><span class="s" data-i="${i}" data-k="0">An image was here in the original, but it did not print into the PDF.</span> <span class="pg">Page ${sg.page}</span></p>`;
    return `<p class="seg" data-i="${i}">${sentHtml(sg, i)}</p>`;
  }).join('');
  SENTS = [];
  $('text').querySelectorAll('.s').forEach(el => {
    const sg = segs[+el.dataset.i], k = +el.dataset.k;
    const x = sg.sents && sg.sents[k] ? sg.sents[k] : { a: sg.start, b: sg.end };
    SENTS.push({ a: x.a, b: x.b, el, seg: el.closest('.seg') });
  });
  SENTS.sort((p, q) => p.a - q.a);
  sI = -1; browsing = false; $('backToCur').classList.add('hide');
  const p = (await DB.get('kv', 'pos:' + id)) || {};
  const sp = +((await DB.get('kv', 'speedv')) || 1);
  au.src = u;
  au.dataset.resume = p.t && p.t < it.duration - 5 ? p.t : 0;
  setSpeed(sp);
  $('topTitle').textContent = it.title;
  show('play');
  history.pushState({ play: id }, '', '#play');
  if ('mediaSession' in navigator) navigator.mediaSession.metadata = new MediaMetadata({ title: it.title, artist: 'Listen', artwork: [{ src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' }] });
  paintTime(+au.dataset.resume);
  highlight(+au.dataset.resume, true);
}
function cleanup() { au.pause(); urls.forEach(URL.revokeObjectURL); urls = []; cur = null; SENTS = []; }

const dur = () => au.duration || cur?.duration || 1;
function paintTime(t) {
  $('cur').textContent = fmt(t); $('dur').textContent = '-' + fmt(Math.max(0, dur() - t));
  const f = Math.min(1, t / dur());
  $('heard').style.width = (f * 100) + '%';
  if (!scrubbing) $('seek').value = Math.round(f * 1000);
}
au.addEventListener('loadedmetadata', () => {
  const r = +au.dataset.resume; if (r) { au.currentTime = r; au.dataset.resume = 0; }
  paintTime(au.currentTime);
});
const toggle = () => { if (au.paused) au.play().catch(err => msg('Could not play: ' + err.message)); else au.pause(); };
const seekTo = t => { au.currentTime = Math.max(0, Math.min(dur() - 0.1, t)); paintTime(au.currentTime); highlight(au.currentTime, true); };
$('play').onclick = toggle;
$('back15').onclick = () => seekTo(au.currentTime - 15);
$('fwd30').onclick = () => seekTo(au.currentTime + 30);
const sentAt = t => { let i = -1; for (let k = 0; k < SENTS.length; k++) { if (SENTS[k].a <= t + 0.05) i = k; else break; } return i; };
function skipSent(d) {
  if (!SENTS.length) return;
  let i = sentAt(au.currentTime);
  // going back within the first second of a sentence moves to the one before
  if (d < 0 && i >= 0 && au.currentTime - SENTS[i].a > 1) d = 0;
  i = Math.max(0, Math.min(SENTS.length - 1, i + d));
  browsing = false; $('backToCur').classList.add('hide');
  seekTo(SENTS[i].a + 0.01);
}
$('prevS').onclick = () => skipSent(-1);
$('nextS').onclick = () => skipSent(1);

// speed panel, 0.5x to 3x in 0.1 steps
function setSpeed(v) {
  v = Math.round(Math.min(3, Math.max(0.5, v)) * 100) / 100;
  au.playbackRate = au.defaultPlaybackRate = v;
  $('speed').textContent = $('speedVal').textContent = v.toFixed(v % 1 && (v * 10) % 1 ? 2 : 1) + 'x';
  $('speedRange').value = v;
  document.querySelectorAll('.presets button').forEach(b => b.classList.toggle('on', +b.dataset.sp === v));
}
$('speed').onclick = () => { const p = $('speedPanel'); p.classList.toggle('hide'); $('speed').setAttribute('aria-expanded', !p.classList.contains('hide')); };
$('speedRange').oninput = e => { setSpeed(+e.target.value); DB.put('kv', au.playbackRate, 'speedv'); };
document.querySelector('.presets').onclick = e => { const b = e.target.closest('button'); if (!b) return; setSpeed(+b.dataset.sp); DB.put('kv', au.playbackRate, 'speedv'); };

// text size
let fs = 18;
const setFs = v => { fs = Math.max(14, Math.min(28, v)); document.documentElement.style.setProperty('--fs', fs + 'px'); DB.put('kv', fs, 'fs'); };
$('txtSm').onclick = () => setFs(fs - 2);
$('txtLg').onclick = () => setFs(fs + 2);

// scrubber with undo
let scrubbing = false, scrubFrom = 0;
$('seek').addEventListener('pointerdown', () => { scrubbing = true; scrubFrom = au.currentTime; });
$('seek').addEventListener('input', e => { if (!scrubbing) { scrubbing = true; scrubFrom = au.currentTime; } const t = e.target.value / 1000 * dur(); $('cur').textContent = fmt(t); $('heard').style.width = (e.target.value / 10) + '%'; });
$('seek').addEventListener('change', e => {
  scrubbing = false;
  const t = e.target.value / 1000 * dur();
  if (Math.abs(t - scrubFrom) > 20) {
    const back = scrubFrom;
    $('undoScrub').classList.remove('hide');
    $('undoScrub').onclick = () => { $('undoScrub').classList.add('hide'); browsing = false; seekTo(back); };
    clearTimeout(undoT); undoT = setTimeout(() => $('undoScrub').classList.add('hide'), 10000);
  }
  browsing = false; $('backToCur').classList.add('hide');
  seekTo(t);
});

// tap a sentence to jump there
$('text').addEventListener('click', e => {
  const el = e.target.closest('.s') || e.target.closest('.seg')?.querySelector('.s');
  if (!el || !cur) return;
  const x = SENTS.find(z => z.el === el);
  if (!x) return;
  browsing = false; $('backToCur').classList.add('hide');
  seekTo(x.a + 0.01);
  if (au.paused) toggle();
});

// follow or browse: scrolling by hand stops auto-scroll until you tap the chip
const userScroll = () => { if (!autoScrolling && cur && !$('playView').classList.contains('hide')) { browsing = true; $('backToCur').classList.remove('hide'); } };
addEventListener('touchmove', userScroll, { passive: true });
addEventListener('wheel', userScroll, { passive: true });
$('backToCur').onclick = () => { browsing = false; $('backToCur').classList.add('hide'); highlight(au.currentTime, true); };

au.onplay = () => { $('icPlay').classList.add('hide'); $('icPause').classList.remove('hide'); $('play').setAttribute('aria-label', 'Pause'); };
au.onpause = () => { $('icPause').classList.add('hide'); $('icPlay').classList.remove('hide'); $('play').setAttribute('aria-label', 'Play'); savePos(); };
au.onended = () => savePos();
au.ontimeupdate = () => {
  const t = au.currentTime;
  if (!scrubbing) paintTime(t);
  highlight(t);
  if (Date.now() - lastSave > 5000) savePos();
  if ('mediaSession' in navigator && navigator.mediaSession.setPositionState && au.duration) {
    try { navigator.mediaSession.setPositionState({ duration: au.duration, playbackRate: au.playbackRate, position: Math.min(t, au.duration) }); } catch (_) {}
  }
};
function highlight(t, force) {
  if (!cur || !SENTS.length) return;
  const i = sentAt(t);
  if (i === sI && !force) return;
  if (sI >= 0 && SENTS[sI]) { SENTS[sI].el.classList.remove('on'); SENTS[sI].seg?.classList.remove('on'); }
  sI = i;
  if (i < 0) return;
  const x = SENTS[i];
  x.el.classList.add('on'); x.seg?.classList.add('on');
  $('now').textContent = x.el.textContent || (x.seg?.querySelector('figcaption')?.textContent ?? '');
  if (!browsing && document.visibilityState === 'visible' && !$('playView').classList.contains('hide')) {
    autoScrolling = true;
    x.el.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    setTimeout(() => { autoScrolling = false; }, 700);
  }
}
function savePos() {
  if (!cur || !au.src) return;
  lastSave = Date.now();
  DB.put('kv', { t: au.currentTime, at: Date.now() }, 'pos:' + cur.id);
}
addEventListener('pagehide', savePos);

if ('mediaSession' in navigator) {
  const h = {
    play: () => au.play(), pause: () => au.pause(),
    seekbackward: () => seekTo(au.currentTime - 15), seekforward: () => seekTo(au.currentTime + 30),
    seekto: e => seekTo(e.seekTime),
    previoustrack: () => skipSent(-1), nexttrack: () => skipSent(1),
  };
  for (const k in h) { try { navigator.mediaSession.setActionHandler(k, h[k]); } catch (_) {} }
}

// ---------- views ----------
function show(v) {
  $('libView').classList.toggle('hide', v !== 'lib');
  $('playView').classList.toggle('hide', v !== 'play');
  $('setView').classList.toggle('hide', v !== 'set');
  $('dock').classList.toggle('hide', v !== 'play');
  if (v !== 'play') { $('backToCur').classList.add('hide'); $('undoScrub').classList.add('hide'); }
  $('backBtn').classList.toggle('hide', v === 'lib');
  if (v !== 'play') $('topTitle').textContent = v === 'set' ? 'Settings' : 'Listen';
  if (v === 'lib') renderLib();
  if (v === 'set') storageNote();
}
$('backBtn').onclick = () => { if (history.state?.play) history.back(); else show('lib'); };
addEventListener('popstate', () => { savePos(); show('lib'); });
$('setBtn').onclick = () => show('set');
$('saveSet').onclick = async () => {
  S.token = $('token').value.trim(); S.repo = $('repo').value.trim() || S.repo;
  await DB.put('kv', S, 'settings');
  msg('Saved.'); show('lib'); sync();
};
async function storageNote() {
  let t = `App version ${APP_VERSION}.`;
  try { const e = await navigator.storage.estimate(); t += ` Using ${(e.usage / 1e6).toFixed(0)} MB on this phone.`; } catch (_) {}
  $('storage').textContent = t;
}

// ---------- boot ----------
(async () => {
  const s = await DB.get('kv', 'settings');
  if (s) S = { ...S, ...s };
  const f = await DB.get('kv', 'fs'); if (f) setFs(f);
  $('token').value = S.token; $('repo').value = S.repo;
  show('lib');
  if (!S.token) msg('First time: tap the gear and add your GitHub token.', true);
  else sync(true);
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').then(r => r.update()).catch(() => {});
    let had = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && au.paused) location.reload(); had = true; });
    if (!navigator.serviceWorker.controller && navigator.onLine) msg('Saving the app for offline. Close it and open it again once, then it works with no signal.', true);
  }
})();
}
