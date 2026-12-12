(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const toast = (m, k) => (window.toast ? window.toast(m, k) : console.log(m));
  async function api(url, body) {
    const r = await fetch(url, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json', 'x-pastecut': '1' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || r.statusText);
    return j;
  }
  const guard = async (fn) => { try { return await fn(); } catch (e) { toast(e.message, 'err'); } };

  let S = { sounds: [], categories: [], packs: {}, cues: [], cueErrors: [], usage: {}, missing: [], job: {}, llm: {} };
  const f = { q: '', cat: '', pack: '', fav: false, limit: 150 };
  const sel = new Set();
  let built = false, poll = null, audio = null, playingId = null;

  /* ------------------------------ shell (built once) ------------------------------ */
  function build() {
    const root = $('#tab-sfx');
    root.innerHTML = `
    <div class="sx">
      <div class="sx-top">
        <h2>Sounds</h2><span class="muted small" id="sxCount"></span><span class="sx-sp"></span>
        <button class="sx-btn pri" id="sxImportBtn">Import sounds</button>
        <button class="sx-btn" id="sxCopy" title="Copies every sound id so you can paste it to any LLM">Copy list for LLM</button>
        <button class="sx-btn" id="sxMd" title="Writes SOUNDS.md next to the library and opens that folder">Save SOUNDS.md</button>
        <details class="sx-menu" id="sxMenu"><summary class="sx-btn">⋯</summary><div class="sx-pop">
          <button data-m="folder">Open sounds folder</button>
          <button data-m="rescan">Rescan the folder</button>
          <button data-m="starter">Add generated starter sounds</button>
        </div></details>
      </div>

      <section class="sx-card" id="sxImport" hidden>
        <h3>Import sounds</h3>
        <div class="sx-import-grid">
          <div class="sx-line"><button class="sx-btn" id="sxFind">Find Kenney packs on this PC</button><span class="muted small" id="sxFindMsg">Looks in Downloads, Desktop and Documents.</span></div>
          <div id="sxFound"></div>
          <div class="sx-line"><input type="text" id="sxPath" placeholder="Or paste a folder or zip path, e.g. C:\\Users\\you\\Downloads\\audio"><button class="sx-btn" id="sxPathGo">Import</button></div>
          <div class="sx-drop" id="sxDrop">Drop zips or sound files here, or <label style="text-decoration:underline;cursor:pointer">choose files<input type="file" id="sxFiles" multiple accept=".zip,audio/*,video/*" hidden></label></div>
          <div id="sxProg" hidden><div class="sx-bar"><i id="sxBar"></i></div><div class="muted small" id="sxProgTxt"></div></div>
          <div class="muted small">Packs are imported as they are: no re-encoding and nothing to audition. Sounds already in the library are skipped, so importing twice is safe. Kenney packs are CC0, no credit needed.</div>
          <details id="sxUrl"><summary class="small muted" style="cursor:pointer">Advanced: from a URL</summary>
            <div class="sx-line" style="margin-top:8px"><input type="text" id="sxUrlIn" placeholder="https://… public video or audio link"><button class="sx-btn" id="sxUrlGo">Download audio</button><button class="sx-btn" id="sxYtInstall" hidden>Install yt-dlp</button></div>
            <div class="muted small" id="sxYtMsg"></div>
            <div class="muted small">Sounds ripped from videos may be copyrighted. They are saved with the license "unknown (personal use)", which is fine for private projects and risky in published videos. CC0 packs are safer. Exports list these sounds in credits.txt.</div>
          </details>
        </div>
      </section>

      <details class="sx-card" id="sxCuesBox" open><summary>In this project <span class="muted small" id="sxCueN"></span></summary><div id="sxCues"></div></details>

      <section class="sx-card">
        <div class="sx-filters"><input type="search" id="sxQ" placeholder="Search ids, names, tags…"><select id="sxPack"></select><button class="sx-chip" id="sxFav">★ Favorites</button></div>
        <div class="sx-filters" id="sxChips"></div>
        <div class="sx-bulk" id="sxBulk" hidden></div>
        <div class="sx-list" id="sxList" tabindex="0"></div>
      </section>
    </div>
    <datalist id="sxIds"></datalist>
    <dialog id="sxTrim"></dialog>`;
    built = true;
    bind(root);
  }

  /* ----------------------------------- playback ----------------------------------- */
  let playingKey = null;
  function markPlaying() {
    document.querySelectorAll('.sx .playing').forEach((e) => { e.classList.remove('playing'); if (e.matches('.sx-ico')) e.textContent = '▶'; });
    if (!playingKey) return;
    const [kind, rest] = [playingKey.slice(0, 3), playingKey.slice(4)];
    const btn = kind === 'row' ? $(`.sx-row[data-id="${CSS.escape(rest)}"]`) : $(`.sx-cue[data-ckey="${CSS.escape(rest)}"] [data-a=cueplay]`);
    if (!btn) return;
    if (kind === 'row') { const s = S.sounds.find((x) => x.id === rest); btn.style.setProperty('--dur', Math.max(0.2, s ? s.duration : 1) + 's'); void btn.offsetWidth; btn.classList.add('playing'); const b = btn.querySelector('[data-a=play]'); b.classList.add('playing'); b.textContent = '■'; }
    else { btn.classList.add('playing'); btn.textContent = '■'; }
  }
  function stop() { if (audio) { audio.onended = null; audio.pause(); audio = null; } playingId = null; playingKey = null; markPlaying(); }
  function play(id, key) {
    const s = S.sounds.find((x) => x.id === id); if (!s) return;
    key = key || 'row:' + id;
    const again = playingKey === key; stop(); if (again) return;
    audio = new Audio('/media/sfx/' + s.file.split('/').map(encodeURIComponent).join('/') + '?v=' + encodeURIComponent(s.added || ''));
    playingId = id; playingKey = key;
    audio.onended = stop; audio.onerror = () => { toast('Could not play ' + id, 'err'); stop(); };
    audio.play().catch(() => stop());
    markPlaying();
  }

  /* ------------------------------------ render ------------------------------------ */
  const shown = () => {
    const q = f.q.toLowerCase().trim().split(/\s+/).filter(Boolean);
    return S.sounds.filter((s) => (!f.cat || s.category === f.cat) && (!f.pack || s.pack === f.pack) && (!f.fav || s.favorite) &&
      (!q.length || q.every((w) => (s.id + ' ' + s.name + ' ' + (s.tags || []).join(' ')).toLowerCase().includes(w))));
  };
  function renderTop() {
    $('#sxCount').textContent = `${S.sounds.length} sounds` + (S.llm.tokens ? ` · list ≈ ${S.llm.tokens} tokens` : '');
    $('#sxIds').innerHTML = S.sounds.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
    const packs = Object.entries(S.packs).sort();
    $('#sxPack').innerHTML = `<option value="">All packs</option>` + packs.map(([p, n]) => `<option value="${esc(p)}" ${f.pack === p ? 'selected' : ''}>${esc(p)} (${n})</option>`).join('');
    const counts = {}; for (const s of S.sounds) counts[s.category] = (counts[s.category] || 0) + 1;
    $('#sxChips').innerHTML = `<button class="sx-chip ${f.cat ? '' : 'on'}" data-cat="">All ${S.sounds.length}</button>` +
      S.categories.filter((c) => counts[c]).map((c) => `<button class="sx-chip ${f.cat === c ? 'on' : ''}" data-cat="${c}">${c} ${counts[c]}</button>`).join('');
    $('#sxFav').classList.toggle('on', f.fav);
    if (!S.sounds.length && $('#sxImport').hidden && !S.job.running) $('#sxImport').hidden = false;
  }
  function renderList() {
    const all = shown(), rows = all.slice(0, f.limit);
    const html = rows.map((s) => {
      const used = S.usage[s.id];
      return `<div class="sx-row" data-id="${esc(s.id)}" tabindex="0">
        <input type="checkbox" class="sx-chk" ${sel.has(s.id) ? 'checked' : ''} aria-label="select">
        <button class="sx-ico" data-a="play" title="Play (Space)">▶</button>
        <div class="sx-main"><span class="sx-id">${esc(s.id)}</span><span class="sx-sub">${esc(s.name)} · ${esc(s.pack)} · ${s.duration.toFixed(2)}s</span></div>
        ${used ? `<span class="sx-tag use">in project ×${used}</span>` : ''}
        <button class="sx-ico ${s.favorite ? 'on' : ''}" data-a="fav" title="Favorite">${s.favorite ? '★' : '☆'}</button>
        <button class="sx-ico" data-a="trim" title="Trim into a new sound">✂</button>
        <button class="sx-ico" data-a="del" title="Delete">🗑</button>
      </div>`;
    }).join('');
    $('#sxList').innerHTML = html || `<p class="muted" style="padding:14px">${S.sounds.length ? 'Nothing matches.' : 'No sounds yet. Use Import sounds.'}</p>`;
    if (all.length > rows.length) $('#sxList').insertAdjacentHTML('beforeend', `<div style="padding:10px;text-align:center"><button class="sx-btn" id="sxMore">Show ${Math.min(300, all.length - rows.length)} more (${all.length - rows.length} hidden)</button></div>`);
    renderBulk(all); markPlaying();
  }
  function renderBulk(all = shown()) {
    const b = $('#sxBulk');
    const packBtn = f.pack ? `<button class="sx-btn bad" id="sxDelPack">Delete whole pack “${esc(f.pack)}”</button>` : '';
    b.hidden = !sel.size && !f.pack && !all.length;
    b.innerHTML = (sel.size ? `<b>${sel.size} selected</b><button class="sx-btn bad" id="sxDelSel">Delete selected</button><button class="sx-btn" id="sxClear">Clear</button>` : (all.length ? `<button class="sx-btn" id="sxSelAll">Select all ${all.length} shown</button>` : '')) + packBtn;
  }
  let cueMsg = { text: '', kind: '' }, flashKey = '', cueMsgTimer = null;
  function setCueStatus(text, kind, ms) {
    cueMsg = { text, kind };
    const el = $('#sxCueStatus'); if (el) { el.textContent = text; el.className = 'sx-status ' + kind; }
    clearTimeout(cueMsgTimer);
    if (ms) cueMsgTimer = setTimeout(() => { if (cueMsg.text === text) setCueStatus('', '', 0); }, ms);
  }
  function renderCues() {
    const cues = S.cues.filter((c) => c.id || c.missing);
    $('#sxCueN').textContent = cues.length ? `· ${cues.length} cue${cues.length === 1 ? '' : 's'}` : '';
    let h = `<p id="sxCueStatus" class="sx-status ${cueMsg.kind}">${esc(cueMsg.text)}</p>` + (cues.length ? '<p class="muted small" style="margin:4px 0 0">Change a field, then press <b>Enter</b> or click away to save. You can also <b>drop a sound file</b> from your PC onto any cue: it is imported, added to the library and set on that cue.</p>' : '') + S.cueErrors.map((e) => `<p class="sx-warn">${esc(e.composition)}: ${esc(e.reason)}${e.fixable ? ` <button class="sx-btn" data-addtrack="${esc(e.composition)}">Add it for me</button>` : ''}</p>`).join('');
    if (cues.some((c) => !c.id)) h += '<p class="muted small" style="margin:4px 0 0">Downloaded a sound for a cue? <b>Drag it onto its “Needs a sound” row</b> and it is imported and registered automatically.</p>';
    if (!cues.length && !S.cueErrors.length) h += `<p class="muted small" style="margin:8px 0 0">No sound cues in this project yet. Copy the list for your LLM, paste its reply in Paste, and the cues show up here.</p>`;
    const byComp = {};
    for (const c of cues) (byComp[c.composition] ||= []).push(c);
    for (const [comp, list] of Object.entries(byComp)) {
      h += `<div class="sx-comp">${esc(comp)}</div>`;
      for (const c of list) {
        const key = `data-comp="${esc(comp)}" data-i="${c.index}"`;
        if (!c.id) {
          h += `<div class="sx-need" ${key}><span><b>Needs a sound:</b> ${esc(c.missing)}</span><span class="muted small">at ${esc(c.at)}s</span><input class="sx-cid" list="sxIds" placeholder="Pick a sound… or drop a file" data-f="id"></div>`;
          continue;
        }
        h += `<div class="sx-cue ${c.muted ? 'muted' : ''} ${c.unknown ? 'bad' : ''}" ${key} data-ckey="${esc(comp)}:${c.index}">
          <button class="sx-ico" data-a="cueplay" title="Play">▶</button>
          <input type="number" step="0.05" min="0" value="${esc(c.at)}" data-f="at" title="Seconds where the loudest moment lands">
          <input class="sx-cid" list="sxIds" value="${esc(c.id)}" data-f="id" title="${c.unknown ? 'Unknown id: pick a sound from the library' : 'Sound id'}">
          <input type="number" step="0.1" min="0" max="2" value="${esc(c.vol ?? 1)}" data-f="vol" title="Volume 0 to 2">
          <span><button class="sx-ico ${c.muted ? 'on' : ''}" data-a="mute" title="${c.muted ? 'Unmute' : 'Mute'}">${c.muted ? '🔇' : '🔊'}</button><button class="sx-ico" data-a="cuetrim" title="Trim this sound and use the trimmed copy">✂</button><button class="sx-ico" data-a="cuedel" title="Remove cue">✕</button></span>
        </div>`;
      }
    }
    $('#sxCues').innerHTML = h; markPlaying();
    if (flashKey) { const row = [...document.querySelectorAll('#sxCues [data-ckey]')].find((r) => r.dataset.ckey === flashKey); flashKey = ''; if (row) { row.classList.add('saved'); setTimeout(() => row.classList.remove('saved'), 1600); } }
  }
  const renderAll = () => { renderTop(); renderList(); renderCues(); };

  async function load() {
    if (!built) build();
    try { S = await api('/api/sfx/state'); } catch (e) { console.warn(e); return; }
    for (const id of [...sel]) if (!S.sounds.some((s) => s.id === id)) sel.delete(id);
    renderAll(); if (S.job && S.job.running) startPoll();
  }

  /* ------------------------------------ import ------------------------------------ */
  function showProg(j) {
    const p = $('#sxProg'); if (!p) return;
    p.hidden = !(j.running || j.message || j.error);
    $('#sxBar').style.width = (j.total ? Math.round(100 * j.done / j.total) : j.running ? 5 : 100) + '%';
    $('#sxProgTxt').textContent = j.error ? 'Failed: ' + j.error : j.running ? `${j.done} / ${j.total || '…'} ${j.label ? '· ' + j.label : ''}` : j.message;
  }
  function startPoll() {
    if (poll) return;
    poll = setInterval(async () => {
      try {
        const { job } = await api('/api/sfx/import-status'); showProg(job);
        if (!job.running) { clearInterval(poll); poll = null; await load(); showProg(job); if (job.message) toast(job.message, 'ok'); if (job.error) toast(job.error, 'err'); }
      } catch { clearInterval(poll); poll = null; }
    }, 600);
  }
  const startImport = async (url, body) => { await api(url, body); $('#sxProg').hidden = false; showProg({ running: true, done: 0, total: 0, label: 'starting…' }); startPoll(); };
  /** Imports dropped/chosen files. With `target` ({composition, index}) the first single sound is also set on that cue. */
  async function uploadFiles(files, target) {
    let assigned = false;
    for (const file of files) {
      if (file.size > 120 * 1024 * 1024) { toast(file.name + ' is over 120 MB', 'err'); continue; }
      const data = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = rej; r.readAsDataURL(file); });
      try {
        if (target) setCueStatus('Importing ' + file.name + '…', 'busy', 0);
        const r = await api('/api/sfx/upload', { filename: file.name, data });
        if (r.kind === 'pack') {
          showProg({ running: true, done: 0, total: 0, label: file.name }); startPoll(); while (poll) await new Promise((x) => setTimeout(x, 500));
          if (target) toast('A zip is a pack, so it was added to the library but not put on the cue. Drop a single sound file on the cue instead.');
        } else {
          let used = false;
          if (target && !assigned) {
            await api('/api/sfx/cue', { composition: target.composition, index: target.index, op: 'set', patch: { id: r.id } });
            assigned = used = true; flashKey = target.composition + ':' + target.index;
          }
          await load();
          if (used) setCueStatus(`✓ Imported ${file.name} as ${r.id} and set it on this cue. The preview updates on its own.`, 'ok', 5000);
          toast(used ? `Added ${r.id} and set it on the cue` : `Added ${r.id}`, 'ok');
          if (r.long) { toast('That sound is long. Opening the trimmer.'); openTrim(r.id, used ? { composition: target.composition, index: target.index } : null); }
        }
      } catch (e) { toast(`${file.name}: ${e.message}`, 'err'); if (target) setCueStatus(`Not imported: ${file.name}: ${e.message}`, 'err', 6000); }
    }
  }

  /* ------------------------------------ trimmer ------------------------------------ */
  const T = { id: null, dur: 0, peaks: [], start: 0, end: 0, drag: null, cue: null, a: null, timer: null };
  async function openTrim(id, cue) {
    const s = S.sounds.find((x) => x.id === id); if (!s) return;
    Object.assign(T, { id, cue: cue || null, dur: s.duration, start: 0, end: s.duration, peaks: [] });
    const d = $('#sxTrim');
    d.innerHTML = `<h3 style="margin:0 0 4px">Trim <code>${esc(id)}</code></h3>
      <p class="muted small" style="margin:0 0 8px">Drag the gold handles (or click the wave). Saves a new sound; the original stays.</p>
      <canvas id="sxWave" width="1280" height="220"></canvas>
      <div class="sx-tgrid">
        <label>Start (s)<input type="number" id="tS" step="0.01" min="0"></label>
        <label>End (s)<input type="number" id="tE" step="0.01" min="0"></label>
        <label>Fade in (ms)<input type="number" id="tFi" value="3" min="0" max="2000"></label>
        <label>Fade out (ms)<input type="number" id="tFo" value="10" min="0" max="5000"></label>
        <label>Volume (%)<input type="number" id="tG" value="100" min="10" max="400"></label>
        <label>New name<input class="wide" type="text" id="tN" value="${esc(s.name)} trim"></label>
      </div>
      <div class="sx-line"><button class="sx-btn" id="tPlay">▶ Play selection</button><span class="sx-sp" style="flex:1"></span>
        <button class="sx-btn" id="tCancel">Cancel</button><button class="sx-btn pri" id="tSave">${cue ? 'Save and use in this cue' : 'Save as new sound'}</button></div>`;
    d.showModal();
    try { const w = await api('/api/sfx/waveform', { id, points: 640 }); T.peaks = w.peaks; T.dur = w.duration || s.duration; T.end = T.dur; } catch (e) { toast(e.message, 'err'); }
    syncTrim();
  }
  function syncTrim() {
    const c = $('#sxWave'); if (!c) return;
    $('#tS').value = T.start.toFixed(2); $('#tE').value = T.end.toFixed(2);
    const g = c.getContext('2d'), w = c.width, h = c.height, x = (t) => t / T.dur * w;
    g.clearRect(0, 0, w, h);
    g.fillStyle = 'rgba(240,203,69,.14)'; g.fillRect(x(T.start), 0, x(T.end) - x(T.start), h);
    g.strokeStyle = '#78a9ff'; g.beginPath();
    T.peaks.forEach((p, i) => { const xx = i / T.peaks.length * w; g.moveTo(xx, h / 2 - p * h / 2); g.lineTo(xx, h / 2 + p * h / 2); });
    g.stroke();
    g.fillStyle = '#f0cb45';
    for (const t of [T.start, T.end]) g.fillRect(x(t) - 2, 0, 4, h);
  }
  const timeAt = (e) => { const c = $('#sxWave'), r = c.getBoundingClientRect(); return Math.max(0, Math.min(T.dur, (e.clientX - r.left) / r.width * T.dur)); };
  function stopSel() { if (T.a) T.a.pause(); clearInterval(T.timer); T.a = null; const b = $('#tPlay'); if (b) { b.textContent = '▶ Play selection'; b.classList.remove('pri'); } }
  function playSel() {
    if (T.a) return stopSel();
    const s = S.sounds.find((x) => x.id === T.id); if (!s) return;
    T.a = new Audio('/media/sfx/' + s.file.split('/').map(encodeURIComponent).join('/'));
    T.a.currentTime = T.start; T.a.play().catch(() => stopSel());
    const pb = $('#tPlay'); pb.textContent = '■ Stop'; pb.classList.add('pri');
    T.timer = setInterval(() => { if (!T.a || T.a.currentTime >= T.end || T.a.ended) stopSel(); }, 15);
  }
  async function saveTrim() {
    const btn = $('#tSave'); btn.disabled = true;
    try {
      const r = await api('/api/sfx/trim', { id: T.id, start: T.start, end: T.end, fadeIn: +$('#tFi').value, fadeOut: +$('#tFo').value, gain: (+$('#tG').value || 100) / 100, name: $('#tN').value, replace: T.cue });
      closeTrim(); await load(); toast(T.cue ? `Cue now uses ${r.id}` : `Saved ${r.id}`, 'ok');
    } catch (e) { toast(e.message, 'err'); btn.disabled = false; }
  }
  function closeTrim() { stopSel(); const d = $('#sxTrim'); if (d.open) d.close(); }

  /* ------------------------------------ events ------------------------------------ */
  function bind(root) {
    $('#sxImportBtn').onclick = () => { const s = $('#sxImport'); s.hidden = !s.hidden; };
    $('#sxCopy').onclick = () => guard(async () => {
      const { text } = await api('/api/sfx/llm-text', {});
      try { await navigator.clipboard.writeText(text); toast(`Copied ${S.sounds.length} sounds (about ${Math.round(text.length / 4)} tokens). Paste it into your LLM chat.`, 'ok'); }
      catch { const d = $('#sxTrim'); d.innerHTML = `<h3>Copy this list</h3><textarea style="width:100%;height:50vh;background:var(--bg);color:var(--text)" readonly>${esc(text)}</textarea><div class="sx-line" style="margin-top:8px"><button class="sx-btn" id="tCancel">Close</button></div>`; d.showModal(); $('#sxTrim textarea').select(); }
    });
    $('#sxMd').onclick = () => guard(async () => { const r = await api('/api/sfx/llm-file', {}); toast('Saved SOUNDS.md in the sounds folder', 'ok'); });
    $('#sxMenu').addEventListener('click', (e) => {
      const m = e.target.closest('[data-m]'); if (!m) return;
      $('#sxMenu').open = false;
      guard(async () => {
        if (m.dataset.m === 'folder') await api('/api/sfx/open-folder', { folder: 'packs' });
        if (m.dataset.m === 'rescan') { await startImport('/api/sfx/scan', {}); $('#sxImport').hidden = false; }
        if (m.dataset.m === 'starter') { await api('/api/sfx/starter', {}); await load(); toast('Starter sounds added', 'ok'); }
      });
    });
    document.addEventListener('click', (e) => { const m = $('#sxMenu'); if (m && m.open && !m.contains(e.target)) m.open = false; });

    $('#sxFind').onclick = () => guard(async () => {
      $('#sxFindMsg').textContent = 'Looking…';
      const { candidates } = await api('/api/sfx/find-packs', {});
      $('#sxFindMsg').textContent = candidates.length ? '' : 'Nothing named “kenney” found there. Paste the folder path below instead.';
      $('#sxFound').innerHTML = candidates.map((c) => `<div class="sx-found"><span><b>${c.packs}</b> Kenney pack${c.packs === 1 ? '' : 's'} in <code>${esc(c.path)}</code></span><button class="sx-btn pri" data-path="${esc(c.path)}">Import</button></div>`).join('');
    });
    $('#sxFound').addEventListener('click', (e) => { const b = e.target.closest('[data-path]'); if (b) guard(() => startImport('/api/sfx/import-path', { path: b.dataset.path })); });
    $('#sxPathGo').onclick = () => { const p = $('#sxPath').value.trim(); if (!p) return toast('Paste a folder or zip path first'); guard(() => startImport('/api/sfx/import-path', { path: p })); };
    $('#sxPath').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#sxPathGo').click(); });
    $('#sxFiles').onchange = (e) => { const fl = [...e.target.files]; e.target.value = ''; guard(() => uploadFiles(fl)); };
    const drop = $('#sxDrop');
    ['dragenter', 'dragover'].forEach((n) => drop.addEventListener(n, (e) => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((n) => drop.addEventListener(n, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
    drop.addEventListener('drop', (e) => guard(() => uploadFiles([...e.dataTransfer.files])));

    const refreshYt = async () => { try { const st = await api('/api/sfx/url-import/status'); $('#sxYtMsg').textContent = st.available ? 'yt-dlp ready.' : 'yt-dlp is not installed.'; $('#sxYtInstall').hidden = st.available; $('#sxUrlGo').disabled = !st.available || !st.ffmpeg; } catch { /* ignore */ } };
    $('#sxUrl').addEventListener('toggle', () => { if ($('#sxUrl').open) refreshYt(); });
    $('#sxYtInstall').onclick = () => guard(async () => { $('#sxYtMsg').textContent = 'Installing yt-dlp… a few minutes.'; await api('/api/sfx/url-import/install', {}); await refreshYt(); });
    $('#sxUrlGo').onclick = () => guard(async () => {
      const url = $('#sxUrlIn').value.trim(); if (!url) return toast('Paste a URL first');
      $('#sxYtMsg').textContent = 'Downloading…';
      const r = await api('/api/sfx/url-import', { url }); await load(); $('#sxYtMsg').textContent = 'Done.'; openTrim(r.id);
    });

    /* filters */
    let t; $('#sxQ').addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => { f.q = e.target.value; f.limit = 150; renderList(); }, 120); });
    $('#sxPack').onchange = (e) => { f.pack = e.target.value; f.limit = 150; renderList(); };
    $('#sxFav').onclick = () => { f.fav = !f.fav; f.limit = 150; renderTop(); renderList(); };
    $('#sxChips').addEventListener('click', (e) => { const c = e.target.closest('[data-cat]'); if (!c) return; f.cat = c.dataset.cat; f.limit = 150; renderTop(); renderList(); });

    /* library list */
    const list = $('#sxList');
    list.addEventListener('click', (e) => {
      if (e.target.id === 'sxMore') { f.limit += 300; return renderList(); }
      const row = e.target.closest('.sx-row'); if (!row) return;
      const id = row.dataset.id, a = e.target.closest('[data-a]')?.dataset.a;
      if (e.target.classList.contains('sx-chk')) { e.target.checked ? sel.add(id) : sel.delete(id); return renderBulk(); }
      if (a === 'fav') { const s = S.sounds.find((x) => x.id === id); return guard(async () => { await api('/api/sfx/update', { id, favorite: !s.favorite }); await load(); }); }
      if (a === 'trim') return openTrim(id);
      if (a === 'del') return deleteIds([id]);
      play(id);
    });
    list.addEventListener('keydown', (e) => {
      const row = e.target.closest('.sx-row'); if (!row || e.target.tagName === 'INPUT') return;
      if (e.key === ' ') { e.preventDefault(); play(row.dataset.id); }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const n = e.key === 'ArrowDown' ? row.nextElementSibling : row.previousElementSibling; if (n && n.classList.contains('sx-row')) { n.focus(); play(n.dataset.id); } }
    });
    $('#sxBulk').addEventListener('click', (e) => {
      const id = e.target.id;
      if (id === 'sxSelAll') { shown().forEach((s) => sel.add(s.id)); renderList(); }
      if (id === 'sxClear') { sel.clear(); renderList(); }
      if (id === 'sxDelSel') deleteIds([...sel]);
      if (id === 'sxDelPack') { const n = S.packs[f.pack] || 0; if (confirm(`Delete the whole pack “${f.pack}” (${n} sounds)? The original download is not touched; you can import it again.`)) guard(async () => { await api('/api/sfx/delete', { pack: f.pack }); f.pack = ''; await load(); toast('Pack deleted', 'ok'); }); }
    });

    /* cue panel */
    const cues = $('#sxCues');
    const rowOf = (el) => el.closest('[data-comp]');
    const cueEdit = (el, body, okText) => guard(async () => {
      const r = rowOf(el), comp = r.dataset.comp, i = Number(r.dataset.i);
      setCueStatus('Saving…', 'busy', 0);
      try { await api('/api/sfx/cue', { composition: comp, index: i, ...body }); }
      catch (err) { setCueStatus('Not saved: ' + (err.message || 'error'), 'err', 6000); await load(); throw err; }
      flashKey = comp + ':' + i; await load();
      setCueStatus('✓ ' + (okText || 'Saved') + ' in ' + comp + '. The preview updates on its own.', 'ok', 4000);
    });
    const fieldName = { at: 'Time', id: 'Sound', vol: 'Volume' };
    cues.addEventListener('input', (e) => {
      const fld = e.target.dataset.f; if (!fld || !rowOf(e.target) || e.target.closest('.sx-need')) return;
      e.target.classList.add('dirty'); rowOf(e.target).classList.add('dirty');
      setCueStatus('Unsaved ' + (fieldName[fld] || 'change').toLowerCase() + ': press Enter or click away to save (Esc to undo).', 'dirty', 0);
    });
    cues.addEventListener('keydown', (e) => { const t = e.target; if (e.key === 'Escape' && t.dataset && t.dataset.f) { t.value = t.defaultValue; t.classList.remove('dirty'); const r = rowOf(t); if (r && !r.querySelector('input.dirty')) r.classList.remove('dirty'); setCueStatus('Change undone.', 'busy', 2500); t.blur(); } });
    cues.addEventListener('change', (e) => {
      const fld = e.target.dataset.f; if (!fld) return;
      if (fld === 'id') { const v = e.target.value.trim(); if (!S.sounds.some((s) => s.id === v)) { toast('That id is not in the library. Pick one from the list.', 'err'); setCueStatus('Not saved: that id is not in the library.', 'err', 6000); return load(); } }
      cueEdit(e.target, { op: 'set', patch: { [fld]: fld === 'id' ? e.target.value.trim() : Number(e.target.value) } }, (fieldName[fld] || 'Change') + ' saved');
    });
    /* drop a downloaded sound file straight onto a cue */
    const hasFiles = (e) => e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files');
    const clearOver = () => cues.querySelectorAll('.over').forEach((x) => x.classList.remove('over'));
    ['dragenter', 'dragover'].forEach((n) => cues.addEventListener(n, (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault(); e.dataTransfer.dropEffect = 'copy';
      const r = rowOf(e.target); if (!r) return;
      if (!r.classList.contains('over')) { clearOver(); r.classList.add('over'); }
    }));
    cues.addEventListener('dragleave', (e) => { const r = rowOf(e.target); if (r && !r.contains(e.relatedTarget)) r.classList.remove('over'); });
    cues.addEventListener('drop', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault(); clearOver();
      const r = rowOf(e.target), files = [...e.dataTransfer.files];
      if (!r || !files.length) return;
      guard(() => uploadFiles(files, { composition: r.dataset.comp, index: Number(r.dataset.i) }));
    });
    // a file dropped anywhere else on the tab must not make the browser navigate away from the app
    ['dragover', 'drop'].forEach((n) => root.addEventListener(n, (e) => { if (hasFiles(e) && !e.target.closest('#sxDrop, #sxCues')) e.preventDefault(); }));

    cues.addEventListener('click', (e) => {
      const at = e.target.closest('[data-addtrack]');
      if (at) return guard(async () => { await api('/api/sfx/add-track', { composition: at.dataset.addtrack }); await load(); toast('SfxTrack added: the sounds now play', 'ok'); });
      const b = e.target.closest('[data-a]'); if (!b) return;
      const r = rowOf(b), c = S.cues.find((x) => x.composition === r.dataset.comp && x.index === Number(r.dataset.i));
      if (b.dataset.a === 'cueplay' && c) play(c.id, 'cue:' + c.composition + ':' + c.index);
      if (b.dataset.a === 'mute' && c) cueEdit(b, { op: 'set', patch: { muted: !c.muted } }, c.muted ? 'Unmuted' : 'Muted');
      if (b.dataset.a === 'cuedel') { if (confirm('Remove this cue from the composition? (Undo in the top bar brings it back.)')) cueEdit(b, { op: 'remove' }, 'Cue removed'); }
      if (b.dataset.a === 'cuetrim' && c) openTrim(c.id, { composition: c.composition, index: c.index });
    });

    /* trimmer */
    const d = $('#sxTrim');
    d.addEventListener('click', (e) => {
      if (e.target.id === 'tCancel') closeTrim();
      if (e.target.id === 'tPlay') playSel();
      if (e.target.id === 'tSave') saveTrim();
    });
    d.addEventListener('change', (e) => {
      if (e.target.id === 'tS') T.start = Math.max(0, Math.min(+e.target.value || 0, T.end - 0.02));
      if (e.target.id === 'tE') T.end = Math.min(T.dur, Math.max(+e.target.value || T.dur, T.start + 0.02));
      syncTrim();
    });
    d.addEventListener('pointerdown', (e) => {
      if (e.target.id !== 'sxWave') return;
      const t = timeAt(e); T.drag = Math.abs(t - T.start) <= Math.abs(t - T.end) ? 'start' : 'end';
      e.target.setPointerCapture(e.pointerId); movePtr(e);
    });
    const movePtr = (e) => { if (!T.drag) return; const t = timeAt(e); if (T.drag === 'start') T.start = Math.min(t, T.end - 0.02); else T.end = Math.max(t, T.start + 0.02); syncTrim(); };
    d.addEventListener('pointermove', movePtr);
    d.addEventListener('pointerup', () => { T.drag = null; });
    d.addEventListener('close', () => { if (T.a) T.a.pause(); });
  }

  function deleteIds(ids) {
    const used = ids.filter((i) => S.usage[i]).length;
    const msg = `Delete ${ids.length} sound${ids.length === 1 ? '' : 's'}?` + (used ? `\n\n${used} of them ${used === 1 ? 'is' : 'are'} used by cues in this project. Those cues will show as unknown ids.` : '') + '\n\nThe files are removed from the library (the original downloads are not touched).';
    if (!confirm(msg)) return;
    guard(async () => { if (ids.includes(playingId)) stop(); const r = await api('/api/sfx/delete', { ids }); ids.forEach((i) => sel.delete(i)); await load(); toast(`Deleted ${r.removed}`, 'ok'); });
  }

  window.PastecutSfx = { load };
  document.addEventListener('pastecut-project-changed', () => { if (built) load(); });
})();
