/* Drafts Desk posts - the pipeline screens for long AND short posts. Loaded before the main script, runs after it,
   shares its globals (S, esc, $, gh, raw, put, toast, render, snip, copy, loadDoc, mdHtml, go, DD). */

const b64d = b => decodeURIComponent(escape(atob(String(b).replace(/\s/g, ''))));
const enc = p => encodeURI(p);

async function listDirs(dir){
  const r = await gh('/contents/' + enc(dir));
  if(r.status === 404) return [];
  if(!r.ok) throw new Error(dir + ' ' + r.status);
  const j = await r.json();
  return Array.isArray(j) ? j : [];
}
async function getJson(path){ const r = await gh('/contents/' + enc(path)); return r.ok ? r.json() : null; }

/** read a text file into S.docs, treating a missing file as empty when okMissing */
async function ensureDoc(path, okMissing){
  if(S.docs[path] !== undefined) return;
  S.docs[path] = null;
  try{ S.docs[path] = await raw(path); }
  catch(e){ S.docs[path] = (okMissing && /404/.test(String(e.message))) ? '' : 'Could not load this file (' + e.message + ').'; }
  render();
}

/* ---------- loading ---------- */
async function loadPosts(){
  try{ S.pipe = JSON.parse(await raw('pipeline.json')); }catch(e){ if(!S.pipe) S.pipe = null; }
  const dirs = (await listDirs('drafts')).filter(d => d.type === 'dir').map(d => d.name);
  const sts = await Promise.all(dirs.map(n => raw('drafts/' + n + '/status.json').then(t => JSON.parse(t)).catch(() => null)));
  const old = S.pp || {}; S.pp = {};
  sts.forEach(st => {
    if(!st || !st.slug) return;
    S.pp[st.slug] = st;
    if(!old[st.slug] || old[st.slug].updated !== st.updated) invalidate(st.slug);
    const pn = S.pending[st.slug]; if(pn && !pn.del && pn.u !== st.updated) delete S.pending[st.slug];
  });
  Object.keys(S.pending).forEach(k => {
    const pn = S.pending[k];
    if(Date.now() - pn.t > 240000 || (pn.del && !S.pp[k])) delete S.pending[k];
  });
  await loadScout();
  if(S.reader && S.reader.type === 'post') await loadFiles(S.reader.slug);
}
/** the short-post topic scout is not tied to any post, its state lives in scouts/ */
async function loadScout(){
  S.scout = await raw('scouts/short-status.json').then(x => JSON.parse(x)).catch(() => null);
  S.scoutTopics = S.scout ? await raw('scouts/short-topics.md').catch(() => '') : '';
  const pn = S.pending['scout-short'];
  if(pn && S.scout && S.scout.updated !== pn.u) delete S.pending['scout-short'];
}
function invalidate(slug){
  Object.keys(S.docs).forEach(k => { if(k.indexOf('drafts/' + slug + '/') === 0) delete S.docs[k]; });
  delete S.files[slug];
}
async function loadFiles(slug){
  if(S.files[slug]) return;
  try{
    const [a, b] = await Promise.all([listDirs('drafts/' + slug + '/_source'), listDirs('drafts/' + slug)]);
    S.files[slug] = {src: new Set(a.map(f => f.name)), docx: new Set(b.filter(f => /\.docx$/.test(f.name)).map(f => f.name))};
  }catch(e){ S.files[slug] = {src: new Set(), docx: new Set()}; }
}

/* ---------- helpers ---------- */
const stepInfo = p => { const ss = S.pipe.tracks[p.track].steps; return {ss, cur: ss.find(s => s.id === p.step) || ss[0], track: S.pipe.tracks[p.track].label}; };
function pstate(p){
  const pn = S.pending[p.slug];
  if(pn && pn.del) return 'deleting';
  return (pn && pn.u === p.updated) ? 'queued' : p.state;
}
const schip = (st, p) => { let [l, c] = DD.POST_STATE[st] || [st, '']; if(st === 'done' && p && p.track === 'short') l = 'Posted'; return '<span class="chip ' + c + '">' + esc(l) + '</span>'; };
const anyRunning = () => Object.values(S.pp || {}).some(p => p.state === 'running') || Object.keys(S.pending).length > 0 || !!(S.scout && S.scout.state === 'running');
const kindOf = p => p.track === 'short' ? 'short' : 'long';
const needsYou = kind => Object.values(S.pp || {}).filter(p => (!kind || kindOf(p) === kind) && ['waiting', 'ready', 'error'].includes(pstate(p))).length;
const bufKey = (slug, n) => slug + '|' + n;
function ta(slug, name, init, ph, big){
  return '<textarea class="' + (big ? 'big' : '') + '" data-buf="' + esc(bufKey(slug, name)) + '" data-init="' + esc(init || '') + '" placeholder="' + esc(ph || '') + '"></textarea>';
}
const bval = (slug, name, init) => { const k = bufKey(slug, name); return S.buf[k] !== undefined ? S.buf[k] : (init || ''); };
const docOf = (slug, f) => S.docs['drafts/' + slug + '/_source/' + f];
const back = '<div class="row" style="margin-bottom:10px"><button class="btn sm ghost" onclick="history.back()">&larr; Back</button></div>';

/* ---------- commands ---------- */
function cmdName(slug, action){
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return 'commands/' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + '-' + slug + '-' + action + '.json';
}
async function sendCmd(slug, action, params, msg){
  try{
    await put(cmdName(slug, action), JSON.stringify({slug, action, params: params || {}, handled: false, ts: new Date().toISOString()}, null, 2) + '\n', action + ' ' + slug);
    const p = S.pp[slug], pr = params || {};
    S.pending[slug] = {u: p ? p.updated : 'new', t: Date.now(), title: pr.title || '', kind: pr.track === 'short' ? 'short' : (pr.kind === 'scout' ? 'scout' : 'long'), del: action === 'delete'};
    S.pollUntil = Date.now() + 150000;
    toast(msg || 'Sent. Claude is on it, you will get a notification.', 4200);
    render();
    return true;
  }catch(e){ toast('Could not send: ' + e.message, 4200); return false; }
}
const noteOf = slug => (S.buf[bufKey(slug, 'note')] || '').trim();
async function runStep(slug){ const n = noteOf(slug); delete S.buf[bufKey(slug, 'note')]; await sendCmd(slug, 'run', {note: n}); }
async function redoStep(slug, step, label){
  const n = noteOf(slug);
  delete S.buf[bufKey(slug, 'note')];
  await sendCmd(slug, 'redo', {step, note: n}, label || 'Sent. Claude is redoing it.');
}
async function completeStep(slug, params, msg){ await sendCmd(slug, 'complete', params || {}, msg || 'Done. Moving to the next step.'); }

/* ---------- delete (long press on a card, or the button inside a post) ---------- */
async function confirmDelete(slug){
  const p = S.pp[slug]; if(!p) return;
  if(S.askDel && Date.now() - S.askDel < 2500) return;
  S.askDel = Date.now();
  if(p.state === 'done'){ toast('Published posts cannot be deleted here'); return; }
  if(await askConfirm('Delete "' + snip(p.title || slug, 60) + '"?\n\nThis removes the draft and all its files. It cannot be undone.', 'Delete')) doDelete(slug);
}
async function doDelete(slug){
  const ok = await sendCmd(slug, 'delete', {}, 'Deleting...');
  if(ok && S.reader && S.reader.slug === slug) S.reader = null;
  render();
}
/** tap opens a post, a long press (about 0.6s) or a right click asks to delete it */
function bindPostCards(root){
  root.querySelectorAll('[data-post]').forEach(el => {
    let timer = null, fired = false, sx = 0, sy = 0;
    const cancel = () => { if(timer){ clearTimeout(timer); timer = null; } };
    el.addEventListener('pointerdown', e => {
      fired = false; sx = e.clientX; sy = e.clientY; cancel();
      timer = setTimeout(() => { fired = true; timer = null; try{ if(navigator.vibrate) navigator.vibrate(20); }catch(_){} confirmDelete(el.dataset.post); }, 600);
    });
    el.addEventListener('pointermove', e => { if(timer && (Math.abs(e.clientX - sx) > 10 || Math.abs(e.clientY - sy) > 10)) cancel(); });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(t => el.addEventListener(t, cancel));
    el.addEventListener('contextmenu', e => { e.preventDefault(); fired = true; cancel(); confirmDelete(el.dataset.post); });
    el.addEventListener('click', e => {
      if(fired){ fired = false; e.preventDefault(); e.stopImmediatePropagation(); return; }
      openPost(el.dataset.post);
    });
  });
}

/* ---------- topic scout for short posts ---------- */
const scoutBusy = () => !!((S.scout && S.scout.state === 'running') || S.pending['scout-short']);
async function startScout(){
  if(scoutBusy()){ toast('Claude is already finding topics'); return; }
  const prev = (S.scout && S.scout.updated) || 'new';
  const ok = await sendCmd('scout-short', 'scout', {kind: 'scout'}, 'Started. Claude is researching 5 topics, you will get a notification.');
  if(ok && S.pending['scout-short']){ S.pending['scout-short'].u = prev; render(); }
}
function useTopic(i){
  const tp = DD.parseScoutTopics(S.scoutTopics)[i]; if(!tp) return;
  const text = tp.topic + '\n\nPlease research: ' + tp.research + '\n\nMy own experience on this: ';
  const el = $('idea'); if(!el) return;
  el.value = text; LS.set('dd_draft', text); window.scrollTo(0, 0);
  el.focus(); try{ el.setSelectionRange(text.length, text.length); }catch(_){}
  toast('Topic added. Add your own experience, then start.', 3600);
}
function vScout(){
  const sc = S.scout, busy = scoutBusy(), list = DD.parseScoutTopics(S.scoutTopics);
  let h = '';
  if(busy) h += '<div class="card soft"><b>Finding topics</b><p class="muted" style="margin:6px 0 0">Claude is researching what is current for your readers. You will get a notification, or tap Refresh in a few minutes.</p></div>';
  else if(sc && sc.state === 'error') h += '<div class="card" style="border-color:var(--coral)"><b>The topic scout hit a problem</b><p class="muted" style="margin:6px 0 0">' + esc(sc.error || 'Try again.') + '</p></div>';
  if(!busy && list.length){
    const open = !!S.open.topics;
    h += '<div class="row" style="justify-content:space-between;margin-top:6px"><button class="btn sm sky" onclick="toggle(\'topics\')">' + (open ? '&#9662; ' : '&#9656; ') + 'Topic ideas (' + list.length + ')</button><span class="tiny">' + esc(sc ? DD.relTime(sc.updated) : '') + '</span></div>' +
      (!open ? '' : list.map((x, i) => '<div class="card"><b>' + esc(x.topic) + '</b>' + (x.why ? '<div class="muted" style="margin-top:6px"><b>Why now</b> ' + esc(x.why) + '</div>' : '') +
        '<div style="margin-top:10px"><button class="btn sm" onclick="useTopic(' + i + ')">Use this topic</button></div></div>').join(''));
  }
  return h;
}

/* ---------- starting posts ---------- */
async function startShort(){
  const ta_ = $('idea'), text = (ta_ ? ta_.value : '').trim();
  if(!text){ toast('Write or dictate an idea first'); return; }
  const title = snip(text, 70);
  if(Object.values(S.pending).some(x => x.u === 'new' && x.title === title)){ toast('That idea is already being started'); return; }
  let slug = DD.slugify(title), k = 2;
  while(S.pp[slug] || S.pending[slug]) slug = DD.slugify(title) + '-' + (k++);
  const bo = $('buildon') ? $('buildon').value : 'none', rs = (S.buf['new|rsch'] || '').trim();
  const seed = text + (rs ? '\n\nPlease research: ' + rs : '');
  const ok = await sendCmd(slug, 'start', {track: 'short', title, seed, thought: text, build_on: bo === 'none' ? '' : bo}, 'Started. Claude is checking and researching, then you pick the pointers.');
  if(ok){ ta_.value = ''; delete S.buf['new|rsch']; LS.del('dd_draft'); go('short'); }
}
function openNew(){ S.newPost = S.newPost || {track: 'business', mode: 'scout', fromIdea: null}; go('long'); }
function longFromPost(slug){
  const b = docOf(slug, 'bullets.md') || '';
  S.buf['new|title'] = snip(b, 90); S.buf['new|seed'] = b;
  S.newPost = {track: 'business', mode: 'topic', fromIdea: slug};
  S.reader = null; go('long');
}
function setNew(k, v){ S.newPost[k] = v; render(); }
async function startPost(){
  const n = S.newPost, track = n.track, scout = track === 'business' && n.mode === 'scout';
  const title = (S.buf['new|title'] || '').trim(), seed = (S.buf['new|seed'] || '').trim(), persona = (S.buf['new|persona'] || '').trim();
  if(!scout && !title){ toast('Add a topic or working title'); return; }
  if(Object.values(S.pending).some(x => x.u === 'new' && (x.title || '') === (scout ? '' : title))){ toast('That post is already being started'); return; }
  let slug = DD.slugify(scout ? 'new post topic scout' : title), k = 2;
  while(S.pp[slug] || S.pending[slug]) slug = DD.slugify(scout ? 'new post topic scout' : title) + '-' + (k++);
  const ok = await sendCmd(slug, 'start', {track, mode: scout ? 'scout' : 'topic', title: scout ? '' : title, topic: title, seed, persona}, scout ? 'Started. Claude is researching topics.' : 'Started. Add your raw material next.');
  if(ok){ ['new|title', 'new|seed', 'new|persona'].forEach(x => delete S.buf[x]); S.newPost = null; render(); }
}

/* ---------- lists ---------- */
function postCard(p){
  const info = stepInfo(p), st = pstate(p), stg = DD.stages(info.ss, p), cur = stg.find(g => g.current) || stg[stg.length - 1];
  return '<div class="card tap" data-post="' + esc(p.slug) + '"><div class="row" style="justify-content:space-between;flex-wrap:nowrap"><b style="min-width:0">' + esc(snip(p.title || p.slug, 90)) + '</b>' + schip(st, p) + '</div>' +
    '<div class="muted">' + esc(info.track) + ' &middot; Step ' + cur.n + ' of ' + stg.length + ' &middot; ' + esc(info.cur.label) + '</div>' +
    '<div class="bar">' + stg.map(g => '<i class="seg ' + (g.done ? 'done' : g.current ? 'cur' : '') + '"></i>').join('') + '</div>' +
    '<div class="tiny">Updated ' + esc(DD.relTime(p.updated)) + ' &middot; press and hold to delete</div></div>';
}
function vNew(){
  const n = S.newPost, bus = n.track === 'business', scout = bus && n.mode === 'scout';
  const seg = (k, v, l) => '<button class="btn sm ' + (n[k] === v ? '' : 'ghost') + '" onclick="setNew(\'' + k + '\',\'' + v + '\')">' + l + '</button>';
  let h = '<div class="card soft"><b>New long post</b><label>Track</label><div class="row">' + seg('track', 'business', 'Inflektion Point') + seg('track', 'personal', 'Personal') + '</div>';
  if(bus) h += '<label>How do you want to start?</label><div class="row">' + seg('mode', 'scout', 'Find a topic for me') + seg('mode', 'topic', 'I already have a topic') + '</div>';
  if(scout) h += '<label>Any steer? (optional, for example "first-time managers")</label>' + ta('new', 'persona', '', 'Leave empty to let Claude pick');
  else h += '<label>' + (bus ? 'The question or topic' : 'Working title') + '</label>' + ta('new', 'title', '', 'What is this post about?') +
    '<label>Your first notes (optional, you can add them in the next step)</label>' + ta('new', 'seed', '', 'Bullets, sentences, dictated is fine');
  return h + '<div class="row" style="margin-top:12px"><button class="btn" onclick="startPost()">Start</button><button class="btn ghost" onclick="S.newPost=null;render()">Cancel</button></div></div>';
}
function vPosts(kind){
  if(!S.pipe) return '<div class="empty">' + (S.loaded ? 'The pipeline file could not be loaded. Tap Refresh.' : 'Loading...') + '</div>';
  const short = kind === 'short';
  let h = '<div class="row" style="justify-content:space-between;margin-bottom:6px"><h2 style="margin:6px 0">' + (short ? 'Short posts' : 'Long posts') + '</h2>' +
    (short ? '<button class="btn sm" onclick="go(\'capture\')">+ New idea</button>' : (S.newPost ? '' : '<button class="btn sm" onclick="openNew()">+ New post</button>')) + '</div>';
  if(!short && S.newPost) h += vNew();
  const mine = Object.values(S.pp).filter(p => kindOf(p) === kind);
  const live = mine.filter(p => p.state !== 'done').sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
  const pend = Object.keys(S.pending).filter(s => !S.pp[s] && S.pending[s].u === 'new' && S.pending[s].kind === kind);
  pend.forEach(s => { h += '<div class="card"><b>' + esc(snip(S.pending[s].title || 'New post', 90)) + '</b> ' + schip('queued') + '<div class="muted">Starting up, this takes under a minute.</div></div>'; });
  h += live.map(postCard).join('');
  if(!live.length && !pend.length && !(!short && S.newPost)) h += '<div class="empty"><img src="mascot.png" alt=""><div>' + (short ? 'No short posts in progress.<br>Add an idea in Capture and it shows up here.' : 'No long posts in progress.<br>Tap New post to start one.') + '</div></div>';
  const doneN = mine.filter(p => p.state === 'done').length;
  if(doneN) h += '<p class="muted" style="text-align:center">' + doneN + ' finished post' + (doneN > 1 ? 's' : '') + ' live in Library.</p>';
  return h;
}

/* ---------- post detail ---------- */
function openPost(slug){ S.reader = {type: 'post', slug, file: null, edit: false}; loadFiles(slug).then(render); render(); window.scrollTo(0, 0); }
function openFile(slug, file){ S.reader.file = file; S.reader.edit = false; ensureDoc('drafts/' + slug + '/_source/' + file, false); render(); window.scrollTo(0, 0); }

function ideaFold(p){
  const f = S.files[p.slug];
  if(!f || !f.src.has('bullets.md')) return '';
  ensureDoc('drafts/' + p.slug + '/_source/bullets.md', true);
  const b = docOf(p.slug, 'bullets.md');
  if(!b || !b.trim()) return '';
  const key = 'fold|' + p.slug, open = !!S.open[key];
  return '<div class="card fold ' + (open ? 'open' : '') + '" onclick="toggle(\'' + esc(key) + '\')"><div class="row" style="justify-content:space-between;flex-wrap:nowrap"><b>' + (p.track === 'short' ? 'Your idea' : 'Your raw material') + '</b><span class="tiny">' + (open ? 'tap to collapse' : 'tap to read all') + '</span></div>' +
    '<div class="less">' + esc(b) + '</div><div class="more">' + esc(b) + '</div></div>';
}

function vPost(r){
  const p = S.pp[r.slug];
  if(!p || !S.pipe) return back + '<p class="muted">Loading...</p>';
  if(r.file) return vFile(r, p);
  const info = stepInfo(p), st = pstate(p), stg = DD.stages(info.ss, p), cur = stg.find(g => g.current) || stg[stg.length - 1];
  let h = back + '<div class="card"><h2 style="margin-top:0">' + esc(snip(p.title || p.slug, 120)) + '</h2><div class="row"><span class="chip">' + esc(info.track) + '</span>' + schip(st, p) + '</div><div class="stepper">' +
    stg.map(g => '<div class="stg ' + (g.done ? 'done' : g.current ? 'cur' : '') + '"><span class="dot">' + (g.done ? '&#10003;' : g.n) + '</span>' + esc(g.label) + '</div>').join('') + '</div></div>';
  h += ideaFold(p);
  h += '<div class="card soft"><div class="muted">Step ' + cur.n + ' of ' + stg.length + '</div>' + prevBtn(p, st, info) + '<h3 style=\"margin:2px 0 8px\">' + esc(info.cur.label) + '</h3>' + panelBody(p, st, info) + '</div>';
  h += backCard(p, st, info);
  const f = S.files[p.slug], arts = S.pipe.artifacts.filter(a => f && f.src.has(a.file));
  if(arts.length) h += '<div class="card"><b>Files</b><div class="row" style="margin-top:8px">' + arts.map(a => '<button class="btn sm ghost" onclick="openFile(\'' + esc(p.slug) + '\',\'' + esc(a.file) + '\')">' + esc(a.label) + '</button>').join('') + '</div></div>';
  const lg = (p.log || []).slice(-6).reverse();
  if(lg.length) h += '<div class="card"><b>Activity</b>' + lg.map(l => '<div class="item"><div class="tx">' + esc((S.pipe.tracks[p.track].steps.find(s => s.id === l.step) || {label: l.step}).label) + ' &middot; ' + esc(l.event) + '</div><span class="muted">' + esc(DD.relTime(l.ts)) + '</span></div>').join('') + '</div>';
  if(p.state !== 'done'){
    h += '<div class="row" style="margin:6px 0 20px">' + (p.track === 'short' ? '<button class="btn sm ghost" onclick="longFromPost(\'' + esc(p.slug) + '\')">Turn into a long post</button>' : '') + '<button class="btn sm ghost" onclick="confirmDelete(\'' + esc(p.slug) + '\')">Delete this post</button></div>';
  }
  return h;
}

function prevBtn(p, st, info){
  if(!['waiting', 'ready', 'error'].includes(st)) return '';
  const k = info.ss.findIndex(x => x.id === p.step); if(k < 1) return '';
  const pv = info.ss[k - 1];
  return '<div style="float:right"><button class="btn sm ghost" onclick="goBackTo(\'' + esc(p.slug) + '\',\'' + esc(pv.id) + '\',\'' + esc(pv.label) + '\')">&larr; Previous step</button></div>';
}
async function goBackTo(slug, id, label){
  if(await askConfirm('Go back to "' + label + '"? Your files are kept. The steps after it will need to be run again.', 'Go back')) sendCmd(slug, 'back', {step: id}, 'Sent. Taking the post back.');
}
/** go back to an earlier step: files stay, later steps are marked not done and run again from there */
function backCard(p, st, info){
  if(!['waiting', 'ready', 'error'].includes(st)) return '';
  const ids = info.ss.map(x => x.id), k = ids.indexOf(p.step); if(k < 1) return '';
  const opts = info.ss.slice(0, k).map(x => '<option value="' + esc(x.id) + '">' + x.n + '. ' + esc(x.label) + '</option>').join('');
  return '<div class="card"><b>Need to redo an earlier step?</b><p class="muted" style="margin:6px 0">Take this post back to an earlier step. Everything written so far is kept, and the steps after it run again from there.</p>' +
    '<div class="row"><select id="backsel" style="flex:1;min-width:0;padding:10px;border-radius:10px">' + opts + '</select><button class="btn sm ghost" onclick="goBack(\'' + esc(p.slug) + '\')">Go back</button></div></div>';
}
async function goBack(slug){
  const sel = $('backsel'); if(!sel) return;
  const label = sel.options[sel.selectedIndex].text;
  if(await askConfirm('Go back to "' + label + '"? Your files are kept. The steps after it will need to be run again.', 'Go back')) sendCmd(slug, 'back', {step: sel.value}, 'Sent. Taking the post back.');
}

function panelBody(p, st, info){
  const step = info.cur, slug = p.slug, q = esc(slug);
  if(st === 'deleting') return '<p>Deleting this post...</p>';
  if(st === 'queued') return '<p>Sent. Claude will pick this up in under a minute and you will get a notification when it is done.</p>';
  if(st === 'running') return '<p>Claude is working on <b>' + esc(step.label) + '</b>. This usually takes a few minutes. You can close the app, you will get a notification.</p><p class="muted">' + esc(step.desc || '') + '</p><button class="btn sm ghost" onclick="load()">Check now</button>';
  if(st === 'error') return '<div class="q"><b>Something went wrong</b><br>' + esc(p.error || 'Unknown error') + '</div><div class="row"><button class="btn sm" onclick="runStep(\'' + q + '\')">Retry</button></div>';
  if(st === 'done'){ const u = (p.meta || {}).url; return '<p>' + (p.track === 'short' ? 'Posted and added to your coverage list.' : 'Published and archived.') + '</p>' + (u ? '<a class="btn sm" style="text-decoration:none" target="_blank" rel="noopener" href="' + esc(u) + '">Open on Substack</a>' : ''); }
  if(st === 'ready') return '<p>' + esc(step.desc || '') + '</p><label>Any instruction for this step? (optional)</label>' + ta(slug, 'note', '', 'For example, keep it shorter') + '<div style="margin-top:10px"><button class="btn" onclick="runStep(\'' + q + '\')">Run it</button></div>';
  return waitingPanel(p, step, q);
}

function laptopCard(p, base){
  const q = esc(p.slug), f = S.files[p.slug] || {docx: new Set()}, has = f.docx.has(base + '.docx'), u = (S.upl || {})[p.slug];
  let up = '';
  if(u && u.base === base){
    if(u.state === 'uploading') up = '<div class="q"><b>Uploading ' + esc(u.name) + '...</b></div>';
    else if(u.state === 'error') up = '<div class="q"><b>Upload failed</b><br>' + esc(u.msg) + '</div>';
    else up = '<div class="q" style="background:#D9F2E3"><b>&#10003; Uploaded: ' + esc(u.name) + '</b><div class="muted">Next, add any instructions below (or leave it blank), then send it to Claude.</div></div>' +
      '<label>Additional instructions to further edit the article (optional)</label>' + ta(p.slug, 'upnote', '', 'For example, tighten the ending, cut the second section, make the opening punchier') +
      '<div class="row" style="margin-top:8px"><button class="btn" onclick="sendUpload(\'' + q + '\',\'' + base + '\')">Send to Claude</button><button class="btn sm ghost" onclick="clearUpload(\'' + q + '\')">Choose a different file</button></div>' +
      '<p class="muted" style="margin:6px 0 0">Claude brings your file in, applies your instructions if you gave any, and hands the article back here for one final check before you continue.</p>';
  }
  return '<div class="card"><b>Prefer the laptop?</b><p class="muted" style="margin:6px 0">Open this app in your laptop browser and tap Edit, it gives you a big editor. Or work in Word, which is optional.</p>' +
    '<div class="row"><button class="btn sm ghost" onclick="sendCmd(\'' + q + '\',\'export\',{file:\'' + base + '\'},\'Making the .docx, you will get a notification.\')">Send to laptop (.docx)</button>' +
    (has ? '<button class="btn sm ghost" onclick="downloadDocx(\'' + q + '\',\'' + base + '\')">Download .docx</button>' : '') +
    '<button class="btn sm ' + (u && u.base === base && u.state === 'ready' ? 'ghost' : '') + '" onclick="$(\'upl\').click()">Upload edited .docx</button></div>' +
    '<input type="file" id="upl" accept=".docx" style="display:none" onchange="uploadDocx(\'' + q + '\',\'' + base + '\',this)">' + up +
    '<p class="muted" style="margin:8px 0 0">Terminal users can also edit <code>drafts/' + q + '/_source/' + base + '.md</code> and push.</p></div>';
}

/** after an uploaded edit has been brought in: what happened, and the text itself for one final check */
function uploadResult(p, step, file){
  const up = (p.meta || {}).upload, slug = p.slug, path = 'drafts/' + slug + '/_source/' + file;
  if(!up || up.step !== step.id || up.file !== file) return '';
  S.upSeen = S.upSeen || {};
  if(S.upSeen[slug] !== up.at){   /* the engine just rewrote the file, drop any older copy and refetch */
    S.upSeen[slug] = up.at; delete S.docs[path]; delete S.buf[bufKey(slug, 'post')];
  }
  ensureDoc(path, false);
  const d = S.docs[path];
  const head = up.note
    ? (up.applied ? '<b>Your updated article is ready for a final check</b><div class="muted">Claude applied your instructions to ' + esc(up.name) + '.</div>'
                  : '<b>Your file is in, but the instructions were not applied</b><div class="muted">' + esc(up.error || 'No change was made.') + '</div>')
    : '<b>Your edited file is in the draft</b><div class="muted">' + esc(up.name) + ' has been brought in.</div>';
  return '<div class="card" style="border:2px solid #25704A"><span class="chip posted">Final check</span><div style="margin-top:8px">' + head + '</div>' +
    (up.note ? '<div class="tiny" style="margin-top:6px">Your instructions: ' + esc(up.note) + '</div>' : '') +
    '<div class="doc" style="margin:10px 0">' + (d ? mdHtml(d) : '<span class="muted">Loading...</span>') + '</div>' +
    '<p class="muted" style="margin:0">Read it through. Happy with it? Tap the continue button below. Want more changes? Upload again, or tap Edit draft here.</p></div>';
}

function editorBlock(slug, q, needFixHint){
  const src = f => 'drafts/' + slug + '/_source/' + f;
  ensureDoc(src('review.md'), true);
  const rv = docOf(slug, 'review.md'), v = DD.verdict(rv || '');
  return '<div class="row"><span class="chip ' + (v === 'PASS' ? 'posted' : 'warn') + '">Editor ' + esc(v || 'pending') + '</span></div>' +
    (rv ? '<div class="doc" style="margin:10px 0">' + mdHtml(rv.replace(/^\s*verdict:.*\n/i, '')) + '</div>' : '') +
    (v === 'FIX' ? '<p class="muted">' + needFixHint + '</p>' : '') +
    '<div class="row"><button class="btn sm ghost" onclick="redoStep(\'' + q + '\',\'editor\',\'Sent. Claude is running the editor again.\')">Run editor again</button></div>';
}

function waitingPanel(p, step, q){
  const slug = p.slug, src = f => 'drafts/' + slug + '/_source/' + f;
  if(step.id === 'pick'){
    ensureDoc(src('topics.md'), false);
    const t = docOf(slug, 'topics.md');
    if(t == null) return '<p class="muted">Loading topics...</p>';
    const topics = DD.parseTopics(t);
    return '<p>Pick the question you want to answer.</p>' + topics.map((o, i) => '<div class="var"><b>' + esc(o.question) + '</b><div class="row" style="margin:6px 0"><span class="chip">' + esc(o.persona) + '</span></div><div class="muted">' + esc(o.source) + '</div><div style="margin-top:8px"><button class="btn sm" onclick="pickTopic(\'' + q + '\',' + i + ')">Pick this one</button></div></div>').join('') +
      '<label>Not these? Ask for new ones</label>' + ta(slug, 'note', '', 'For example, something about hiring, or a different reader') + '<div style="margin-top:8px"><button class="btn sm ghost" onclick="redoStep(\'' + q + '\',\'topics\')">Find different topics</button></div>';
  }
  if(step.id === 'bullets'){
    ensureDoc(src('topic.md'), true); ensureDoc(src('bullets.md'), true);
    const tp = docOf(slug, 'topic.md'), bl = docOf(slug, 'bullets.md');
    if(tp == null || bl == null) return '<p class="muted">Loading...</p>';
    return '<div class="q"><b>' + (p.track === 'business' ? 'The question' : 'Working title') + '</b><br>' + esc(tp.replace(/^#.*\n+/, '').trim()) + '</div>' +
      '<p class="muted">Answer in your own words. Real examples, real numbers, short bullets are fine. Tap the microphone on your keyboard to dictate.</p>' + ta(slug, 'bullets', bl, 'Your raw material', true) +
      '<div class="row" style="margin-top:10px"><button class="btn sm ghost" onclick="saveBullets(\'' + q + '\',false)">Save</button><button class="btn sm" onclick="saveBullets(\'' + q + '\',true)">Save and draft it</button></div>';
  }
  if(step.id === 'clarify'){
    ensureDoc(src('check.md'), true); ensureDoc(src('bullets.md'), true);
    const ck = docOf(slug, 'check.md'), bl = docOf(slug, 'bullets.md');
    if(ck == null || bl == null) return '<p class="muted">Loading...</p>';
    const f = k => { const m = ck.match(new RegExp('^' + k + ':\\s*(.*)$', 'mi')); return m ? m[1].trim() : ''; };
    const v = DD.verdict(ck);
    return '<div class="q"><b>' + (v === 'REPEAT' ? 'This overlaps an earlier post' : 'Claude needs a little more') + '</b><br>' + esc(f('reason')) + '</div>' +
      (f('alternative') ? '<div class="q"><b>Another angle</b><br>' + esc(f('alternative')) + '</div>' : '') + (f('question') ? '<div class="q"><b>Claude asks</b><br>' + esc(f('question')) + '</div>' : '') +
      '<label>Your idea (edit it, then check again)</label>' + ta(slug, 'bullets', bl, 'Your idea', true) +
      '<div class="row" style="margin-top:10px"><button class="btn" onclick="recheck(\'' + q + '\')">Update my idea and check again</button><button class="btn ghost" onclick="completeStep(\'' + q + '\',{},\'Going ahead. Claude is researching.\')">Go ahead anyway</button></div>';
  }
  if(step.id === 'select'){
    ensureDoc(src('research.md'), true);
    const rs = docOf(slug, 'research.md');
    if(rs == null) return '<p class="muted">Loading...</p>';
    const dirs = DD.parseDirections(rs), sel = (S.pick = S.pick || {})[slug] || [];
    return '<p>' + esc(step.desc) + '</p>' +
      (dirs.length ? dirs.map((d, i) => '<div class="var pick ' + (sel.includes(i) ? 'on' : '') + '" onclick="togglePick(\'' + q + '\',' + i + ')"><span class="tick">' + (sel.includes(i) ? '&#10003;' : '') + '</span><div>' + esc(d) + '</div></div>').join('') : '<p class="muted">The research has no pointer list. Open the full research, or continue to write from your idea alone.</p>') +
      '<div class="row"><button class="btn sm ghost" onclick="openFile(\'' + q + '\',\'research.md\')">Read the full research</button></div>' +
      '<label>Anything else to steer the first cut? (optional)</label>' + ta(slug, 'note', '', 'For example, keep it under 150 words, end on a question') +
      '<div style="margin-top:12px"><button class="btn" onclick="sendPicks(\'' + q + '\')">Write my first cut' + (sel.length ? ' (' + sel.length + ' picked)' : '') + '</button></div>' +
      '<div class="tiny" style="margin-top:6px">Claude writes it from your thought and only the pointers you ticked. You edit it next.</div>';
  }
  if(step.id === 'write'){
    const ur = uploadResult(p, step, 'post.md');
    ensureDoc(src('picks.md'), true); ensureDoc(src('post.md'), true);
    const pk = docOf(slug, 'picks.md'), pm = docOf(slug, 'post.md');
    if(pm == null) return '<p class="muted">Loading...</p>';
    const fk = 'picks|' + slug;
    return '<p>' + esc(step.desc) + '</p>' +
      (pk ? '<div class="card fold ' + (S.open[fk] ? 'open' : '') + '" onclick="toggle(\'' + esc(fk) + '\')"><div class="row" style="justify-content:space-between;flex-wrap:nowrap"><b>Pointers you picked</b><span class="tiny">' + (S.open[fk] ? 'tap to collapse' : 'tap to see') + '</span></div><div class="more">' + esc(pk.replace(/^#.*\n+/gm, '').trim()) + '</div></div>' : '') +
      ur + '<label>Your draft</label>' + ta(slug, 'post', pm, 'Your post, in your own words. Typed or dictated.', true) + counterFor(slug, 'post') +
      '<div class="row" style="margin-top:10px"><button class="btn sm ghost" onclick="saveDraft(\'' + q + '\',false)">Save</button><button class="btn" onclick="saveDraft(\'' + q + '\',true)">Save and optimize it</button></div>' +
      '<div class="row" style="margin-top:8px"><button class="btn sm ghost" onclick="openFile(\'' + q + '\',\'research.md\')">Read the full research</button></div>' +
      laptopCard(p, 'post') +
      '<label>Want Claude to rework it? Say what to change (it starts from your current text)</label>' + ta(slug, 'note', '', 'For example, shorter, open with the story, use the Microsoft number') +
      '<div style="margin-top:8px"><button class="btn sm ghost" onclick="confirmRedoCut(\'' + q + '\')">Rework the draft</button></div>';
  }
  if(step.id === 'rewrite'){
    const file = step.file || 'draft.md', base = file.replace(/\.md$/, '');
    ensureDoc(src(file), false);
    const d = docOf(slug, file);
    const words = d ? d.split(/\s+/).filter(Boolean).length : 0;
    return '<p>' + esc(step.desc) + '</p><div class="row"><button class="btn sm" onclick="beginEdit(\'' + q + '\',\'' + esc(file) + '\')">Edit draft here</button><button class="btn sm ghost" onclick="openFile(\'' + q + '\',\'' + esc(file) + '\')">Read it</button></div>' +
      (d ? '<p class="muted" style="margin-top:8px">About ' + words + ' words.</p>' : '') + uploadResult(p, step, file) + laptopCard(p, base) +
      '<label>Want Claude to redo the whole draft? Say what to change (this replaces your edits)</label>' + ta(slug, 'note', '', 'For example, open with the story, cut the second section') +
      '<div style="margin-top:8px"><button class="btn sm ghost" onclick="confirmRedoDraft(\'' + q + '\')">Redo the draft</button></div>' +
      '<div style="margin-top:10px"><button class="btn" onclick="completeStep(\'' + q + '\',{},\'Done. Claude is learning from your changes.\')">My edit is done, continue</button></div>';
  }
  if(step.id === 'image-confirm'){
    ensureDoc(src('image-concept.md'), false);
    const c = docOf(slug, 'image-concept.md');
    return (c == null ? '<p class="muted">Loading...</p>' : '<div class="doc">' + mdHtml(c) + '</div>') +
      '<div style="margin:10px 0"><button class="btn" onclick="confirmImage(\'' + q + '\')">Looks good, write the prompt</button></div>' +
      '<label>Want a different concept? Say what to change</label>' + ta(slug, 'note', '', 'For example, a ladder instead of a pyramid') + '<div style="margin-top:8px"><button class="btn sm ghost" onclick="redoStep(\'' + q + '\',\'image-concept\',\'Sent. Claude is reworking the concept.\')">Redirect the concept</button></div>';
  }
  if(step.id === 'engage'){
    ensureDoc('brand/linkedin-growth.md', true);
    const cl = S.docs['brand/linkedin-growth.md'];
    let chk = '';
    if(cl){ const m = cl.match(/## The engagement checklist[^\n]*\n([\s\S]*?)\n## /); chk = m ? m[1] : ''; }
    return editorBlock(slug, q, 'Fix what it flags (tap Files below to edit the draft or LinkedIn version), then run the editor again.') +
      (chk ? '<h3 style="margin:14px 0 6px">Your engagement checklist</h3><div class="doc">' + mdHtml(chk) + '</div>' : '') +
      '<div style="margin-top:12px"><button class="btn" onclick="completeStep(\'' + q + '\')">Checklist done, continue</button></div>';
  }
  if(step.id === 'ship' && p.track === 'short'){
    ['final.md', 'post.md', 'optimize-notes.md', 'review.md'].forEach(f => ensureDoc(src(f), true));
    const fin = docOf(slug, 'final.md'), mine = docOf(slug, 'post.md'), notes = docOf(slug, 'optimize-notes.md'), rv = docOf(slug, 'review.md');
    if(fin == null || mine == null) return '<p class="muted">Loading...</p>';
    const small = t => { const li = DD.lengthInfo(t, S.pipe && S.pipe.limits); return li.chars.toLocaleString() + ' characters, ' + li.words + ' words'; };
    const bul = md => '<ul style="margin:6px 0;padding-left:20px">' + String(md || '').split('\n').map(l => l.trim()).filter(Boolean).map(l => '<li style="margin:6px 0">' + esc(l.replace(/^[-*]\s+/, '')).replace(/^(Must|Your call):/, '<b>$1:</b>').replace(/\*\*(.+?)\*\*/g, '<b>$1</b>') + '</li>').join('') + '</ul>';
    const changed = secOf(notes, 'What changed'), acts = secOf(rv, 'Author actions'), v = DD.verdict(rv || '');
    const nothing = acts != null && /^\s*(nothing|none)\b/i.test(acts);
    const mk = 'more|' + slug;
    return '<p class="muted" style="margin:0 0 4px">Your final draft and the optimized post, side by side.</p>' +
      '<div class="cmp"><div class="col"><div class="h">Your final draft</div><div class="t">' + esc(mine) + '</div><div class="n">' + small(mine) + '</div></div>' +
      '<div class="col opt"><div class="h">Optimized</div><div class="t">' + esc(fin) + '</div><div class="n">' + small(fin) + '</div></div></div>' +
      '<div class="row"><button class="btn sm" onclick="copyFile(\'' + q + '\',\'final.md\')">Copy optimized</button><button class="btn sm ghost" onclick="beginEdit(\'' + q + '\',\'final.md\')">Edit optimized</button></div>' +
      '<h3 style="margin:16px 0 4px">What changed</h3>' + (changed ? '<div class="bul">' + bul(changed) + '</div>' : notes ? '<div class="bul">' + mdHtml(notes) + '</div>' : '<p class="muted">Not available.</p>') +
      '<h3 style="margin:16px 0 4px">Author actions' + (v ? ' <span class="chip ' + (v === 'PASS' ? 'posted' : 'warn') + '">Editor ' + esc(v) + '</span>' : '') + '</h3>' +
      (rv == null ? '<p class="muted">The editor check is not in yet.</p>' : acts == null ? '<div class="acts"><div class="bul">' + mdHtml(rv.replace(/^\s*(verdict|length):.*\n/gim, '')) + '</div></div>'
        : '<div class="acts ' + (nothing ? 'ok' : '') + '"><div class="bul">' + (nothing ? '<p>Nothing to do. It is ready to post.</p>' : bul(acts)) + '</div></div>') +
      '<div class="card fold ' + (S.open[mk] ? 'open' : '') + '" onclick="toggle(\'' + esc(mk) + '\')" style="margin-top:14px"><div class="row" style="justify-content:space-between;flex-wrap:nowrap"><b>More options</b><span class="tiny">' + (S.open[mk] ? 'tap to collapse' : 'tap to open') + '</span></div></div>' +
      (S.open[mk] ? '<div class="card soft"><label style="margin-top:0">Want it optimized differently? Say what to change</label>' + ta(slug, 'note', '', 'For example, shorter, sharper opening, keep more of my wording') +
        '<div class="row" style="margin-top:8px"><button class="btn sm ghost" onclick="redoStep(\'' + q + '\',\'optimize\',\'Sent. Claude is optimizing again.\')">Optimize again</button><button class="btn sm ghost" onclick="redoStep(\'' + q + '\',\'editor\',\'Sent. Claude is running the editor again.\')">Run editor again</button></div></div>' : '') +
      '<div style="margin-top:14px"><button class="btn" onclick="completeStep(\'' + q + '\',{},\'Marked as posted. Adding it to your coverage list.\')">I posted it</button></div>';
  }
  if(step.id === 'ship'){
    const copies = [['draft.md', 'Copy article (formatted)'], ['linkedin.md', 'Copy LinkedIn'], ['geo-package.md', 'Copy SEO package'], ['image-prompt.md', 'Copy image prompt']].filter(c => (S.files[slug] || {src: new Set()}).src.has(c[0]));
    return '<p>Publish on Substack and LinkedIn yourself. Use these to copy things across, then paste the live Substack link below.</p><div class="row">' +
      copies.map(c => '<button class="btn sm ghost" onclick="copyFile(\'' + q + '\',\'' + esc(c[0]) + '\')">' + esc(c[1]) + '</button>').join('') + '</div>' +
      ((S.files[slug] || {src: new Set()}).src.has('draft.md') ? '<div class="row" style="margin-top:8px"><button class="btn sm ghost" onclick="copyFile(\'' + q + '\',\'draft.md\',\'title\')">Copy title</button><button class="btn sm ghost" onclick="copyFile(\'' + q + '\',\'draft.md\',\'subtitle\')">Copy subtitle</button></div><p class="muted" style="margin:6px 0 0">In Substack, paste the title and subtitle into their own fields, then paste the article into the body. Headings, bold, italics, lists and paragraphs carry over.</p>' : '') +
      '<label>Live Substack link</label><input data-buf="' + esc(bufKey(slug, 'url')) + '" data-init="" placeholder="https://mydraftsfolder.substack.com/p/..." autocapitalize="none" autocorrect="off">' +
      '<div style="margin-top:10px"><button class="btn" onclick="shipIt(\'' + q + '\')">I published it, archive it</button></div>';
  }
  return '<p>' + esc(step.desc || '') + '</p><button class="btn" onclick="completeStep(\'' + q + '\')">Continue</button>';
}

/* ---------- live length counter for LinkedIn posts ---------- */
function counterHtml(text){
  const li = DD.lengthInfo(text, S.pipe && S.pipe.limits), L = li.lim;
  const msg = li.level === 'ok' ? 'good LinkedIn length' : li.level === 'warn' ? 'a bit long, aim for ' + L.linkedin_target_chars.toLocaleString() + ' or fewer' : 'too long, keep it under ' + L.linkedin_max_chars.toLocaleString();
  return '<span class="cnt ' + li.level + '"><b>' + li.chars.toLocaleString() + '</b> characters &middot; ' + li.words + ' words &middot; ' + msg + '</span>';
}
function refreshCounters(root){
  (root || document).querySelectorAll('[data-counter-for]').forEach(el => {
    const k = el.dataset.counterFor, ta_ = document.querySelector('[data-buf="' + k + '"]');
    el.innerHTML = counterHtml(ta_ ? ta_.value : (S.buf[k] || ''));
  });
}
const counterFor = (slug, name) => '<div class="counter" data-counter-for="' + esc(bufKey(slug, name)) + '"></div>';

function addDirection(slug, i){
  const d = DD.parseDirections(docOf(slug, 'research.md') || '')[i]; if(!d) return;
  const k = bufKey(slug, 'post'), cur = S.buf[k] !== undefined ? S.buf[k] : (docOf(slug, 'post.md') || '');
  S.buf[k] = (cur.trim() ? cur.replace(/\s+$/, '') + '\n\n' : '') + d;
  render(); toast('Added to your draft. Rewrite it in your own words.', 2600);
}
async function saveDraft(slug, thenOptimize){
  const text = bval(slug, 'post', docOf(slug, 'post.md')).trim();
  if(!text){ toast('Write your draft first'); return; }
  try{
    await put('drafts/' + slug + '/_source/post.md', text + '\n', 'draft ' + slug);
    S.docs['drafts/' + slug + '/_source/post.md'] = text + '\n'; delete S.buf[bufKey(slug, 'post')];
    if(S.files[slug]) S.files[slug].src.add('post.md');
    if(thenOptimize) await completeStep(slug, {}, 'Saved. Claude is optimizing your draft.'); else { toast('Saved'); render(); }
  }catch(e){ toast('Could not save: ' + e.message, 4200); }
}

/* ---------- panel actions ---------- */
async function pickTopic(slug, i){
  const t = DD.parseTopics(docOf(slug, 'topics.md') || '')[i]; if(!t) return;
  await completeStep(slug, {text: t.question}, 'Topic chosen. Add your raw material next.');
}
async function saveBullets(slug, thenDraft){
  const text = bval(slug, 'bullets', docOf(slug, 'bullets.md')).trim();
  if(!text){ toast('Write or dictate something first'); return; }
  try{
    await put('drafts/' + slug + '/_source/bullets.md', text + '\n', 'bullets ' + slug);
    S.docs['drafts/' + slug + '/_source/bullets.md'] = text + '\n'; delete S.buf[bufKey(slug, 'bullets')];
    if(S.files[slug]) S.files[slug].src.add('bullets.md');
    if(thenDraft) await completeStep(slug, {}, 'Saved. Claude is drafting the article.'); else { toast('Saved'); render(); }
  }catch(e){ toast('Could not save: ' + e.message, 4200); }
}
async function recheck(slug){
  const text = bval(slug, 'bullets', docOf(slug, 'bullets.md')).trim();
  if(!text){ toast('Your idea is empty'); return; }
  try{
    await put('drafts/' + slug + '/_source/bullets.md', text + '\n', 'idea ' + slug);
    S.docs['drafts/' + slug + '/_source/bullets.md'] = text + '\n'; delete S.buf[bufKey(slug, 'bullets')];
    await sendCmd(slug, 'redo', {step: 'check', note: ''}, 'Sent. Claude is checking your updated idea.');
  }catch(e){ toast('Could not save: ' + e.message, 4200); }
}
async function confirmRedoDraft(slug){
  if(!noteOf(slug)){ toast('Say what to change first'); return; }
  if(await askConfirm('This replaces the current draft, including any edits you made. Continue?', 'Replace it')) redoStep(slug, 'draft', 'Sent. Claude is redrafting.');
}
async function confirmImage(slug){ const n = noteOf(slug); delete S.buf[bufKey(slug, 'note')]; await completeStep(slug, {note: n}, 'Concept confirmed. Claude is writing the prompt.'); }
async function copyFile(slug, f, part){
  const path = 'drafts/' + slug + '/_source/' + f; await ensureDoc(path, false); const t = S.docs[path];
  if(!t){ toast('Still loading, tap again'); return; }
  if(f === 'draft.md'){
    if(part === 'title' || part === 'subtitle'){ const v = substackParts(t)[part]; if(v) copy(v); else toast('No ' + part + ' found in the draft'); return; }
    return copyArticle(t);
  }
  copy(t);
}
async function shipIt(slug){
  const url = (S.buf[bufKey(slug, 'url')] || '').trim();
  if(!/^https?:\/\//.test(url)){ toast('Paste the live Substack link first'); return; }
  await completeStep(slug, {url}, 'Archiving. It will appear in your Library shortly.');
}

/* ---------- file viewer and editor ---------- */
async function beginEdit(slug, file){
  if(!S.reader || S.reader.type !== 'post' || S.reader.slug !== slug) S.reader = {type: 'post', slug, file: null, edit: false};
  const path = 'drafts/' + slug + '/_source/' + file;
  const j = await getJson(path);
  if(!j){ toast('Could not open the file for editing'); return; }
  delete S.buf[bufKey(slug, file)];
  S.docs[path] = b64d(j.content);
  S.reader.file = file; S.reader.edit = true; S.reader.sha = j.sha;
  render(); window.scrollTo(0, 0);
}
async function saveEdit(){
  const r = S.reader, path = 'drafts/' + r.slug + '/_source/' + r.file;
  const text = bval(r.slug, r.file, S.docs[path]);
  const body = {message: 'edit ' + r.file + ' (' + r.slug + ')', content: b64e(text), sha: r.sha};
  try{
    const res = await gh('/contents/' + enc(path), {method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
    if(res.status === 409 || res.status === 422){ toast('This file changed somewhere else, maybe your laptop. Copy your text, tap Cancel and reopen to get the latest.', 6000); return; }
    if(!res.ok) throw new Error('save failed ' + res.status);
    delete S.buf[bufKey(r.slug, r.file)]; S.docs[path] = text; r.edit = false; toast('Saved'); render();
  }catch(e){ toast('Could not save: ' + e.message, 4200); }
}
function cancelEdit(){ const r = S.reader; delete S.buf[bufKey(r.slug, r.file)]; delete S.docs['drafts/' + r.slug + '/_source/' + r.file]; r.edit = false; ensureDoc('drafts/' + r.slug + '/_source/' + r.file, false); render(); }
function vFile(r, p){
  const path = 'drafts/' + p.slug + '/_source/' + r.file, art = S.pipe.artifacts.find(a => a.file === r.file) || {label: r.file, render: 'md'};
  const doc = S.docs[path];
  let h = back + '<div class="card"><h2 style="margin-top:0">' + esc(art.label) + '</h2><div class="muted">' + esc(snip(p.title || p.slug, 90)) + '</div>';
  if(doc == null) return h + '<p class="muted">Loading...</p></div>';
  if(r.edit){
    return h + '<textarea class="big" data-buf="' + esc(bufKey(p.slug, r.file)) + '" data-init="' + esc(doc) + '"></textarea>' + (/^(post|final)\.md$/.test(r.file) ? counterFor(p.slug, r.file) : '') + '<div class="row" style="margin-top:10px"><button class="btn" onclick="saveEdit()">Save</button><button class="btn ghost" onclick="cancelEdit()">Cancel</button></div></div>';
  }
  h += '<div class="row" style="margin:10px 0"><button class="btn sm sky" onclick="copy(S.docs[\'' + esc(path) + '\'])">Copy</button>' + (art.editable ? '<button class="btn sm" onclick="beginEdit(\'' + esc(p.slug) + '\',\'' + esc(r.file) + '\')">Edit</button>' : '') + '</div>';
  h += (art.render === 'md' ? '<div class="doc">' + mdHtml(doc) + '</div>' : '<div class="doc pre">' + esc(doc) + '</div>') + '</div>';
  if(r.file === 'draft.md') h += laptopCard(p, 'draft');
  if(/^(post|final)\.md$/.test(r.file)) h = h.replace('</div></div>', '</div><div style="margin-top:6px">' + counterHtml(doc) + '</div></div>');
  if(r.file === 'post.md') h += laptopCard(p, 'post');
  return h;
}

/* ---------- optional .docx path ---------- */
async function downloadDocx(slug, base){
  try{
    const res = await gh('/contents/' + enc('drafts/' + slug + '/' + base + '.docx'), {headers: {Accept: 'application/vnd.github.raw+json'}});
    if(!res.ok) throw new Error(res.status);
    const url = URL.createObjectURL(await res.blob()), a = document.createElement('a');
    a.href = url; a.download = slug + '-' + base + '.docx'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
  }catch(e){ toast('Could not download: ' + e.message, 4200); }
}
async function uploadDocx(slug, base, input){
  const f = input.files && input.files[0]; if(!f) return;
  S.upl = S.upl || {};
  S.upl[slug] = {base, name: f.name, state: 'uploading'}; render();
  try{
    const bytes = new Uint8Array(await f.arrayBuffer()); let bin = '';
    for(let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    const path = 'drafts/' + slug + '/' + base + '.docx', cur = await getJson(path);
    const body = {message: 'upload edited ' + base + '.docx (' + slug + ')', content: btoa(bin)}; if(cur) body.sha = cur.sha;
    const res = await gh('/contents/' + enc(path), {method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
    if(!res.ok) throw new Error('upload failed ' + res.status);
    S.upl[slug] = {base, name: f.name, state: 'ready'};
    toast('Uploaded ' + f.name, 3200);
  }catch(e){ S.upl[slug] = {base, name: f.name, state: 'error', msg: e.message}; }
  input.value = ''; render();
}
function clearUpload(slug){ if(S.upl) delete S.upl[slug]; delete S.buf[bufKey(slug, 'upnote')]; render(); }
async function sendUpload(slug, base){
  const u = (S.upl || {})[slug]; if(!u || u.state !== 'ready'){ toast('Upload your .docx first'); return; }
  const note = (S.buf[bufKey(slug, 'upnote')] || '').trim();
  const ok = await sendCmd(slug, 'import', {file: base, name: u.name, note}, note ? 'Sent. Claude is applying your instructions, you will get a notification.' : 'Sent. Bringing your edits into the draft.');
  if(ok){ delete S.upl[slug]; delete S.buf[bufKey(slug, 'upnote')]; render(); }
}

/* ---------- library: edit the LinkedIn version, refresh the article from Substack ---------- */
async function libEdit(){
  const r = S.reader; if(!r || !r.item) return;
  const path = r.item.files.linkedin, j = await getJson(path);
  if(!j){ toast('Could not open the file for editing'); return; }
  delete S.buf[bufKey(r.item.slug, 'libedit')];
  S.docs[path] = b64d(j.content);
  r.ledit = {sha: j.sha}; render(); window.scrollTo(0, 0);
}
function libCancel(){ const r = S.reader; if(!r) return; delete S.buf[bufKey(r.item.slug, 'libedit')]; r.ledit = null; render(); }
async function libSave(){
  const r = S.reader, it = r.item, path = it.files.linkedin;
  const text = bval(it.slug, 'libedit', S.docs[path]);
  const put1 = async (pth, sha) => {
    const body = {message: 'edit LinkedIn version in the library (' + it.slug + ')', content: b64e(text)}; if(sha) body.sha = sha;
    return gh('/contents/' + enc(pth), {method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
  };
  try{
    const res = await put1(path, r.ledit.sha);
    if(res.status === 409 || res.status === 422){ toast('This file changed somewhere else. Copy your text, tap Cancel and reopen to get the latest.', 6000); return; }
    if(!res.ok) throw new Error('save failed ' + res.status);
    /* keep the archived safety-net copy in step, if there is one */
    const pub = 'published/' + it.slug + '/linkedin.md', cur = await getJson(pub);
    if(cur) await put1(pub, cur.sha);
    delete S.buf[bufKey(it.slug, 'libedit')]; S.docs[path] = text; r.ledit = null; toast('Saved'); render();
  }catch(e){ toast('Could not save: ' + e.message, 4200); }
}
async function libRefetch(){
  const r = S.reader; if(!r || !r.item) return;
  if(await askConfirm('Replace the library text with what is live on Substack right now?', 'Refresh')) sendCmd(r.item.slug, 'refetch', {}, 'Sent. It takes about a minute, then tap Refresh in the app.');
}

/* ---------- short post: pick pointers, first cut ---------- */
function secOf(md, name){
  if(md == null) return null;
  const m = String(md).replace(/\r/g, '').split(/^## /m).find(b => b.toLowerCase().startsWith(name.toLowerCase()));
  return m ? m.split('\n').slice(1).join('\n').trim() : null;
}
function togglePick(slug, i){
  S.pick = S.pick || {}; const a = S.pick[slug] || (S.pick[slug] = []), k = a.indexOf(i);
  if(k < 0) a.push(i); else a.splice(k, 1);
  render();
}
async function sendPicks(slug){
  const dirs = DD.parseDirections(docOf(slug, 'research.md') || ''), sel = ((S.pick || {})[slug] || []).slice().sort((a, b) => a - b);
  if(!sel.length && dirs.length && !(await askConfirm('You have not ticked any pointer. Write the first cut from your own idea alone?', 'Yes, go ahead'))) return;
  const note = noteOf(slug); delete S.buf[bufKey(slug, 'note')];
  const ok = await sendCmd(slug, 'complete', {picks: sel.map(i => dirs[i]), note}, 'Sent. Claude is writing your first cut, you will get a notification.');
  if(ok && S.pick) delete S.pick[slug];
}
async function confirmRedoCut(slug){
  if(!noteOf(slug)){ toast('Say what to change first'); return; }
  if(await askConfirm('Claude will rewrite the draft from your current text and your instruction. Continue?', 'Rework it')) redoStep(slug, 'firstcut', 'Sent. Claude is rewriting the first cut.');
}
