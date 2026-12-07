'use strict';
/*
 * Pastecut Voice module (optional).
 *
 *  - Local engines (Edge-TTS, Kokoro, Chatterbox, Pocket TTS) run in voice/engine.py, a Python daemon that
 *    keeps the models loaded. ElevenLabs and MiniMax are web APIs and are called from here.
 *  - Every engine produces raw audio; this file then levels, speeds, pads and stores it with ffmpeg.
 *  - A script of segments is voiced one by one; results + word timings are written to
 *    project/public/audio/ and described to Remotion by project/src/voice.generated.ts.
 *
 * Nothing here runs unless the Voice tab is used.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const IS_WIN = process.platform === 'win32';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = function initVoice(ctx) {
  const { api, log, sse, emitStatus, HttpError, readJson, ROOT, startJob, jobs, media } = ctx;

  const VOICE_DIR = path.join(ROOT, 'voice');
  const VENVS = path.join(ROOT, 'venvs');
  const MODELS = path.join(ROOT, 'models');
  const VOICES = ctx.LIBRARY ? path.join(ctx.LIBRARY, 'voices') : path.join(ROOT, 'voices'); // shared by all projects
  fs.mkdirSync(VOICES, { recursive: true });
  const LAB = path.join(ROOT, '.voicelab', 'out');
  const KEYS_FILE = path.join(ROOT, 'keys.env');
  const PROFILES_FILE = path.join(VOICES, 'profiles.json');
  const GLOBAL_PRONUNCIATION_FILE = path.join(ctx.LIBRARY || path.join(ROOT, 'library'), 'pronunciation.json');
  if (!fs.existsSync(GLOBAL_PRONUNCIATION_FILE)) { fs.mkdirSync(path.dirname(GLOBAL_PRONUNCIATION_FILE), { recursive: true }); fs.writeFileSync(GLOBAL_PRONUNCIATION_FILE, '{}\n'); }
  // Per-project paths. Always read through P so a project switch is picked up (never cache these).
  const P = {
    get AUDIO_DIR() { return path.join(ctx.PROJECT, 'public', 'audio'); },
    get VOICE_JSON() { return path.join(ctx.PROJECT, 'voice.json'); },
    get MANIFEST() { return path.join(P.AUDIO_DIR, '_manifest.json'); },
    get GEN_TS() { return path.join(ctx.PROJECT, 'src', 'voice.generated.ts'); },
    get PRONUNCIATION() { return path.join(ctx.PROJECT, 'pronunciation.json'); },
  };
  const VOICE_EXTS = ['.wav', '.mp3', '.flac', '.m4a', '.ogg'];
  const KEY_NAMES = { ELEVENLABS_API_KEY: 'ElevenLabs', MINIMAX_API_KEY: 'MiniMax', HF_TOKEN: 'Hugging Face' };

  const readJsonFile = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')); } catch { return d; } };
  const writeJsonFile = (p, o) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(o, null, 2)); };

  const CAPTION_STYLES = ['karaoke','pop','plain','bold','clean','boxed','pill','oneword','off'];
  const CAPTION_DEFAULTS = { style: 'karaoke', position: 'bottom', fontSize: 0.06, maxWords: 5, uppercase: false, highlight: '#f0cb45', highlightText: '#111111', color: '#ffffff', safeZone: true };
  function cleanCaptionSettings(src, partial = false) {
    const s = src && typeof src === 'object' ? src : {};
    const out = partial ? {} : { ...CAPTION_DEFAULTS };
    if (CAPTION_STYLES.includes(s.style)) out.style = s.style;
    if (['bottom','middle','top'].includes(s.position)) out.position = s.position;
    const fs = Number(s.fontSize); if (Number.isFinite(fs)) out.fontSize = Math.max(0.02, Math.min(0.14, fs));
    const mw = Number(s.maxWords); if (Number.isFinite(mw)) out.maxWords = Math.max(1, Math.min(12, Math.round(mw)));
    if (typeof s.uppercase === 'boolean') out.uppercase = s.uppercase;
    for (const k of ['highlight','highlightText','color']) if (typeof s[k] === 'string' && /^#[0-9a-f]{6}$/i.test(s[k])) out[k] = s[k];
    if (typeof s.safeZone === 'boolean') out.safeZone = s.safeZone;
    return out;
  }
  const globalPronunciationFile = () => GLOBAL_PRONUNCIATION_FILE;
  function cleanDictionary(src) {
    const out = {};
    if (!src || typeof src !== 'object' || Array.isArray(src)) return out;
    for (const [word, value] of Object.entries(src).slice(0, 1000)) {
      const key = String(word).trim().slice(0, 100);
      if (!key || key.length > 100) continue;
      if (typeof value === 'string' && value.trim()) out[key] = value.trim().slice(0, 200);
      else if (value && typeof value === 'object' && (typeof value.default === 'string' || (value.engines && typeof value.engines === 'object'))) {
        const engines = {};
        for (const e of ENGINES) if (typeof value.engines?.[e] === 'string' && value.engines[e].trim()) engines[e] = value.engines[e].trim().slice(0, 200);
        out[key] = { default: typeof value.default === 'string' ? value.default.trim().slice(0, 200) : '', engines };
      }
    }
    return out;
  }
  function pronunciationDictionaries() {
    return { global: cleanDictionary(readJsonFile(globalPronunciationFile(), {})), project: cleanDictionary(readJsonFile(P.PRONUNCIATION, {})) };
  }
  /** One pass, longest entry first, so "Mr Smith" beats "Smith" and a respelling is never re-replaced by a later rule.
   *  `extra` = unsaved entries for the Test button ({word: respelling}); they win over saved ones. */
  function applyPronunciation(text, engine, extra) {
    const dicts = pronunciationDictionaries();
    const merged = { ...dicts.global, ...dicts.project, ...(extra || {}) }; // project beats global, unsaved test entry beats both
    const table = new Map();
    for (const [word, raw] of Object.entries(merged)) {
      const value = typeof raw === 'string' ? raw : (raw.engines?.[engine] || raw.default);
      if (value && word.trim()) table.set(word.toLowerCase(), value);
    }
    if (!table.size) return String(text);
    const keys = [...table.keys()].sort((a, b) => b.length - a.length).map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const re = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${keys.join('|')})(?![\\p{L}\\p{N}_])`, 'giu');
    return String(text).replace(re, (m) => table.get(m.toLowerCase()));
  }
  /* ------------------------------------------------------------------ */
  /* settings                                                            */
  /* ------------------------------------------------------------------ */
  const DEFAULT_TTS = {
    edge_voice: 'en-US-ChristopherNeural', edge_rate: '+0%', edge_volume: '+0%', edge_pitch: '+0Hz',
    kokoro_voice: 'am_michael', kokoro_speed: 1.0, kokoro_voice2: '', kokoro_mix: 0, kokoro_sentence_pause: 0.25, kokoro_clause_pause: 0.1,
    chatterbox_variant: 'turbo', chatterbox_voice: '', chatterbox_language: 'en', chatterbox_exaggeration: 0.5,
    chatterbox_cfg_weight: 0.5, chatterbox_temperature: 0.8, chatterbox_seed: 0, chatterbox_speed: 1.0,
    chatterbox_device: 'auto', chatterbox_sentence_pause: 0.25, chatterbox_repetition_penalty: '', chatterbox_top_p: '', chatterbox_top_k: '',
    pocket_voice: 'alba', pocket_temperature: 0.7, pocket_lsd_steps: 1, pocket_eos_threshold: -4, pocket_speed: 1.0, pocket_sentence_pause: 0.25,
    elevenlabs_voice_id: '', elevenlabs_model: 'eleven_v3', elevenlabs_stability: 0.5, elevenlabs_similarity: 0.75,
    elevenlabs_style: 0, elevenlabs_speaker_boost: true, elevenlabs_speed: 1.0,
    minimax_voice: 'male-qn-qingse', minimax_model: 'speech-2.6-hd', minimax_speed: 1.0, minimax_vol: 1.0, minimax_pitch: 0,
  };
  const DEFAULT_COMMON = { normalize: true, lead: 0, tail: 0.15, tag_mode: 'perform', format: 'wav', timing: 'auto', whisper_model: 'base', language: '' };
  const ENGINES = ['edge', 'kokoro', 'chatterbox', 'pocket', 'elevenlabs', 'minimax'];

  function cleanTts(src) {
    const out = { ...DEFAULT_TTS };
    for (const [k, def] of Object.entries(DEFAULT_TTS)) {
      if (!src || !(k in src)) continue;
      const v = src[k];
      if (typeof def === 'number') { const n = Number(v); if (Number.isFinite(n)) out[k] = n; }
      else if (typeof def === 'boolean') out[k] = v === true || v === 'true';
      else if (typeof v === 'string' || typeof v === 'number') out[k] = String(v).slice(0, 300);
    }
    return out;
  }
  function cleanCommon(src) {
    const out = { ...DEFAULT_COMMON };
    const s = src || {};
    out.normalize = s.normalize !== false;
    for (const k of ['lead', 'tail']) { const n = Number(s[k]); if (Number.isFinite(n)) out[k] = Math.min(5, Math.max(0, n)); }
    if (['perform', 'strip'].includes(s.tag_mode)) out.tag_mode = s.tag_mode;
    if (['wav', 'mp3'].includes(s.format)) out.format = s.format;
    if (['auto', 'even'].includes(s.timing)) out.timing = s.timing;
    if (['tiny', 'base', 'small'].includes(s.whisper_model)) out.whisper_model = s.whisper_model;
    if (typeof s.language === 'string' && /^[a-z]{0,3}$/i.test(s.language)) out.language = s.language;
    return out;
  }
  function cleanProfile(p) {
    p = p || {};
    return { engine: ENGINES.includes(p.engine) || (p.engine === 'tone' && process.env.PASTECUT_TEST_ENGINE) ? p.engine : 'edge', tts: cleanTts(p.tts), common: cleanCommon(p.common) };
  }

  function loadProject() {
    const j = readJsonFile(P.VOICE_JSON, {});
    const segs = [];
    const seen = new Set();
    for (const s of Array.isArray(j.segments) ? j.segments : []) {
      const id = String(s.id || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const seg = { id, text: String(s.text || '').slice(0, 20000) };
      if (s.pause_before !== undefined && s.pause_before !== null && s.pause_before !== '' && Number.isFinite(Number(s.pause_before))) seg.pause_before = Math.min(20, Math.max(0, Number(s.pause_before)));
      if (s.captions && typeof s.captions === 'object') seg.captions = cleanCaptionSettings(s.captions, true);
      segs.push(seg);
    }
    const gap = Number.isFinite(Number(j.gap)) ? Math.min(10, Math.max(0, Number(j.gap))) : 0.4;
    return { profile: cleanProfile(j.profile), segments: segs, gap, captions: cleanCaptionSettings(j.captions), };
  }
  const saveProject = (p) => writeJsonFile(P.VOICE_JSON, { profile: p.profile, segments: p.segments, gap: p.gap, captions: cleanCaptionSettings(p.captions) });

  /* ---- API keys (keys.env). Values are never sent back to the browser. ---- */
  function readKeys() {
    const out = {};
    try {
      for (const raw of fs.readFileSync(KEYS_FILE, 'utf8').split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith('#') || !line.includes('=')) continue;
        const i = line.indexOf('=');
        const k = line.slice(0, i).trim();
        const v = line.slice(i + 1).trim().replace(/^["']|["']$/g, '');
        if (k in KEY_NAMES && v && v !== 'paste_your_token_here') out[k] = v;
      }
    } catch { /* no file yet */ }
    return out;
  }
  function writeKey(name, value) {
    if (!(name in KEY_NAMES)) throw new HttpError(400, 'Unknown key name');
    value = String(value || '').trim();
    if (/[\r\n"'`$]/.test(value)) throw new HttpError(400, 'That key contains characters that are not allowed.');
    let lines = [];
    try { lines = fs.readFileSync(KEYS_FILE, 'utf8').split(/\r?\n/); } catch { /* new file */ }
    const re = new RegExp('^\\s*' + name + '\\s*=');
    let done = false;
    lines = lines.filter((l) => {
      if (!re.test(l)) return true;
      if (done) return false;
      done = true;
      return true;
    }).map((l) => (re.test(l) ? (value ? `${name}=${value}` : '') : l));
    if (!done && value) lines.push(`${name}=${value}`);
    fs.writeFileSync(KEYS_FILE, lines.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '') + '\n');
    pools.clear();
  }
  const keyInfo = () => {
    const k = readKeys();
    const out = {};
    for (const n of Object.keys(KEY_NAMES)) out[n] = { set: !!k[n], count: k[n] ? k[n].split(/[,\s]+/).filter(Boolean).length : 0 };
    return out;
  };

  /* ---- Python + daemon ---- */
  function findPython() {
    const cands = IS_WIN ? ['py -3', 'python', 'python3'] : ['python3', 'python'];
    for (const c of cands) {
      try {
        const r = spawnSync(c + ' --version', { shell: true, windowsHide: true, timeout: 8000 });
        const m = /Python (\d+)\.(\d+)\.(\d+)/.exec(String(r.stdout) + String(r.stderr));
        if (r.status === 0 && m && (Number(m[1]) > 3 || (Number(m[1]) === 3 && Number(m[2]) >= 9))) return { cmd: c, version: `${m[1]}.${m[2]}.${m[3]}` };
      } catch { /* try the next one */ }
    }
    return null;
  }
  let pyCache = null;
  const findPythonCached = () => {
    if (!pyCache || Date.now() - pyCache.t > 60000) pyCache = { t: Date.now(), v: findPython() };
    return pyCache.v;
  };
  const venvPython = (name) => {
    for (const rel of [['Scripts', 'python.exe'], ['bin', 'python']]) {
      const p = path.join(VENVS, name, ...rel);
      if (fs.existsSync(p)) return p;
    }
    return null;
  };

  class Daemon {
    constructor() { this.proc = null; this.buf = ''; this.pending = new Map(); this.seq = 1; this.statusCache = null; }
    get running() { return !!this.proc && this.proc.exitCode === null; }
    start() {
      if (this.running) return;
      const py = venvPython('core');
      if (!py) throw new HttpError(400, 'The voice engine is not installed yet. Open the Voice tab and use Setup.');
      const ffmpeg = media.findBin('ffmpeg');
      const env = {
        ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1', HF_HUB_DISABLE_SYMLINKS_WARNING: '1',
        HF_HOME: path.join(MODELS, 'hf'), TOKENIZERS_PARALLELISM: 'false', PASTECUT_FFMPEG: ffmpeg || 'ffmpeg',
      };
      const k = readKeys();
      if (k.HF_TOKEN) env.HF_TOKEN = k.HF_TOKEN;
      const p = spawn(py, [path.join(VOICE_DIR, 'engine.py')], { cwd: ROOT, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      this.proc = p; this.buf = ''; this.statusCache = null;
      p.stdout.on('data', (d) => {
        this.buf += d.toString('utf8');
        let i;
        while ((i = this.buf.indexOf('\n')) >= 0) {
          const line = this.buf.slice(0, i).trim();
          this.buf = this.buf.slice(i + 1);
          if (!line) continue;
          let msg;
          try { msg = JSON.parse(line); } catch { continue; }
          if (msg.event === 'log') { log('voice', msg.text); continue; }
          const w = this.pending.get(msg.id);
          if (w) { this.pending.delete(msg.id); clearTimeout(w.timer); msg.ok ? w.resolve(msg) : w.reject(new Error(msg.error || 'voice engine error')); }
        }
      });
      p.stderr.on('data', (d) => {
        for (const raw of d.toString('utf8').split(/\r\n|\n|\r/)) {
          const t = raw.trim();
          if (t && !/^\s*(File "|Traceback|\^)/.test(t)) log('voice', t.slice(0, 300));
        }
      });
      p.on('error', (e) => log('voice', 'could not start the voice engine: ' + e.message, 'err'));
      p.on('close', () => {
        for (const [, w] of this.pending) { clearTimeout(w.timer); w.reject(new Error('The voice engine stopped. See the log for its message.')); }
        this.pending.clear();
        this.proc = null; this.statusCache = null;
      });
    }
    call(msg, timeoutMs = 45 * 60 * 1000) {
      this.start();
      return new Promise((resolve, reject) => {
        const id = this.seq++;
        const timer = setTimeout(() => { this.pending.delete(id); this.stop(); reject(new Error('The voice engine took too long and was stopped. The first run of a local model downloads it; try again.')); }, timeoutMs);
        this.pending.set(id, { resolve, reject, timer });
        this.proc.stdin.write(JSON.stringify({ ...msg, id }) + '\n');
      });
    }
    stop() {
      const p = this.proc;
      if (!p) return;
      try { p.stdin.write(JSON.stringify({ cmd: 'quit', id: 0 }) + '\n'); } catch { /* gone */ }
      setTimeout(() => ctx.killTree(p), 1500);
      this.proc = null; this.statusCache = null;
    }
    async status() {
      if (!venvPython('core')) return null;
      if (!this.statusCache) this.statusCache = await this.call({ cmd: 'status' }, 60000).catch(() => null);
      return this.statusCache;
    }
  }
  const daemon = new Daemon();
  ctx.onShutdown.push(() => daemon.stop());

  /* ------------------------------------------------------------------ */
  /* text preparation                                                    */
  /* ------------------------------------------------------------------ */
  const TAG_RE = /\[[^\]\n]{1,40}\]/g;
  const PAUSE_TAG = /^\[(long )?pause\]$/i;
  const CB_TAGS = new Set(['laugh', 'chuckle', 'cough', 'sigh', 'gasp', 'groan', 'yawn', 'sniff', 'clearing_throat']);
  const collapse = (s) => s.split(/\s+/).filter(Boolean).join(' ');

  /** Keeps the [tags] an engine PERFORMS, turns [pause] into silence where it can, strips everything else
   * (so a tag is never read aloud). */
  function prepText(text, engine, tts, tagMode) {
    const t = String(text).replace(/\*/g, '');
    const perform = tagMode === 'perform';
    if (engine === 'elevenlabs' && perform && /v3/i.test(tts.elevenlabs_model)) return collapse(t);
    if (engine === 'chatterbox' || engine === 'pocket' || engine === 'edge' || engine === 'kokoro' || engine === 'tone') {
      const keep = engine === 'chatterbox' && perform && ['turbo', 'nano'].includes(tts.chatterbox_variant) ? CB_TAGS : new Set();
      return collapse(t.replace(TAG_RE, (m) => {
        if (PAUSE_TAG.test(m)) return m;                                   // the daemon turns it into real silence
        return keep.has(m.slice(1, -1).trim().toLowerCase().replace(/ /g, '_')) ? m : ' ';
      }));
    }
    // web engines without tag support: a pause tag becomes an ellipsis (a natural pause), the rest is dropped
    return collapse(t.replace(TAG_RE, (m) => (PAUSE_TAG.test(m) ? ' ... ' : ' ')));
  }
  const displayTokens = (text) => collapse(String(text).replace(TAG_RE, ' ').replace(/\*/g, '')).split(' ').filter(Boolean);

  /* ------------------------------------------------------------------ */
  /* web engines                                                         */
  /* ------------------------------------------------------------------ */
  const pools = new Map();
  function pool(name) {
    const raw = readKeys()[name];
    if (!raw) throw new Error(`No ${KEY_NAMES[name]} key yet. Add it in Voice > Setup > API keys.`);
    if (!pools.has(raw)) pools.set(raw, { keys: raw.split(/[,\s]+/).filter(Boolean), i: 0 });
    const p = pools.get(raw);
    return { get current() { return p.keys[p.i]; }, get count() { return p.keys.length; }, rotate() { if (p.i + 1 < p.keys.length) { p.i++; log('voice', `Key failed or out of quota, switching to key #${p.i + 1}`); return true; } return false; } };
  }

  async function elevenSynth(text, t) {
    const pk = pool('ELEVENLABS_API_KEY');
    const voice = String(t.elevenlabs_voice_id || '').trim();
    if (!voice) throw new Error('Pick an ElevenLabs voice first (use "Fetch my voices").');
    if (!/^[A-Za-z0-9_-]{6,60}$/.test(voice)) throw new Error('That ElevenLabs voice id looks wrong.');
    const vs = { stability: Number(t.elevenlabs_stability), similarity_boost: Number(t.elevenlabs_similarity) };
    if (Number(t.elevenlabs_style) > 0) vs.style = Number(t.elevenlabs_style);
    if (t.elevenlabs_speaker_boost === false) vs.use_speaker_boost = false;
    if (Math.abs(Number(t.elevenlabs_speed) - 1) > 0.005) vs.speed = Number(t.elevenlabs_speed);
    const body = JSON.stringify({ text, model_id: t.elevenlabs_model || 'eleven_v3', voice_settings: vs });
    let waits = 0;
    for (;;) {
      const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice)}`, {
        method: 'POST', body, signal: AbortSignal.timeout(120000),
        headers: { 'xi-api-key': pk.current, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
      });
      if (r.ok) return Buffer.from(await r.arrayBuffer());
      if ([401, 402, 429].includes(r.status)) {
        if (r.status === 429 && pk.count === 1 && waits < 3) { waits++; await sleep(5000); continue; }
        if (!pk.rotate()) throw new Error(`ElevenLabs refused the request (HTTP ${r.status}). Check the key, your plan and your remaining credits.`);
        await sleep(1000);
        continue;
      }
      throw new Error(`ElevenLabs error ${r.status}: ${(await r.text()).slice(0, 200)}`);
    }
  }

  async function minimaxSynth(text, t) {
    const pk = pool('MINIMAX_API_KEY');
    const body = JSON.stringify({
      model: t.minimax_model || 'speech-2.6-hd', text,
      voice_setting: { voice_id: String(t.minimax_voice || 'male-qn-qingse'), speed: Number(t.minimax_speed), vol: Number(t.minimax_vol), pitch: Math.round(Number(t.minimax_pitch)) },
      audio_setting: { format: 'mp3', sample_rate: 32000 },
    });
    for (;;) {
      const r = await fetch('https://api.minimax.io/v1/t2a_v2', {
        method: 'POST', body, signal: AbortSignal.timeout(120000),
        headers: { Authorization: `Bearer ${pk.current}`, 'Content-Type': 'application/json' },
      });
      if (r.ok) {
        const d = await r.json();
        const audio = d && d.data && d.data.audio;
        if (audio) return Buffer.from(audio, 'hex');
        const msg = (d.base_resp && d.base_resp.status_msg) || 'no audio returned';
        if (!pk.rotate()) throw new Error('MiniMax error: ' + msg);
        continue;
      }
      if ([401, 402, 429].includes(r.status)) { if (!pk.rotate()) throw new Error(`MiniMax refused the request (HTTP ${r.status}). Check the key and your balance.`); continue; }
      throw new Error(`MiniMax error ${r.status}: ${(await r.text()).slice(0, 200)}`);
    }
  }

  /* ------------------------------------------------------------------ */
  /* audio finishing + word timing                                       */
  /* ------------------------------------------------------------------ */
  async function finishAudio(src, dest, o) {
    const filters = [];
    const sp = Math.max(0.5, Math.min(2, Number(o.speed) || 1));
    if (Math.abs(sp - 1) > 0.005) filters.push(`atempo=${sp.toFixed(4)}`);
    if (o.normalize) filters.push('loudnorm=I=-16:TP=-1.5:LRA=11');
    if (o.lead > 0.001) { const ms = Math.round(o.lead * 1000); filters.push(`adelay=${ms}|${ms}`); }
    if (o.tail > 0.001) filters.push(`apad=pad_dur=${Number(o.tail).toFixed(3)}`);
    const args = ['-i', src];
    if (filters.length) args.push('-af', filters.join(','));
    args.push('-ac', '1', '-ar', '44100');
    if (o.format === 'mp3') args.push('-c:a', 'libmp3lame', '-b:a', '160k');
    else args.push('-c:a', 'pcm_s16le');
    args.push(dest);
    await media.ff(args);
    return sp;
  }

  const norm = (s) => String(s).toLowerCase().replace(/[\W_]+/g, '');
  const PAUSE_W = { '.': 8, '!': 8, '?': 8, '…': 8, ',': 4, ';': 5, ':': 5, '—': 4, '–': 3 };

  function evenTimes(tokens, span, offset) {
    const w = tokens.map((t) => norm(t).length + 2 + (PAUSE_W[t.slice(-1)] || 0) * 0.6);
    const total = w.reduce((a, b) => a + b, 0) || 1;
    let acc = offset;
    return tokens.map((_, i) => { const d = (span * w[i]) / total; const r = [acc, acc + d]; acc += d; return r; });
  }

  /** Matches the timed words (from the engine / Whisper) to the display words, interpolating the gaps. */
  function align(display, timed) {
    const n = display.length;
    if (!n || !timed || !timed.length) return null;
    if (timed.length === n) return timed.map((t) => [t[0], t[1]]);
    const a = display.map(norm), b = timed.map((t) => norm(t[2]));
    const dp = Array.from({ length: n + 1 }, () => new Uint16Array(b.length + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) dp[i][j] = a[i] && a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    const res = new Array(n).fill(null);
    for (let i = 0, j = 0; i < n && j < b.length;) {
      if (a[i] && a[i] === b[j]) { res[i] = [timed[j][0], timed[j][1]]; i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
      else j++;
    }
    const tFirst = timed[0][0], tLast = timed[timed.length - 1][1];
    for (let i = 0; i < n;) {
      if (res[i]) { i++; continue; }
      let j = i;
      while (j < n && !res[j]) j++;
      const lo = i > 0 ? res[i - 1][1] : tFirst;
      const hi = Math.max(j < n ? res[j][0] : tLast, lo);
      const wts = []; for (let k = i; k < j; k++) wts.push(Math.max(1, display[k].length));
      const tot = wts.reduce((x, y) => x + y, 0);
      let acc = lo;
      for (let k = i; k < j; k++) { const d = ((hi - lo) * wts[k - i]) / tot; res[k] = [acc, acc + d]; acc += d; }
      i = j;
    }
    return res;
  }

  function clampTimes(times, duration) {
    const out = [];
    let prev = 0;
    for (const [s0, e0] of times) {
      const s = Math.min(Math.max(s0, prev), Math.max(duration - 0.01, 0));
      const e = Math.min(Math.max(e0, s + 0.02), duration);
      out.push([s, Math.max(e, s)]);
      prev = s;
    }
    return out;
  }

  async function wordTimes(tokens, seconds, bounds, applied, common, finalFile, whisperOk) {
    let timed = null, method = 'even';
    if (common.timing !== 'even') {
      if (bounds && bounds.length) { timed = bounds.map((b) => [common.lead + b[0] / applied, common.lead + b[1] / applied, b[2]]); method = 'engine'; }
      else if (whisperOk) {
        try { const r = await daemon.call({ cmd: 'words', path: finalFile, model: common.whisper_model, language: common.language }, 15 * 60 * 1000); if (r.words && r.words.length) { timed = r.words; method = 'whisper'; } }
        catch (e) { log('voice', 'Whisper timing failed, using estimated timings: ' + e.message); }
      }
    }
    let times = timed ? align(tokens, timed) : null;
    if (!times) { times = evenTimes(tokens, Math.max(0.1, seconds - common.lead - common.tail), common.lead); method = 'even'; }
    times = clampTimes(times, seconds);
    return { method, words: tokens.map((w, i) => ({ w, s: +times[i][0].toFixed(3), e: +times[i][1].toFixed(3) })) };
  }

  /* ------------------------------------------------------------------ */
  /* one piece of text -> one finished audio file                        */
  /* ------------------------------------------------------------------ */
  async function synthesize(profile, text, dest, { words = true, extra = null } = {}) {
    const { engine, tts, common } = profile;
    const spoken = prepText(applyPronunciation(text, engine, extra), engine, tts, common.tag_mode);
    if (!spoken.trim()) throw new Error('There is nothing to speak (the text is empty once the tags are removed).');
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const rawBase = dest + '.raw';
    let rawFile, bounds = null;
    if (engine === 'elevenlabs' || engine === 'minimax') {
      rawFile = rawBase + '.mp3';
      fs.writeFileSync(rawFile, engine === 'elevenlabs' ? await elevenSynth(spoken, tts) : await minimaxSynth(spoken, tts));
    } else {
      rawFile = rawBase + '.wav';
      const r = await daemon.call({ cmd: 'say_raw', engine, text: spoken, tts, out: rawFile });
      bounds = r.bounds || null;
    }
    const speed = engine === 'chatterbox' ? tts.chatterbox_speed : engine === 'pocket' ? tts.pocket_speed : 1;
    let applied = 1;
    try { applied = await finishAudio(rawFile, dest, { speed, normalize: common.normalize, lead: common.lead, tail: common.tail, format: common.format }); }
    finally { fs.rmSync(rawFile, { force: true }); }
    const seconds = +media.probe(dest).duration.toFixed(3);
    if (!words) return { seconds };
    const st = await daemon.status().catch(() => null);
    const w = await wordTimes(displayTokens(text), seconds, bounds, applied, common, dest, !!(st && st.whisper));
    return { seconds, words: w.words, method: w.method };
  }

  /* ------------------------------------------------------------------ */
  /* the script: segments, manifest, generated Remotion data             */
  /* ------------------------------------------------------------------ */
  const loadManifest = () => readJsonFile(P.MANIFEST, {});
  const saveManifest = (m) => writeJsonFile(P.MANIFEST, m);

  function refSig(name) {
    if (!name) return '';
    const base = path.basename(String(name));
    for (const c of [base, ...VOICE_EXTS.map((e) => base + e)]) {
      const p = path.join(VOICES, c);
      try { const st = fs.statSync(p); if (st.isFile()) return `${c}:${st.size}:${Math.round(st.mtimeMs)}`; } catch { /* next */ }
    }
    return name;
  }
  function signature(profile, text) {
    const { engine, tts, common } = profile;
    const mine = {};
    for (const k of Object.keys(tts)) if (k.startsWith(engine + '_')) mine[k] = tts[k];
    mine.ref = refSig(engine === 'chatterbox' ? tts.chatterbox_voice : engine === 'pocket' ? tts.pocket_voice : '');
    const c = { ...common };
    if (c.timing === 'even') delete c.whisper_model;
    return crypto.createHash('sha1').update(JSON.stringify([engine, mine, c, text, applyPronunciation(text, engine), 4])).digest('hex').slice(0, 14);
  }

  function timeline(project, manifest) {
    let t = 0, first = true;
    const segments = [];
    for (const seg of project.segments) {
      const m = manifest[seg.id];
      if (!m || !fs.existsSync(path.join(P.AUDIO_DIR, m.file))) continue;
      t += seg.pause_before !== undefined ? seg.pause_before : first ? 0 : project.gap;
      segments.push({ id: seg.id, text: seg.text, file: 'audio/' + m.file, start: +t.toFixed(3), seconds: m.seconds, end: +(t + m.seconds).toFixed(3), words: m.words || [] });
      t += m.seconds;
      first = false;
    }
    return { gap: project.gap, total: +t.toFixed(3), segments };
  }

  function writeGeneratedTs() {
    const tl = timeline(loadProject(), loadManifest());
    const src = [
      '// AUTO-GENERATED by Pastecut (Voice tab). Do not edit: it is rewritten whenever the voiceover changes.',
      '// All times are in SECONDS. Frames = Math.round(seconds * fps).',
      'export type VoiceWord = {w: string; s: number; e: number};',
      'export type VoiceSegment = {id: string; text: string; file: string; start: number; seconds: number; end: number; words: VoiceWord[]};',
      `export const voice: {gap: number; total: number; segments: VoiceSegment[]} = ${JSON.stringify(tl, null, 2)};`,
      `export const captionDefaults = ${JSON.stringify(cleanCaptionSettings(loadProject().captions), null, 2)} as const;`,
      `export const segmentCaptions = ${JSON.stringify(Object.fromEntries(loadProject().segments.filter(s => s.captions).map(s => [s.id, cleanCaptionSettings(s.captions, true)])), null, 2)} as const;`,
      '',
    ].join('\n');
    if (!fs.existsSync(P.GEN_TS) || fs.readFileSync(P.GEN_TS, 'utf8') !== src) fs.writeFileSync(P.GEN_TS, src);
    return tl;
  }

  let busy = null; // { label, done, total, cancel }
  const segErrors = {};

  function segmentRows(project, manifest) {
    return project.segments.map((s) => {
      const m = manifest[s.id];
      const ok = m && fs.existsSync(path.join(P.AUDIO_DIR, m.file));
      const state = !ok ? 'missing' : (m.external || m.sig === signature(project.profile, s.text)) ? 'ready' : 'stale';
      return { ...s, state, seconds: ok ? m.seconds : null, file: ok ? m.file : null, method: ok ? m.method : null, words: ok ? (m.words || []).length : 0, external: !!(ok && m.external), error: segErrors[s.id] || null };
    });
  }

  async function generate(ids, force) {
    if (busy) throw new HttpError(409, 'The voice engine is busy. Wait for it to finish or cancel it.');
    const project = loadProject();
    const list = project.segments.filter((s) => (!ids || ids.includes(s.id)) && s.text.trim());
    if (!list.length) throw new HttpError(400, 'There is no text to voice yet. Add a segment first.');
    busy = { label: 'Generating voiceover', done: 0, total: list.length, cancel: false };
    emitStatus();
    (async () => {
      const manifest = loadManifest();
      const { profile } = project;
      try {
        for (const seg of list) {
          if (busy.cancel) break;
          const sig = signature(profile, seg.text);
          const old = manifest[seg.id];
          if (old?.external && fs.existsSync(path.join(P.AUDIO_DIR, old.file))) { busy.done++; continue; }
          if (!force && old && old.sig === sig && fs.existsSync(path.join(P.AUDIO_DIR, old.file))) { busy.done++; continue; }
          const file = `${seg.id}.${profile.common.format}`;
          const tmp = path.join(P.AUDIO_DIR, `${seg.id}.new.${profile.common.format}`);
          log('voice', `[${busy.done + 1}/${busy.total}] ${seg.id}: ${seg.text.slice(0, 60)}${seg.text.length > 60 ? '…' : ''}`);
          try {
            const r = await synthesize(profile, seg.text, tmp);
            if (old && old.file !== file) fs.rmSync(path.join(P.AUDIO_DIR, old.file), { force: true });
            fs.renameSync(tmp, path.join(P.AUDIO_DIR, file));
            manifest[seg.id] = { sig, file, seconds: r.seconds, words: r.words, method: r.method, engine: profile.engine };
            saveManifest(manifest);
            delete segErrors[seg.id];
            log('voice', `${seg.id}: ${r.seconds.toFixed(2)} s, ${r.words.length} words timed (${r.method})`, 'ok');
          } catch (e) {
            fs.rmSync(tmp, { force: true });
            segErrors[seg.id] = e.message;
            log('voice', `${seg.id} failed: ${e.message}`, 'err');
            if (/not installed|not downloaded|No .* key|Pick an ElevenLabs/.test(e.message)) break; // same error for every segment
          }
          busy.done++;
          writeGeneratedTs();
          sse('voice', {});
          emitStatus();
        }
      } finally {
        const cancelled = busy && busy.cancel;
        busy = null;
        writeGeneratedTs();
        log('voice', cancelled ? 'Cancelled.' : 'Voiceover finished.', cancelled ? 'info' : 'ok');
        sse('voice', {});
        sse('files', {});
        emitStatus();
      }
    })();
  }

  async function buildFull() {
    const project = loadProject();
    const tl = timeline(project, loadManifest());
    if (!tl.segments.length) throw new HttpError(400, 'Generate the voiceover first.');
    const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'pastecut-'));
    try {
      const lines = [];
      let prevEnd = 0, i = 0;
      for (const s of tl.segments) {
        const gap = s.start - prevEnd;
        if (gap > 0.002) {
          const g = path.join(tmp, `gap${i}.wav`);
          await media.ff(['-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono', '-t', gap.toFixed(3), '-c:a', 'pcm_s16le', g]);
          lines.push(`file '${g.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`);
        }
        const seg = path.join(tmp, `s${i}.wav`);
        await media.ff(['-i', path.join(ctx.PROJECT, 'public', s.file), '-ac', '1', '-ar', '44100', '-c:a', 'pcm_s16le', seg]);
        lines.push(`file '${seg.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`);
        prevEnd = s.end; i++;
      }
      const list = path.join(tmp, 'list.txt');
      fs.writeFileSync(list, lines.join('\n'));
      const out = path.join(P.AUDIO_DIR, '_voiceover_full.wav');
      await media.ff(['-f', 'concat', '-safe', '0', '-i', list, '-c:a', 'pcm_s16le', out]);
      return { file: 'audio/_voiceover_full.wav', seconds: +media.probe(out).duration.toFixed(2) };
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }

  /* ------------------------------------------------------------------ */
  /* presets + reference voices                                          */
  /* ------------------------------------------------------------------ */
  const loadPresets = () => readJsonFile(PROFILES_FILE, {});
  function refFiles() {
    try {
      return fs.readdirSync(VOICES).filter((f) => VOICE_EXTS.includes(path.extname(f).toLowerCase()))
        .map((f) => ({ name: f, size: fs.statSync(path.join(VOICES, f)).size })).sort((a, b) => a.name.localeCompare(b.name));
    } catch { return []; }
  }

  /* ------------------------------------------------------------------ */
  /* API                                                                 */
  /* ------------------------------------------------------------------ */
  api['GET /api/voice/state'] = async () => {
    const py = findPythonCached();
    const st = await daemon.status();
    const project = loadProject();
    const manifest = loadManifest();
    return {
      python: py, ffmpeg: !!media.findBin('ffmpeg'), coreInstalled: !!venvPython('core'),
      engines: st ? { edge: st.edge, kokoro: st.kokoro, pocket: st.pocket, chatterbox: st.chatterbox, whisper: st.whisper, test: st.test_engine } : { edge: false, kokoro: false, pocket: false, chatterbox: [], whisper: false },
      keys: keyInfo(), refs: refFiles(), presets: loadPresets(), project: { profile: project.profile, gap: project.gap, captions: cleanCaptionSettings(project.captions), segments: segmentRows(project, manifest) },
      pronunciation: pronunciationDictionaries(),
      timeline: timeline(project, manifest), busy: busy ? { label: busy.label, done: busy.done, total: busy.total } : null,
      hasDeps: !!media.findBin('ffmpeg'),
    };
  };

  api['POST /api/voice/pronunciation'] = async (req) => {
    const b = await readJson(req);
    const global = cleanDictionary(b.global || {}), project = cleanDictionary(b.project || {});
    writeJsonFile(globalPronunciationFile(), global);
    writeJsonFile(P.PRONUNCIATION, project);
    sse('voice', {});
    return { pronunciation: { global, project } };
  };

  function stampSrt(seconds) {
    const ms = Math.max(0, Math.round(seconds * 1000));
    const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, sec = Math.floor(ms / 1000) % 60, milli = ms % 1000;
    return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(sec).padStart(2,'0')},${String(milli).padStart(3,'0')}`;
  }
  function captionCues(project, manifest) {
    const out = [];
    for (const seg of project.segments) {
      const m = manifest[seg.id]; if (!m || !fs.existsSync(path.join(P.AUDIO_DIR, m.file))) continue;
      const words = m.words || [];
      if (!words.length) continue;
      const settings = { ...cleanCaptionSettings(project.captions), ...(seg.captions ? cleanCaptionSettings(seg.captions, true) : {}) };
      const count = settings.maxWords || 5;
      for (let i = 0; i < words.length; i += count) {
        const chunk = words.slice(i, i + count);
        const start = Number(chunk[0].s || 0), end = Number(chunk[chunk.length - 1].e || start + 0.2);
        const text = chunk.map(w => w.w).join(' ');
        out.push({ start: seg._start + start, end: seg._start + Math.max(start + 0.05, end), text });
      }
    }
    // a caption stays up until the next one starts when the gap is short, like the video does (no flash of empty screen)
    for (let i = 0; i < out.length - 1; i++) if (out[i + 1].start - out[i].end < 0.4 && out[i + 1].start > out[i].end) out[i].end = out[i + 1].start;
    return out;
  }
  api['POST /api/voice/captions-export'] = async (req) => {
    const b = await readJson(req), format = b.format === 'vtt' ? 'vtt' : 'srt';
    const project = loadProject(), manifest = loadManifest(), tl = timeline(project, manifest);
    const byId = new Map(tl.segments.map(s => [s.id, s]));
    const copy = { ...project, segments: project.segments.map(s => ({ ...s, _start: byId.get(s.id)?.start || 0 })) };
    const cues = captionCues(copy, manifest);
    const stamp = (n) => format === 'vtt' ? stampSrt(n).replace(',', '.') : stampSrt(n);
    const content = (format === 'vtt' ? 'WEBVTT\n\n' : '') + cues.map((c, i) => `${format === 'srt' ? (i + 1) + '\n' : ''}${stamp(c.start)} --> ${stamp(c.end)}\n${c.text}\n`).join('\n');
    return { filename: `captions.${format}`, content, cues: cues.length };
  };

  api['POST /api/voice/transcribe'] = async (req, res, url) => {
    const st = await daemon.status();
    if (!st || !st.whisper) throw new HttpError(400, 'Whisper is not installed. Open Voice > Setup, tick Word timing (Whisper), and install it first.');
    const transcribeProfile = loadProject().profile;
    const whisperModel = transcribeProfile.common.whisper_model || 'base';
    const whisperLanguage = transcribeProfile.common.language || '';
    if (busy) throw new HttpError(409, 'The voice engine is busy. Wait for it to finish or cancel it.');
    const ext = String(url.searchParams.get('name') || 'speech.wav').toLowerCase().match(/\.(wav|mp3|m4a|ogg|flac|mp4|mov|mkv|webm)$/)?.[0] || '.wav';
    const tmpDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'pastecut-transcribe-'));
    const source = path.join(tmpDir, 'source' + ext), wav = path.join(tmpDir, 'speech.wav');
    busy = { label: 'Transcribing imported speech', done: 0, total: 1, cancel: false }; emitStatus();
    try {
      await new Promise((resolve, reject) => {
        let size = 0; const max = 500 * 1024 * 1024; const out = fs.createWriteStream(source);
        req.on('data', c => { size += c.length; if (size > max) { out.destroy(); reject(new HttpError(413, 'File is over 500 MB.')); req.destroy(); } });
        req.pipe(out); out.on('finish', resolve); out.on('error', reject); req.on('error', reject);
      });
      await media.ff(['-i', source, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav]);
      const words = await daemon.call({ cmd: 'words', path: wav, model: whisperModel, language: whisperLanguage }, 30 * 60 * 1000);
      if (!words.words?.length) throw new HttpError(422, 'Whisper did not detect any speech in that file.');
      const duration = +media.probe(wav).duration.toFixed(3);
      const text = words.words.map(w => String(w[2] || '').trim()).filter(Boolean).join(' ').replace(/\s+([,.!?;:])/g, '$1');
      const project = loadProject();
      const base = 'Imported-Speech'; let id = base, n = 2; while (project.segments.some(s => s.id === id)) id = `${base}-${n++}`;
      fs.mkdirSync(P.AUDIO_DIR, { recursive: true });
      const file = `${id}.wav`; await media.ff(['-i', wav, '-ac', '1', '-ar', '44100', '-c:a', 'pcm_s16le', path.join(P.AUDIO_DIR, file)]);
      const finalDuration = +media.probe(path.join(P.AUDIO_DIR, file)).duration.toFixed(3);
      const timed = words.words.map(w => ({ w: String(w[2] || '').trim(), s: +Number(w[0]).toFixed(3), e: +Number(w[1]).toFixed(3) })).filter(w => w.w);
      project.segments.push({ id, text }); saveProject(project);
      const manifest = loadManifest(); manifest[id] = { sig: 'external-whisper-v1', file, seconds: finalDuration, words: timed, method: 'whisper', engine: 'import', external: true }; saveManifest(manifest);
      writeGeneratedTs(); sse('voice', {}); sse('files', {});
      return { id, text, seconds: finalDuration, words: timed.length };
    } finally { busy = null; fs.rmSync(tmpDir, { recursive: true, force: true }); emitStatus(); }
  };

  api['POST /api/voice/setup'] = async (req) => {
    const b = await readJson(req);
    const engines = (Array.isArray(b.engines) ? b.engines : []).filter((e) => ['edge', 'kokoro', 'pocket', 'chatterbox', 'whisper'].includes(e));
    const variants = (Array.isArray(b.variants) ? b.variants : []).filter((v) => ['nano', 'turbo', 'english', 'multilingual'].includes(v));
    const gpu = ['auto', 'yes', 'no'].includes(b.gpu) ? b.gpu : 'auto';
    if (!engines.length) throw new HttpError(400, 'Tick at least one engine.');
    const py = findPython();
    if (!py) throw new HttpError(400, 'Python 3.10 or newer was not found. Install it from python.org (tick "Add python.exe to PATH"), then restart Pastecut.');
    daemon.stop();
    const cmd = `${py.cmd} "${path.join('voice', 'setup_voice.py')}" --engines ${engines.join(',')}` + (variants.length ? ` --variants ${variants.join(',')}` : '') + ` --gpu ${gpu}`;
    startJob('voice-setup', cmd, { cwd: ROOT, onExit: () => { daemon.statusCache = null; sse('voice', {}); } });
    return { ok: true };
  };

  api['POST /api/voice/keys'] = async (req) => {
    const { name, value } = await readJson(req);
    writeKey(name, value);
    return { keys: keyInfo() };
  };

  api['POST /api/voice/ref-upload'] = async (req, res, url) => {
    let name = path.basename(url.searchParams.get('name') || 'voice.wav').replace(/[^A-Za-z0-9._ -]/g, '_').replace(/^\.+/, '');
    const ext = path.extname(name).toLowerCase();
    if (!name || !VOICE_EXTS.includes(ext)) throw new HttpError(400, 'Use a .wav, .mp3, .flac, .m4a or .ogg file.');
    fs.mkdirSync(VOICES, { recursive: true });
    const dest = path.join(VOICES, name);
    const limit = 100 * 1024 * 1024;
    await new Promise((resolve, reject) => {
      let size = 0;
      const out = fs.createWriteStream(dest);
      req.on('data', (c) => { size += c.length; if (size > limit) { out.destroy(); fs.rmSync(dest, { force: true }); reject(new HttpError(413, 'That file is over 100 MB. A 5 to 15 second clip is all the model needs.')); req.destroy(); } });
      req.pipe(out); out.on('finish', resolve); out.on('error', reject); req.on('error', reject);
    });
    let note = '';
    let final = name;
    if (ext !== '.wav') {
      try {
        final = name.slice(0, -ext.length) + '.wav';
        await media.ff(['-i', dest, '-ac', '1', '-ar', '24000', '-c:a', 'pcm_s16le', path.join(VOICES, final)]);
        fs.rmSync(dest, { force: true });
        note = 'Converted to WAV automatically.';
      } catch (e) { final = name; note = 'Saved, but it could not be converted to WAV (' + e.message + ').'; }
    }
    sse('voice', {});
    return { name: final, note };
  };

  api['POST /api/voice/ref-delete'] = async (req) => {
    const { name } = await readJson(req);
    const base = path.basename(String(name || ''));
    if (!VOICE_EXTS.includes(path.extname(base).toLowerCase())) throw new HttpError(400, 'Not a voice file');
    fs.rmSync(path.join(VOICES, base), { force: true });
    sse('voice', {});
    return { ok: true };
  };

  api['GET /api/voice/edge-voices'] = async (req, res, url) => {
    const cache = path.join(MODELS, 'edge_voices.json');
    const cached = readJsonFile(cache, null);
    if (cached && !url.searchParams.get('refresh')) return { voices: cached };
    const r = await daemon.call({ cmd: 'edge_voices' }, 90000).catch((e) => { throw new HttpError(502, 'Could not load the Edge voice list: ' + e.message); });
    writeJsonFile(cache, r.voices);
    return { voices: r.voices };
  };

  api['POST /api/voice/eleven-voices'] = async () => {
    const pk = pool('ELEVENLABS_API_KEY');
    const r = await fetch('https://api.elevenlabs.io/v1/voices', { headers: { 'xi-api-key': pk.current }, signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new HttpError(502, `ElevenLabs said HTTP ${r.status}. Check the key.`);
    const d = await r.json();
    return {
      voices: (d.voices || []).map((v) => {
        const lb = v.labels || {};
        return { id: v.voice_id, name: v.name, category: v.category || '', info: [lb.gender, lb.accent, lb.description || lb.descriptive].filter(Boolean).join(', ') };
      }),
    };
  };

  api['POST /api/voice/say'] = async (req) => {
    const b = await readJson(req);
    if (busy) throw new HttpError(409, 'The voice engine is busy.');
    const text = String(b.text || '').trim();
    if (!text) throw new HttpError(400, 'Type some text first.');
    if (text.length > 5000) throw new HttpError(400, 'Too long for a preview (5000 characters max).');
    const profile = cleanProfile(b.profile);
    fs.mkdirSync(LAB, { recursive: true });
    const name = `lab_${Date.now()}.${profile.common.format}`;
    busy = { label: 'Making a preview', done: 0, total: 1, cancel: false };
    emitStatus();
    try {
      const extra = b.pronunciation && typeof b.pronunciation === 'object' ? cleanDictionary(b.pronunciation) : null;
      const r = await synthesize(profile, text, path.join(LAB, name), { words: false, extra });
      for (const old of fs.readdirSync(LAB).filter((f) => f.startsWith('lab_')).sort().slice(0, -30)) fs.rmSync(path.join(LAB, old), { force: true });
      return { url: '/media/lab/' + name, seconds: r.seconds };
    } finally { busy = null; emitStatus(); }
  };

  api['POST /api/voice/project'] = async (req) => {
    const b = await readJson(req);
    const cur = loadProject();
    const previousSegments = new Map(cur.segments.map(s => [s.id, s]));
    const manifest = loadManifest();
    if (b.profile) cur.profile = cleanProfile(b.profile);
    if (Array.isArray(b.segments)) {
      cur.segments = b.segments;
      for (const seg of cur.segments) {
        const before = previousSegments.get(seg.id), m = manifest[seg.id];
        if (!before || before.text === String(seg.text || '') || !m?.external || !Array.isArray(m.words) || !m.words.length) continue;
        const tokens = displayTokens(seg.text || '');
        if (!tokens.length) { m.words = []; continue; }
        const timed = m.words.map(w => [Number(w.s), Number(w.e), String(w.w || '')]);
        const aligned = align(tokens, timed);
        if (aligned) m.words = tokens.map((w, i) => ({ w, s: +aligned[i][0].toFixed(3), e: +aligned[i][1].toFixed(3) }));
      }
    }
    if (b.gap !== undefined) cur.gap = b.gap;
    if (b.captions !== undefined) cur.captions = cleanCaptionSettings(b.captions);
    saveProject(cur);
    const next = loadProject();
    saveProject(next);
    // drop audio of segments that no longer exist
    for (const id of Object.keys(manifest)) if (!next.segments.some((s) => s.id === id)) { fs.rmSync(path.join(P.AUDIO_DIR, manifest[id].file), { force: true }); delete manifest[id]; }
    if (fs.existsSync(P.AUDIO_DIR)) saveManifest(manifest);
    writeGeneratedTs();
    sse('voice', {});
    return { segments: segmentRows(next, manifest), timeline: timeline(next, manifest) };
  };

  api['POST /api/voice/generate'] = async (req) => {
    const b = await readJson(req);
    await generate(Array.isArray(b.ids) ? b.ids.map(String) : null, !!b.force);
    return { ok: true };
  };

  api['POST /api/voice/cancel'] = async () => {
    if (busy) busy.cancel = true;
    daemon.stop();
    return { ok: true };
  };

  api['POST /api/voice/build-full'] = async () => buildFull();

  api['POST /api/voice/preset'] = async (req) => {
    const { action, name, profile } = await readJson(req);
    const n = String(name || '').trim().slice(0, 60);
    if (!n) throw new HttpError(400, 'Give the preset a name.');
    const all = loadPresets();
    if (action === 'save') all[n] = cleanProfile(profile);
    else if (action === 'delete') delete all[n];
    else throw new HttpError(400, 'Unknown action');
    writeJsonFile(PROFILES_FILE, all);
    sse('voice', {});
    return { presets: all };
  };

  /* ------------------------------------------------------------------ */
  /* hooks used by the rest of the app                                   */
  /* ------------------------------------------------------------------ */
  ctx.statusHooks.push(() => ({ voice: busy ? { busy: true, label: busy.label, done: busy.done, total: busy.total } : { busy: false } }));
  ctx.mediaDirs['/media/audio/'] = () => P.AUDIO_DIR;
  ctx.mediaDirs['/media/lab/'] = LAB;
  ctx.mediaDirs['/media/voices/'] = VOICES;

  ctx.promptHooks.push(() => {
    const tl = timeline(loadProject(), loadManifest());
    const rows = tl.segments.map((s) => `- ${s.id}: ${s.start.toFixed(2)}s to ${s.end.toFixed(2)}s (${s.seconds.toFixed(2)}s)  "${s.text.length > 110 ? s.text.slice(0, 107) + '...' : s.text}"`);
    return [
      'VOICEOVER (already recorded; the studio keeps src/voice.generated.ts up to date, do not write it)',
      "  import {voice} from '../voice.generated';   // voice.total (seconds), voice.segments[{id, text, start, end, seconds, words:[{w, s, e}]}]. Segment times are in SECONDS on the main timeline; word s/e are SECONDS from the start of that segment.",
      "  import {Voiceover, Captions, useSegment, secondsToFrames} from '../lib/voice';",
      '  <Voiceover /> plays every segment at its start time: add it ONCE inside the main composition.',
      '  <Captions /> uses the project caption preset: plain (white text), clean, bold (spoken word recoloured), karaoke (words recolour as spoken and stay), pop, pill (spoken word sits in a pill-shaped highlight), boxed (dark box behind all), oneword (one big word at a time), off. Props can override style, position, maxWords, fontSize, color, highlight, highlightText (text colour on the pill) and uppercase. Pick the style that suits the video; plain or pill are the everyday ones. Settings can also be overridden per segment in the Voice tab. It respects portrait safe zones.',
      '  Pronunciation: the studio applies the global library/pronunciation.json dictionary plus the project pronunciation.json to TTS only. Keep the real spelling in narration/captions; add likely mispronunciations as word = respelling.',
      '  For imported footage speech, use Voice > Transcribe imported media (Whisper) to create a timed segment. Captions can then be styled normally.',
      '  Size the video from the voice: durationInFrames: Math.ceil((voice.total + 0.6) * 30) in meta (use the same fps).',
      '  Segments:', ...rows.map((r) => '  ' + r),
    ].join('\n');
  });

  ctx.projectHooks.push(() => { try { writeGeneratedTs(); } catch (e) { log('voice', 'could not refresh voice.generated.ts: ' + e.message, 'err'); } sse('voice', {}); });
  writeGeneratedTs();
  return { daemon, timeline: () => timeline(loadProject(), loadManifest()) };
};
