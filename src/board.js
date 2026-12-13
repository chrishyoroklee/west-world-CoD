// The ledger: who you are, your best runs, and the shared leaderboard.
//
// Three back ends behind one small surface:
//  - hosted as a Claude artifact, the page is given `claude.use("user")` (the signed-in viewer) and `claude.use("db")`
//    (a document store shared by everyone who opens the page). One document per player at scores/<their id>, which
//    only that player (and the page's owner, for moderation) can write.
//  - hosted anywhere else with a Supabase project filled in (src/config.js), the board is public: each browser gets
//    an anonymous account, and a run is opened, reported loop by loop and closed through database functions that
//    check the figures against the game's rules and the server's clock (supabase/schema.sql).
//  - with neither, there is no account and no server: the best runs are kept in this browser's localStorage.
// Scores are computed in the browser. The Supabase board refuses anything the game could not have produced in the
// time taken; it cannot tell a modified game from an honest one.

import { supabaseUrl, supabaseKey } from './config.js';
import { supabase } from './supabase.js';

const $ = (id) => document.getElementById(id);
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } },
};
const HANDLE_MAX = 16, SHOWN = 10, FETCHED = 25;
const cleanHandle = (s) => String(s == null ? '' : s).replace(/[^\p{L}\p{N} ._'-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, HANDLE_MAX);
const int = (v, lo, hi) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo; };
// whatever is in the store was written by someone else's browser: take numbers as numbers and text as text, nothing more
const row = (id, d) => ({ id, score: int(d && d.score, 0, 99999999), wave: int(d && d.wave, 1, 9999), kills: int(d && d.kills, 0, 999999), acc: int(d && d.acc, 0, 100), handle: cleanHandle(d && d.handle) });

const S = {
  mode: 'local',          // 'local' | 'pending' | 'shared'
  hosted: false,          // the page was given accounts and a store to ask for
  sb: null, run: null,    // the Supabase client when the public board is on, and the run it is keeping book on
  db: null, user: null, id: null, name: '',
  rows: [], fresh: false,  // the shared top of the board, and whether the store has confirmed it
  mine: null, mineFresh: false,
  canPost: false, late: false, dead: false,
  handle: cleanHandle(store.get('dustfall.handle', '')),
  runs: (store.get('dustfall.runs', []) || []).map((r) => row('', r)).filter((r) => r.score > 0).slice(0, SHOWN),
  names: {}, last: null, note: '',
};

// ---------------------------------------------------------------- drawing
function line(rank, name, wave, score, cls) {
  const li = document.createElement('li'); if (cls) li.className = cls;
  for (const [c, t] of [['lb-rank', rank], ['lb-name', name], ['lb-wave', wave], ['lb-score', score]]) { const s = document.createElement('span'); s.className = c; s.textContent = t; li.append(s); }
  return li;
}
function listInto(el, limit) {
  el.replaceChildren();
  const shared = S.mode === 'shared' && !S.dead;
  const rows = shared ? S.rows : S.runs;
  if (!rows.length) {
    const li = document.createElement('li'); li.className = 'lb-empty';
    li.textContent = shared ? (S.fresh ? 'Nobody has posted a bounty yet. The first name on the ledger could be yours.' : S.late ? 'The ledger cannot be reached right now.' : 'Opening the ledger…') : 'No runs yet on this device.';
    el.append(li); return;
  }
  const nameOf = (r) => r.handle || (S.names[r.id] && S.names[r.id].name) || 'Drifter';
  let meShown = false;
  rows.slice(0, limit).forEach((r, i) => {
    const me = shared ? r.id === S.id : S.last && r === S.last; meShown = meShown || (shared && me);
    el.append(line(String(i + 1), shared ? nameOf(r) : (r.handle || 'You'), 'Loop ' + r.wave, r.score.toLocaleString(), me ? 'me' : ''));
  });
  if (shared && !meShown && S.mine && S.mine.score > 0) {
    const at = rows.findIndex((r) => r.id === S.id);
    el.append(line(at >= 0 ? String(at + 1) : '·', nameOf(S.mine), 'Loop ' + S.mine.wave, S.mine.score.toLocaleString(), 'me gap'));
  }
}
function draw() {
  const shared = S.mode === 'shared' && !S.dead;
  for (const id of ['lb-menu', 'lb-over']) { const el = $(id); if (el) listInto(el, id === 'lb-over' ? 5 : SHOWN); }
  for (const id of ['lb-title-menu', 'lb-title-over']) { const el = $(id); if (el) el.textContent = shared ? (S.sb ? 'The public ledger' : 'The ledger') : 'Your runs on this device'; }
  const who = $('who');
  if (who) {
    who.textContent = S.sb ? (S.canPost ? 'The ledger is public. Finish a run and your best bounty goes on it under the name below. There is no sign-up: this browser is given its own anonymous account, and clearing its site data starts a new one.'
      : 'The public ledger is not taking new names right now. Your runs are kept in this browser.')
      : !shared ? (S.mode === 'pending' ? 'Checking who is at the door…' : S.hosted ? 'Sign in to claude.ai to see the shared ledger. Until then your runs are kept in this browser only.' : 'No accounts on this copy of the game. Your runs are kept in this browser only.')
      : !S.id ? 'You can read the ledger. Posting a bounty needs a signed-in account the town recognises.'
        : !S.canPost ? 'Signed in' + (S.name ? ' as ' + S.name : '') + '. The ledger is read-only for your account; your runs are kept in this browser.'
          : 'Signed in' + (S.name ? ' as ' + S.name : '') + '. Your best bounty is posted to the ledger, where everyone who opens this page can see it.';
  }
  const note = $('lb-note'); if (note) note.textContent = S.note;
}
let drawQ = false;
function redraw() { if (drawQ) return; drawQ = true; requestAnimationFrame(() => { drawQ = false; draw(); resolveNames(); }); }
async function resolveNames() { // names are looked up each time the board is drawn, never stored
  if (!S.user || S.sb || S.mode !== 'shared') return;
  const ids = S.rows.filter((r) => !r.handle && r.id).map((r) => r.id); if (!ids.length) return;
  const ps = await S.user.profiles(ids); let changed = false;
  for (const id of ids) if (ps[id] && (!S.names[id] || S.names[id].name !== ps[id].name)) { S.names[id] = { name: ps[id].name }; changed = true; }
  if (changed) draw();
}

// ---------------------------------------------------------------- the shared store
let writing = Promise.resolve();
const queued = (fn) => (writing = writing.then(fn, fn)); // one write at a time to a document
async function attempt(fn) { // a transient failure gets one more try after a short, uneven wait
  try { return await fn(); } catch (e) {
    if (!e || e.code !== 'unavailable') throw e;
    await new Promise((r) => setTimeout(r, 600 + Math.random() * 900)); return fn();
  }
}
function refuse(e) {
  if (e && e.code === 'invalid_argument') { S.canPost = false; return 'The ledger is read-only for your account. This run is kept in this browser.'; }
  if (e && e.code === 'quota_exceeded') return 'The ledger is full. This run is kept in this browser.';
  return 'The ledger could not be reached. This run is kept in this browser.';
}
async function post(run) {
  const ref = S.db.doc('scores/' + S.id);
  let mine = S.mine;
  if (!S.mineFresh) { const snap = await attempt(() => ref.get()); mine = snap.exists ? row(S.id, snap.data()) : null; }
  if (mine && mine.score >= run.score) return 'Your best of ' + mine.score.toLocaleString() + ' still stands on the ledger.';
  await attempt(() => ref.set({ score: run.score, wave: run.wave, kills: run.kills, acc: run.acc, handle: S.handle, at: Date.now() }));
  return mine ? 'New best. The ledger has been corrected.' : 'Posted to the ledger.';
}

// ---------------------------------------------------------------- the public board (Supabase)
const net = (e) => !e || !e.status || e.status >= 500; // the request never got an answer worth trusting
async function twice(fn) { // a dropped request gets one more try
  try { return await fn(); } catch (e) { if (!net(e)) throw e; await new Promise((r) => setTimeout(r, 700 + Math.random() * 800)); return fn(); }
}
const ordinal = (n) => { const k = int(n, 1, 9999999), t = k % 100; return k.toLocaleString() + (t >= 11 && t <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][k % 10] || 'th'); };
async function refresh() {
  if (!S.sb) return;
  try {
    const [top, mine] = await Promise.all([twice(() => S.sb.top(FETCHED)), twice(() => S.sb.mine())]);
    S.id = S.sb.userId();
    S.rows = (top || []).map((d) => row(d.user_id, d)).filter((r) => r.score > 0);
    S.mine = mine && mine[0] ? row(mine[0].user_id, mine[0]) : null;
    S.fresh = true; S.late = false;
  } catch (e) { S.late = true; }
  redraw();
}
function connectPublic() {
  S.sb = supabase(supabaseUrl, supabaseKey); S.mode = 'shared'; S.canPost = true; S.id = S.sb.userId();
  redraw(); refresh();
}
// the server keeps the book: a run is opened, each loop is reported as it begins, and the run is closed at the end
export function runStarted() {
  if (!S.sb || !S.canPost) { S.run = null; return; }
  const run = { id: null, bad: null, q: null }; S.run = run;
  run.q = twice(() => S.sb.startRun()).then((id) => { run.id = id; S.id = S.sb.userId(); }, (e) => { run.bad = e; if (e && e.status === 422) S.canPost = false; });
}
export function waveStarted(wave, score, kills) {
  const run = S.run; if (!run) return;
  run.q = run.q.then(() => (run.id && !run.bad ? twice(() => S.sb.reportWave(run.id, wave, score, kills)).catch((e) => { run.bad = e; }) : null));
}
function closeRun(r) {
  const run = S.run; S.run = null;
  if (!run) { S.note = 'This run is kept in this browser; the public ledger is not taking it.'; return; }
  S.note = 'Posting to the public ledger…';
  run.q.then(async () => {
    if (run.bad || !run.id) throw run.bad || new Error('no run');
    const res = await twice(() => S.sb.finishRun(run.id, r, S.handle));
    const place = res && res.rank ? ' You stand ' + ordinal(res.rank) + '.' : '';
    S.note = res && res.posted ? 'Posted to the public ledger.' + place : 'Your best of ' + int(res && res.best, 0, 99999999).toLocaleString() + ' still stands.' + place;
  }).catch((e) => {
    S.note = !S.canPost ? 'The public ledger is not taking new names right now. This run is kept in this browser.'
      : net(e) ? 'The public ledger could not be reached. This run is kept in this browser.' : 'The ledger could not verify this run, so it is kept in this browser only.';
  }).then(() => { redraw(); return refresh(); });
}

async function connect() {
  const use = window.claude && typeof window.claude.use === 'function' ? window.claude.use : null;
  if (!use) { if (supabaseUrl && supabaseKey) connectPublic(); return; }
  S.hosted = true; S.mode = 'pending'; redraw();
  const [db, user] = await Promise.all([use('db'), use('user')].map((p) => Promise.resolve(p).catch(() => null)));
  if (!db) { S.mode = 'local'; redraw(); return; }
  S.db = db; S.user = user; S.mode = 'shared';
  if (user) {
    const me = await user.me(); S.id = me.id; S.name = me.name || '';
    const can = await user.can('data.write');
    S.canPost = !!S.id && can !== false; // not told is not "cannot": a refused write decides
  }
  redraw();
  const wait = setTimeout(() => { S.late = true; redraw(); }, 10000);
  const settled = (meta) => { if (!meta.fromCache) { clearTimeout(wait); S.late = false; } };
  const fail = () => { clearTimeout(wait); S.dead = true; S.note = 'The shared ledger is unavailable right now. Showing the runs kept in this browser.'; redraw(); };
  db.collection('scores').orderBy('score', 'desc').limit(FETCHED).onSnapshot((snap) => {
    S.rows = snap.docs.map((d) => row(d.id, d.data())).filter((r) => r.score > 0).sort((a, b) => b.score - a.score);
    S.fresh = S.fresh || !snap.metadata.fromCache; settled(snap.metadata); redraw();
  }, fail);
  if (S.id) db.doc('scores/' + S.id).onSnapshot((snap) => {
    S.mine = snap.exists ? row(S.id, snap.data()) : null; S.mineFresh = S.mineFresh || !snap.metadata.fromCache; redraw();
  }, () => { S.mineFresh = false; });
}

// ---------------------------------------------------------------- what the game calls
export function initBoard() {
  const input = $('handle');
  if (input) {
    input.value = S.handle; input.maxLength = HANDLE_MAX;
    input.addEventListener('change', () => {
      const h = cleanHandle(input.value); input.value = h; if (h === S.handle) return;
      S.handle = h; store.set('dustfall.handle', h); redraw();
      // a name already on the ledger follows the change
      if (S.sb) { if (S.mine) S.sb.setHandle(h).then(refresh, () => {}); }
      else if (S.mode === 'shared' && S.canPost && S.mine && !S.dead) queued(() => attempt(() => S.db.doc('scores/' + S.id).update({ handle: h })).catch(() => {}));
    });
    for (const t of ['keydown', 'keyup', 'keypress']) input.addEventListener(t, (e) => { e.stopPropagation(); if (t === 'keydown' && e.key === 'Enter') input.blur(); });
  }
  const tabs = [...document.querySelectorAll('[data-tab]')];
  const show = (name) => { for (const t of tabs) t.setAttribute('aria-selected', String(t.dataset.tab === name)); for (const p of document.querySelectorAll('[data-panel]')) p.hidden = p.dataset.panel !== name; };
  for (const t of tabs) t.addEventListener('click', () => { show(t.dataset.tab); if (t.dataset.tab === 'ledger') refresh(); });
  draw();
  connect().catch(() => { S.mode = 'local'; redraw(); });
}

// a finished run: kept on this device always, and posted when there is an account to post it under
export function submitRun(run) {
  const r = row('', { ...run, handle: S.handle }); S.last = null; S.note = '';
  if (r.score > 0) {
    S.last = r; S.runs = [...S.runs, r].sort((a, b) => b.score - a.score).slice(0, SHOWN);
    store.set('dustfall.runs', S.runs.map(({ score, wave, kills, acc, handle }) => ({ score, wave, kills, acc, handle })));
    if (S.sb) closeRun({ ...r, shots: int(run.shots, 0, 9999999), hits: int(run.hits, 0, 9999999) });
    else if (S.mode === 'shared' && S.canPost && !S.dead) {
      S.note = 'Posting to the ledger…';
      queued(() => post(r).then((m) => { S.note = m; }, (e) => { S.note = refuse(e); }).then(redraw));
    } else if (S.mode === 'shared' && !S.dead) S.note = 'This run is kept in this browser; the ledger is read-only for you.';
  } else S.run = null;
  redraw();
}
