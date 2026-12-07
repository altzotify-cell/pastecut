'use strict';
/*
 * Music tab (Phase E rewrite).
 *  - Library: drag and drop or pick several files, play with a live volume slider, trim into a new track, delete.
 *  - In this project: the `export const music = {...}` literal of every composition, editable (level, start, fades, ducking).
 *  The audition player runs through a Web Audio gain node, so moving the slider changes what you hear immediately (0 to 200 %).
 */
(() => {
  const host = document.querySelector('#tab-music');
  if (!host) return;
  const $ = (s, r = host) => r.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const toast = (m, k) => (window.toast ? window.toast(m, k) : console.log(m));
  const fmt = (s) => { s = Math.max(0, Math.round(s || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  const pct = (v) => Math.round((Number(v) || 0) * 100);
  const mediaUrl = (file) => '/media/music/' + String(file).split('/').map(encodeURIComponent).join('/');
  const AUDIO_RE = /\.(wav|mp3|m4a|ogg|flac|aac)$/i;

  async function api(url, body) {
    const r = await fetch(url, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json', 'x-pastecut': '1' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || r.statusText);
    return j;
  }
  const guard = async (fn) => { try { return await fn(); } catch (e) { toast(e.message, 'err'); } };

  const S = { tracks: [], items: [], errors: [], usage: {}, compositions: [], hasVoice: false };
  const sel = new Set();
  const levels = {}; // unsaved level of each library card, so a re-render does not snap the slider back
  let built = false;
  let target = ''; // composition chosen for "Use in composition"

  /* ------------------------------- audition player ------------------------------- */
  const P = { audio: null, ctx: null, gain: null, id: null, vol: 1 };
  function player() {
    if (P.audio) return P;
    P.audio = new Audio();
    P.audio.preload = 'auto';
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      P.ctx = new AC();
      const src = P.ctx.createMediaElementSource(P.audio);
      P.gain = P.ctx.createGain();
      src.connect(P.gain); P.gain.connect(P.ctx.destination);
    } catch { P.gain = null; } // no Web Audio: fall back to the element volume (max 100 %)
    P.audio.addEventListener('timeupdate', syncPlaying);
    P.audio.addEventListener('ended', () => { P.id = null; syncPlaying(); });
    P.audio.addEventListener('pause', syncPlaying);
    P.audio.addEventListener('play', syncPlaying);
    return P;
  }
  function setLevel(vol) {
    P.vol = vol;
    if (P.gain) P.gain.gain.value = vol; else if (P.audio) P.audio.volume = Math.min(1, vol);
  }
  async function playTrack(track, vol, from) {
    const p = player();
    if (p.ctx && p.ctx.state === 'suspended') await p.ctx.resume();
    if (p.id !== track.id) { p.audio.src = mediaUrl(track.file); p.id = track.id; }
    setLevel(vol);
    if (from !== undefined) p.audio.currentTime = from;
    await p.audio.play().catch((e) => toast('Could not play this track: ' + e.message, 'err'));
    syncPlaying();
  }
  function stopPlayer() { if (P.audio) P.audio.pause(); P.id = null; syncPlaying(); }
  function syncPlaying() {
    for (const card of host.querySelectorAll('.mu-card')) {
      const on = P.id === card.dataset.id, playing = on && P.audio && !P.audio.paused;
      card.classList.toggle('playing', !!playing);
      const b = $('[data-a="play"]', card); if (b) b.textContent = playing ? '■ Stop' : '▶ Play';
      const seek = $('.mu-seek', card), time = $('.mu-time', card), dur = Number(card.dataset.dur) || 0;
      if (on && P.audio) {
        if (!seek.matches(':active')) seek.value = P.audio.currentTime / (dur || 1) * 1000;
        time.textContent = fmt(P.audio.currentTime) + ' / ' + fmt(dur);
      } else if (!on) { seek.value = 0; time.textContent = '0:00 / ' + fmt(dur); }
    }
    for (const b of host.querySelectorAll('[data-a="hear"]')) {
      const on = P.id === b.dataset.id && P.audio && !P.audio.paused && b.dataset.live === '1';
      b.textContent = on ? '■ Stop' : '▶ Hear at this level';
    }
  }

  /* ----------------------------------- shell ----------------------------------- */
  function build() {
    host.innerHTML = `
    <div class="mu">
      <div class="mu-top">
        <div><h2>Music</h2><div class="muted small">Songs live in one library shared by every project. Add one to a composition and it plays in the preview, the render and the export.</div></div>
        <span style="flex:1"></span>
        <button class="sx-btn pri" id="muPick">Import music</button>
        <button class="sx-btn" id="muScan" title="Adds the files you put in library/music/packs">Scan packs folder</button>
        <button class="sx-btn" id="muFolder">Open music folder</button>
        <input type="file" id="muFile" accept=".wav,.mp3,.m4a,.ogg,.flac,.aac,audio/*" multiple hidden>
      </div>
      <div class="sx-drop mu-drop" id="muDrop">Drop songs here (several at once is fine), or click to choose<br><span class="small muted">WAV, MP3, M4A, OGG, FLAC, AAC · up to 80 MB each · converted locally to 48 kHz stereo and level-matched</span></div>
      <div id="muImporting"></div>
      <details class="sx-card" id="muMeta"><summary>Licence and author for the next import</summary>
        <div class="sx-tgrid"><label>Licence<input type="text" id="muLic" value="unknown" class="wide"></label><label>Author<input type="text" id="muAuth" class="wide" placeholder="optional"></label></div>
        <div class="muted small">Record this honestly: "unknown" never means cleared for publishing.</div></details>
      <div class="sx-card" id="muProject"></div>
      <details class="sx-card" id="muLoud"><summary><b>Loudness check of a finished video</b></summary>
        <div class="muted small" style="margin:6px 0">Measures how loud a render is (online platforms play around -14 LUFS) and can write a matched copy next to it. The original is never changed.</div>
        <div class="sx-line"><select id="muLoudFile"></select>
          <label class="small muted">Target LUFS <input type="number" id="muLoudTarget" value="-14" min="-30" max="-5" step="1" style="width:64px"></label>
          <button class="sx-btn" id="muLoudMeasure">Measure</button>
          <button class="sx-btn pri" id="muLoudNorm">Make a loudness-matched copy</button></div>
        <div class="small" id="muLoudOut" style="margin-top:6px"></div></details>
      <div class="sx-card">
        <div class="sx-line"><h3>Library</h3><span class="muted small" id="muCount"></span><span style="flex:1"></span>
          <label class="small muted">Use in <select id="muTarget"></select></label>
          <button class="sx-btn bad" id="muDelSel" hidden>Delete selected</button></div>
        <div class="mu-list" id="muList"></div>
      </div>
    </div>
    <dialog id="muTrim"></dialog>`;
    wire();
    built = true;
  }

  /* ------------------------------------ data ------------------------------------ */
  async function load() {
    if (!built) build();
    try { Object.assign(S, await api('/api/music/state')); }
    catch (e) { toast(e.message, 'err'); return; }
    for (const id of [...sel]) if (!S.tracks.some((t) => t.id === id)) sel.delete(id);
    if (!S.compositions.includes(target)) target = S.items[0]?.composition || S.compositions[0] || '';
    render();
  }

  function render() {
    $('#muCount').textContent = S.tracks.length ? `${S.tracks.length} track${S.tracks.length === 1 ? '' : 's'}` : '';
    $('#muTarget').innerHTML = S.compositions.length ? S.compositions.map((c) => `<option ${c === target ? 'selected' : ''}>${esc(c)}</option>`).join('') : '<option value="">(no compositions yet)</option>';
    $('#muDelSel').hidden = !sel.size;
    $('#muDelSel').textContent = `Delete ${sel.size} selected`;
    renderProject();
    renderList();
    syncPlaying();
    loadLoudFiles();
  }

  async function loadLoudFiles() {
    const sel = $('#muLoudFile'); if (!sel) return;
    try {
      const r = await api('/api/renders');
      const keep = sel.value;
      const items = (r.items || []).filter((it) => it.kind !== 'sequence' && /\.(mp4|m4v|mov|webm)$/i.test(it.name) && !/^Test overlays\//.test(it.name));
      sel.innerHTML = items.length ? items.map((it) => `<option value="${esc(it.name)}">${esc(it.name)}</option>`).join('') : '<option value="">(no rendered videos yet)</option>';
      if (keep && items.some((it) => it.name === keep)) sel.value = keep;
    } catch { /* renders list is optional here */ }
  }
  async function loudAction(norm) {
    const file = $('#muLoudFile').value, out = $('#muLoudOut');
    if (!file) { out.textContent = 'Render a video first (Render tab).'; return; }
    const btns = [$('#muLoudMeasure'), $('#muLoudNorm')]; btns.forEach((b) => { b.disabled = true; });
    out.textContent = norm ? 'Making the copy…' : 'Measuring…';
    try {
      if (!norm) {
        const r = await api('/api/music/measure-render', { file });
        out.textContent = r.noAudio ? 'This render has no audio (it was rendered muted).' : r.silent ? 'This render is silent.'
          : `${r.lufs} LUFS · true peak ${r.truePeak} dBTP · range ${r.lra} LU.` + (r.truePeak > -1 ? ' Peaks are very close to clipping.' : '');
      } else {
        const r = await api('/api/music/normalize-render', { file, target: Number($('#muLoudTarget').value) || -14 });
        out.textContent = `Saved renders/${r.file}: ${r.before} LUFS → ${r.after == null ? '?' : r.after} LUFS (target ${r.target}).`;
        toast('Matched copy saved in renders', 'ok');
        loadLoudFiles();
      }
    } catch (e) { out.textContent = e.message; toast(e.message, 'err'); }
    finally { btns.forEach((b) => { b.disabled = false; }); }
  }

  function renderProject() {
    const box = $('#muProject');
    const rows = S.items.map((m) => {
      const t = S.tracks.find((x) => x.id === m.id);
      const opts = S.tracks.map((x) => `<option value="${esc(x.id)}" ${x.id === m.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('');
      return `<div class="mu-use" data-comp="${esc(m.composition)}" data-id="${esc(m.id || '')}">
        <div class="mu-use-head"><strong>${esc(m.composition)}</strong>
          ${t ? '' : `<span class="bad small">Unknown track "${esc(m.id)}"</span>`}
          <span style="flex:1"></span>
          <button class="sx-ico ${m.muted ? 'on' : ''}" data-a="umute" title="${m.muted ? 'Unmute' : 'Mute'}">${m.muted ? '🔇' : '🔊'}</button>
          ${t ? `<button class="sx-ico" data-a="utrim" title="Trim this song, then use the trimmed copy here">✂</button>` : ''}
          <button class="sx-ico" data-a="uremove" title="Remove music from this composition">🗑</button></div>
        <div class="mu-use-grid">
          <label>Track<select data-f="id">${opts}</select></label>
          <label class="mu-wide">Level <b data-out="vol">${pct(m.vol ?? 0.25)}%</b><input type="range" data-f="vol" min="0" max="100" step="1" value="${pct((m.vol ?? 0.25) / 2)}"></label>
          <label>Starts at (s)<input type="number" data-f="at" min="0" step="0.5" value="${m.at ?? 0}"></label>
          <label>Fade in (s)<input type="number" data-f="fadeIn" min="0" step="0.5" value="${m.fadeIn ?? 1}"></label>
          <label>Fade out (s)<input type="number" data-f="fadeOut" min="0" step="0.5" value="${m.fadeOut ?? 2}"></label>
          <label class="check"><input type="checkbox" data-f="duck" ${m.duck === false ? '' : 'checked'}> Lower under voice</label>
          <label>Level while speaking<select data-f="duckTo">${[[0.15, 'Very low (15%)'], [0.3, 'Low (30%)'], [0.5, 'Medium (50%)'], [0.75, 'Slight (75%)']].map(([v, l]) => `<option value="${v}" ${Math.abs((m.duckTo ?? 0.3) - v) < 0.01 ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
          <label class="check"><input type="checkbox" data-f="loop" ${m.loop === false ? '' : 'checked'}> Repeat to fill the video</label>
          ${t ? `<button class="sx-btn" data-a="hear" data-id="${esc(m.id)}" data-live="1">▶ Hear at this level</button>` : ''}
        </div></div>`;
    });
    const errs = S.errors.map((e) => `<div class="mu-warn">${esc(e.composition)}: ${esc(e.reason)}${e.fixable ? ` <button class="sx-btn" data-a="addtrack" data-comp="${esc(e.composition)}">Add it for me</button>` : ''}</div>`);
    box.innerHTML = `<h3>In this project</h3>` +
      (rows.length ? rows.join('') : `<p class="muted small" style="margin:6px 0 0">No composition has music yet. Pick a composition in <b>Use in</b> below and press <b>Use in composition</b> on a track, or paste an LLM reply that contains a <code>music</code> literal.</p>`) +
      errs.join('') +
      `<p class="muted small" style="margin:8px 0 0">${rows.length ? 'Changes save as you make them, and the preview follows. ' : ''}${S.hasVoice ? 'Ducking follows your generated voiceover.' : 'Ducking needs a generated voiceover (Voice tab); without one the music plays at the level you set.'} The Level slider here is the volume of the bed in the video: about 15 to 35% sits well under speech.</p>`;
  }

  function trackCard(t) {
    const used = S.usage[t.id] || 0;
    const vol = levels[t.id] ?? t.vol ?? 0.25;
    return `<article class="mu-card" data-id="${esc(t.id)}" data-dur="${t.duration || 0}">
      <div class="mu-card-head"><input type="checkbox" data-a="sel" ${sel.has(t.id) ? 'checked' : ''} title="Select for bulk delete">
        <div class="mu-title"><strong title="${esc(t.name)}">${esc(t.name)}</strong><code>${esc(t.id)}</code></div>
        <button class="sx-ico ${t.favorite ? 'on' : ''}" data-a="fav" title="Favorite (listed first for the LLM)">${t.favorite ? '★' : '☆'}</button>
        <button class="sx-ico" data-a="trim" title="Trim into a new track">✂</button>
        <button class="sx-ico" data-a="del" title="Delete this track">🗑</button></div>
      <div class="mu-play"><button class="sx-btn" data-a="play">▶ Play</button>
        <input type="range" class="mu-seek" min="0" max="1000" value="0" title="Seek"><span class="mu-time muted small">0:00 / ${fmt(t.duration)}</span></div>
      <label class="mu-level">Level <b class="mu-vol-out">${pct(vol)}%</b><input type="range" class="mu-vol" min="0" max="100" value="${pct(vol / 2)}" title="Drag while it plays to hear the change"></label>
      <div class="mu-actions"><button class="sx-btn pri" data-a="use" ${S.compositions.length ? '' : 'disabled'}>Use in composition</button>
        <button class="sx-btn" data-a="savevol" title="Remember this level as the starting level whenever this track is added">Save as default level</button>
        ${used ? `<span class="small muted">in ${used} composition${used === 1 ? '' : 's'}</span>` : ''}</div>
      <details class="mu-more"><summary class="small muted">Details · ${fmt(t.duration)} · ${esc(t.license || 'unknown')}</summary>
        <div class="sx-tgrid"><label>Name<input type="text" data-f="name" value="${esc(t.name)}" maxlength="100"></label>
          <label>Licence<input type="text" data-f="license" value="${esc(t.license || 'unknown')}" maxlength="120"></label>
          <label>Author<input type="text" data-f="author" value="${esc(t.author || '')}" maxlength="100"></label></div>
        <button class="sx-btn" data-a="details">Save details</button>
        <div class="small muted" style="margin-top:6px">Source: ${esc(t.source || 'unknown')} · Added ${esc(String(t.added || '').slice(0, 10))}</div></details>
    </article>`;
  }

  function renderList() {
    const list = $('#muList');
    if (!S.tracks.length) { list.innerHTML = '<div class="empty">No music yet. Drop a song on the box above, or put files in library/music/packs and press Scan.</div>'; return; }
    const tracks = [...S.tracks].sort((a, b) => (b.favorite ? 1 : 0) - (a.favorite ? 1 : 0) || String(b.added).localeCompare(String(a.added)));
    // Keep a playing card (and its audio position) alive when the list re-renders.
    list.innerHTML = tracks.map(trackCard).join('');
  }

  /* ----------------------------------- import ----------------------------------- */
  const importing = new Map();
  function drawImporting() {
    $('#muImporting').innerHTML = [...importing.values()].map((i) => `<div class="mu-imp ${i.err ? 'bad' : ''}">${esc(i.name)} <span class="muted small">${esc(i.err || i.state)}</span></div>`).join('');
  }
  const readAsDataUrl = (file) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(new Error('Could not read that file.')); r.readAsDataURL(file); });
  async function importFiles(files) {
    const list = [...files].filter((f) => AUDIO_RE.test(f.name) || f.type.startsWith('audio/'));
    const skipped = files.length - list.length;
    if (skipped) toast(`${skipped} file${skipped === 1 ? ' was' : 's were'} skipped (not an audio file).`, 'err');
    if (!list.length) return;
    let ok = 0;
    for (const file of list) {
      const key = file.name + '|' + file.size + '|' + Math.random();
      if (file.size > 80 * 1024 * 1024) { importing.set(key, { name: file.name, err: 'larger than 80 MB, skipped' }); drawImporting(); continue; }
      importing.set(key, { name: file.name, state: 'reading…' }); drawImporting();
      try {
        const data = await readAsDataUrl(file);
        importing.get(key).state = 'converting and level-matching…'; drawImporting();
        await api('/api/music/import', { filename: file.name, license: $('#muLic').value.trim() || 'unknown', author: $('#muAuth').value.trim(), data });
        importing.delete(key); ok++;
      } catch (e) { importing.set(key, { name: file.name, err: e.message }); }
      drawImporting();
      await load();
    }
    if (ok) toast(`Imported ${ok} track${ok === 1 ? '' : 's'}.`, 'ok');
    setTimeout(() => { for (const [k, v] of importing) if (v.err) importing.delete(k); drawImporting(); }, 8000);
  }

  /* ----------------------------------- trimmer ----------------------------------- */
  const T = { id: null, dur: 0, peaks: [], start: 0, end: 0, drag: null, use: null, a: null };
  async function openTrim(id, use) {
    const t = S.tracks.find((x) => x.id === id); if (!t) return;
    stopPlayer();
    Object.assign(T, { id, use: use || null, dur: t.duration, start: 0, end: t.duration, peaks: [] });
    const d = $('#muTrim');
    d.innerHTML = `<h3 style="margin:0 0 4px">Trim <code>${esc(id)}</code></h3>
      <p class="muted small" style="margin:0 0 8px">Drag the gold handles (or click the wave) to keep a part. Saves a new track; the original stays.</p>
      <canvas id="muWave" width="1280" height="220"></canvas>
      <div class="sx-tgrid">
        <label>Start (s)<input type="number" id="tS" step="0.1" min="0"></label>
        <label>End (s)<input type="number" id="tE" step="0.1" min="0"></label>
        <label>Fade in (s)<input type="number" id="tFi" value="0.05" step="0.05" min="0" max="30"></label>
        <label>Fade out (s)<input type="number" id="tFo" value="0.5" step="0.1" min="0" max="30"></label>
        <label>Volume (%)<input type="number" id="tG" value="100" min="10" max="400"></label>
        <label>New name<input class="wide" type="text" id="tN" value="${esc(t.name)} trim"></label>
      </div>
      <div class="sx-line"><button class="sx-btn" id="tPlay">▶ Play selection</button><span id="tLen" class="muted small"></span><span style="flex:1"></span>
        <button class="sx-btn" id="tCancel">Cancel</button><button class="sx-btn pri" id="tSave">${use ? 'Save and use in ' + esc(use.composition) : 'Save as new track'}</button></div>`;
    d.showModal();
    try { const w = await api('/api/music/waveform', { id, points: 800 }); T.peaks = w.peaks; T.dur = w.duration || t.duration; T.end = T.dur; } catch (e) { toast(e.message, 'err'); }
    syncTrim();
  }
  function syncTrim() {
    const c = $('#muWave'); if (!c) return;
    $('#tS').value = T.start.toFixed(1); $('#tE').value = T.end.toFixed(1);
    $('#tLen').textContent = `Keeps ${fmt(T.end - T.start)} of ${fmt(T.dur)}`;
    const g = c.getContext('2d'), w = c.width, h = c.height, x = (t) => t / T.dur * w;
    g.clearRect(0, 0, w, h);
    g.fillStyle = 'rgba(240,203,69,.14)'; g.fillRect(x(T.start), 0, x(T.end) - x(T.start), h);
    g.strokeStyle = '#78a9ff'; g.beginPath();
    T.peaks.forEach((p, i) => { const xx = i / T.peaks.length * w; g.moveTo(xx, h / 2 - p * h / 2); g.lineTo(xx, h / 2 + p * h / 2); });
    g.stroke();
    g.fillStyle = '#f0cb45';
    for (const t of [T.start, T.end]) g.fillRect(x(t) - 2, 0, 4, h);
  }
  const timeAt = (e) => { const c = $('#muWave'), r = c.getBoundingClientRect(); return Math.max(0, Math.min(T.dur, (e.clientX - r.left) / r.width * T.dur)); };
  function stopSel() { if (T.a) { T.a.pause(); clearInterval(T.timer); T.a = null; } const b = $('#tPlay'); if (b) { b.textContent = '▶ Play selection'; b.classList.remove('pri'); } }
  function playSel() {
    if (T.a) return stopSel();
    const t = S.tracks.find((x) => x.id === T.id); if (!t) return;
    T.a = new Audio(mediaUrl(t.file));
    T.a.currentTime = T.start; T.a.play().catch(() => stopSel());
    const pb = $('#tPlay'); pb.textContent = '■ Stop'; pb.classList.add('pri');
    T.timer = setInterval(() => { if (!T.a || T.a.currentTime >= T.end || T.a.ended) stopSel(); }, 30);
  }
  async function saveTrim() {
    const btn = $('#tSave'); btn.disabled = true;
    try {
      const r = await api('/api/music/trim', { id: T.id, start: T.start, end: T.end, fadeIn: +$('#tFi').value, fadeOut: +$('#tFo').value, gain: (+$('#tG').value || 100) / 100, name: $('#tN').value, replace: T.use });
      closeTrim(); await load(); toast(T.use ? `${T.use.composition} now uses "${r.track.name}"` : `Saved "${r.track.name}"`, 'ok');
    } catch (e) { toast(e.message, 'err'); btn.disabled = false; }
  }
  function closeTrim() { stopSel(); const d = $('#muTrim'); if (d.open) d.close(); }

  /* --------------------------------- project edits --------------------------------- */
  const timers = {};
  function useEdit(comp, patch, delay = 0, reload = true) {
    clearTimeout(timers[comp]);
    timers[comp] = setTimeout(() => guard(async () => {
      const r = await api('/api/music/use', { composition: comp, patch });
      const m = S.items.find((x) => x.composition === comp); if (m) Object.assign(m, r.music);
      if (reload) await load();
    }), delay);
  }
  function deleteIds(ids) {
    const used = ids.filter((i) => S.usage[i]).length;
    const names = ids.map((i) => S.tracks.find((t) => t.id === i)?.name || i);
    const msg = `Delete ${ids.length === 1 ? '"' + names[0] + '"' : ids.length + ' tracks'}?` + (used ? `\n\n${used === 1 ? 'It is' : used + ' of them are'} used by a composition in this project. Those compositions will show an unknown track.` : '') + '\n\nThe files are removed from Pastecut\'s music library (your original downloads are not touched).';
    if (!confirm(msg)) return;
    guard(async () => { if (ids.includes(P.id)) stopPlayer(); const r = await api('/api/music/delete', { ids }); ids.forEach((i) => sel.delete(i)); await load(); toast(`Deleted ${r.removed}`, 'ok'); });
  }

  /* ------------------------------------ wiring ------------------------------------ */
  function wire() {
    const file = $('#muFile'), drop = $('#muDrop');
    $('#muPick').onclick = () => file.click();
    drop.onclick = () => file.click();
    file.onchange = () => { const f = [...file.files]; file.value = ''; importFiles(f); };
    // The whole tab is a drop target; the box just shows the state.
    let depth = 0;
    host.addEventListener('dragenter', (e) => { if (!e.dataTransfer?.types?.includes('Files')) return; e.preventDefault(); depth++; drop.classList.add('over'); });
    host.addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
    host.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) drop.classList.remove('over'); });
    host.addEventListener('drop', (e) => {
      if (!e.dataTransfer?.files?.length) return;
      e.preventDefault(); depth = 0; drop.classList.remove('over');
      importFiles(e.dataTransfer.files);
    });
    $('#muScan').onclick = () => guard(async () => { const b = $('#muScan'); b.disabled = true; try { const r = await api('/api/music/scan', {}); await load(); toast(`Scan finished: ${r.added} new, ${r.total} total.`, 'ok'); } finally { b.disabled = false; } });
    $('#muLoudMeasure').onclick = () => loudAction(false);
    $('#muLoudNorm').onclick = () => loudAction(true);
    $('#muLoud').addEventListener('toggle', () => { if ($('#muLoud').open) loadLoudFiles(); });
    $('#muFolder').onclick = () => guard(() => api('/api/music/open-folder', { folder: 'packs' }));
    $('#muDelSel').onclick = () => deleteIds([...sel]);
    $('#muTarget').onchange = (e) => { target = e.target.value; };

    host.addEventListener('click', (e) => {
      const b = e.target.closest('[data-a]'); if (!b) return;
      const a = b.dataset.a, card = b.closest('.mu-card'), row = b.closest('.mu-use');
      const t = card && S.tracks.find((x) => x.id === card.dataset.id);
      if (a === 'play' && t) {
        if (P.id === t.id && P.audio && !P.audio.paused) return stopPlayer();
        return playTrack(t, (+$('.mu-vol', card).value / 100) * 2);
      }
      if (a === 'hear') {
        const tr = S.tracks.find((x) => x.id === b.dataset.id); if (!tr) return;
        if (P.id === tr.id && P.audio && !P.audio.paused) return stopPlayer();
        return playTrack(tr, (+$('[data-f="vol"]', row).value / 100) * 2, 0);
      }
      if (a === 'fav' && t) return guard(async () => { await api('/api/music/update', { id: t.id, favorite: !t.favorite }); await load(); });
      if (a === 'trim' && t) return openTrim(t.id);
      if (a === 'del' && t) return deleteIds([t.id]);
      if (a === 'use' && t) {
        if (!target) return toast('Pick a composition first (Use in).', 'err');
        return guard(async () => { await api('/api/music/use', { composition: target, patch: { id: t.id, vol: (+$('.mu-vol', card).value / 100) * 2 } }); await load(); toast(`${target} now plays "${t.name}". Check the preview.`, 'ok'); });
      }
      if (a === 'savevol' && t) return guard(async () => { await api('/api/music/update', { id: t.id, vol: (+$('.mu-vol', card).value / 100) * 2 }); delete levels[t.id]; await load(); toast('Default level saved.', 'ok'); });
      if (a === 'details' && t) return guard(async () => {
        await api('/api/music/update', { id: t.id, name: $('[data-f="name"]', card).value.trim() || t.name, license: $('[data-f="license"]', card).value.trim() || 'unknown', author: $('[data-f="author"]', card).value.trim() });
        await load(); toast('Details saved.', 'ok');
      });
      if (a === 'umute' && row) { const m = S.items.find((x) => x.composition === row.dataset.comp); return useEdit(row.dataset.comp, { muted: !m?.muted }); }
      if (a === 'utrim' && row) return openTrim(row.dataset.id, { composition: row.dataset.comp });
      if (a === 'uremove' && row) { if (!confirm(`Remove the music from ${row.dataset.comp}?`)) return; return guard(async () => { await api('/api/music/remove', { composition: row.dataset.comp }); await load(); }); }
      if (a === 'addtrack') return guard(async () => { await api('/api/music/add-track', { composition: b.dataset.comp }); await load(); });
    });
    host.addEventListener('change', (e) => {
      const el = e.target, card = el.closest('.mu-card'), row = el.closest('.mu-use');
      if (el.dataset.a === 'sel' && card) { el.checked ? sel.add(card.dataset.id) : sel.delete(card.dataset.id); render(); return; }
      if (row && el.dataset.f) {
        const f = el.dataset.f, v = el.type === 'checkbox' ? el.checked : el.value;
        if (f === 'vol') return; // saved on release (below)
        useEdit(row.dataset.comp, { [f]: ['id', 'duck', 'loop', 'muted'].includes(f) ? v : Number(v) });
      }
    });
    host.addEventListener('input', (e) => {
      const el = e.target, card = el.closest('.mu-card'), row = el.closest('.mu-use');
      if (card && el.classList.contains('mu-vol')) {
        const v = +el.value / 100 * 2; levels[card.dataset.id] = v; $('.mu-vol-out', card).textContent = pct(v) + '%';
        if (P.id === card.dataset.id) setLevel(v); // live: you hear it as you drag
      }
      if (card && el.classList.contains('mu-seek') && P.id === card.dataset.id && P.audio) P.audio.currentTime = el.value / 1000 * (+card.dataset.dur || 0);
      if (row && el.dataset.f === 'vol') {
        const v = +el.value / 100 * 2; $('[data-out="vol"]', row).textContent = pct(v) + '%';
        if (P.id === row.dataset.id) setLevel(v);
        useEdit(row.dataset.comp, { vol: v }, 450, false); // no re-render, the slider is still in your hand
      }
    });
    // Dragging the seek bar of a card that is not playing starts nothing; clicking Play does.

    const d = $('#muTrim');
    d.addEventListener('click', (e) => {
      if (e.target.id === 'tCancel') closeTrim();
      if (e.target.id === 'tPlay') playSel();
      if (e.target.id === 'tSave') saveTrim();
    });
    d.addEventListener('change', (e) => {
      if (e.target.id === 'tS') T.start = Math.max(0, Math.min(+e.target.value || 0, T.end - 0.5));
      if (e.target.id === 'tE') T.end = Math.min(T.dur, Math.max(+e.target.value || T.dur, T.start + 0.5));
      syncTrim();
    });
    const movePtr = (e) => { if (!T.drag) return; const t = timeAt(e); if (T.drag === 'start') T.start = Math.min(t, T.end - 0.5); else T.end = Math.max(t, T.start + 0.5); syncTrim(); };
    d.addEventListener('pointerdown', (e) => {
      if (e.target.id !== 'muWave') return;
      const t = timeAt(e); T.drag = Math.abs(t - T.start) <= Math.abs(t - T.end) ? 'start' : 'end';
      e.target.setPointerCapture(e.pointerId); movePtr(e);
    });
    d.addEventListener('pointermove', movePtr);
    d.addEventListener('pointerup', () => { T.drag = null; });
    d.addEventListener('close', () => stopSel());
  }

  build();
  load();
  window.PastecutMusic = { load };
  if (typeof tabHooks !== 'undefined') tabHooks.music = load;
  document.addEventListener('pastecut-project-changed', () => { if (built) load(); });
})();
