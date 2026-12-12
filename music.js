'use strict';
/* Small, local-only music bed library. Sources are user-imported or manually placed CC0 packs. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { parseLiteral, hasTag, insertJsx } = require('./literal');

const num = (v, d, min, max) => Math.min(max, Math.max(min, Number.isFinite(Number(v)) ? Number(v) : d));

module.exports = function initMusic(ctx) {
  const { api, log, sse, HttpError, readJson, media } = ctx;
  const root = () => path.join(ctx.LIBRARY, 'music');
  const catalogFile = () => path.join(root(), 'catalog.json');
  const ensure = () => {
    for (const d of ['packs', 'mine', 'normalized']) fs.mkdirSync(path.join(root(), d), { recursive: true });
    if (!fs.existsSync(catalogFile())) writeCatalog({ version: 1, tracks: [] });
  };
  const readCatalog = () => {
    ensure();
    try {
      const c = JSON.parse(fs.readFileSync(catalogFile(), 'utf8'));
      return { version: 1, tracks: Array.isArray(c.tracks) ? c.tracks : [] };
    } catch { return { version: 1, tracks: [] }; }
  };
  const writeCatalog = c => {
    fs.mkdirSync(root(), { recursive: true });
    const tmp = catalogFile() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(c, null, 2));
    fs.renameSync(tmp, catalogFile());
  };
  const slug = s => String(s || 'track').toLowerCase().replace(/\.[^.]+$/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'track';
  const makeId = (name, tracks) => {
    const stem = slug(name);
    let n = 1, id;
    do { id = `music/${stem}-${String(n++).padStart(2, '0')}`; } while (tracks.some(t => t.id === id));
    return id;
  };
  const list = () => readCatalog().tracks;
  const find = id => list().find(t => t.id === id) || null;
  const filePath = track => {
    if (!track || typeof track.file !== 'string') return null;
    const p = path.resolve(root(), track.file);
    return p.startsWith(root() + path.sep) && fs.existsSync(p) ? p : null;
  };
  const inspect = file => {
    const p = media.probe(file);
    return { duration: +(p.duration || 0).toFixed(3), sampleRate: p.sampleRate || 0, channels: p.channels || 0 };
  };
  const normalize = async (source, id) => {
    const name = id.split('/')[1] + '.wav';
    const rel = 'normalized/' + name;
    const out = path.join(root(), rel);
    await media.ff(['-i', source, '-vn', '-af', 'loudnorm=I=-18:TP=-1.5:LRA=11', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', out]);
    return { rel, out, info: inspect(out) };
  };
  const scan = async () => {
    ensure();
    const cat = readCatalog();
    const known = new Set(cat.tracks.map(t => t.source_file).filter(Boolean));
    const added = [];
    const walk = async dir => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, ent.name);
        if (ent.isDirectory()) await walk(p);
        else if (/\.(wav|mp3|m4a|ogg|flac|aac)$/i.test(ent.name)) {
          const rel = path.relative(root(), p).split(path.sep).join('/');
          if (known.has(rel)) continue;
          try {
            const raw = inspect(p);
            if (!raw.duration) continue;
            const id = makeId(path.basename(p, path.extname(p)), cat.tracks);
            const normalized = await normalize(p, id);
            const name = path.basename(p, path.extname(p)).replace(/[_-]+/g, ' ');
            cat.tracks.push({
              id, file: normalized.rel, source_file: rel, name, duration: normalized.info.duration,
              license: 'unverified (check source license)', source: 'pack', author: '',
              added: new Date().toISOString(), favorite: false
            });
            known.add(rel); added.push(id);
          } catch (e) { log('music', `Skipped ${rel}: ${e.message}`, 'warn'); }
        }
      }
    };
    await walk(path.join(root(), 'packs'));
    writeCatalog(cat);
    log('music', `Scanned music library: ${added.length} new tracks, ${cat.tracks.length} total`, 'ok');
    sse('music', {});
    return { added: added.length, total: cat.tracks.length };
  };

  /* ------------------------- project files and catalog ------------------------- */
  const compDir = () => path.join(ctx.PROJECT, 'src', 'compositions');
  const projectPublic = () => path.join(ctx.PROJECT, 'public', 'music');
  const publicName = t => t.id.replace(/[^a-z0-9-]+/gi, '-') + (path.extname(t.file).toLowerCase() || '.wav');
  const abs = t => path.join(root(), t.file);
  function ensureProjectFiles() {
    const tpl = path.join(ctx.ROOT, 'templates', 'project-base', 'src');
    const helper = path.join(ctx.PROJECT, 'src', 'lib', 'music.tsx'), stub = path.join(ctx.PROJECT, 'src', 'music.generated.ts');
    fs.mkdirSync(path.dirname(helper), { recursive: true });
    try { fs.copyFileSync(path.join(tpl, 'lib', 'music.tsx'), helper); } catch { /* template missing */ }
    if (!fs.existsSync(stub)) { try { fs.copyFileSync(path.join(tpl, 'music.generated.ts'), stub); } catch { /* template missing */ } }
  }
  function writeProjectCatalog(ids) {
    const entries = {};
    for (const t of list().filter(x => ids.has(x.id))) {
      const src = filePath(t);
      if (!src) continue;
      try {
        fs.mkdirSync(projectPublic(), { recursive: true });
        const dst = path.join(projectPublic(), publicName(t));
        if (!fs.existsSync(dst) || fs.statSync(dst).size !== fs.statSync(src).size) fs.copyFileSync(src, dst);
      } catch { continue; }
      entries[t.id] = { file: 'music/' + publicName(t), duration: t.duration, gain: t.gain || 1 };
    }
    const body = '// AUTO-GENERATED by Pastecut Music. Do not edit.\nexport const MUSIC_CATALOG: Record<string, {file: string; duration: number; gain?: number}> = ' + JSON.stringify(entries, null, 2) + ';\n';
    const target = path.join(ctx.PROJECT, 'src', 'music.generated.ts');
    try { if (fs.existsSync(target) && fs.readFileSync(target, 'utf8') === body) return; } catch { /* rewrite */ }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, body);
  }

  /* ------------------------ the `music` literal in a composition ------------------------ */
  const MUSIC_RE = /export\s+const\s+music\s*(?::[^=]+)?=\s*(\{[\s\S]*?\})\s*(?:as\s+const\s*)?;?/;
  const KEYS = ['id', 'vol', 'at', 'from', 'fadeIn', 'fadeOut', 'loop', 'duck', 'duckTo', 'muted'];
  const lit = v => typeof v === 'string' ? "'" + v.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/[\r\n]+/g, ' ') + "'" : String(v);
  const serialize = o => '{\n' + [...KEYS, ...Object.keys(o).filter(k => !KEYS.includes(k))].filter(k => o[k] !== undefined && o[k] !== null).map(k => `  ${k}: ${lit(o[k])},`).join('\n') + '\n}';
  function compositionFiles() {
    const out = [], dir = compDir();
    if (!fs.existsSync(dir)) return out;
    const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.tsx?$/.test(e.name)) out.push(p); } };
    walk(dir);
    return out;
  }
  const compName = p => path.basename(p).replace(/\.tsx?$/, '');
  const fileOf = name => compositionFiles().find(p => compName(p) === name);
  const relOf = p => path.relative(ctx.PROJECT, p).split(path.sep).join('/');
  let usedErrors = [];
  function collect() {
    const items = []; usedErrors = [];
    for (const p of compositionFiles()) {
      const src = fs.readFileSync(p, 'utf8'), composition = compName(p), m = src.match(MUSIC_RE);
      const track = hasTag(src, 'MusicTrack');
      if (!m) { if (track) usedErrors.push({ composition, reason: 'renders <MusicTrack> but has no `export const music = {...}` literal, so Pastecut cannot show or edit it.' }); continue; }
      let o;
      try { o = parseLiteral(m[1]); if (!o || typeof o !== 'object' || Array.isArray(o)) throw Error('not an object'); }
      catch { usedErrors.push({ composition, reason: 'the music literal is not a plain object like {id: \'music/x-01\', vol: 0.25} (maybe it uses variables). Edit it in the code, or ask the LLM for a literal.' }); continue; }
      if (!track) usedErrors.push({ composition, kind: 'no-track', fixable: true, reason: 'has a music literal but never renders <MusicTrack {...music} />, so nothing plays in the preview or render.' });
      items.push({ composition, ...o, known: !!(o.id && find(o.id)) });
    }
    writeProjectCatalog(new Set(items.filter(x => x.id && !x.muted && find(x.id)).map(x => x.id)));
    return items;
  }
  const TRACK_JSX = '<MusicTrack {...music} />';
  function relLib(file) {
    let rel = path.relative(path.dirname(file), path.join(ctx.PROJECT, 'src', 'lib', 'music')).split(path.sep).join('/');
    return rel.startsWith('.') ? rel : './' + rel;
  }
  /** Add or change the music of a composition. Creates the literal and the element when they are missing. */
  function useMusic(b) {
    const file = fileOf(b.composition);
    if (!file) throw new HttpError(404, 'Composition not found.');
    let src = fs.readFileSync(file, 'utf8');
    const m = src.match(MUSIC_RE);
    let cur = {};
    if (m) { try { cur = parseLiteral(m[1]) || {}; } catch { throw new HttpError(400, 'Could not read the music literal in this composition. Edit it in the code.'); } }
    const p = b.patch || {};
    if ('id' in p) { if (!find(p.id)) throw new HttpError(400, `Unknown music id "${p.id}".`); cur.id = p.id; }
    if (!cur.id) throw new HttpError(400, 'Choose a track first.');
    if ('vol' in p) cur.vol = +num(p.vol, 0.25, 0, 2).toFixed(2);
    else if (cur.vol === undefined) cur.vol = +num((find(cur.id) || {}).vol, 0.25, 0, 2).toFixed(2);
    if ('at' in p) cur.at = +num(p.at, 0, 0, 3600).toFixed(2);
    if ('from' in p) cur.from = +num(p.from, 0, 0, 3600).toFixed(2);
    if ('fadeIn' in p) cur.fadeIn = +num(p.fadeIn, 0, 0, 60).toFixed(2);
    if ('fadeOut' in p) cur.fadeOut = +num(p.fadeOut, 0, 0, 60).toFixed(2);
    if ('duckTo' in p) cur.duckTo = +num(p.duckTo, 0.3, 0.05, 1).toFixed(2);
    for (const k of ['loop', 'duck', 'muted']) if (k in p) cur[k] = !!p[k];
    if (cur.fadeIn === undefined) cur.fadeIn = 1;
    if (cur.fadeOut === undefined) cur.fadeOut = 2;
    if (cur.duck === undefined) cur.duck = true;
    const body = serialize(cur);
    if (m) { const start = m.index + m[0].indexOf(m[1]); src = src.slice(0, start) + body + src.slice(start + m[1].length); }
    else {
      const imps = [...src.matchAll(/^import[\s\S]*?;\s*$/gm)];
      const decl = '\nexport const music = ' + body + ';\n';
      if (imps.length) { const e = imps[imps.length - 1], at = e.index + e[0].length; src = src.slice(0, at) + decl + src.slice(at); }
      else src = decl + src;
    }
    const withTrack = insertJsx(src, { tag: 'MusicTrack', jsx: TRACK_JSX, importPath: relLib(file) });
    if (withTrack === null) throw new HttpError(400, 'Could not find where to put it. Add <MusicTrack {...music} /> inside the main component yourself, or ask the LLM to.');
    if (ctx.snapshot) ctx.snapshot('Music in ' + b.composition, [relOf(file)]);
    fs.writeFileSync(file, withTrack);
    collect();
    sse('files', {}); sse('music', {});
    return cur;
  }
  function removeMusic(b) {
    const file = fileOf(b.composition);
    if (!file) throw new HttpError(404, 'Composition not found.');
    let src = fs.readFileSync(file, 'utf8');
    const out = src.replace(/\n?[ \t]*export\s+const\s+music\s*(?::[^=]+)?=\s*\{[\s\S]*?\}\s*(?:as\s+const\s*)?;?[ \t]*\n/, '\n')
      .replace(/\n?[ \t]*<MusicTrack\b[^>]*?\/>[ \t]*/, '')
      .replace(/^import\s*\{\s*MusicTrack\s*\}\s*from\s*['"][^'"]+['"];?[ \t]*\n/m, '');
    if (hasTag(out, 'MusicTrack') || MUSIC_RE.test(out)) throw new HttpError(400, 'Could not remove it cleanly. Delete the music literal and <MusicTrack /> in the code.');
    if (ctx.snapshot) ctx.snapshot('Remove music from ' + b.composition, [relOf(file)]);
    fs.writeFileSync(file, out);
    collect();
    sse('files', {}); sse('music', {});
  }

  /* ------------------------------- audio helpers ------------------------------- */
  const decode = file => new Promise((resolve, reject) => {
    const bin = media.findBin('ffmpeg');
    if (!bin) return reject(new Error('ffmpeg was not found. Click "Install dependencies" first.'));
    const p = spawn(bin, ['-v', 'error', '-nostdin', '-i', file, '-vn', '-ac', '1', '-ar', '4000', '-c:a', 'pcm_s16le', '-f', 'wav', '-'], { windowsHide: true });
    const chunks = []; let err = '';
    p.stdout.on('data', d => chunks.push(d));
    p.stderr.on('data', d => { err += d.toString(); });
    p.on('error', reject);
    p.on('close', code => {
      const buf = Buffer.concat(chunks);
      if (code !== 0 || buf.length < 48) return reject(new Error(err.split('\n').filter(Boolean).slice(-1)[0] || 'could not decode'));
      let pos = 12, data = -1;
      while (pos + 8 <= buf.length) {
        if (buf.toString('latin1', pos, pos + 4) === 'data') { data = pos + 8; break; }
        pos += 8 + buf.readUInt32LE(pos + 4) + (buf.readUInt32LE(pos + 4) % 2);
      }
      if (data < 0) return reject(new Error('no audio data'));
      const n = Math.floor((buf.length - data) / 2), a = new Float32Array(n);
      for (let i = 0; i < n; i++) a[i] = buf.readInt16LE(data + i * 2) / 32768;
      resolve(a);
    });
  });
  const usageOf = items => { const u = {}; for (const x of items) if (x.id) u[x.id] = (u[x.id] || 0) + 1; return u; };

  /* ---------------------------------- routes ---------------------------------- */
  api['GET /api/music/state'] = () => {
    const items = collect();
    return {
      tracks: list(), items, errors: usedErrors, usage: usageOf(items),
      compositions: compositionFiles().map(compName).sort(),
      hasVoice: (() => { try { return /"segments":\s*\[\s*\{/.test(fs.readFileSync(path.join(ctx.PROJECT, 'src', 'voice.generated.ts'), 'utf8')); } catch { return false; } })()
    };
  };
  api['POST /api/music/scan'] = async () => scan();
  api['POST /api/music/open-folder'] = async req => {
    const b = await readJson(req);
    const which = ['packs', 'mine', 'normalized'].includes(b.folder) ? b.folder : 'packs';
    const dir = path.join(root(), which);
    fs.mkdirSync(dir, { recursive: true });
    ctx.openInOs(dir);
    return { ok: true };
  };
  api['POST /api/music/import'] = async req => {
    const b = await readJson(req, 110 * 1024 * 1024);
    const ext = path.extname(String(b.filename || '')).toLowerCase();
    if (!['.wav', '.mp3', '.m4a', '.ogg', '.flac', '.aac'].includes(ext)) throw new HttpError(400, 'Supported music formats: WAV, MP3, M4A, OGG, FLAC and AAC.');
    if (!b.data || typeof b.data !== 'string') throw new HttpError(400, 'Choose a music file first.');
    const buf = Buffer.from(b.data.replace(/^data:[^,]*,/, ''), 'base64');
    if (!buf.length || buf.length > 80 * 1024 * 1024) throw new HttpError(413, 'File is empty or larger than 80 MB.');
    const tempName = 'upload-' + crypto.randomBytes(5).toString('hex') + ext;
    const temp = path.join(root(), 'mine', tempName);
    fs.mkdirSync(path.dirname(temp), { recursive: true });
    fs.writeFileSync(temp, buf);
    let info;
    try {
      info = inspect(temp);
      if (!info.duration) throw new Error('The file contains no usable audio.');
    } catch (e) {
      fs.rmSync(temp, { force: true });
      throw new HttpError(400, e.message);
    }
    const name = String(b.name || path.basename(b.filename, ext).replace(/[_-]+/g, ' ')).trim().slice(0, 100) || 'Untitled music';
    const cat = readCatalog();
    const id = makeId(name, cat.tracks);
    let normalized;
    try { normalized = await normalize(temp, id); }
    catch (e) { fs.rmSync(temp, { force: true }); throw new HttpError(400, 'Could not convert that file: ' + e.message); }
    const track = {
      id, file: normalized.rel, source_file: 'mine/' + tempName, name,
      duration: normalized.info.duration, license: String(b.license || 'unknown').slice(0, 120),
      source: 'mine', author: String(b.author || '').slice(0, 100), vol: 0.25,
      added: new Date().toISOString(), favorite: false
    };
    // Reload right before writing: several files can be dropped at once.
    const fresh = readCatalog(); fresh.tracks.push(track); writeCatalog(fresh);
    sse('music', {});
    return { ok: true, track };
  };
  api['POST /api/music/update'] = async req => {
    const b = await readJson(req), cat = readCatalog(), track = cat.tracks.find(t => t.id === b.id);
    if (!track) throw new HttpError(404, 'Music track not found.');
    for (const k of ['name', 'license', 'author']) if (typeof b[k] === 'string') track[k] = b[k].slice(0, 160);
    if (typeof b.favorite === 'boolean') track.favorite = b.favorite;
    if (b.vol !== undefined) track.vol = +num(b.vol, 0.25, 0, 2).toFixed(2);
    writeCatalog(cat); sse('music', {}); return { ok: true, track };
  };
  api['POST /api/music/delete'] = async req => {
    const b = await readJson(req), cat = readCatalog();
    const gone = new Set((Array.isArray(b.ids) ? b.ids : b.id ? [b.id] : []).map(String));
    if (!gone.size) throw new HttpError(400, 'Nothing selected.');
    const removed = cat.tracks.filter(t => gone.has(t.id));
    if (!removed.length) throw new HttpError(404, 'Music track not found.');
    cat.tracks = cat.tracks.filter(t => !gone.has(t.id));
    const inRoot = p => p.startsWith(root() + path.sep);
    for (const t of removed) {
      const files = [abs(t), t.source_file ? path.join(root(), t.source_file) : null].filter(Boolean);
      for (const f of files) {
        if (!inRoot(f) || cat.tracks.some(x => abs(x) === f || (x.source_file && path.join(root(), x.source_file) === f))) continue;
        try { fs.unlinkSync(f); } catch { /* already gone */ }
      }
      try { fs.unlinkSync(path.join(projectPublic(), publicName(t))); } catch { /* not copied */ }
    }
    writeCatalog(cat); sse('music', {});
    return { ok: true, removed: removed.length };
  };
  api['POST /api/music/waveform'] = async req => {
    const b = await readJson(req), t = find(b.id), f = t && filePath(t);
    if (!f) throw new HttpError(404, 'Music track not found.');
    let a; try { a = await decode(f); } catch (e) { throw new HttpError(400, 'Could not decode this audio: ' + e.message); }
    const n = Math.round(num(b.points, 800, 100, 2000)), step = Math.max(1, Math.ceil(a.length / n)), peaks = [];
    for (let i = 0; i < a.length; i += step) { let m = 0; for (let j = i; j < Math.min(a.length, i + step); j++) m = Math.max(m, Math.abs(a[j])); peaks.push(+m.toFixed(3)); }
    return { duration: +(a.length / 4000).toFixed(3), peaks };
  };
  api['POST /api/music/trim'] = async req => {
    const b = await readJson(req), t = find(b.id), f = t && filePath(t);
    if (!f) throw new HttpError(404, 'Music track not found.');
    const start = num(b.start, 0, 0, Math.max(0, t.duration - 0.5)), end = num(b.end, t.duration, start + 0.5, t.duration + 0.05);
    const len = end - start, fi = Math.min(num(b.fadeIn, 0.05, 0, 30), len / 2), fo = Math.min(num(b.fadeOut, 0.5, 0, 30), len / 2), gain = num(b.gain, 1, 0.1, 4);
    const parts = [];
    if (fi || fo) parts.push(`volume='${fi ? `min(1,t/${fi.toFixed(3)})` : '1'}*${fo ? `min(1,(${len.toFixed(4)}-t)/${fo.toFixed(3)})` : '1'}':eval=frame`);
    if (gain !== 1) parts.push(`volume=${gain}`);
    const name = String(b.name || t.name + ' trim').trim().slice(0, 100);
    const cat = readCatalog(), id = makeId(name, cat.tracks);
    const rel = 'mine/' + id.split('/')[1] + '.wav', out = path.join(root(), rel);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const args = ['-ss', start.toFixed(4), '-t', len.toFixed(4), '-i', f];
    if (parts.length) args.push('-af', parts.join(','));
    await media.ff([...args, '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', out]);
    const info = inspect(out);
    const track = { id, file: rel, source_file: rel, name, duration: info.duration, license: t.license, source: t.source || 'mine', author: t.author || '', vol: t.vol || 0.25, from: t.id, added: new Date().toISOString(), favorite: false };
    const fresh = readCatalog(); fresh.tracks.push(track); writeCatalog(fresh);
    if (b.replace && b.replace.composition) useMusic({ composition: b.replace.composition, patch: { id } });
    sse('music', {});
    return { ok: true, track };
  };
  api['POST /api/music/use'] = async req => ({ ok: true, music: useMusic(await readJson(req)) });
  api['POST /api/music/remove'] = async req => { removeMusic(await readJson(req)); return { ok: true }; };
  api['POST /api/music/add-track'] = async req => {
    const b = await readJson(req), file = fileOf(b.composition);
    if (!file) throw new HttpError(404, 'Composition not found.');
    const src = fs.readFileSync(file, 'utf8'), out = insertJsx(src, { tag: 'MusicTrack', jsx: TRACK_JSX, importPath: relLib(file) });
    if (out === null) throw new HttpError(400, 'Could not find where to put it. Add <MusicTrack {...music} /> inside the main component yourself.');
    if (out !== src) { if (ctx.snapshot) ctx.snapshot('Add MusicTrack to ' + b.composition, [relOf(file)]); fs.writeFileSync(file, out); sse('files', {}); sse('music', {}); }
    return { ok: true };
  };

  /* Prompt text for the LLM: the ids it may use and how to write the literal. Empty when there is no music. */
  function llmText() {
    const tracks = list();
    if (!tracks.length) return '';
    const ordered = [...tracks.filter(t => t.favorite), ...tracks.filter(t => !t.favorite)].slice(0, 60);
    return 'MUSIC (optional background bed; use at most one per composition, and only if the user asked for music)\n' +
      'Write `export const music = {id: \'<id>\', vol: 0.25, at: 0, fadeIn: 1, fadeOut: 2, duck: true};` and render `<MusicTrack {...music} />` once inside the main component (import {MusicTrack} from \'../lib/music\'). ' +
      'duck lowers the music while the voiceover speaks. Never invent ids; if no track fits, leave music out.\n' +
      'Music ids: ' + ordered.map(t => `${t.id} (${t.name}, ${Math.round(t.duration)}s)`).join('; ');
  }

  ctx.music = { list, find, filePath, collect, llmText };
  /* ---- Loudness check of a finished render (measure, and make a copy at a target loudness) ---- */
  const resolveRender = (rel) => {
    const base = path.resolve(ctx.RENDERS), f = path.resolve(base, String(rel || ''));
    if (!rel || !f.startsWith(base + path.sep) || !/\.(mp4|m4v|mov|webm)$/i.test(f) || !fs.existsSync(f) || !fs.statSync(f).isFile()) return null;
    return f;
  };
  /** Integrated loudness via loudnorm's measuring pass. Returns {lufs, truePeak, lra, raw} or null when the audio is silent. */
  function measureLoudness(file) {
    const bin = media.findBin('ffmpeg');
    if (!bin) return Promise.reject(new Error('ffmpeg was not found. Click "Install dependencies" first.'));
    return new Promise((resolve, reject) => {
      const p = spawn(bin, ['-hide_banner', '-nostdin', '-y', '-loglevel', 'info', '-i', file, '-vn', '-af', 'loudnorm=I=-24:TP=-2:LRA=11:print_format=json', '-f', 'null', '-'], { windowsHide: true });
      let err = ''; p.stderr.on('data', (d) => { err += d.toString(); });
      p.on('error', reject);
      p.on('close', (code) => {
        if (code !== 0) return reject(new Error('ffmpeg failed: ' + err.split('\n').filter(Boolean).slice(-2).join(' ')));
        const m = err.match(/\{[^{}]*"input_i"[^{}]*\}/);
        if (!m) return reject(new Error('Could not measure loudness (is there any audio?).'));
        let j; try { j = JSON.parse(m[0]); } catch { return reject(new Error('Could not read the loudness measurement.')); }
        const lufs = parseFloat(j.input_i);
        if (!Number.isFinite(lufs) || lufs < -69) return resolve(null);
        resolve({ lufs: +lufs.toFixed(1), truePeak: +parseFloat(j.input_tp).toFixed(1), lra: +parseFloat(j.input_lra).toFixed(1), raw: j });
      });
    });
  }
  api['POST /api/music/measure-render'] = async (req) => {
    const b = await readJson(req), file = resolveRender(b.file);
    if (!file) throw new HttpError(404, 'That render no longer exists.');
    let info; try { info = media.probe(file); } catch (e) { throw new HttpError(400, e.message); }
    if (!info.hasAudio) return { noAudio: true };
    let m; try { m = await measureLoudness(file); } catch (e) { throw new HttpError(400, e.message); }
    if (!m) return { silent: true };
    return { lufs: m.lufs, truePeak: m.truePeak, lra: m.lra };
  };
  api['POST /api/music/normalize-render'] = async (req) => {
    const b = await readJson(req), src = resolveRender(b.file);
    if (!src) throw new HttpError(404, 'That render no longer exists.');
    let info; try { info = media.probe(src); } catch (e) { throw new HttpError(400, e.message); }
    if (!info.hasAudio) throw new HttpError(400, 'That render has no audio (it was rendered muted).');
    const target = num(b.target, -14, -30, -5), tp = -1.5;
    let m; try { m = await measureLoudness(src); } catch (e) { throw new HttpError(400, e.message); }
    if (!m) throw new HttpError(400, 'That render is silent.');
    const r = m.raw, ext = path.extname(src), out = src.slice(0, -ext.length) + `-${Math.abs(target)}LUFS` + ext;
    const filter = `loudnorm=I=${target}:TP=${tp}:LRA=11:measured_I=${r.input_i}:measured_TP=${r.input_tp}:measured_LRA=${r.input_lra}:measured_thresh=${r.input_thresh}:offset=${r.target_offset}:linear=true`;
    const audio = /\.(mp4|m4v|mov)$/i.test(ext) ? ['-c:a', 'aac', '-b:a', '256k'] : ['-c:a', 'libvorbis'];
    try { await media.ff(['-i', src, '-map', '0', '-c:v', 'copy', '-af', filter, '-ar', '48000', ...audio, out]); }
    catch (e) { throw new HttpError(400, 'Could not write the normalized copy: ' + e.message); }
    const after = await measureLoudness(out).catch(() => null);
    sse('renders', {});
    log('music', `normalized copy ${path.basename(out)}: ${m.lufs} -> ${after ? after.lufs : '?'} LUFS (target ${target})`, 'ok');
    return { file: path.relative(path.resolve(ctx.RENDERS), out).split(path.sep).join('/'), before: m.lufs, after: after ? after.lufs : null, target };
  };

  ctx.mediaDirs['/media/music/'] = () => root();
  ctx.promptHooks.push(llmText);
  ctx.projectHooks.push(() => { ensureProjectFiles(); collect(); });
  try { ensure(); ensureProjectFiles(); } catch (e) { log('music', `Library setup: ${e.message}`, 'warn'); }
  ctx.statusHooks.push(() => ({ music: { count: list().length } }));
  return { list, find, scan, filePath, collect };
};
