'use strict';
/*
 * Local SFX library (rewritten in build 9).
 *
 * - Every sound has a stable id "<category>/<name>-NN". Ids are what the LLM sees.
 * - Imported packs are kept as they came (ogg/wav are fine for Remotion and for the export step).
 *   Nothing is re-encoded and nothing needs auditioning: a single decode pass measures the duration,
 *   the loudest moment (peak_s, where a cue's "at" lands) and a level-matching `gain`.
 * - Cue edits (swap / mute / volume / remove) rewrite the `export const sfx = [...]` literal inside the
 *   composition itself (with an undo snapshot), so the render and the export always agree.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { readZip } = require('./zip');

const AUDIO_EXT = new Set(['.wav', '.mp3', '.m4a', '.ogg', '.flac', '.aac', '.mp4', '.mov', '.mkv', '.webm', '.m4v']);
const PACK_EXT = ['.wav', '.flac', '.ogg', '.mp3', '.m4a', '.aac']; // order = preference when a pack ships the same sound twice
const CATEGORIES = ['impact', 'ui', 'scifi', 'foley', 'transition', 'stinger', 'ambience', 'other'];
const slug = (s) => String(s || 'sound').toLowerCase().replace(/\.[^.]+$/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'sound';
const num = (v, d, min, max) => Math.min(max, Math.max(min, Number.isFinite(Number(v)) ? Number(v) : d));
const words = (s) => String(s || '').replace(/\.[^.]+$/, '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([a-zA-Z])(\d)/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const packSlug = (s) => slug(String(s).replace(/\.zip$/i, '').replace(/^kenney[_\s-]+/i, '')) || 'pack';

module.exports = function initSfx(ctx) {
  const { api, log, sse, HttpError, readJson, media } = ctx;
  const root = () => path.join(ctx.LIBRARY, 'sfx');
  const catalogFile = () => path.join(root(), 'catalog.json');
  const projectPublic = () => path.join(ctx.PROJECT, 'public', 'sfx');
  const compDir = () => path.join(ctx.PROJECT, 'src', 'compositions');

  /* ---------------------------- catalog storage ---------------------------- */
  const ensure = () => {
    for (const d of ['packs', 'starter', 'mine', 'credits', 'incoming']) fs.mkdirSync(path.join(root(), d), { recursive: true });
    fs.mkdirSync(projectPublic(), { recursive: true });
    if (!fs.existsSync(catalogFile())) fs.writeFileSync(catalogFile(), JSON.stringify({ version: 1, sounds: [] }, null, 2));
  };
  let cache = null;
  const readCatalog = () => {
    if (cache) return cache;
    ensure();
    try { const x = JSON.parse(fs.readFileSync(catalogFile(), 'utf8')); cache = { version: 1, sounds: Array.isArray(x.sounds) ? x.sounds : [] }; }
    catch { cache = { version: 1, sounds: [] }; }
    return cache;
  };
  const writeCatalog = (c) => {
    cache = c;
    fs.mkdirSync(root(), { recursive: true });
    const tmp = catalogFile() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(c, null, 2));
    fs.renameSync(tmp, catalogFile());
    try { fs.writeFileSync(path.join(root(), 'SOUNDS.md'), llmText({ forFile: true })); } catch { /* best effort */ }
  };
  const listSounds = () => readCatalog().sounds;
  const find = (id) => listSounds().find((s) => s.id === id);
  const abs = (s) => path.join(root(), s.file);

  /* ------------------------------- ids & tags ------------------------------ */
  const makeId = (category, base, sounds) => {
    let stem = String(base || 'sound').replace(/\.[^.]+$/, '').replace(/([a-z])([A-Z])/g, '$1-$2').replace(/([a-zA-Z])(\d)/g, '$1-$2').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'sound';
    if (stem.startsWith(category + '-')) stem = stem.slice(category.length + 1);
    if (!stem || stem === category) stem = 'sound';
    const m = stem.match(/-(\d{1,3})$/);
    let n = m ? Math.max(1, Number(m[1]) % 100) : 1;
    if (m) stem = stem.slice(0, -m[0].length) || 'sound';
    stem = stem.slice(0, 40);
    const taken = new Set(sounds.map((s) => s.id));
    let id;
    do { id = `${category}/${stem}-${String(n).padStart(2, '0')}`; n++; } while (taken.has(id));
    return id;
  };

  const categorize = (name, pack) => {
    const w = words(name), t = ' ' + w.join(' ') + ' ', p = ' ' + words(pack).join(' ') + ' ';
    const any = (re, s) => re.test(s);
    let def = null;
    if (any(/ interface | ui /, p)) def = 'ui';
    else if (any(/ jingles? | stingers? /, p)) def = 'stinger';
    else if (any(/ sci | scifi | digital /, p)) def = 'scifi';
    else if (any(/ rpg /, p)) def = 'foley';
    else if (any(/ impact /, p)) def = 'impact';
    if (def === 'scifi' && any(/ explosion | crunch | impact | crash /, t)) return 'impact';
    if ((def === 'impact' || def === 'foley' || !def) && any(/ foot | footstep | footsteps | step | cloth | leather | book | coin | coins | creak | door | knife | chop | belt | drawer | pot | latch /, t)) return 'foley';
    if (def) return def;
    if (any(/ impact | hit | punch | slam | crash | break | smash | thud | explosion | boom /, t)) return 'impact';
    if (any(/ click | button | toggle | notification | menu | beep | select | tick | pop | ding | confirm /, t)) return 'ui';
    if (any(/ laser | engine | robot | space | zap | phaser | power | tech /, t)) return 'scifi';
    if (any(/ whoosh | sweep | riser | downlifter | swell | transition | glitch | swish /, t)) return 'transition';
    if (any(/ jingle | stinger | logo | intro | outro /, t)) return 'stinger';
    if (any(/ ambience | ambient | wind | rain | crowd | room | forest | loop /, t)) return 'ambience';
    return 'other';
  };

  /* ------------------------------ analysis (1 pass) ------------------------ */
  // The bundled ffmpeg has no raw/f32le muxer, so decode to a mono 8 kHz 16-bit WAV on a pipe and read the data chunk.
  const decode = (file) => new Promise((resolve, reject) => {
    const bin = media.findBin('ffmpeg');
    if (!bin) return reject(new Error('ffmpeg was not found. Click "Install dependencies" first.'));
    const p = spawn(bin, ['-v', 'error', '-nostdin', '-i', file, '-t', '300', '-vn', '-ac', '1', '-ar', '8000', '-c:a', 'pcm_s16le', '-f', 'wav', '-'], { windowsHide: true });
    const chunks = []; let err = '';
    p.stdout.on('data', (d) => chunks.push(d));
    p.stderr.on('data', (d) => { err += d.toString(); });
    p.on('error', reject);
    p.on('close', (code) => {
      const buf = Buffer.concat(chunks);
      if (code !== 0 || buf.length < 48) return reject(new Error(err.split('\n').filter(Boolean).slice(-1)[0] || 'could not decode'));
      let pos = 12, data = -1;
      while (pos + 8 <= buf.length) {
        const id = buf.toString('latin1', pos, pos + 4);
        if (id === 'data') { data = pos + 8; break; }
        pos += 8 + buf.readUInt32LE(pos + 4) + (buf.readUInt32LE(pos + 4) % 2);
      }
      if (data < 0) return reject(new Error('no audio data'));
      const n = Math.floor((buf.length - data) / 2), a = new Float32Array(n);
      for (let i = 0; i < n; i++) a[i] = buf.readInt16LE(data + i * 2) / 32768;
      if (!n) return reject(new Error('empty audio'));
      resolve(a);
    });
  });
  async function analyze(file) {
    const a = await decode(file);
    let peak = 0, sq = 0;
    for (let i = 0; i < a.length; i++) { const v = Math.abs(a[i]); if (v > peak) peak = v; sq += a[i] * a[i]; }
    const win = Math.min(160, a.length); // 20 ms
    let e = 0; for (let i = 0; i < win; i++) e += a[i] * a[i];
    let best = e, at = 0;
    for (let i = win; i < a.length; i++) { e += a[i] * a[i] - a[i - win] * a[i - win]; if (e > best) { best = e; at = i - win + 1; } }
    const duration = a.length / 8000;
    return {
      duration: +duration.toFixed(3),
      peak_s: +Math.min(duration, (at + win / 2) / 8000).toFixed(3),
      loudness: +(20 * Math.log10(Math.sqrt(sq / a.length) || 1e-6)).toFixed(1),
      gain: +Math.min(3, Math.max(0.25, 0.6 / (peak || 1))).toFixed(2),
    };
  }

  /* ------------------------------- import job ------------------------------ */
  let job = { running: false, total: 0, done: 0, added: 0, skipped: 0, failed: 0, label: '', message: '', error: '' };
  const jobBusy = () => { if (job.running) throw new HttpError(409, 'An import is already running. Wait for it to finish.'); };

  const safeRel = (rel) => String(rel).replace(/\\/g, '/').split('/').filter((x) => x && x !== '.' && x !== '..' && !/^[A-Za-z]:$/.test(x)).map((x) => x.replace(/[<>:"|?*]/g, '_')).join('/');
  const srcKey = (pack, rel) => pack + '/' + path.basename(rel).replace(/\.[^.]+$/, '').toLowerCase();

  /** [{pack, rel, ext, read():Buffer | file}] from a zip buffer. */
  function fromZip(buf, zipName) {
    const pack = packSlug(zipName), entries = readZip(buf);
    const licenseText = entries.filter((e) => /licen[sc]e/i.test(path.basename(e.name)) && /\.(txt|md)$/i.test(e.name)).map((e) => e.data.toString('utf8')).join('\n');
    const items = entries.filter((e) => PACK_EXT.includes(path.extname(e.name).toLowerCase()) && !/__MACOSX|\/\._/.test(e.name)).map((e) => ({ pack, rel: safeRel(e.name), data: e.data }));
    return { pack, items, licenseText, kenney: /^kenney/i.test(path.basename(zipName)) };
  }
  /** Walks a file/folder/zip path into pack groups. */
  function gather(input) {
    const groups = [];
    const st = fs.statSync(input);
    const addDir = (dir, packName) => {
      const files = []; let seen = 0;
      const walk = (d, depth) => {
        if (depth > 6 || seen > 20000) return;
        for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
          seen++;
          const p = path.join(d, ent.name);
          if (ent.isDirectory()) { if (!/^(node_modules|\.git|__MACOSX)$/.test(ent.name)) walk(p, depth + 1); }
          else files.push(p);
        }
      };
      walk(dir, 0);
      const licenseText = files.filter((f) => /licen[sc]e/i.test(path.basename(f)) && /\.(txt|md)$/i.test(f)).slice(0, 3).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
      const items = files.filter((f) => PACK_EXT.includes(path.extname(f).toLowerCase())).map((f) => ({ pack: packName, rel: safeRel(path.relative(dir, f)), file: f }));
      if (items.length) groups.push({ pack: packName, items, licenseText, kenney: /^kenney/i.test(path.basename(dir)) });
      return files;
    };
    if (st.isFile()) {
      const ext = path.extname(input).toLowerCase();
      if (ext === '.zip') groups.push(fromZip(fs.readFileSync(input), path.basename(input)));
      else if (PACK_EXT.includes(ext)) groups.push({ pack: 'imported', items: [{ pack: 'imported', rel: path.basename(input), file: input }], licenseText: '', kenney: false });
      return groups;
    }
    // Folder: loose audio directly inside = one pack named after the folder; each sub-folder = a pack; zips = packs.
    const top = fs.readdirSync(input, { withFileTypes: true });
    const loose = top.filter((e) => e.isFile() && PACK_EXT.includes(path.extname(e.name).toLowerCase()));
    if (loose.length) groups.push({ pack: packSlug(path.basename(input)), items: loose.map((e) => ({ pack: packSlug(path.basename(input)), rel: e.name, file: path.join(input, e.name) })), licenseText: '', kenney: /^kenney/i.test(path.basename(input)) });
    for (const ent of top) {
      const p = path.join(input, ent.name);
      if (ent.isDirectory()) { if (!/^(node_modules|\.git|__MACOSX)$/.test(ent.name)) addDir(p, packSlug(ent.name)); }
      else if (/\.zip$/i.test(ent.name)) { try { groups.push(fromZip(fs.readFileSync(p), ent.name)); } catch (e) { log('sfx', `Skipped ${ent.name}: ${e.message}`, 'warn'); } }
    }
    return groups;
  }

  /** Imports gathered groups into packs/ and the catalog. Never throws for a single bad file. */
  async function ingest(groups, opts = {}) {
    const cat = readCatalog();
    const known = new Set(cat.sounds.map((s) => s.src_key).filter(Boolean));
    const todo = [];
    for (const g of groups) {
      // same sound shipped as wav and ogg (or in a folder AND a zip): keep one, preferring PACK_EXT order
      const best = new Map();
      for (const it of g.items) {
        const k = srcKey(g.pack, it.rel), cur = best.get(k);
        if (!cur || PACK_EXT.indexOf(path.extname(it.rel).toLowerCase()) < PACK_EXT.indexOf(path.extname(cur.rel).toLowerCase())) best.set(k, it);
      }
      const cc0 = /creative commons zero|\bcc0\b|public domain/i.test(g.licenseText || '') || g.kenney;
      const license = cc0 ? 'CC0' : (opts.license || 'unknown');
      const author = g.kenney || /kenney/i.test(g.licenseText || '') ? 'Kenney' : '';
      for (const [k, it] of [...best].sort((a, b) => a[1].rel.localeCompare(b[1].rel, 'en', { numeric: true }))) {
        if (known.has(k)) { job.skipped++; continue; }
        known.add(k);
        // ids are handed out here, in sorted order, so they never depend on which file finishes first
        const name = path.basename(it.rel, path.extname(it.rel));
        const category = (opts.categoryMap && opts.categoryMap[name]) || (CATEGORIES.includes(opts.category) ? opts.category : categorize(name, g.pack));
        const id = makeId(category, name, cat.sounds.concat(todo.map((x) => ({ id: x.id }))));
        todo.push({ g, it, key: k, license, author, name, category, id });
      }
    }
    job.total = todo.length; job.done = 0;
    let next = 0;
    const worker = async () => {
      while (next < todo.length) {
        const { g, it, key, license, author, name, category, id } = todo[next++];
        try {
          const dest = path.join(root(), 'packs', g.pack, it.rel);
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          if (it.data) fs.writeFileSync(dest, it.data); else if (path.resolve(it.file) !== path.resolve(dest)) fs.copyFileSync(it.file, dest);
          const rel = path.relative(root(), dest).split(path.sep).join('/');
          const info = await analyze(dest);
          cat.sounds.push({
            id, file: rel, src_key: key, pack: g.pack, name: words(name).join(' '), category,
            tags: [...new Set([...words(name), ...words(g.pack)].filter((x) => x.length > 2 && !/^\d+$/.test(x)))],
            ...info, license, author, source: g.kenney ? 'kenney.nl' : g.pack, added: new Date().toISOString(), favorite: false,
          });
          job.added++;
        } catch (e) { job.failed++; log('sfx', `Skipped ${it.rel}: ${e.message}`, 'warn'); }
        job.done++; job.label = it.rel;
      }
    };
    await Promise.all(Array.from({ length: 4 }, worker));
    writeCatalog(cat);
  }

  function runJob(label, fn) {
    jobBusy();
    job = { running: true, total: 0, done: 0, added: 0, skipped: 0, failed: 0, label, message: '', error: '' };
    const p = (async () => {
      try { await fn(); job.message = `Added ${job.added} sound${job.added === 1 ? '' : 's'}` + (job.skipped ? `, ${job.skipped} already in the library` : '') + (job.failed ? `, ${job.failed} could not be read` : '') + '.'; }
      catch (e) { job.error = e.message; log('sfx', 'Import failed: ' + e.message, 'warn'); }
      job.running = false; job.label = ''; sse('sfx', {});
      log('sfx', job.error || job.message, job.error ? 'warn' : 'ok');
    })();
    return p;
  }

  const expand = (p) => {
    let s = String(p || '').trim().replace(/^["']|["']$/g, '');
    s = s.replace(/%([^%]+)%/g, (m, v) => process.env[v] || m).replace(/^~(?=$|[\\/])/, os.homedir());
    return path.resolve(s);
  };

  /* ------------------------ single sound (trim / upload) ------------------- */
  /** Converts any audio/video file into a 48 kHz wav in mine/ and registers it. Level is preserved. */
  async function addMine(input, o = {}) {
    const cat = readCatalog();
    const category = CATEGORIES.includes(o.category) ? o.category : categorize(o.name || path.basename(input), 'mine');
    const name = String(o.name || path.basename(input, path.extname(input))).replace(/[_-]+/g, ' ').slice(0, 100);
    const id = makeId(category, name, cat.sounds);
    const out = path.join(root(), 'mine', id.replace('/', '-') + '.wav');
    const args = [];
    if (o.start) args.push('-ss', String(o.start));
    args.push('-i', input);
    if (o.length) args.push('-t', String(o.length));
    args.push('-vn');
    if (o.filter) args.push('-af', o.filter);
    args.push('-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', out);
    await media.ff(args);
    const info = await analyze(out);
    cat.sounds.push({
      id, file: 'mine/' + path.basename(out), pack: 'mine', name, category, tags: [...new Set(words(name).filter((x) => x.length > 2))],
      ...info, license: String(o.license || 'unknown').slice(0, 120), author: String(o.author || '').slice(0, 100), source: o.source || 'mine',
      ...(o.source_url ? { source_url: o.source_url } : {}), ...(o.from ? { from: o.from } : {}), added: new Date().toISOString(), favorite: false,
    });
    writeCatalog(cat); sse('sfx', {});
    return { id, duration: info.duration, long: info.duration > 10 };
  }

  /* ------------------------------ LLM catalog ------------------------------ */
  function llmText(o = {}) {
    const all = listSounds();
    const want = Array.isArray(o.categories) && o.categories.length ? new Set(o.categories) : null;
    const sounds = all.filter((s) => !want || want.has(s.category));
    const head = [
      `SOUND EFFECTS (local library, ${sounds.length} sounds). Use ids exactly as written; never search for or download sounds, never invent ids.`,
      "In a composition: import {SfxTrack} from '../lib/sfx'; render <SfxTrack cues={sfx}/>; export the cues as a plain literal array:",
      "export const sfx = [{at: 1.2, id: 'impact/glass-heavy-01', vol: 0.8}, {at: 2.4, missing: 'short description'}];",
      "`at` = seconds from the start of the composition where the sound's loudest moment should land (for a spoken word, use that word's time). `vol` 0.2 to 1 (default 1). Keep to about six cues, only where they add something. If nothing fits write {at, missing: \"what you need\"}; unknown ids are flagged, never substituted.",
      'An id is "<category>/<name>". Each line below is a category followed by its names; [n] = length in seconds when over 1.5 s. Names ending in a number are variations.',
    ];
    if (!sounds.length) return head[0].replace(/\(.*?\)/, '(none yet)') + '\nNo sounds are in the library yet. Use {at, missing: "description"} cues only.';
    const lines = [];
    const favs = sounds.filter((s) => s.favorite);
    if (favs.length && !o.forFile) lines.push('Favorites (preferred): ' + favs.map((s) => s.id).join(', '));
    const tooBig = !o.forFile && !want && sounds.length > 1500;
    for (const c of CATEGORIES) {
      const inCat = sounds.filter((s) => s.category === c);
      if (!inCat.length) continue;
      if (tooBig) { lines.push(`${c}/ (${inCat.length} sounds; only favorites are listed)`); continue; }
      lines.push(`${c}/ ` + inCat.map((s) => s.id.slice(c.length + 1) + (s.duration > 1.5 ? `[${s.duration.toFixed(1)}]` : '')).join(', '));
    }
    return head.join('\n') + '\n' + lines.join('\n');
  }

  /* --------------------------------- cues ---------------------------------- */
  const { parseLiteral, hasTag, insertJsx } = require('./literal');
  const CUE_RE = /export\s+const\s+sfx\s*(?::[^=]+)?=\s*(\[[\s\S]*?\])\s*(?:as\s+const\s*)?;?/;
  const lit = (v) => typeof v === 'string' ? "'" + v.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/[\r\n]+/g, ' ') + "'" : String(v);
  const serialize = (arr) => '[\n' + arr.map((c) => {
    const keys = ['at', 'id', 'vol', 'muted', 'missing', ...Object.keys(c).filter((k) => !['at', 'id', 'vol', 'muted', 'missing'].includes(k))];
    return '  {' + keys.filter((k) => c[k] !== undefined && c[k] !== null && c[k] !== false && !(k === 'vol' && c[k] === 1)).map((k) => `${k}: ${lit(c[k])}`).join(', ') + '}';
  }).join(',\n') + (arr.length ? ',\n' : '') + ']';

  function compositionFiles() {
    const out = [], dir = compDir();
    if (!fs.existsSync(dir)) return out;
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.tsx?$/.test(e.name) && !/\.disabled$/.test(e.name)) out.push(p); } };
    walk(dir);
    return out;
  }
  const hasTrack = (src) => hasTag(src, 'SfxTrack');
  const insertTrack = (src, importPath) => insertJsx(src, { tag: 'SfxTrack', jsx: '<SfxTrack cues={sfx} />', importPath });
  function addTrack(b) {
    const file = compositionFiles().find((p) => path.basename(p).replace(/\.tsx?$/, '') === b.composition);
    if (!file) throw new HttpError(404, 'Composition not found');
    const src = fs.readFileSync(file, 'utf8');
    let rel = path.relative(path.dirname(file), path.join(ctx.PROJECT, 'src', 'lib', 'sfx')).split(path.sep).join('/');
    if (!rel.startsWith('.')) rel = './' + rel;
    const out = insertTrack(src, rel);
    if (out === null) throw new HttpError(400, 'Could not find where to put it. Add <SfxTrack cues={sfx} /> inside the main component yourself, or ask the LLM to.');
    if (out !== src) {
      if (ctx.snapshot) ctx.snapshot('Add SfxTrack to ' + b.composition, [path.relative(ctx.PROJECT, file).split(path.sep).join('/')]);
      fs.writeFileSync(file, out);
      sse('files', {}); sse('sfx', {});
    }
  }
  let cueErrors = [];
  function collectCues() {
    const out = []; cueErrors = [];
    for (const p of compositionFiles()) {
      const src = fs.readFileSync(p, 'utf8'), m = src.match(CUE_RE);
      if (!m) continue;
      const composition = path.basename(p).replace(/\.tsx?$/, '');
      let arr;
      try { arr = parseLiteral(m[1]); if (!Array.isArray(arr)) throw Error('not an array'); }
      catch { cueErrors.push({ composition, reason: 'The sfx list is not a plain array of {at, id, vol} objects (maybe it uses variables or expressions). Edit it in the code, or ask the LLM for a literal array.' }); continue; }
      if (arr.length && !hasTrack(src)) cueErrors.push({ composition, kind: 'no-track', fixable: true, reason: 'has an sfx list but never renders <SfxTrack cues={sfx} />, so nothing plays in the preview, render or export audio.' });
      arr.forEach((c, index) => { if (c && typeof c === 'object') out.push({ composition, index, ...c, valid: !!c.missing || !!(c.id && find(c.id)), unknown: !!(c.id && !find(c.id)) }); });
    }
    writeProjectCatalog(new Set(out.filter((c) => c.id && !c.muted && find(c.id)).map((c) => c.id)));
    return out;
  }
  function ensureProjectFiles() {
    const helper = path.join(ctx.PROJECT, 'src', 'lib', 'sfx.tsx'), stub = path.join(ctx.PROJECT, 'src', 'sfx.generated.ts');
    fs.mkdirSync(path.dirname(helper), { recursive: true });
    const tpl = path.join(ctx.ROOT, 'templates', 'project-base', 'src');
    // always refresh the helper: it is owned by Pastecut, and build 9 added `gain` and `muted`
    try { fs.copyFileSync(path.join(tpl, 'lib', 'sfx.tsx'), helper); } catch { /* template missing */ }
    if (!fs.existsSync(stub)) fs.copyFileSync(path.join(tpl, 'sfx.generated.ts'), stub);
  }
  function publicName(s) { return s.id.replace(/[^a-z0-9-]+/gi, '-') + (path.extname(s.file).toLowerCase() || '.wav'); }
  function publicCopy(s) {
    const dst = path.join(projectPublic(), publicName(s));
    if (!fs.existsSync(dst)) fs.copyFileSync(abs(s), dst);
    return dst;
  }
  function writeProjectCatalog(ids) {
    const entries = {};
    for (const s of listSounds().filter((x) => ids.has(x.id))) {
      try { publicCopy(s); } catch { continue; }
      entries[s.id] = { file: 'sfx/' + publicName(s), duration: s.duration, peak_s: s.peak_s, gain: s.gain || 1 };
    }
    const body = '// AUTO-GENERATED by Pastecut SFX. Do not edit.\nexport const SFX_CATALOG: Record<string, {file: string; duration: number; peak_s: number; gain?: number}> = ' + JSON.stringify(entries, null, 2) + ';\n';
    const target = path.join(ctx.PROJECT, 'src', 'sfx.generated.ts');
    try { if (fs.existsSync(target) && fs.readFileSync(target, 'utf8') === body) return; } catch { /* rewrite */ }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, body);
  }

  function editCue(b) {
    const file = compositionFiles().find((p) => path.basename(p).replace(/\.tsx?$/, '') === b.composition);
    if (!file) throw new HttpError(404, 'Composition not found');
    const src = fs.readFileSync(file, 'utf8'), m = src.match(CUE_RE);
    if (!m) throw new HttpError(400, 'This composition has no sfx list yet.');
    let arr; try { arr = parseLiteral(m[1]); } catch { throw new HttpError(400, 'Could not read the sfx list in this composition. Edit it in the code.'); }
    const i = Number(b.index);
    if (b.op === 'add') arr.push({ at: num(b.at, 0, 0, 3600), ...(b.id ? { id: b.id } : {}) });
    else {
      if (!Number.isInteger(i) || i < 0 || i >= arr.length) throw new HttpError(400, 'That cue no longer exists. Refresh the list.');
      if (b.op === 'remove') arr.splice(i, 1);
      else {
        const c = arr[i], p = b.patch || {};
        if ('id' in p) { if (p.id && !find(p.id)) throw new HttpError(400, `Unknown sound id "${p.id}"`); if (p.id) { c.id = p.id; delete c.missing; } }
        if ('vol' in p) c.vol = +num(p.vol, 1, 0, 2).toFixed(2);
        if ('muted' in p) c.muted = !!p.muted;
        if ('at' in p) c.at = +num(p.at, 0, 0, 3600).toFixed(3);
      }
    }
    const rel = path.relative(ctx.PROJECT, file).split(path.sep).join('/');
    if (ctx.snapshot) ctx.snapshot('SFX cue edit in ' + b.composition, [rel]);
    const start = m.index + m[0].indexOf(m[1]);
    fs.writeFileSync(file, src.slice(0, start) + serialize(arr) + src.slice(start + m[1].length));
    sse('files', {}); sse('sfx', {});
  }

  /* --------------------------------- routes -------------------------------- */
  const usage = (cues) => { const u = {}; for (const c of cues) if (c.id) u[c.id] = (u[c.id] || 0) + 1; return u; };
  api['GET /api/sfx/state'] = () => {
    ensure();
    const sounds = listSounds(), cues = collectCues(), packs = {};
    for (const s of sounds) packs[s.pack] = (packs[s.pack] || 0) + 1;
    const text = llmText();
    return {
      sounds, categories: CATEGORIES, packs, cues, cueErrors, usage: usage(cues), job,
      missing: cues.filter((c) => c.missing && !c.id),
      llm: { chars: text.length, tokens: Math.round(text.length / 4) },
      credits: sounds.filter((s) => s.license && !/^CC0/i.test(s.license)).map((s) => ({ id: s.id, name: s.name, license: s.license, source: s.source, author: s.author })).slice(0, 200),
    };
  };
  api['GET /api/sfx/import-status'] = () => ({ job });
  api['POST /api/sfx/llm-text'] = async (req) => { const b = await readJson(req); return { text: llmText({ categories: b.categories }) }; };
  api['POST /api/sfx/llm-file'] = async () => { writeCatalog(readCatalog()); ctx.openInOs(root()); return { ok: true, path: path.join(root(), 'SOUNDS.md') }; };

  api['POST /api/sfx/find-packs'] = async () => {
    const home = os.homedir(), roots = [path.join(home, 'Downloads'), path.join(home, 'Desktop'), path.join(home, 'Documents')];
    const found = new Map(); let seen = 0;
    const walk = (d, depth) => {
      if (depth > 3 || seen > 4000) return;
      let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        seen++;
        if (/^(node_modules|\.git|AppData)$/.test(e.name)) continue;
        if (/kenney/i.test(e.name) && (e.isDirectory() || /\.zip$/i.test(e.name))) { found.set(d, (found.get(d) || 0) + 1); }
        else if (e.isDirectory()) walk(path.join(d, e.name), depth + 1);
      }
    };
    for (const r of roots) if (fs.existsSync(r)) walk(r, 0);
    return { candidates: [...found].map(([p, n]) => ({ path: p, packs: n })).sort((a, b) => b.packs - a.packs) };
  };
  api['POST /api/sfx/import-path'] = async (req) => {
    const b = await readJson(req), input = expand(b.path);
    if (!fs.existsSync(input)) throw new HttpError(400, 'That folder or file was not found: ' + input);
    jobBusy();
    let groups;
    try { groups = gather(input); } catch (e) { throw new HttpError(400, 'Could not read it: ' + e.message); }
    if (!groups.length) throw new HttpError(400, 'No audio files or sound zips found there (looked for wav, ogg, mp3, flac, m4a, and zips of them).');
    runJob('Reading packs', () => ingest(groups, { license: b.license }));
    return { ok: true, packs: groups.map((g) => ({ pack: g.pack, files: g.items.length })) };
  };
  api['POST /api/sfx/upload'] = async (req) => {
    const b = await readJson(req, 140 * 1024 * 1024);
    const name = path.basename(String(b.filename || '')), ext = path.extname(name).toLowerCase();
    if (!b.data || typeof b.data !== 'string') throw new HttpError(400, 'Choose a file first');
    if (ext !== '.zip' && !AUDIO_EXT.has(ext)) throw new HttpError(400, 'Supported: zip packs, WAV, MP3, M4A, OGG, FLAC, AAC, or a video file.');
    const buf = Buffer.from(b.data.replace(/^data:[^,]*,/, ''), 'base64');
    if (!buf.length || buf.length > 120 * 1024 * 1024) throw new HttpError(413, 'The file is empty or larger than 120 MB.');
    ensure();
    const tmp = path.join(root(), 'incoming', 'up-' + crypto.randomBytes(4).toString('hex') + ext);
    fs.writeFileSync(tmp, buf);
    const rm = () => { try { fs.unlinkSync(tmp); } catch { /* gone */ } };
    if (ext === '.zip') {
      let g; try { g = fromZip(buf, name); } catch (e) { rm(); throw new HttpError(400, e.message); }
      rm();
      if (!g.items.length) throw new HttpError(400, 'No audio found inside that zip.');
      runJob('Reading ' + name, () => ingest([g], { license: b.license }));
      return { ok: true, kind: 'pack', pack: g.pack, files: g.items.length };
    }
    try {
      const r = await addMine(tmp, { name: b.name || path.basename(name, ext), category: b.category, license: b.license || 'own / unknown', from: name });
      return { ok: true, kind: 'sound', ...r };
    } catch (e) { throw new HttpError(400, 'Could not read that file: ' + e.message); } finally { rm(); }
  };
  api['POST /api/sfx/import'] = (req) => api['POST /api/sfx/upload'](req); // old route name

  api['POST /api/sfx/scan'] = async () => {
    ensure();
    const groups = [];
    for (const top of ['packs', 'starter']) {
      const base = path.join(root(), top);
      for (const ent of fs.readdirSync(base, { withFileTypes: true })) {
        const p = path.join(base, ent.name);
        if (ent.isDirectory()) groups.push(...gather(p).map((g) => ({ ...g, pack: top === 'packs' ? packSlug(ent.name) : 'starter' })));
      }
      const loose = fs.readdirSync(base, { withFileTypes: true }).filter((e) => e.isFile() && PACK_EXT.includes(path.extname(e.name).toLowerCase()));
      if (loose.length) groups.push({ pack: top === 'starter' ? 'starter' : 'loose', items: loose.map((e) => ({ pack: top === 'starter' ? 'starter' : 'loose', rel: e.name, file: path.join(base, e.name) })), licenseText: '' });
    }
    runJob('Scanning library folder', () => ingest(groups, {}));
    await new Promise((r) => setTimeout(r, 50));
    return { ok: true };
  };
  api['POST /api/sfx/open-folder'] = async (req) => {
    const b = await readJson(req), which = ['packs', 'mine', 'starter'].includes(b.folder) ? b.folder : 'packs', dir = path.join(root(), which);
    fs.mkdirSync(dir, { recursive: true }); ctx.openInOs(dir); return { ok: true };
  };

  api['POST /api/sfx/update'] = async (req) => {
    const b = await readJson(req), cat = readCatalog(), s = cat.sounds.find((x) => x.id === b.id);
    if (!s) throw new HttpError(404, 'Sound not found');
    if (typeof b.name === 'string' && b.name.trim()) s.name = b.name.trim().slice(0, 100);
    if (CATEGORIES.includes(b.category)) s.category = b.category; // the id keeps its old prefix on purpose: ids never change
    for (const k of ['license', 'author']) if (typeof b[k] === 'string') s[k] = b[k].slice(0, 120);
    if (Array.isArray(b.tags)) s.tags = [...new Set(b.tags.map((x) => String(x).toLowerCase().trim()).filter(Boolean))].slice(0, 30);
    if (typeof b.favorite === 'boolean') s.favorite = b.favorite;
    writeCatalog(cat); sse('sfx', {}); return { ok: true, s };
  };
  api['POST /api/sfx/delete'] = async (req) => {
    const b = await readJson(req), cat = readCatalog();
    let ids = Array.isArray(b.ids) ? b.ids : b.id ? [b.id] : [];
    if (b.pack) ids = cat.sounds.filter((s) => s.pack === b.pack).map((s) => s.id);
    const gone = new Set(ids.map(String));
    if (!gone.size) throw new HttpError(400, 'Nothing selected');
    const removed = cat.sounds.filter((s) => gone.has(s.id));
    cat.sounds = cat.sounds.filter((s) => !gone.has(s.id));
    for (const s of removed) {
      if (cat.sounds.some((x) => x.file === s.file)) continue;
      const f = abs(s); if (f.startsWith(root() + path.sep)) { try { fs.unlinkSync(f); } catch { /* already gone */ } }
      try { fs.unlinkSync(path.join(projectPublic(), publicName(s))); } catch { /* not copied */ }
    }
    for (const s of removed) { let d = path.dirname(abs(s)); while (d.startsWith(path.join(root(), 'packs') + path.sep)) { try { if (fs.readdirSync(d).length) break; fs.rmdirSync(d); } catch { break; } d = path.dirname(d); } }
    writeCatalog(cat); sse('sfx', {}); return { ok: true, removed: removed.length };
  };
  api['POST /api/sfx/copy'] = async (req) => { const b = await readJson(req), s = find(b.id); if (!s) throw new HttpError(404, 'Unknown sound id'); publicCopy(s); return { ok: true, file: path.basename(s.file) }; };
  api['POST /api/sfx/play'] = async (req) => { const b = await readJson(req), s = find(b.id); if (!s) throw new HttpError(404, 'Sound not found'); return { url: '/media/sfx/' + s.file.split('/').map(encodeURIComponent).join('/') }; };

  api['POST /api/sfx/waveform'] = async (req) => {
    const b = await readJson(req), s = find(b.id);
    if (!s) throw new HttpError(404, 'Sound not found');
    let a; try { a = await decode(abs(s)); } catch (e) { throw new HttpError(400, 'Could not decode this audio: ' + e.message); }
    const n = Math.round(num(b.points, 600, 100, 2000)), step = Math.max(1, Math.ceil(a.length / n)), peaks = [];
    for (let i = 0; i < a.length; i += step) { let m = 0; for (let j = i; j < Math.min(a.length, i + step); j++) m = Math.max(m, Math.abs(a[j])); peaks.push(+m.toFixed(3)); }
    return { duration: +(a.length / 8000).toFixed(3), peaks, peak_s: s.peak_s };
  };
  api['POST /api/sfx/trim'] = async (req) => {
    const b = await readJson(req), s = find(b.id);
    if (!s) throw new HttpError(404, 'Sound not found');
    const start = num(b.start, 0, 0, Math.max(0, s.duration - 0.02)), end = num(b.end, s.duration, start + 0.02, s.duration + 0.05);
    const len = end - start, fi = Math.min(num(b.fadeIn, 3, 0, 5000) / 1000, len / 2), fo = Math.min(num(b.fadeOut, 10, 0, 5000) / 1000, len / 2);
    const gain = num(b.gain, 1, 0.1, 4), parts = [];
    if (fi || fo) parts.push(`volume='${fi ? `min(1,t/${fi})` : '1'}*${fo ? `min(1,(${len.toFixed(4)}-t)/${fo})` : '1'}':eval=frame`);
    if (gain !== 1) parts.push(`volume=${gain}`);
    const name = String(b.name || s.name + ' trim').slice(0, 100);
    const r = await addMine(abs(s), { name, category: s.category, license: s.license, author: s.author, source: s.source, from: s.id, start, length: len, filter: parts.join(',') || null });
    if (b.replace && b.replace.composition != null) editCue({ op: 'set', composition: b.replace.composition, index: b.replace.index, patch: { id: r.id } });
    return { ok: true, ...r };
  };

  api['POST /api/sfx/cues'] = async (req) => { const b = await readJson(req); return { cues: collectCues().filter((c) => !b.composition || c.composition === b.composition) }; };
  api['POST /api/sfx/add-track'] = async (req) => { addTrack(await readJson(req)); return { ok: true }; };
  api['POST /api/sfx/cue'] = async (req) => { editCue(await readJson(req)); return { ok: true }; };

  api['POST /api/sfx/starter'] = async () => { jobBusy(); await synth(); return { ok: true }; };

  /* Starter sounds are synthesized in plain JS (the bundled ffmpeg has no noise generator), so they work everywhere. */
  function synthWav(type, dur) {
    const sr = 48000, n = Math.round(sr * dur), out = new Float32Array(n);
    let seed = 1234567; const rnd = () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 * 2 - 1; };
    const svf = () => { let low = 0, band = 0; return (x, fc, q) => { const f = 2 * Math.sin(Math.PI * Math.min(fc, sr / 6) / sr); low += f * band; const high = x - low - q * band; band += f * high; return band; }; };
    const bp = svf(), TAU = Math.PI * 2;
    let ph = 0, ph2 = 0, hold = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr, u = t / dur, att = Math.min(1, t / 0.012);
      let v = 0;
      if (type === 'noise') v = bp(rnd(), 400 + 3600 * Math.sin(Math.PI * u) ** 1.5, 0.55) * Math.sin(Math.PI * Math.min(1, u * 1.15)) ** 1.3 * att * 1.6;
      else if (type === 'rise' || type === 'fall') { const k = type === 'rise' ? u : 1 - u, fr = 160 * Math.pow(9, k); ph += TAU * fr / sr; v = (Math.sin(ph) * 0.35 + bp(rnd(), 300 + 4200 * k, 0.7) * 0.9) * (type === 'rise' ? Math.pow(u, 1.4) * Math.min(1, (dur - t) / 0.03) : Math.pow(1 - u, 1.2) * att); }
      else if (type === 'swell') { ph += TAU * 220 / sr; ph2 += TAU * 331 / sr; v = (Math.sin(ph) + Math.sin(ph2) * 0.7 + bp(rnd(), 900, 1.2) * 0.4) * Math.sin(Math.PI * u) ** 2 * 0.5; }
      else if (type === 'sub') { ph += TAU * (34 + 60 * Math.exp(-t * 14)) / sr; v = Math.sin(ph) * Math.exp(-t * 3.4) * att + rnd() * Math.exp(-t * 90) * 0.4; }
      else if (type === 'hit') { ph += TAU * (45 + 120 * Math.exp(-t * 25)) / sr; v = Math.sin(ph) * Math.exp(-t * 5) + bp(rnd(), 1800, 0.9) * Math.exp(-t * 14) * 0.8; }
      else if (type === 'glitch') { if (i % 480 === 0) hold = rnd() > 0.2 ? 1 : 0; const crush = Math.round(rnd() * 6) / 6; v = hold * (Math.round(rnd() * 5) / 5 * 0.6 + crush * 0.2) * (1 - u); }
      else if (type === 'pop') { ph += TAU * (150 + 300 * Math.exp(-t * 60)) / sr; v = Math.sin(ph) * Math.exp(-t * 38) * Math.min(1, t / 0.002); }
      else if (type === 'tick') { v = (Math.sin(TAU * 1700 * t) * 0.6 + rnd() * 0.3) * Math.exp(-t * 90) * Math.min(1, t / 0.0008); }
      else if (type === 'ding') { v = (Math.sin(TAU * 880 * t) + Math.sin(TAU * 1760 * t) * 0.35 + Math.sin(TAU * 2640 * t) * 0.12) * Math.exp(-t * 7) * Math.min(1, t / 0.004); }
      out[i] = v;
    }
    let peak = 0; for (const x of out) peak = Math.max(peak, Math.abs(x));
    const fade = Math.min(n, Math.round(sr * 0.004)), k = 0.8 / (peak || 1);
    const body = Buffer.alloc(n * 4);
    for (let i = 0; i < n; i++) { const e = i < fade ? i / fade : i > n - fade ? (n - i) / fade : 1; const s16 = Math.max(-32768, Math.min(32767, Math.round(out[i] * k * e * 32767))); body.writeInt16LE(s16, i * 4); body.writeInt16LE(s16, i * 4 + 2); }
    const h = Buffer.alloc(44); h.write('RIFF', 0); h.writeUInt32LE(36 + body.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(2, 22); h.writeUInt32LE(sr, 24); h.writeUInt32LE(sr * 4, 28); h.writeUInt16LE(4, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(body.length, 40);
    return Buffer.concat([h, body]);
  }
  async function synth() {
    ensure(); const dir = path.join(root(), 'starter');
    const defs = [
      ['transition', 'whoosh-short', .42, 'noise'], ['transition', 'whoosh-medium', .8, 'noise'], ['transition', 'whoosh-long', 1.35, 'noise'],
      ['transition', 'riser', 1.6, 'rise'], ['transition', 'downlifter', 1.1, 'fall'], ['transition', 'swell', 1.4, 'swell'],
      ['impact', 'sub-drop', .85, 'sub'], ['stinger', 'stinger-hit', .7, 'hit'], ['transition', 'glitch', .32, 'glitch'],
      ['ui', 'pop', .12, 'pop'], ['ui', 'tick', .08, 'tick'], ['ui', 'ding', .55, 'ding'],
    ];
    for (const [, key, dur, type] of defs) { const out = path.join(dir, key + '.wav'); if (!fs.existsSync(out)) fs.writeFileSync(out, synthWav(type, dur)); }
    const categoryMap = Object.fromEntries(defs.map(([c, k]) => [k, c]));
    const g = { pack: 'starter', licenseText: 'CC0 generated locally', kenney: false, items: defs.map(([, k]) => ({ pack: 'starter', rel: k + '.wav', file: path.join(dir, k + '.wav') })) };
    await runJob('Adding starter sounds', () => ingest([g], { license: 'CC0', categoryMap }));
  }

  /* --------------------------------- hooks --------------------------------- */
  ctx.sfx = { catalog: listSounds, find, copy: publicCopy, collectCues, llmText };
  ctx.mediaDirs['/media/sfx/'] = () => root();
  ctx.promptHooks.push(() => { collectCues(); return llmText(); });
  ctx.projectHooks.push(() => { ensureProjectFiles(); collectCues(); });
  ctx.statusHooks.push(() => ({ sfx: { count: listSounds().length, missing: collectCues().filter((c) => c.missing && !c.id).length } }));
  try { ensureProjectFiles(); collectCues(); } catch { /* project not ready yet */ }
  require('./sfx_url')(ctx, { root, addMine });
  return { collectCues, insertTrack, scan: () => api['POST /api/sfx/scan']() };
};
