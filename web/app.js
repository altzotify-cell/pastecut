'use strict';
/* Pastecut front end. Plain JS, no build step. */

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const WEB_BUILD = 19; // must match BUILD in server.js
const state = { status: null, files: [], compositions: [], assets: [], parsed: null, renders: [] };

/* ---------- helpers ---------- */
async function api(url, body) {
  const opts = body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json', 'x-pastecut': '1' }, body: JSON.stringify(body) };
  const r = await fetch(url, opts);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v === true) n.setAttribute(k, '');
    else if (v !== false && v != null) n.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null) n.append(k.nodeType ? k : document.createTextNode(k));
  return n;
}
function toast(msg, kind = '') {
  const t = el('div', { class: 'toast ' + kind, text: msg });
  $('#toasts').append(t);
  setTimeout(() => t.remove(), kind === 'err' ? 8000 : 3500);
}
async function guard(fn) {
  try { return await fn(); } catch (e) { toast(e.message, 'err'); }
}
async function copy(text, okMsg = 'Copied') {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const ta = el('textarea', { style: 'position:fixed;opacity:0' }); ta.value = text; document.body.append(ta); ta.select(); document.execCommand('copy'); ta.remove();
  }
  toast(okMsg, 'ok');
}
const fmtSize = (n) => (n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n > 1024 ? (n / 1024).toFixed(0) + ' KB' : n + ' B');
const short = (s, n = 38) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/* ---------- tabs ---------- */
const tabHooks = {};    // optional modules (web/voice.js) register a function per tab name
const statusHooks = []; // called after every status update
function showTab(name) {
  $$('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  try { $('.tab-btn.active')?.scrollIntoView({ inline: 'nearest', block: 'nearest' }); } catch { /* old browser */ }
  $$('.tab').forEach((t) => (t.hidden = t.id !== 'tab-' + name));
  if (name === 'ask') renderAskFiles();
  if (name === 'render') { renderRenderTab(); loadRenders(); refresh().catch(() => {}); }
  if (name === 'files') { renderFilesTab(); loadPhaseG(); }
  if (name === 'sfx' && window.PastecutSfx) window.PastecutSfx.load();
  if (tabHooks[name]) { try { tabHooks[name](); } catch (e) { console.error(e); } }
}
$$('.tab-btn').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

/* ---------- events from the server ---------- */
const es = new EventSource('/api/events');
es.addEventListener('log', (e) => addLog(JSON.parse(e.data)));
es.addEventListener('status', (e) => { state.status = JSON.parse(e.data); renderStatus(); });
es.addEventListener('files', () => refresh());
es.addEventListener('renders', () => loadRenders());
es.addEventListener('project', () => { state.parsed = null; if (typeof renderParsed === 'function') renderParsed(); });

function checkBuild(build) {
  $('#stale').hidden = build === WEB_BUILD;
  return build === WEB_BUILD;
}
async function refresh() {
  const s = await api('/api/state');
  checkBuild(s.build);
  state.status = s.status; state.files = s.files; state.compositions = s.compositions; state.assets = s.assets;
  renderStatus();
  const active = $$('.tab-btn.active')[0]?.dataset.tab;
  if (active === 'files') renderFilesTab();
  if (active === 'ask') renderAskFiles();
  if (active === 'render') renderRenderTab();
}

/* ---------- status + preview ---------- */
let previewUrl = '';
function renderStatus() {
  const s = state.status; if (!s) return;
  const pill = $('#studioPill'); const btn = $('#btnStudio'); const inst = $('#btnInstall');
  const installing = !!s.jobs.install;
  inst.hidden = s.hasDeps && !installing;
  inst.disabled = installing;
  inst.textContent = installing ? 'Installing…' : 'Install dependencies';
  const checking = !!s.jobs.check;
  $('#btnCheck').disabled = checking || !s.hasDeps;
  $('#btnCheck').textContent = checking ? 'Checking…' : 'Check types';

  let cls = 'pill', label;
  if (!s.hasDeps) { cls += ' off'; label = installing ? 'Installing' : 'Not installed'; }
  else if (s.studio.ready) { cls += ' live'; label = 'Preview live'; }
  else if (s.studio.running) { cls += ' warn'; label = 'Preview starting'; }
  else { cls += ' off'; label = 'Preview stopped'; }
  pill.className = cls; pill.textContent = label;

  btn.hidden = !s.hasDeps;
  btn.textContent = s.studio.running ? 'Restart preview' : 'Start preview';

  const url = `http://localhost:${s.studio.port}/`;
  const link = $('#openPreview');
  link.href = url; link.hidden = !s.studio.ready;
  const pq = $('#previewQuality');
  if (pq && s.previewScale && document.activeElement !== pq) pq.value = String(s.previewScale);
  const ph = $('#placeholder'); const frame = $('#preview');
  if (s.studio.ready) {
    ph.hidden = true;
    if (previewUrl !== url) { previewUrl = url; frame.src = url; }
  } else {
    ph.hidden = false;
    previewUrl = ''; frame.removeAttribute('src');
    ph.replaceChildren(
      ...(!s.hasDeps
        ? [el('b', { text: 'One-time setup' }), el('span', { text: 'Click "Install dependencies" at the top. It downloads Remotion and takes a few minutes. The preview starts by itself when it is done.' })]
        : s.studio.running
          ? [el('b', { text: 'Starting the preview' }), el('span', { text: 'The first start bundles the project and can take 20 to 60 seconds. Watch the log below.' })]
          : [el('b', { text: 'The preview is stopped' }), el('span', { text: 'Click "Start preview" at the top.' })])
    );
  }

  const h = s.history;
  const undo = $('#btnUndo');
  undo.disabled = !h.canUndo;
  undo.textContent = h.canUndo ? 'Undo: ' + short(h.latest.note, 28) : 'Undo';
  undo.title = h.canUndo ? h.latest.note : 'Nothing to undo';

  // render progress, batch buttons and the result line
  const r = s.jobs.render, post = s.renderPostprocessing, rq = s.renderQueue;
  const busy = !!r || !!post || !!rq;
  const prog = $('#renderProgress');
  $('#btnRender').disabled = busy;
  $('#btnCancelRender').hidden = !busy;
  $('#btnCancelBatch').hidden = !rq;
  $('#btnRenderBatch').disabled = busy; $('#btnPreviewVariants').disabled = busy;
  prog.hidden = !busy;
  if (post) {
    $('.bar', prog).style.width = '100%';
    $('span', prog).textContent = typeof post === 'string' ? post : 'Finishing…';
  } else if (r) {
    const p = r.progress;
    $('.bar', prog).style.width = p ? Math.round((p.done / p.total) * 100) + '%' : '3%';
    $('span', prog).textContent = p ? `${p.label} ${p.done} / ${p.total}` : 'Starting (bundling the project)…';
  } else if (rq) {
    $('.bar', prog).style.width = '3%';
    $('span', prog).textContent = `Batch ${rq.done}/${rq.total}: starting the next item…`;
  }
  $('#renderQueueSummary').textContent = rq ? `${rq.done}/${rq.total} complete · ${rq.failed} failed${rq.current ? ` · Rendering ${rq.current.composition}` : ''}${rq.cancelled ? ' · Cancelling…' : ''}` : '';
  paintRenderResult(s, busy);
  paintAlphaResults(s);
  watchRender(busy);
  if ($('#tab-files') && !$('#tab-files').hidden) renderHistory();
  for (const h of statusHooks) { try { h(s); } catch (e) { console.error(e); } }
}

(() => {
  const lay = $('.layout'), btn = $('#btnHidePreview');
  const set = (hide) => { lay.classList.toggle('nopreview', hide); btn.textContent = hide ? 'Show preview' : 'Hide preview'; try { localStorage.setItem('pastecut.hidePreview', hide ? '1' : ''); } catch { /* storage blocked */ } };
  let saved = false; try { saved = localStorage.getItem('pastecut.hidePreview') === '1'; } catch { /* storage blocked */ }
  set(saved);
  btn.addEventListener('click', () => set(!lay.classList.contains('nopreview')));
})();
/* ---------- draggable divider between the side panel and the live preview ---------- */
(() => {
  const lay = $('.layout'), sp = $('#splitter');
  if (!lay || !sp) return;
  const MIN = 400, DEFAULT_W = 520, PREVIEW_MIN = 300, KEY = 'pastecut.sideWidth';
  const maxW = () => Math.max(MIN, Math.min(window.innerWidth - PREVIEW_MIN - (sp.offsetWidth || 8), 1100));
  const clamp = (w) => Math.round(Math.min(maxW(), Math.max(MIN, w)));
  let width = null; // null = the built-in default sizing
  const apply = (w, persist) => {
    width = w == null ? null : clamp(w);
    lay.classList.toggle('sized', width != null);
    if (width != null) lay.style.setProperty('--side-w', width + 'px'); else lay.style.removeProperty('--side-w');
    sp.setAttribute('aria-valuemin', String(MIN)); sp.setAttribute('aria-valuemax', String(maxW()));
    sp.setAttribute('aria-valuenow', String(width != null ? width : Math.round($('.side').getBoundingClientRect().width)));
    if (persist) { try { if (width == null) localStorage.removeItem(KEY); else localStorage.setItem(KEY, String(width)); } catch { /* storage blocked */ } }
  };
  let saved = null; try { const v = Number(localStorage.getItem(KEY)); if (Number.isFinite(v) && v >= MIN) saved = v; } catch { /* storage blocked */ }
  apply(saved, false);

  let startX = 0, startW = 0, dragging = false;
  sp.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    dragging = true; startX = e.clientX; startW = $('.side').getBoundingClientRect().width;
    try { sp.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    lay.classList.add('dragging'); e.preventDefault();
  });
  sp.addEventListener('pointermove', (e) => { if (dragging) apply(startW + (e.clientX - startX), false); });
  const end = () => { if (!dragging) return; dragging = false; lay.classList.remove('dragging'); apply(width, true); };
  sp.addEventListener('pointerup', end);
  sp.addEventListener('pointercancel', end);
  sp.addEventListener('lostpointercapture', end);
  sp.addEventListener('dblclick', () => apply(null, true));
  sp.addEventListener('keydown', (e) => {
    const cur = width != null ? width : $('.side').getBoundingClientRect().width, step = e.shiftKey ? 96 : 24;
    if (e.key === 'ArrowLeft') { apply(cur - step, true); e.preventDefault(); }
    else if (e.key === 'ArrowRight') { apply(cur + step, true); e.preventDefault(); }
    else if (e.key === 'Home' || e.key === 'Enter') { apply(null, true); e.preventDefault(); }
  });
  // a smaller window must never leave the panel wider than the window allows
  window.addEventListener('resize', () => { if (width != null) apply(width, false); });
})();

/* ---------- popup menus (the "⋯" buttons) always open fully inside the visible area ---------- */
(() => {
  const POP = ':scope > .menu-pop, :scope > .sx-pop';
  const fit = (d) => {
    const pop = d.querySelector(POP); if (!pop || !d.open) return;
    pop.style.left = ''; pop.style.right = ''; pop.style.top = '';
    const scroller = d.closest('.tab'), b = scroller ? scroller.getBoundingClientRect() : { left: 0, right: window.innerWidth, top: 0, bottom: window.innerHeight };
    const pad = 6, avail = Math.max(120, b.right - b.left - pad * 2);
    pop.style.maxWidth = avail + 'px';
    const a = d.getBoundingClientRect(), w = pop.offsetWidth;
    // keep the menu hanging from the button's right edge, but slide it back inside the area if it would be cut off
    let left = a.right - w;
    left = Math.min(Math.max(left, b.left + pad), b.right - pad - w);
    pop.style.right = 'auto'; pop.style.left = Math.round(left - a.left) + 'px';
  };
  document.addEventListener('toggle', (e) => { const d = e.target; if (d instanceof HTMLDetailsElement && d.open) fit(d); }, true);
  window.addEventListener('resize', () => { for (const d of $$('details[open]')) fit(d); });
})();

$('#btnInstall').addEventListener('click', () => guard(() => api('/api/install', {})));
$('#previewQuality').addEventListener('change', (e) => guard(async () => {
  const v = Number(e.target.value);
  await api('/api/settings', { previewScale: v });
  toast('Preview quality ' + Math.round(v * 100) + '%. The preview reloads by itself.', 'ok');
}));
$('#btnStudio').addEventListener('click', () => guard(() => api('/api/studio', { action: state.status.studio.running ? 'restart' : 'start' })));
$('#btnCheck').addEventListener('click', () => guard(async () => { $('#logs').classList.remove('collapsed'); await api('/api/check', {}); }));
$('#btnUndo').addEventListener('click', () => guard(async () => { const r = await api('/api/undo', {}); toast('Undone: ' + r.undone, 'ok'); }));

/* ---------- log ---------- */
let unseenErr = 0;
const ERR_RE = /error|failed|✘|can't resolve|cannot find|TS\d{4}|unexpected token/i;
function addLog(e) {
  const body = $('#logBody');
  const stick = body.scrollTop + body.clientHeight >= body.scrollHeight - 30;
  const isErr = e.level === 'err' || (e.level === 'info' && e.src !== 'cmd' && ERR_RE.test(e.text));
  const cls = 'ln ' + (isErr ? 'err' : e.level === 'ok' ? 'ok' : e.level === 'cmd' ? 'cmd' : '');
  body.append(el('div', { class: cls }, el('span', { class: 'src', text: e.src }), e.text));
  while (body.childElementCount > 500) body.firstChild.remove();
  if (stick) body.scrollTop = body.scrollHeight;
  if (isErr && $('#logs').classList.contains('collapsed')) { unseenErr++; $('#logDot').hidden = false; }
}
$('#logToggle').addEventListener('click', () => {
  $('#logs').classList.toggle('collapsed');
  if (!$('#logs').classList.contains('collapsed')) { unseenErr = 0; $('#logDot').hidden = true; const b = $('#logBody'); b.scrollTop = b.scrollHeight; }
});
$('#logClear').addEventListener('click', () => $('#logBody').replaceChildren());

/* ---------- PASTE tab ---------- */
function diffLines(a, b) {
  const A = a.split('\n'), B = b.split('\n');
  if (A.length * B.length > 4e6) return B.map((t) => ({ k: '+', t }));
  const n = A.length, m = B.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = []; let i = 0, j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { out.push({ k: ' ', t: A[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ k: '-', t: A[i++] });
    else out.push({ k: '+', t: B[j++] });
  }
  while (i < n) out.push({ k: '-', t: A[i++] });
  while (j < m) out.push({ k: '+', t: B[j++] });
  return out;
}
function renderDiff(f) {
  const box = el('div', { class: 'diff' });
  if (f.existing === null) {
    f.content.split('\n').slice(0, 250).forEach((t) => box.append(el('div', { class: 'add', text: '+ ' + t })));
    if (f.content.split('\n').length > 250) box.append(el('div', { class: 'gap', text: '…' }));
    return box;
  }
  const d = diffLines(f.existing, f.content);
  const keep = new Set();
  d.forEach((x, i) => { if (x.k !== ' ') for (let k = i - 2; k <= i + 2; k++) keep.add(k); });
  let gap = false;
  d.forEach((x, i) => {
    if (!keep.has(i)) { if (!gap) box.append(el('div', { class: 'gap', text: '⋯' })); gap = true; return; }
    gap = false;
    box.append(el('div', { class: x.k === '+' ? 'add' : x.k === '-' ? 'del' : '', text: x.k + ' ' + x.t }));
  });
  return box;
}

async function readReply() {
  const text = $('#pasteBox').value;
  if (!text.trim()) return toast('Paste a reply first', 'err');
  const r = await api('/api/parse', { text });
  if (!checkBuild(r.build)) toast('The running Pastecut server is out of date. Close it and start it again (see the yellow bar).', 'err');
  r.files.forEach((f) => { f.on = f.status !== 'blocked'; f.idAction = f.clash ? f.clash.defaultAction : null; });
  hideApplyFail();
  r.npmOn = Object.fromEntries(r.npm.map((p) => [p, p.startsWith('@remotion/')])); // other packages start unticked
  state.parsed = r;
  renderParsed();
  if (!r.files.length && !r.npm.length) toast(`No code found. Pastecut read ${r.seen ? r.seen.chars : '?'} characters starting with: ${r.seen ? JSON.stringify(r.seen.head) : '?'}. Paste the LLM reply, or code that starts with a "// FILE: src/..." line.`, 'err');
  else if (r.unfenced) toast('Read as raw code (no code fences). Check the file path below.', 'ok');
}

function renderParsed() {
  const root = $('#parsed'); root.replaceChildren();
  const r = state.parsed;
  if (!r) { $('#applyBar').hidden = true; return; }

  r.files.forEach((f, idx) => {
    const card = el('div', { class: 'file' + (f.on ? '' : ' off') });
    const cb = el('input', { type: 'checkbox', 'aria-label': 'Apply this file' });
    cb.checked = f.on; cb.disabled = f.status === 'blocked';
    cb.addEventListener('change', () => { f.on = cb.checked; renderParsed(); refreshClashes(); });
    const pathIn = el('input', { type: 'text', class: 'path', value: f.path, spellcheck: 'false', 'aria-label': 'File path' });
    pathIn.addEventListener('change', () => guard(async () => {
      const i = await api('/api/inspect', { path: pathIn.value });
      f.path = i.path; f.existing = i.existing;
      if (i.ok) { f.problem = null; f.status = i.existing === null ? 'new' : i.existing === f.content ? 'same' : 'changed'; f.on = true; }
      else { f.problem = i.reason; f.status = 'blocked'; f.on = false; }
      renderParsed(); refreshClashes();
    }));
    const diffBtn = el('button', { class: 'link', text: 'changes' });
    let diffBox = null;
    diffBtn.addEventListener('click', () => {
      if (diffBox) { diffBox.remove(); diffBox = null; return; }
      diffBox = renderDiff(f); card.append(diffBox);
    });
    const lines = f.content.split('\n').length - 1;
    card.append(
      el('div', { class: 'file-top' }, cb, pathIn, el('span', { class: 'badge ' + f.status, text: f.status }), diffBtn),
      el('div', { class: 'muted small', text: `${lines} lines` + (f.guessed ? ' · path guessed from the code, check it' : '') })
    );
    const warns = [...(f.problem ? [{ t: f.problem, bad: true }] : []), ...f.warnings.map((t) => ({ t }))];
    if (warns.length) card.append(el('ul', { class: 'warns' }, warns.map((w) => el('li', { class: w.bad ? 'bad' : '', text: w.t }))));
    if (f.on && f.clash) card.append(clashBox(f));
    root.append(card);
  });

  if (r.npm.length) {
    root.append(el('div', { class: 'card' },
      el('h3', { text: 'npm packages' }),
      el('div', { class: 'hint', text: 'The LLM asked for these. Remotion packages are ticked for you. For anything else, check the name is real (LLMs sometimes invent packages) before ticking it.' }),
      el('div', { class: 'chips' }, r.npm.map((p) => {
        const c = el('input', { type: 'checkbox' }); c.checked = r.npmOn[p];
        c.addEventListener('change', () => { r.npmOn[p] = c.checked; updateApplyBar(); });
        return el('label', { class: 'chip' }, c, p);
      }))
    ));
  }
  if (r.skipped.length) root.append(el('div', { class: 'skipped', text: `${r.skipped.length} other code block${r.skipped.length > 1 ? 's' : ''} ignored (no file path).` }));
  updateApplyBar();
}
/* An id clash: two compositions with the same id would break the whole preview, so the user decides. */
function clashBox(f) {
  const c = f.clash;
  const who = [...c.disk, ...c.paste].map((p) => p.replace('src/compositions/', '')).join(', ');
  const box = el('div', { class: 'clash' + (f.idAction ? '' : ' open') });
  box.append(el('div', { class: 'clash-head' }, el('b', { text: `The id "${c.id}" is already used` }), ` by ${who}. Two compositions cannot share an id.`));
  const opts = [];
  if (c.disk.length && !c.paste.length) opts.push({ k: 'replace', label: 'Replace the old one', tip: `Deletes ${c.disk.join(', ')} (Undo brings it back)` });
  opts.push({ k: 'keep', label: `Keep both (new id "${c.suggestion}")`, tip: 'Pastecut changes the id inside the pasted file' });
  opts.push({ k: 'skip', label: 'Skip this file', tip: 'Do not apply this file' });
  box.append(el('div', { class: 'seg' }, opts.map((o) => el('button', {
    class: 'btn small' + (f.idAction === o.k ? ' primary' : ''), title: o.tip, text: o.label,
    onclick: () => { if (o.k === 'skip') { f.on = false; f.idAction = null; } else f.idAction = o.k; renderParsed(); refreshClashes(); },
  }))));
  return box;
}
/** Re-checks clashes after the user ticks, unticks or renames files (the answer depends on what else is applied). */
let clashTimer;
function refreshClashes() {
  clearTimeout(clashTimer);
  clashTimer = setTimeout(() => guard(async () => {
    const r = state.parsed; if (!r) return;
    const res = await api('/api/clashes', { files: r.files.map((f) => ({ path: f.path, content: f.content, on: f.on && f.status !== 'blocked' })) });
    let changed = false;
    r.files.forEach((f, i) => {
      const c = res.clashes[i];
      const before = JSON.stringify(f.clash);
      f.clash = c;
      if (!c) f.idAction = null;
      else if (!f.idAction || (f.idAction === 'replace' && !(c.disk.length && !c.paste.length))) f.idAction = c.defaultAction;
      if (JSON.stringify(c) !== before) changed = true;
    });
    if (changed) renderParsed();
  }), 120);
}

function hideApplyFail() { const b = $('#applyFail'); if (b) { b.hidden = true; b.replaceChildren(); } }
function showApplyFail(res) {
  const box = $('#applyFail');
  box.hidden = false;
  box.replaceChildren(...[
    el('b', { text: 'Not applied. Pastecut put everything back the way it was.' }),
    el('div', { class: 'muted small', text: 'The project check failed after writing the files, so the paste was rolled back automatically (nothing is half-applied).' }),
    el('pre', { class: 'fail-text', text: (res.errorText || res.errors.join('\n')).slice(0, 3000) }),
    res.check && res.check.skipped.length ? el('div', { class: 'muted small', text: 'Not checked: ' + res.check.skipped.join('; ') }) : null,
    el('div', { class: 'row' },
      el('button', { class: 'btn primary', text: 'Copy fix prompt', title: 'A ready message for your LLM with the errors and the files you pasted', onclick: () => copy(res.fixPrompt, 'Fix prompt copied. Paste it into your LLM chat.') }),
      el('button', { class: 'btn', text: 'Apply anyway', title: 'Write the files without the check. The preview may show an error until you fix it.', onclick: () => guard(() => applyParsed({ anyway: true })) }),
      ...res.culprits.filter((c) => /^src\/compositions\//.test(c)).map((c) => el('button', { class: 'btn', text: 'Apply with ' + c.replace('src/compositions/', '') + ' disabled', title: 'Writes the file as _name so the preview skips it', onclick: () => guard(() => applyParsed({ disable: [c] })) })),
      el('button', { class: 'btn ghost', text: 'Dismiss', onclick: hideApplyFail })
    )
  ].filter(Boolean));
  box.scrollIntoView({ block: 'nearest' });
}

function updateApplyBar() {
  const r = state.parsed;
  const n = r ? r.files.filter((f) => f.on).length : 0;
  const unresolved = r ? r.files.filter((f) => f.on && f.clash && !f.idAction).length : 0;
  const pk = r ? r.npm.filter((p) => r.npmOn[p]).length : 0;
  $('#applyBar').hidden = !r || (!r.files.length && !r.npm.length);
  $('#applySummary').textContent = unresolved ? `Choose what to do about ${unresolved === 1 ? 'the id clash' : unresolved + ' id clashes'} above` : [n ? `${n} file${n > 1 ? 's' : ''}` : '', pk ? `${pk} package${pk > 1 ? 's' : ''}` : ''].filter(Boolean).join(' + ') || 'Nothing selected';
  $('#btnApply').disabled = (!n && !pk) || unresolved > 0;
}
async function applyParsed(extra = {}) {
  const r = state.parsed; if (!r) return;
  const files = r.files.filter((f) => f.on).map((f) => ({ path: f.path, content: f.content, idAction: f.idAction || undefined }));
  const npm = r.npm.filter((p) => r.npmOn[p]);
  if (!files.length && !npm.length) return;
  const btn = $('#btnApply'); const label = btn.textContent;
  btn.disabled = true; btn.textContent = 'Applying and checking…';
  try {
    const res = await api('/api/apply', { files, npm, ...extra });
    if (res.ok === false) { showApplyFail(res); toast('Rolled back: the project check failed', 'err'); return; }
    hideApplyFail();
    const bits = [`Applied ${res.written.length} file${res.written.length === 1 ? '' : 's'}`];
    if (res.deleted && res.deleted.length) bits.push(`replaced ${res.deleted.length}`);
    toast(bits.join(', '), 'ok');
    (res.notes || []).forEach((n) => toast(n, 'ok'));
    if (res.check && res.check.warnings.length) toast(`${res.check.warnings.length} type problem${res.check.warnings.length > 1 ? 's' : ''} in other files (not part of this paste). See the log, or run Check types.`, 'err');
    state.parsed = null; $('#pasteBox').value = ''; renderParsed();
  } finally { btn.textContent = label; updateApplyBar(); }
}
$('#btnRead').addEventListener('click', () => guard(readReply));
$('#btnApply').addEventListener('click', () => guard(applyParsed));
$('#btnClearPaste').addEventListener('click', () => { $('#pasteBox').value = ''; state.parsed = null; renderParsed(); });
$('#pasteBox').addEventListener('paste', () => setTimeout(() => guard(readReply), 60));
$('#pasteBox').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); guard(async () => { if (!state.parsed) await readReply(); await applyParsed(); }); } });

/* ---------- ASK tab ---------- */
const askSel = new Set();
function renderAskFiles() {
  const box = $('#askFiles');
  const files = state.files.filter((f) => /\.(tsx?|jsx?|css|json)$/.test(f.path) && f.path !== 'src/registry.generated.ts' && !f.path.startsWith('public/'));
  box.replaceChildren(...(files.length ? files.map((f) => {
    const c = el('input', { type: 'checkbox' }); c.checked = askSel.has(f.path);
    c.addEventListener('change', () => { c.checked ? askSel.add(f.path) : askSel.delete(f.path); updatePromptSize(); });
    return el('label', {}, c, f.path);
  }) : [el('div', { class: 'empty', text: 'No source files yet' })]));
  updatePromptSize();
}
let sizeTimer;
function updatePromptSize() {
  clearTimeout(sizeTimer);
  sizeTimer = setTimeout(() => guard(async () => {
    const r = await api('/api/prompt', promptBody());
    const k = Math.round(r.chars / 1000);
    $('#promptSize').textContent = `${k} k characters` + (r.chars > 150000 ? ' (large, some chats may cut it off)' : '');
  }), 200);
}
const promptBody = () => ({ request: $('#askRequest').value, errors: $('#askErrors').value, paths: [...askSel], full: $('#askFull').checked });
['askRequest', 'askErrors', 'askFull'].forEach((id) => $('#' + id).addEventListener('input', updatePromptSize));
$('#btnSelComps').addEventListener('click', () => { state.compositions.filter((c) => !c.disabled).forEach((c) => askSel.add(c.path)); renderAskFiles(); });
$('#btnSelNone').addEventListener('click', () => { askSel.clear(); renderAskFiles(); });
$('#btnGrabErrors').addEventListener('click', () => guard(async () => {
  const r = await api('/api/errors');
  if (!r.text) return toast('Pastecut has not seen any errors. If the preview shows one, copy it from the red overlay and paste it here.');
  $('#askErrors').value = r.text; updatePromptSize();
}));
$('#btnCopyPrompt').addEventListener('click', () => guard(async () => {
  const r = await api('/api/prompt', promptBody());
  await copy(r.text, `Prompt copied (${Math.round(r.chars / 1000)} k characters)`);
}));
$('#btnPrimer').addEventListener('click', () => guard(async () => { const r = await api('/api/primer'); await copy(r.text, 'Project rules copied. Paste them into your LLM chat.'); }));

/* ---------- FILES tab ---------- */
async function viewFile(p) {
  const r = await api('/api/file?path=' + encodeURIComponent(p));
  $('#viewerTitle').textContent = p; $('#viewerBody').textContent = r.content;
  $('#viewerCopy').onclick = () => copy(r.content);
  $('#viewer').showModal();
}
$('#viewerClose').addEventListener('click', () => $('#viewer').close());

function renderFilesTab() {
  $('#compList').replaceChildren(...(state.compositions.length ? state.compositions.map((c) => {
    const meta = c.width ? `${c.width}x${c.height} · ${c.fps} fps · ${(c.durationInFrames / c.fps).toFixed(1)} s` : 'default settings';
    return el('div', { class: 'item' + (c.disabled ? ' dim' : '') },
      el('span', { class: 'name', text: c.path.replace('src/compositions/', ''), title: c.id }),
      el('span', { class: 'meta', text: c.disabled ? 'disabled' : meta }),
      el('button', { class: 'link', text: 'view', onclick: () => guard(() => viewFile(c.path)) }),
      el('button', { class: 'link', text: c.disabled ? 'enable' : 'disable', title: c.disabled ? 'Put it back in the preview' : 'Take it out of the preview (use this if it breaks the bundle)', onclick: () => guard(() => api('/api/file-action', { path: c.path, action: c.disabled ? 'enable' : 'disable' })) }),
      el('button', { class: 'link', text: 'delete', onclick: () => { if (confirm('Delete ' + c.path + '? You can undo it.')) guard(() => api('/api/file-action', { path: c.path, action: 'delete' })); } })
    );
  }) : [el('div', { class: 'empty', text: 'No compositions yet. Paste some code on the Paste tab.' })]));

  const assets = state.files.filter((f) => f.path.startsWith('public/') && f.path !== 'public/.gitkeep');
  $('#assetList').replaceChildren(...(assets.length ? assets.map((f) => el('div', { class: 'item' },
    el('span', { class: 'name', text: f.path.slice(7) }),
    el('span', { class: 'meta', text: fmtSize(f.size) }),
    el('button', { class: 'link', text: 'copy snippet', onclick: () => copy(`staticFile('${f.path.slice(7)}')`) }),
    el('button', { class: 'link', text: 'delete', onclick: () => { if (confirm('Delete ' + f.path + '?')) guard(() => api('/api/file-action', { path: f.path, action: 'delete' })); } })
  )) : [el('div', { class: 'empty', text: 'No assets yet' })]));

  const src = state.files.filter((f) => f.path.startsWith('src/'));
  $('#fileList').replaceChildren(...src.map((f) => el('div', { class: 'item' },
    el('span', { class: 'name', text: f.path.replace(/^src\//, '') }),
    el('span', { class: 'meta', text: fmtSize(f.size) }),
    el('button', { class: 'link', text: 'view', onclick: () => guard(() => viewFile(f.path)) })
  )));
  renderHistory();
}
async function loadPhaseG() {
  await guard(async () => {
    const g = await api('/api/phase-g/state');
    $('#transitionList').replaceChildren(...g.transitions.map((t) => {
      const short = t.name.replace('.tsx', '');
      const doCopy = (replace) => guard(async () => { await api('/api/phase-g/copy-transition', {name: t.name, replace}); toast((replace ? 'Updated ' : 'Copied ') + short, 'ok'); loadPhaseG(); refresh(); });
      return el('div', {class: 'starter'},
        t.preview ? el('img', {class: 'starter-prev', src: '/starter-previews/' + short + '.jpg', alt: short + ' preview', loading: 'lazy'}) : null,
        el('div', {class: 'starter-body'},
          el('div', {class: 'row'}, el('span', {class: 'name', text: short}), el('span', {class: 'meta', text: (t.kind ? t.kind + ' · ' : '') + (t.installed ? 'in project' : 'not copied yet')})),
          t.desc ? el('div', {class: 'small muted', text: t.desc}) : null,
          t.props ? el('div', {class: 'small muted starter-props', text: t.props}) : null,
          el('div', {class: 'row'},
            t.installed ? null : el('button', {class: 'link', text: 'copy into project', onclick: () => doCopy(false)}),
            t.installed && t.differs ? el('button', {class: 'link', text: 'update to latest starter', title: 'Replaces src/components/transitions/' + t.name + ' (undo is in History)', onclick: () => { if (confirm('Replace your copy of ' + short + ' with the latest starter? Any edits you made to it are lost (History can undo).')) doCopy(true); }}) : null,
            t.example ? el('button', {class: 'link', text: 'copy example', onclick: () => copy(t.example, 'Example copied')}) : null)));
    }));
    const delPublic = (rel, label) => { if (confirm('Delete ' + label + '? (History can undo it, except files over 50 MB)')) guard(async () => { await api('/api/file-action', {path: rel, action: 'delete'}); toast('Deleted ' + label, 'ok'); await refresh(); await loadPhaseG(); }); };
    $('#referenceGrid').replaceChildren(...(g.references.length ? g.references.map((f) => {
      const url = '/project-public/references/' + f.name.split('/').map(encodeURIComponent).join('/');
      const video = ['.mp4', '.webm', '.mov'].includes(f.ext);
      return el('div', {class: 'reference-thumb'},
        video ? el('video', {src: url, muted: true, preload: 'metadata'}) : el('img', {src: url, alt: f.name, loading: 'lazy'}),
        el('span', {text: f.name, title: f.name}),
        el('div', {class: 'row'},
          el('button', {class: 'link', text: 'copy snippet', onclick: () => copy("staticFile('references/" + f.name + "')", 'Snippet copied')}),
          el('button', {class: 'link', text: 'delete', onclick: () => delPublic('public/references/' + f.name, f.name)})));
    }) : [el('div', {class: 'empty', text: 'No reference media yet.'})]));
    $('#fontList').replaceChildren(...(g.fonts.length ? g.fonts.map((f) => {
      const family = f.family || f.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ');
      const weightNum = f.weight || '';
      const usage = "import {LocalFonts} from '../lib/fonts.generated';\n// render <LocalFonts /> once inside the composition, then:\nstyle={{fontFamily: \"" + family + "\", " + (weightNum ? 'fontWeight: ' + weightNum + ', ' : '') + (f.style ? "fontStyle: 'italic', " : '') + "}}";
      const detail = [weightNum ? 'weight ' + weightNum : '', f.style || ''].filter(Boolean).join(' \u00b7 ');
      const editFont = () => {
        const name = prompt('Family name for ' + f.name + '\n(files with the SAME family name and different weights become one font family; leave empty for the automatic name)', family);
        if (name === null) return;
        const w = prompt('Weight: 100 to 900 (400 = regular, 700 = bold). Leave empty for normal.', weightNum);
        if (w === null) return;
        const italic = confirm('Is this the ITALIC version of the font?\n\nOK = italic, Cancel = upright');
        guard(async () => { await api('/api/phase-g/font-update', {file: f.name, family: name.trim() === f.autoFamily ? '' : name.trim(), weight: w.trim(), style: italic ? 'italic' : ''}); toast('Font settings saved', 'ok'); loadPhaseG(); });
      };
      return el('div', {class: 'item'}, el('span', {class: 'name', text: family + (detail ? '  (' + detail + ')' : ''), title: f.name}), el('span', {class: 'meta', text: fmtSize(f.size)}),
        el('button', {class: 'link', text: 'rename / weight', title: 'Set the family name, weight and italic for this file', onclick: editFont}),
        el('button', {class: 'link', text: 'copy usage', title: 'Import line and fontFamily for this font', onclick: () => copy(usage, 'Font usage copied')}),
        el('button', {class: 'link', text: 'delete', onclick: () => delPublic('public/fonts/' + f.name, f.name)}));
    }) : [el('div', {class: 'empty', text: 'No local fonts uploaded yet.'})]));
    const pk = g.packages || {};
    [['#btnInstallLottie', pk.lottie, 'Lottie'], ['#btnInstallRive', pk.rive, 'Rive'], ['#btnInstallGoogleFonts', pk.googleFonts, 'Google Fonts helper'], ['#btnInstallGif', pk.gif, 'GIF support'], ['#btnInstallMediaUtils', pk.mediaUtils, 'media utilities'], ['#btnInstallThree', pk.three, '3D support']].forEach(([id, on, label]) => { const b = $(id); b.textContent = on ? label + ' \u2713 installed' : 'Install ' + label; b.disabled = !!on; });
    renderThreeState(g.three || {});
  });
}
async function uploadToFolder(files, folder) {
  for (const f of files) await guard(async()=>{const r=await fetch('/api/upload?folder='+folder+'&name='+encodeURIComponent(f.name),{method:'POST',headers:{'x-pastecut':'1'},body:f});const j=await r.json();if(!r.ok)throw new Error(j.error);toast('Uploaded '+j.path,'ok');});
  await refresh(); await loadPhaseG();
}
$('#btnRefreshSceneTiming').addEventListener('click',()=>guard(async()=>{const r=await api('/api/phase-g/refresh-scene-timing',{});const bits=[];bits.push(r.updated.length?`Updated ${r.updated.length} scene(s): `+r.updated.map(u=>`${u.scene} ${u.from}\u2192${u.to} frames`).join(', ')+'.':'All scenes already match the voice.');if(r.orphaned.length)bits.push(`${r.orphaned.length} scene(s) have no matching voice segment now (${r.orphaned.join(', ')}).`);if(r.unreadable.length)bits.push(`Could not find durationInFrames in ${r.unreadable.join(', ')}.`);$('#sceneScaffoldStatus').textContent=bits.join(' ');toast(r.updated.length?`Refreshed timing of ${r.updated.length} scene(s)`:'Timing already up to date','ok');await refresh();}));
$('#btnSceneScaffolds').addEventListener('click',()=>guard(async()=>{const r=await api('/api/phase-g/scaffold-scenes',{});$('#sceneScaffoldStatus').textContent=(r.created.length ? `Created ${r.created.length} scene(s).` : 'Nothing new.') + (r.skipped ? ` ${r.skipped} segment(s) already have a scene.` : '');toast(`Created ${r.created.length} scene scaffold(s)`,'ok');await refresh();}));
const THREE_EXAMPLE = "import React from 'react';\nimport {AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig} from 'remotion';\nimport {ThreeCanvas} from '@remotion/three';\n\nexport const meta = {\n  id: 'Spin3D',\n  durationInFrames: 120,\n  fps: 30,\n  width: 1920,\n  height: 1080,\n  defaultProps: {color: '#6ea8ff'},\n};\n\n// Rules for 3D in Pastecut: everything moves from useCurrentFrame() only.\n// Never use useFrame from @react-three/fiber, OrbitControls, clocks, Math.random() or Date.now().\nconst Spin3D: React.FC<{color: string}> = ({color}) => {\n  const frame = useCurrentFrame();\n  const {width, height, fps} = useVideoConfig();\n  const t = frame / fps; // seconds\n  // The browser can drop the WebGL context (software WebGL, many reloads). Remount the canvas when it does.\n  const [glKey, setGlKey] = React.useState(0);\n  const appear = interpolate(frame, [0, 20], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});\n\n  return (\n    <AbsoluteFill style={{backgroundColor: '#0b0b14'}}>\n      <ThreeCanvas\n        key={glKey}\n        width={width}\n        height={height}\n        camera={{fov: 45, position: [0, 0, 6]}}\n        onCreated={({gl}) => {\n          gl.domElement.addEventListener('webglcontextlost', (e) => {\n            e.preventDefault();\n            setGlKey((k) => k + 1);\n          });\n        }}\n      >\n        <ambientLight intensity={0.5} />\n        <directionalLight position={[4, 5, 6]} intensity={2} />\n        <mesh rotation={[t * 0.8, t * 1.2, 0]} scale={appear}>\n          <boxGeometry args={[1.8, 1.8, 1.8]} />\n          <meshStandardMaterial color={color} roughness={0.35} metalness={0.2} />\n        </mesh>\n        <mesh position={[Math.cos(t * 2) * 2.6, Math.sin(t * 2) * 1.2, 0]} scale={appear * 0.5}>\n          <sphereGeometry args={[0.7, 32, 32]} />\n          <meshStandardMaterial color=\"#ffb86e\" roughness={0.4} />\n        </mesh>\n      </ThreeCanvas>\n    </AbsoluteFill>\n  );\n};\n\nexport default Spin3D;";
function renderThreeState(t) {
  const sel = $('#glMode'); if (sel && t.glMode) sel.value = t.glMode;
  const st = $('#threeStatus'); if (!st) return;
  const parts = [];
  if (t.usesThree) parts.push('3D compositions: ' + (t.compositions || []).join(', ') + '. Renders use WebGL mode ' + (t.glMode === 'auto' ? 'angle (auto)' : t.glMode) + '.');
  st.textContent = parts.join(' ');
}
$('#btnInstallThree').addEventListener('click',()=>guard(async()=>{if(!confirm('Install 3D support (@remotion/three, three, @react-three/fiber) into the shared engine? This downloads optional packages.'))return;const r=await api('/api/phase-g/install-character-package',{name:'three'});toast(r.already?'3D support is already installed':'3D support installed','ok');await loadPhaseG();}));
$('#glMode').addEventListener('change',()=>guard(async()=>{const r=await api('/api/three/gl-mode',{mode:$('#glMode').value});toast('WebGL mode: '+r.glMode,'ok');await loadPhaseG();}));
$('#btnCopyThree').addEventListener('click', () => copy(THREE_EXAMPLE, '3D example copied'));
$('#btnInstallLottie').addEventListener('click',()=>guard(async()=>{if(!confirm('Install @remotion/lottie into the shared engine? This downloads an optional package.'))return;const r=await api('/api/phase-g/install-character-package',{name:'@remotion/lottie'});toast(r.already?'Lottie is already installed':'Lottie installed at '+r.version,'ok');await loadPhaseG();}));
$('#btnInstallGif').addEventListener('click',()=>guard(async()=>{if(!confirm('Install @remotion/gif into the shared engine? This downloads an optional package.'))return;const r=await api('/api/phase-g/install-character-package',{name:'@remotion/gif'});toast(r.already?'GIF support is already installed':'GIF support installed at '+r.version,'ok');await loadPhaseG();}));
$('#btnInstallMediaUtils').addEventListener('click',()=>guard(async()=>{if(!confirm('Install @remotion/media-utils into the shared engine? This downloads an optional package.'))return;const r=await api('/api/phase-g/install-character-package',{name:'@remotion/media-utils'});toast(r.already?'Media utilities are already installed':'Media utilities installed at '+r.version,'ok');await loadPhaseG();}));
$('#btnInstallRive').addEventListener('click',()=>guard(async()=>{if(!confirm('Install @remotion/rive into the shared engine? This downloads an optional package.'))return;const r=await api('/api/phase-g/install-character-package',{name:'@remotion/rive'});toast(r.already?'Rive is already installed':'Rive installed at '+r.version,'ok');await loadPhaseG();}));
$('#btnInstallGoogleFonts').addEventListener('click',()=>guard(async()=>{if(!confirm('Install @remotion/google-fonts into the shared engine? Google Fonts are downloaded when loaded, so an internet connection is required.'))return;const r=await api('/api/phase-g/install-character-package',{name:'@remotion/google-fonts'});toast(r.already?'Google Fonts helper is already installed':'Google Fonts helper installed at '+r.version,'ok');await loadPhaseG();}));
$('#btnCopyGoogleFont').addEventListener('click',()=>{const name=$('#googleFontSuggestion').value;copy(`import {loadFont} from '@remotion/google-fonts/${name}';\nconst {fontFamily} = loadFont('normal', {weights: ['400', '700'], subsets: ['latin']});\n// Apply with style={{fontFamily}}. Load the font at module scope for render consistency.`,`Copied ${name} import snippet`);});
$('#btnCopyLottie').addEventListener('click', () => copy([
  "import {Lottie, LottieAnimationData} from '@remotion/lottie';",
  "import {useEffect, useState} from 'react';",
  "import {cancelRender, continueRender, delayRender, staticFile} from 'remotion';",
  "// Put the .json in public/ (for example public/anim.json)",
  "const useLottieData = (file: string) => {",
  "  const [handle] = useState(() => delayRender('Loading Lottie ' + file));",
  "  const [data, setData] = useState<LottieAnimationData | null>(null);",
  "  useEffect(() => { fetch(staticFile(file)).then((r) => r.json()).then((j) => { setData(j); continueRender(handle); }).catch((e) => cancelRender(e)); }, [file, handle]);",
  "  return data;",
  "};",
  "// In the component: const data = useLottieData('anim.json'); return data ? <Lottie animationData={data} style={{width: '50%'}} /> : null;"
].join('\n'), 'Lottie example copied'));
$('#btnCopyRive').addEventListener('click', () => copy([
  "import {RemotionRiveCanvas} from '@remotion/rive';",
  "import {staticFile} from 'remotion';",
  "// Put the .riv file in public/ (for example public/anim.riv)",
  "<RemotionRiveCanvas src={staticFile('anim.riv')} style={{width: '100%', height: '100%'}} />"
].join('\n'), 'Rive example copied'));
$('#btnPickReferences').addEventListener('click',()=>$('#referenceInput').click());
$('#referenceInput').addEventListener('change',e=>{uploadToFolder([...e.target.files],'references');e.target.value='';});
$('#btnPickFonts').addEventListener('click',()=>$('#fontInput').click());
$('#fontInput').addEventListener('change',e=>{uploadToFolder([...e.target.files],'fonts');e.target.value='';});

function renderHistory() {
  const items = state.status?.history.items || [];
  $('#historyList').replaceChildren(...(items.length ? items.map((h) => el('div', { class: 'item' + (h.undone ? ' dim' : '') },
    el('span', { class: 'name', text: h.note, title: h.note }),
    el('span', { class: 'meta', text: new Date(h.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) })
  )) : [el('div', { class: 'empty', text: 'Nothing yet. Every apply is saved here so you can undo it.' })]));
}
$('#btnOpenProject').addEventListener('click', () => guard(() => api('/api/open-folder', { which: 'project' })));
$('#btnOpenRenders').addEventListener('click', () => guard(() => api('/api/open-folder', { which: 'renders' })));

async function uploadFiles(list) {
  for (const f of list) {
    await guard(async () => {
      const r = await fetch('/api/upload?name=' + encodeURIComponent(f.name), { method: 'POST', headers: { 'x-pastecut': '1' }, body: f });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error);
      toast(`Uploaded ${j.name}. Use ${j.snippet}`, 'ok');
    });
  }
}
const dz = $('#dropzone');
['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('over'); }));
['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('over'); }));
dz.addEventListener('drop', (e) => uploadFiles([...e.dataTransfer.files]));
$('#btnPickAssets').addEventListener('click', () => $('#assetInput').click());
$('#assetInput').addEventListener('change', (e) => { uploadFiles([...e.target.files]); e.target.value = ''; });

/* ---------- RENDER tab ---------- */
function renderRenderTab() {
  const sel = $('#rComp'); const keep = sel.value;
  const comps = state.compositions.filter((c) => !c.disabled);
  sel.replaceChildren(...comps.map((c) => el('option', { value: c.id, text: c.id })));
  if (keep && comps.some((c) => c.id === keep)) sel.value = keep;
  const chosen = new Set($$('#rBatchComps input:checked').map((x) => x.value));
  $('#rBatchComps').replaceChildren(...(comps.length ? comps.map((c) => {
    const label = el('label', {}, el('input', { type: 'checkbox', value: c.id } ), c.id + (c.transparent ? ' · alpha' : '') + (c.width && c.height ? ` · ${c.width}×${c.height}` : ''));
    $('input', label).checked = chosen.has(c.id);
    return label;
  }) : [el('div', { class: 'empty', text: 'No active compositions yet.' })]));
  $('#rBatchCount').textContent = comps.length + ' composition' + (comps.length === 1 ? '' : 's');
  syncRenderMode();
  loadRenderPacks().catch(() => {});
}
$('#btnBatchAll').addEventListener('click', () => $$('#rBatchComps input').forEach((x) => { x.checked = true; }));
$('#btnBatchNone').addEventListener('click', () => $$('#rBatchComps input').forEach((x) => { x.checked = false; }));
$('#btnBatchRefresh').addEventListener('click', () => guard(async () => { await refresh(); toast('List refreshed', 'ok'); }));
// the list can go stale if the event stream hiccups or files change outside Pastecut: re-read when the window regains focus
window.addEventListener('focus', () => { if ($$('.tab-btn.active')[0]?.dataset.tab === 'render') refresh().catch(() => {}); });
const FORMAT_HINTS = {
  h264: 'Normal video. Plays everywhere. The safe choice for YouTube, TikTok and editors.',
  h265: 'Smaller files, but some editors and browsers cannot play H.265.',
  vp9: 'Web video. Fine for browsers, less ideal for editors.',
  prores: 'High quality, large files, for Premiere or DaVinci. Not transparent.',
  gif: 'Short loops only: large files, 256 colours, no sound.',
  png_mov: 'Transparent MOV with PNG frames. Try this first in VideoPad. Files are large.',
  alpha_prores: 'Transparent ProRes 4444. For Premiere / After Effects / DaVinci. VideoPad may ignore the transparency.',
  alpha_vp9: 'Transparent WebM. Good for browsers and OBS. Most video editors ignore the transparency.',
  sequence: 'A folder of PNG images (element-N.png), one per frame, with transparency. Slow and large, but every editor can import it as an image sequence.',
};
const ALPHA_IDS = ['png_mov', 'alpha_prores', 'alpha_vp9', 'sequence'];
function syncRenderMode() {
  const still = $('#rMode').value === 'still';
  $('#rCodecWrap').hidden = still; $('#rFramesWrap').hidden = still; $('#rFrameWrap').hidden = !still;
  syncFormatHint();
}
function syncFormatHint() {
  const f = $('#rCodec').value;
  const comp = state.compositions.find((c) => c.id === $('#rComp').value);
  let text = FORMAT_HINTS[f] || '';
  if (comp && comp.transparent && !ALPHA_IDS.includes(f) && $('#rBackground').value === 'auto') text += ' This composition is marked transparent, so Auto will switch to a transparent format.';
  if (comp && !comp.transparent && ALPHA_IDS.includes(f)) text += ' This composition is not marked transparent: it may render with a solid background. Add transparent: true to its meta and leave the background unpainted.';
  $('#rFormatHint').textContent = text;
}
['#rCodec', '#rComp', '#rBackground'].forEach((id) => $(id).addEventListener('change', syncFormatHint));
$('#rMode').addEventListener('change', syncRenderMode);

// keeps the Render tab live even if the event stream hiccups: poll the light status endpoint while something runs
let renderPoll = null;
async function syncStatus() { const j = await api('/api/status'); state.status = j; renderStatus(); }
function watchRender(busy) {
  if (busy && !renderPoll) renderPoll = setInterval(() => { syncStatus().catch(() => {}); }, 1500);
  else if (!busy && renderPoll) { clearInterval(renderPoll); renderPoll = null; }
}
function paintRenderResult(s, busy) {
  const box = $('#renderResult');
  if (busy) { box.replaceChildren(); return; }
  const lr = s.lastRender, lq = s.lastQueue;
  const open = (which) => el('button', { class: 'link', text: 'Open folder', onclick: () => guard(() => api('/api/open-folder', { which })) });
  if (lq && (!lr || lq.at >= lr.at)) {
    box.replaceChildren(el('div', { class: lq.failed ? 'bad' : 'ok', text: `${lq.cancelled ? 'Batch cancelled' : 'Batch finished'}: ${lq.completed} rendered, ${lq.skipped} skipped, ${lq.failed} failed.` }), ...lq.errors.map((e) => el('div', { class: 'small', text: e })), open('renders'));
  } else if (lr) {
    box.replaceChildren(lr.ok ? el('div', { class: 'ok', text: 'Saved renders/' + lr.file }) : el('div', { class: 'bad', text: 'Render failed' + (lr.error ? ': ' + lr.error : '. The log below has the details.') }), ...(lr.ok ? [open(lr.alphaTest ? 'test' : 'renders')] : []));
  } else box.replaceChildren();
}
const EDITOR_NAMES = { videopad: 'VideoPad', premiere: 'Premiere' };
function paintAlphaResults(s) {
  const res = s.alphaResults || {};
  const lines = Object.entries(res).map(([k, v]) => { const [fmt, ed] = k.split('|'); return `${v === 'ok' ? '✓' : '✗'} ${fmt} in ${EDITOR_NAMES[ed] || ed}`; });
  for (const o of $$('#rCodec option, #rBatchFormat option')) {
    const base = o.dataset.base || (o.dataset.base = o.textContent);
    const marks = ['videopad', 'premiere'].map((ed) => res[`${o.value}|${ed}`] ? ` ${res[`${o.value}|${ed}`] === 'ok' ? '✓' : '✗'}${EDITOR_NAMES[ed]}` : '').join('');
    o.textContent = base + (marks ? ' ·' + marks : '');
  }
}
const PRESETS = {
  youtube: { ratios: ['1920x1080'], folder: 'YouTube 1080p' }, tiktok: { ratios: ['1080x1920'], folder: 'TikTok Shorts' },
  instagram: { ratios: ['1080x1350'], folder: 'Instagram 4x5' }, square: { ratios: ['1080x1080'], folder: 'Square' },
  gif: { ratios: ['1920x1080'], folder: 'GIF', format: 'gif' }, draft: { ratios: [], folder: 'Draft', scale: '0.5' },
};
$('#rPreset').addEventListener('change', () => {
  const p = PRESETS[$('#rPreset').value];
  if (!p) return;
  $$('.rRatio').forEach((x) => { x.checked = p.ratios.includes(x.value); });
  $('#rScale').value = p.scale || '1';
  $('#rBatchFormat').value = $('#rCodec').value = p.format || 'h264';
  $('#rBatchFolder').value = p.folder;
  syncFormatHint();
});
$('#btnRender').addEventListener('click', () => guard(async () => {
  const still = $('#rMode').value === 'still';
  $('#logs').classList.remove('collapsed');
  await api('/api/render', {
    composition: $('#rComp').value, mode: still ? 'still' : 'video', codec: $('#rCodec').value,
    scale: Number($('#rScale').value), frames: $('#rFrames').value.trim(), frame: Number($('#rFrame').value) || 0,
    muted: $('#rMuted').checked, format: $('#rCodec').value, background: $('#rBackground').value,
  });
  await syncStatus(); // show the progress bar right away
}));
$('#btnCancelRender').addEventListener('click', () => guard(() => api('/api/cancel', { job: 'render' })));
async function loadRenderPacks() {
  const r = await api('/api/render-packs');
  const sel = $('#rPackSelect'); const keep = sel.value;
  sel.replaceChildren(el('option', { value: '', text: 'Choose a pack…' }), ...r.packs.map((p) => el('option', { value: p.name, text: `${p.name} (${p.compositions.length})` })));
  if (r.packs.some((p) => p.name === keep)) sel.value = keep;
  sel._packs = r.packs;
}
$('#rPackSelect').addEventListener('change', () => {
  const pack = ($('#rPackSelect')._packs || []).find((p) => p.name === $('#rPackSelect').value);
  if (!pack) return;
  const set = new Set(pack.compositions);
  $$('#rBatchComps input').forEach((x) => { x.checked = set.has(x.value); });
  $('#rPackName').value = pack.name;
  $('#rBatchFolder').value = pack.name;
});
$('#btnSavePack').addEventListener('click', () => guard(async () => {
  const compositions = $$('#rBatchComps input:checked').map((x) => x.value);
  const r = await api('/api/render-packs', { name: $('#rPackName').value, compositions });
  toast('Render pack saved', 'ok'); await loadRenderPacks();
  $('#rPackSelect').value = r.packs.find((p) => p.name.toLowerCase() === $('#rPackName').value.trim().toLowerCase())?.name || '';
}));
$('#btnRenderBatch').addEventListener('click', () => guard(async () => {
  const compositions = $$('#rBatchComps input:checked').map((x) => x.value);
  if (!compositions.length) throw new Error('Select at least one composition.');
  const ratios = $$('.rRatio:checked').map((x) => {
    const [width, height] = x.value.split('x').map(Number); return { width, height };
  });
  const useRatios = ratios.length ? ratios : [null];
  const items = compositions.flatMap((composition) => useRatios.map((ratio) => ({
    composition, ratio, format: $('#rBatchFormat').value, background: $('#rBatchBackground').value,
    muted: $('#rMuted').checked, skipExisting: $('#rSkipExisting').checked,
  })));
  await api('/api/render', { items, folder: $('#rBatchFolder').value.trim() || 'Batch' });
  $('#logs').classList.remove('collapsed'); toast(`Queued ${items.length} render${items.length === 1 ? '' : 's'}.`, 'ok'); await syncStatus();
}));
$('#btnPreviewVariants').addEventListener('click', () => guard(async () => {
  const compositions = $$('#rBatchComps input:checked').map((x) => x.value);
  if (!compositions.length) throw new Error('Select at least one composition.');
  const ratios = $$('.rRatio:checked').map((x) => { const [width, height] = x.value.split('x').map(Number); return { width, height }; });
  if (!ratios.length) throw new Error('Choose at least one aspect ratio to preview.');
  const items = compositions.flatMap((composition) => ratios.map((ratio) => ({ composition, ratio, mode: 'still', frame: 0, skipExisting: false })));
  await api('/api/render', { items, folder: 'Variant previews' });
  $('#logs').classList.remove('collapsed'); toast(`Rendering ${items.length} size preview${items.length === 1 ? '' : 's'}…`, 'ok'); await syncStatus();
}));
$('#btnCancelBatch').addEventListener('click', () => guard(() => api('/api/cancel', { job: 'render' })));
async function loadRenders() {
  const r = await api('/api/renders');
  const urlOf = (name) => '/renders/' + name.split('/').map(encodeURIComponent).join('/');
  $('#renderList').replaceChildren(...(r.items.length ? r.items.slice(0, 60).map((it) => el('div', { class: 'item' },
    el('span', { class: 'name', text: it.name, title: it.name }),
    el('span', { class: 'meta', text: it.kind === 'sequence' ? `${it.frames} frames · ${fmtSize(it.size)}` : fmtSize(it.size) }),
    it.kind === 'sequence' ? null : /\.(mp4|webm|mov)$/i.test(it.name) ? el('button', { class: 'link', text: 'play', title: 'Transparent clips may play with a black background here', onclick: () => { const p = $('#player'); p.src = urlOf(it.name); p.hidden = false; p.play().catch(() => {}); } }) : null,
    it.kind === 'sequence' ? null : el('a', { class: 'link', href: urlOf(it.name), download: it.name, text: 'download' })
  )) : [el('div', { class: 'empty', text: 'No renders yet' })]));
  const previews = r.items.filter((it) => it.name.startsWith('Variant previews/') && /\.png$/i.test(it.name));
  $('#variantPreviewGrid').replaceChildren(...(previews.length ? previews.map((it) => {
    const url = '/renders/' + it.name.split('/').map(encodeURIComponent).join('/');
    return el('a', { class: 'variant-preview', href: url, target: '_blank', rel: 'noopener' }, el('img', { src: url, alt: it.name, loading: 'lazy' }), el('span', { text: it.name.split('/').pop() }));
  }) : [el('div', { class: 'empty', text: 'No variant previews yet.' })]));
}

/* ---------- boot ---------- */
refresh().catch((e) => toast(e.message, 'err'));
