#!/usr/bin/env node
/*
 * Pastecut server. Zero npm dependencies: only Node 18+.
 *
 *  - serves the web UI (web/)
 *  - parses LLM replies into files, applies them to the ACTIVE project (projects/<name>/) with an undo history,
 *    checks the result and rolls back automatically if it breaks the project
 *  - runs `remotion studio` (live preview), `remotion render`, `npm install` (shared engine/), `tsc`
 *  - builds prompts for the LLM (project rules, "fix this" prompts with the errors and files)
 *
 * Listens on 127.0.0.1 only.
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const net = require('net');
const { spawn, spawnSync } = require('child_process');

const [major] = process.versions.node.split('.').map(Number);
if (major < 18) {
  console.error('Pastecut needs Node 18 or newer. You have ' + process.version + '. Get it at https://nodejs.org');
  process.exit(1);
}

const ROOT = __dirname;
// The active project decides these three. They change when the user switches project (see setActive).
let PROJECT = null;   // projects/<slug>
let HISTORY = null;   // projects/<slug>/.history
let RENDERS = null;   // projects/<slug>/renders
let ACTIVE = null;    // slug
const WEB = path.join(ROOT, 'web');
const PORT = Number(process.env.PORT) || 3333;
const STUDIO_PORT = Number(process.env.STUDIO_PORT) || 3123;
let studioPort = STUDIO_PORT; // may move to a free port at start
const IS_WIN = process.platform === 'win32';
const BUILD = 19; // bump together with WEB_BUILD in web/app.js so the page can detect a stale server

/* ------------------------------------------------------------------ */
/* small utils                                                         */
/* ------------------------------------------------------------------ */
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const stripAnsi = (s) => s.replace(ANSI, '');
const readText = (p) => fs.readFileSync(p, 'utf8');
const exists = (p) => fs.existsSync(p);

function walk(dir, base = dir) {
  const out = [];
  if (!exists(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(full, base));
    else out.push(full);
  }
  return out;
}
const toPosix = (p) => p.split(path.sep).join('/');

/* ------------------------------------------------------------------ */
/* log bus + server-sent events                                        */
/* ------------------------------------------------------------------ */
const logBuffer = [];
const sseClients = new Set();

function sse(event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) res.write(msg);
}
function log(src, text, level = 'info') {
  const entry = { t: Date.now(), src, text, level };
  logBuffer.push(entry);
  if (logBuffer.length > 600) logBuffer.shift();
  if (process.env.PASTECUT_DEBUG) console.log(`[${src}] ${text}`);
  sse('log', entry);
}

/* ------------------------------------------------------------------ */
/* projects: engine/ (shared install), projects/<slug>/ (one per video) */
/* ------------------------------------------------------------------ */
const pm = require('./projects')({ ROOT, log: (...a) => log(...a) });
const ENGINE = pm.ENGINE;
let migrationReport = null;

function setActive(slug) {
  PROJECT = pm.dirOf(slug);
  HISTORY = path.join(PROJECT, '.history');
  RENDERS = path.join(PROJECT, 'renders');
  ACTIVE = slug;
  fs.mkdirSync(HISTORY, { recursive: true });
  fs.mkdirSync(RENDERS, { recursive: true });
}
function bootProjects() {
  try {
    migrationReport = pm.migrate();
    if (migrationReport.ran) log('projects', `Moved your existing project into projects/default (${migrationReport.problems.length} problems). A backup is in backup-build5/.`, migrationReport.problems.length ? 'err' : 'ok');
  } catch (e) { log('projects', 'Migration failed, starting with a fresh project: ' + e.message, 'err'); }
  pm.ensureAtLeastOne();
  const cfg = pm.readConfig();
  const all = pm.listProjects();
  const slug = all.some((p) => p.slug === cfg.active) ? cfg.active : all[0].slug;
  if (slug !== cfg.active) pm.writeConfig({ ...cfg, active: slug });
  setActive(slug);
  pm.ensureManaged(slug);
  const link = pm.ensureEngineLink();
  if (!link.ok && link.reason !== 'not installed yet') log('projects', 'Could not link the shared install: ' + link.reason, 'err');
}

bootProjects();

/* ------------------------------------------------------------------ */
/* jobs (studio, install, render, check)                               */
/* ------------------------------------------------------------------ */
const jobs = {};
const lastRun = {}; // name -> { code, tail }
let renderQueue = null;
let renderPostprocessing = false;
let lastQueue = null; // summary of the last finished batch
let lastRender = null; // { file, ok, at, isDir, alphaTest, format } of the most recent finished render, shown on the Render tab
let studioReady = false;

function killTree(proc, sync = false) {
  if (!proc || proc.killed || proc.exitCode !== null) return;
  try {
    if (IS_WIN) (sync ? spawnSync : spawn)('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true });
    else process.kill(-proc.pid, 'SIGTERM');
  } catch { /* already gone */ }
}

/** command is ONE pre-validated string; never put raw user text in it. */
function startJob(name, command, opts = {}) {
  if (jobs[name]) throw new HttpError(409, `${name} is already running`);
  const proc = spawn(command, {
    cwd: opts.cwd || PROJECT,
    shell: true,
    windowsHide: true,
    detached: !IS_WIN,
    env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1', BROWSER: 'none' },
  });
  const job = { name, proc, started: Date.now(), progress: null, tail: [] };
  jobs[name] = job;
  log(name, '$ ' + command, 'cmd');
  emitStatus();

  const feed = (buf) => {
    for (const raw of buf.toString().split(/\r\n|\n|\r/)) {
      const line = stripAnsi(raw).trimEnd();
      if (!line) continue;
      job.tail.push(line);
      if (job.tail.length > 200) job.tail.shift();
      if (opts.onLine && opts.onLine(line, job) === false) continue;
      log(name, line);
    }
  };
  proc.stdout.on('data', feed);
  proc.stderr.on('data', feed);
  proc.on('error', (e) => log(name, 'could not start: ' + e.message, 'err'));
  proc.on('close', (code) => {
    delete jobs[name];
    lastRun[name] = { code, tail: job.tail.slice(-80), at: Date.now() };
    if (name === 'studio') studioReady = false;
    log(name, code === 0 || code === null ? 'finished' : `exited with code ${code}`, code === 0 || code === null ? 'ok' : 'err');
    try { opts.onExit && opts.onExit(code, job); } catch (e) { log(name, e.message, 'err'); }
    emitStatus();
  });
  return job;
}

const hasDeps = () => exists(path.join(ENGINE, 'node_modules', 'remotion', 'package.json'));

/* Commands run with cwd = the active project, but the tools live in engine/node_modules, so call them by path
 * (npx would look for a node_modules next to the project and fail). All paths are quoted; none come from users. */
const q = (p) => `"${p}"`;
function binScript(pkg, bin) {
  try {
    const dir = path.join(ENGINE, 'node_modules', ...pkg.split('/'));
    const j = JSON.parse(readText(path.join(dir, 'package.json')));
    const rel = typeof j.bin === 'string' ? j.bin : j.bin && j.bin[bin];
    const abs = rel && path.join(dir, rel);
    return abs && exists(abs) ? abs : null;
  } catch { return null; }
}
const remotionCmd = (args) => {
  const cli = binScript('@remotion/cli', 'remotion');
  return (cli ? `node ${q(cli)}` : 'npx remotion') + ' ' + args;
};
const publicDirArg = () => `--public-dir=${q(path.join(PROJECT, 'public'))}`;
const tscScript = () => binScript('typescript', 'tsc');

function portInUse(port) {
  return new Promise((resolve) => {
    let pending = 2, busy = false;
    const done = () => { if (--pending === 0) resolve(busy); };
    for (const host of ['127.0.0.1', '::1']) {
      const sock = net.connect({ port, host });
      sock.setTimeout(700);
      sock.once('connect', () => { busy = true; sock.destroy(); done(); });
      sock.once('timeout', () => { sock.destroy(); done(); });
      sock.once('error', () => { sock.destroy(); done(); });
    }
  });
}
async function findFreePort(start) {
  for (let p = start; p < start + 30; p++) if (!(await portInUse(p))) return p;
  return start;
}

let starting = false;
async function startStudio() {
  if (jobs.studio || starting) return;
  if (!hasDeps()) throw new HttpError(400, 'Dependencies are not installed yet. Click "Install dependencies" first.');
  starting = true;
  try {
    pm.ensureManaged(ACTIVE);
    pm.ensureEngineLink();
    genRegistry();
    writePreviewScale();
    const port = await findFreePort(STUDIO_PORT);
    if (port !== STUDIO_PORT) log('studio', `Port ${STUDIO_PORT} is busy (an old preview may still be running), using ${port} instead.`, 'info');
    studioPort = port;
    startJob('studio', remotionCmd(`studio src/index.ts --port=${port} --no-open ${publicDirArg()}`));
  } finally { starting = false; }
}
async function stopStudio() {
  if (!jobs.studio) return;
  killTree(jobs.studio.proc);
  for (let i = 0; i < 60 && jobs.studio; i++) await new Promise((r) => setTimeout(r, 100));
}
async function restartStudio() {
  await stopStudio();
  await startStudio();
}

function probeStudio() {
  if (!jobs.studio) {
    if (studioReady) { studioReady = false; emitStatus(); }
    return;
  }
  const req = http.get({ host: '127.0.0.1', port: studioPort, path: '/', timeout: 1500 }, (res) => {
    res.resume();
    if (!studioReady) { studioReady = true; emitStatus(); }
  });
  req.on('error', () => { if (studioReady) { studioReady = false; emitStatus(); } });
  req.on('timeout', () => req.destroy());
}
setInterval(probeStudio, 1500);

/* ------------------------------------------------------------------ */
/* project helpers                                                     */
/* ------------------------------------------------------------------ */
function remotionVersion() {
  try { return JSON.parse(readText(path.join(ENGINE, 'package.json'))).dependencies.remotion; }
  catch { return '4.x'; }
}
function projectDeps() {
  try {
    const d = JSON.parse(readText(path.join(ENGINE, 'package.json'))).dependencies || {};
    return Object.keys(d).filter((n) => n !== '@remotion/cli');
  } catch { return []; }
}

const TEXT_EXT = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.json', '.css', '.scss', '.md', '.txt', '.svg', '.html', '.glsl', '.csv']);
const MEDIA_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.mp4', '.webm', '.mov', '.mp3', '.wav', '.m4a', '.ogg', '.flac', '.ttf', '.otf', '.woff', '.woff2', '.json', '.txt', '.csv']);
const GENERATED = 'src/registry.generated.ts';
const PROTECTED = new Set([GENERATED, 'src/preview.generated.ts', 'src/voice.generated.ts', 'src/lib/theme.ts', 'src/lib/fonts.generated.tsx', 'src/Root.tsx', 'src/index.ts']);

/** Turns whatever path an LLM wrote into a clean project-relative path, or null. */
function cleanRel(raw) {
  if (typeof raw !== 'string') return null;
  let p = raw.trim().replace(/^["'`]+|["'`]+$/g, '').replace(/\\/g, '/');
  p = p.replace(/^\.\//, '').replace(/^\/+/, '').replace(/^project\//, '');
  if (!p || p.includes('\0') || /^[A-Za-z]:/.test(p)) return null;
  const parts = p.split('/');
  if (parts.some((s) => s === '..' || s === '' || s === '.')) return null;
  return parts.join('/');
}

/** Adds src/ (or src/compositions/) when the LLM left it out. */
function guessRel(raw) {
  let p = cleanRel(raw);
  if (!p) return null;
  const first = p.split('/')[0];
  if (first === 'src' || first === 'public') return p;
  if (!p.includes('/')) return /\.(tsx|jsx)$/.test(p) ? 'src/compositions/' + p : 'src/' + p;
  return 'src/' + p;
}

/** Throws unless the path may be written. */
function checkWritable(rel, opts = {}) {
  if (!rel) throw new HttpError(400, 'Invalid path');
  const first = rel.split('/')[0];
  if (first !== 'src' && first !== 'public') throw new HttpError(400, `${rel}: only src/ and public/ can be written`);
  if (PROTECTED.has(rel)) throw new HttpError(400, `${rel} is managed by Pastecut and cannot be overwritten`);
  const ext = path.extname(rel).toLowerCase();
  const mediaOk = opts.allowMedia && first === 'public' && MEDIA_EXT.has(ext); // deleting uploaded images, fonts, audio and video
  if (!TEXT_EXT.has(ext) && !mediaOk) throw new HttpError(400, `${rel}: file type ${ext || '(none)'} not allowed`);
  if (rel.split('/').includes('node_modules')) throw new HttpError(400, 'node_modules is off limits');
  const abs = path.resolve(PROJECT, rel);
  if (!abs.startsWith(PROJECT + path.sep)) throw new HttpError(400, 'Path escapes the project');
  return abs;
}
function checkReadable(rel) {
  if (!rel) throw new HttpError(400, 'Invalid path');
  const first = rel.split('/')[0];
  if (first !== 'src' && first !== 'public') throw new HttpError(400, 'Only src/ and public/ can be read');
  const abs = path.resolve(PROJECT, rel);
  if (!abs.startsWith(PROJECT + path.sep)) throw new HttpError(400, 'Path escapes the project');
  return abs;
}

/* ---- composition ids ----
 * Remotion refuses to start when two compositions share an id, which kills the whole preview. Everything below
 * exists to make that impossible: ids are read statically, checked when you paste, again when you apply, and the
 * generated registry skips a duplicate instead of crashing. */
const ID_OK = /^[A-Za-z0-9-]+$/;
const sanitizeId = (s) => String(s).replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'Composition';
const idFromFilename = (base) => sanitizeId(base.replace(/^_+/, '').replace(/\.(tsx|jsx)$/, ''));

/** Reads meta.id from source text without running it. -> { id, declared, bad } */
function idFromSource(src, base) {
  const at = src.search(/export\s+const\s+meta\b/);
  const chunk = at >= 0 ? src.slice(at, at + 900) : '';
  const m = chunk.match(/\bid\s*:\s*(['"`])((?:(?!\1).)*)\1/);
  if (m) return { id: m[2], declared: true, bad: !ID_OK.test(m[2]) };
  return { id: idFromFilename(base), declared: false, bad: false };
}
/** Changes (or adds) meta.id in a composition's source. */
function rewriteId(src, newId) {
  const at = src.search(/export\s+const\s+meta\b/);
  if (at >= 0) {
    const head = src.slice(0, at), rest = src.slice(at);
    const re = /\bid\s*:\s*(['"`])((?:(?!\1).)*)\1/;
    const m = rest.slice(0, 900).match(re);
    if (m) return head + rest.slice(0, m.index) + `id: '${newId}'` + rest.slice(m.index + m[0].length);
    const open = rest.match(/export\s+const\s+meta\s*(?::[^=]+)?=\s*\{/);
    if (open) { const k = open.index + open[0].length; return head + rest.slice(0, k) + ` id: '${newId}',` + rest.slice(k); }
  }
  const lines = src.split('\n');
  let last = -1;
  lines.forEach((l, i) => { if (/^\s*import\s/.test(l) || /^\s*}\s*from\s/.test(l)) last = i; });
  lines.splice(last + 1, 0, '', `export const meta = {id: '${newId}'};`);
  return lines.join('\n');
}
function freeId(base, taken) {
  const root = sanitizeId(base).replace(/-\d+$/, '');
  for (let n = 2; n < 1000; n++) if (!taken.has(`${root}-${n}`)) return `${root}-${n}`;
  return `${root}-${Date.now()}`;
}

/* ---- preview quality (Studio only; renders are never scaled) ---- */
const PREVIEW_SCALES = [0.25, 0.33, 0.5, 0.75, 1, 1.5, 2];
function previewScale() {
  const v = Number((pm.readConfig().settings || {}).previewScale);
  return PREVIEW_SCALES.includes(v) ? v : 1;
}
function writePreviewScale() {
  const target = path.join(PROJECT, 'src', 'preview.generated.ts');
  const next = `// AUTO-GENERATED by the Pastecut server (Preview quality). Do not edit.\nexport const PREVIEW_SCALE = ${previewScale()};\n`;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (!exists(target) || readText(target) !== next) fs.writeFileSync(target, next);
}

/* ---- notice composition files added or changed outside Pastecut (VS Code, an agent, a copy/paste in Explorer) ---- */
let compSig = '';
function compositionSignature() {
  try { return compositionFiles().map((f) => { const st = fs.statSync(path.join(PROJECT, f)); return f + ':' + st.size + ':' + Math.round(st.mtimeMs); }).join('|'); } catch { return ''; }
}
setInterval(() => {
  if (!PROJECT) return;
  const sig = compositionSignature();
  if (sig === compSig) return;
  const first = compSig === '';
  compSig = sig;
  if (first) return;
  try { genRegistry(); } catch { /* ignore */ }
  sse('files', {});
}, 2000).unref();

/* ---- composition registry (generated so one pasted file never needs Root.tsx edits) ---- */
function compositionFiles() {
  const dir = path.join(PROJECT, 'src', 'compositions');
  return walk(dir)
    .filter((f) => /\.(tsx|jsx)$/.test(f))
    .map((f) => toPosix(path.relative(PROJECT, f)))
    .sort();
}
const isActiveComp = (rel) => /^src\/compositions\/.+\.(tsx|jsx)$/.test(rel) && !path.basename(rel).startsWith('_');
const effectiveId = (info) => sanitizeId(info.id);

let registryWarnings = [];
let registryWarnKey = '';
let statusTimer = null;
function emitStatusSoon() { clearTimeout(statusTimer); statusTimer = setTimeout(() => emitStatus(), 50); }

function genRegistry() {
  const active = [];
  const seen = new Map();
  const warns = [];
  // The OLDER file keeps the id (the one that was already working); a newer duplicate is the one left out.
  const mt = (f) => { try { return fs.statSync(path.join(PROJECT, f)).mtimeMs; } catch { return 0; } };
  const files = compositionFiles().filter((x) => !path.basename(x).startsWith('_'));
  const skipped = new Set();
  for (const f of [...files].sort((a, b) => mt(a) - mt(b) || a.localeCompare(b))) {
    const id = effectiveId(compositionInfo(f));
    if (seen.has(id)) { warns.push({ id, file: f, usedBy: seen.get(id) }); skipped.add(f); continue; }
    seen.set(id, f);
  }
  for (const f of files) if (!skipped.has(f)) active.push(f);
  registryWarnings = warns;
  const key = ACTIVE + JSON.stringify(warns);
  if (key !== registryWarnKey) {
    registryWarnKey = key;
    for (const w of warns) log('registry', `${w.file} was left out of the preview: its id "${w.id}" is already used by ${w.usedBy}. Delete or disable one of them (Files tab).`, 'err');
    emitStatusSoon();
  }
  const lines = ['// AUTO-GENERATED by the Pastecut server. Do not edit.'];
  active.forEach((f, i) => {
    const imp = './' + f.replace(/^src\//, '').replace(/\.(tsx|jsx)$/, '');
    lines.push(`import * as c${i} from '${imp}';`);
  });
  lines.push('export const compositions: {file: string; mod: any}[] = [');
  active.forEach((f, i) => lines.push(`  {file: ${JSON.stringify(f.replace(/^src\/compositions\//, '').replace(/\.(tsx|jsx)$/, ''))}, mod: c${i}},`));
  lines.push('];', '');
  const next = lines.join('\n');
  const target = path.join(PROJECT, GENERATED);
  if (!exists(target) || readText(target) !== next) fs.writeFileSync(target, next);
}

function compositionInfo(rel) {
  const base = path.basename(rel);
  const info = { path: rel, disabled: base.startsWith('_'), id: null, durationInFrames: null, fps: null, width: null, height: null };
  try {
    const src = readText(path.join(PROJECT, rel));
    const at = src.search(/export\s+const\s+meta\b/);
    const chunk = at >= 0 ? src.slice(at, at + 900) : '';
    const num = (k) => { const m = chunk.match(new RegExp(k + '\\s*:\\s*(\\d+)')); return m ? Number(m[1]) : null; };
    const idr = idFromSource(src, base);
    info.id = idr.id; info.badId = idr.bad;
    info.durationInFrames = num('durationInFrames'); info.fps = num('fps'); info.width = num('width'); info.height = num('height');
    info.transparent = /\btransparent\s*:\s*true\b/.test(chunk);
    info.hasMeta = at >= 0;
    info.hasDefault = /export\s+default\b/.test(src);
  } catch { /* unreadable */ }
  return info;
}

/**
 * Looks at what the project WOULD contain after applying `items` ([{path, content, on}]) and reports id clashes.
 * Returns an array parallel to items: null, or { id, disk: [paths], paste: [paths], suggestion, defaultAction }.
 */
function analyzeClashes(items) {
  const incoming = new Map(); // path -> {id, index}
  items.forEach((it, index) => {
    if (it.on === false || !it.path || !isActiveComp(it.path)) return;
    incoming.set(it.path, { id: sanitizeId(idFromSource(String(it.content || ''), path.basename(it.path)).id), index });
  });
  // what stays on disk: active compositions that the paste does not overwrite
  const disk = new Map(); // id -> [paths]
  for (const f of compositionFiles().filter(isActiveComp)) {
    if (incoming.has(f)) continue;
    const id = effectiveId(compositionInfo(f));
    if (!disk.has(id)) disk.set(id, []);
    disk.get(id).push(f);
  }
  const taken = new Set([...disk.keys(), ...[...incoming.values()].map((v) => v.id)]);
  const out = items.map(() => null);
  const firstOf = new Map(); // id -> first incoming path
  for (const [p, v] of [...incoming.entries()].sort((a, b) => a[1].index - b[1].index)) {
    const dk = disk.get(v.id) || [];
    const paste = firstOf.has(v.id) ? [firstOf.get(v.id)] : [];
    if (!firstOf.has(v.id)) firstOf.set(v.id, p);
    if (!dk.length && !paste.length) continue;
    const sameName = dk.length > 0 && dk.every((d) => path.basename(d) === path.basename(p));
    out[v.index] = { id: v.id, disk: dk, paste, suggestion: freeId(v.id, taken), defaultAction: sameName && !paste.length ? 'replace' : null };
    taken.add(out[v.index].suggestion);
  }
  return out;
}

function listFiles() {
  const out = [];
  for (const top of ['src', 'public']) {
    for (const f of walk(path.join(PROJECT, top))) {
      const st = fs.statSync(f);
      out.push({ path: toPosix(path.relative(PROJECT, f)), size: st.size, mtime: st.mtimeMs });
    }
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}
// public/audio/ is managed by the voice module (listed separately in the prompt as the VOICEOVER section)
const listAssets = () => listFiles().filter((f) => f.path.startsWith('public/') && f.path !== 'public/.gitkeep' && !f.path.startsWith('public/audio/')).map((f) => f.path.slice(7));

/* ------------------------------------------------------------------ */
/* history (snapshots for undo)                                        */
/* ------------------------------------------------------------------ */
function readManifests() {
  const out = [];
  for (const d of fs.readdirSync(HISTORY)) {
    const mf = path.join(HISTORY, d, 'manifest.json');
    if (exists(mf)) { try { out.push(JSON.parse(readText(mf))); } catch { /* skip */ } }
  }
  return out.sort((a, b) => a.time - b.time);
}
/** Saves the current state of `rels` so the next change can be undone. */
function snapshot(note, rels) {
  let id = String(Date.now());
  while (exists(path.join(HISTORY, id))) id += 'x';
  const dir = path.join(HISTORY, id);
  const files = [];
  for (const rel of rels) {
    const abs = path.join(PROJECT, rel);
    const existed = exists(abs);
    files.push({ path: rel, existed });
    if (existed) {
      const dest = path.join(dir, 'files', rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(abs, dest);
    }
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ id, time: Date.now(), note, files, undone: false }, null, 2));
  const all = readManifests();
  for (const old of all.slice(0, Math.max(0, all.length - 100))) fs.rmSync(path.join(HISTORY, old.id), { recursive: true, force: true });
  return id;
}
function pruneEmptyDirs(abs) {
  let d = path.dirname(abs);
  while (d.startsWith(PROJECT + path.sep) && d !== path.join(PROJECT, 'src') && d !== path.join(PROJECT, 'public')) {
    try { if (fs.readdirSync(d).length) break; fs.rmdirSync(d); } catch { break; }
    d = path.dirname(d);
  }
}
function undoLatest() {
  const m = readManifests().filter((x) => !x.undone).pop();
  if (!m) throw new HttpError(400, 'Nothing to undo');
  return restoreSnapshot(m);
}
/** Puts every file in the snapshot back the way it was and marks the snapshot undone. */
function restoreSnapshot(m, note) {
  for (const f of m.files) {
    const abs = path.join(PROJECT, f.path);
    if (f.existed) {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.copyFileSync(path.join(HISTORY, m.id, 'files', f.path), abs);
    } else if (exists(abs)) {
      fs.rmSync(abs, { force: true });
      pruneEmptyDirs(abs);
    }
  }
  if (m.files.some((f) => f.path.startsWith('public/fonts/') || f.path === 'fonts.json')) writeLocalFontLoader();
  m.undone = true;
  if (note) m.note = note;
  fs.writeFileSync(path.join(HISTORY, m.id, 'manifest.json'), JSON.stringify(m, null, 2));
  genRegistry();
  return m;
}
function historySummary() {
  const all = readManifests();
  const latest = all.filter((x) => !x.undone).pop();
  return {
    canUndo: !!latest,
    latest: latest ? { id: latest.id, note: latest.note, time: latest.time, count: latest.files.length } : null,
    items: all.slice(-12).reverse().map((x) => ({ id: x.id, note: x.note, time: x.time, count: x.files.length, undone: x.undone })),
  };
}

/* ------------------------------------------------------------------ */
/* parsing an LLM reply                                                */
/* ------------------------------------------------------------------ */
const CODE_LANGS = new Set(['tsx', 'ts', 'typescript', 'jsx', 'js', 'javascript', 'json', 'css', 'html', 'svg', 'md', 'markdown', 'scss', 'glsl', 'csv', 'txt', '']);
const PKG_RE = /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*(@[\w.^~<>=*-]+)?$/i;
const PATH_IN_TEXT = /([\w@.\-/\\]+\.(?:tsx|ts|jsx|js|mjs|json|css|scss|md|svg|html|glsl|csv|txt))\b/gi;

function npmFromText(text) {
  const names = new Set();
  const add = (tok) => {
    tok = tok.replace(/^["'`]|["'`,;.]+$/g, '');
    if (!tok || tok.startsWith('-')) return;
    if (['none', 'n/a', 'na', 'nothing'].includes(tok.toLowerCase())) return;
    if (PKG_RE.test(tok)) names.add(tok);
  };
  for (const m of text.matchAll(/^[ \t]*(?:\/\/|#|\*|-|>)?[ \t]*NPM(?:[ \t]+INSTALL)?[ \t]*:[ \t]*(.+)$/gim)) m[1].split(/[\s,]+/).forEach(add);
  for (const m of text.matchAll(/^[ \t$>]*(?:npm|pnpm|yarn)[ \t]+(?:install|i|add)[ \t]+(.+)$/gim)) m[1].split(/\s+/).forEach(add);
  return [...names].slice(0, 12);
}

function parseReply(text) {
  text = text.replace(/\r\n/g, '\n');
  const lines = text.split('\n');
  const blocks = [];
  let lastText = '';
  let i = 0;
  while (i < lines.length) {
    const m = lines[i].match(/^\s{0,3}(`{3,}|~{3,})\s*([^`\n]*)$/);
    if (m) {
      const fence = m[1];
      const closer = new RegExp('^\\s{0,3}' + (fence[0] === '`' ? '`' : '~') + '{' + fence.length + ',}\\s*$');
      const body = [];
      let j = i + 1;
      while (j < lines.length && !closer.test(lines[j])) body.push(lines[j++]);
      blocks.push({ info: m[2].trim(), body, hint: lastText, truncated: j >= lines.length });
      lastText = '';
      i = j + 1;
      continue;
    }
    if (lines[i].trim()) lastText = lines[i];
    i++;
  }

  // Many chat UIs' "copy code" buttons copy the code WITHOUT the ``` fences. Accept that too:
  // raw text with "// FILE: path" header lines, or a single raw file that looks like code.
  let unfenced = false;
  if (!blocks.length) {
    const HDR = /^\s*(?:\/\/|\/\*|#|<!--)\s*(?:FILE|filename|file|path)\s*:\s*\S+/i;
    const segs = [];
    let cur = null;
    for (const l of lines) {
      if (HDR.test(l)) { cur = [l]; segs.push(cur); }
      else if (cur) cur.push(l);
    }
    if (segs.length) segs.forEach((sg) => blocks.push({ info: 'tsx', body: sg, hint: '', truncated: false }));
    else if (/^\s*(import|export|const|let|function|class|type|interface)\s/m.test(text) && /[;{}()=]/.test(text)) blocks.push({ info: 'tsx', body: lines, hint: '', truncated: false });
    unfenced = blocks.length > 0;
  }

  const files = [];
  const skipped = [];
  const HEADER = /^\s*(?:\/\/|\/\*|#|<!--)\s*(?:FILE|filename|file|path)\s*:\s*(\S+?)\s*(?:\*\/|-->)?\s*$/i;

  for (const b of blocks) {
    const lang = (b.info.split(/[\s:{]/)[0] || '').toLowerCase().replace(/^language-/, '');
    let rel = null;
    let stripHeader = false;
    const firstIdx = b.body.findIndex((l) => l.trim());
    const hm = firstIdx >= 0 ? b.body[firstIdx].match(HEADER) : null;
    if (hm) { rel = hm[1]; stripHeader = firstIdx; }
    if (!rel) {
      const t = b.info.match(/(?:title|file|filename|path)\s*=\s*["']?([^\s"']+)/i) || b.info.match(/^\w+\s*[: ]\s*(\S+\.\w{1,5})$/);
      if (t) rel = t[1];
    }
    let guessedFromHint = false;
    if (!rel && b.hint) {
      const all = [...b.hint.matchAll(PATH_IN_TEXT)];
      if (all.length) { rel = all[all.length - 1][1]; guessedFromHint = true; }
    }
    const content = (stripHeader === false ? b.body : b.body.filter((_, k) => k !== stripHeader)).join('\n').replace(/\s+$/, '') + '\n';

    if (!CODE_LANGS.has(lang) && !rel) { skipped.push({ lang, reason: 'not a code file', preview: content.slice(0, 80) }); continue; }
    let guessed = false;
    if (!rel) {
      if (!['tsx', 'ts', 'jsx', 'typescript', 'js', 'javascript'].includes(lang)) { skipped.push({ lang, reason: 'no file path', preview: content.slice(0, 80) }); continue; }
      const id = content.match(/export\s+const\s+meta[\s\S]{0,400}?\bid\s*:\s*['"`]([\w-]+)['"`]/);
      const fn = content.match(/export\s+default\s+(?:function\s+|class\s+)?([A-Z]\w*)/) || content.match(/export\s+const\s+([A-Z]\w*)\s*[:=]/);
      const name = (id && id[1]) || (fn && fn[1]) || 'Untitled';
      rel = 'src/compositions/' + name.replace(/[^A-Za-z0-9_-]/g, '') + '.tsx';
      guessed = true;
    }
    const norm = guessRel(rel);
    const warnings = [];
    if (b.truncated) warnings.push('This code block was never closed. The reply may have been cut off, so the file is probably incomplete.');
    if (/\/\/\s*\.\.\.|\/\*\s*\.\.\.\s*\*\/|(rest|remainder) of (the )?(code|file|component)|(existing|previous|unchanged) code (here|stays)/i.test(content))
      warnings.push('Looks like a partial file (contains "..." or "rest of code"). Ask the LLM for the complete file.');
    if (/Math\.random\s*\(|Date\.now\s*\(|new Date\s*\(\s*\)|setTimeout\s*\(|setInterval\s*\(|requestAnimationFrame/.test(content))
      warnings.push('Uses Math.random / Date.now / timers. Remotion renders frames separately, so this will flicker or break. Use random("seed") and useCurrentFrame().');
    if (/transition\s*:|@keyframes|animation\s*:/.test(content) && /\.(tsx|jsx)$/.test(norm || ''))
      warnings.push('Uses CSS transitions or animations. They do not render in Remotion. Animate from useCurrentFrame().');
    if (norm && /^src\/compositions\//.test(norm) && /\.(tsx|jsx)$/.test(norm) && !/export\s+default\b/.test(content))
      warnings.push('A composition file needs a default export (the component).');
    if (norm && /^src\/compositions\//.test(norm) && /\.(tsx|jsx)$/.test(norm) && !/export\s+const\s+meta\b/.test(content))
      warnings.push('No "export const meta" found, so defaults are used (1920x1080, 30 fps, 150 frames).');

    let existing = null;
    let problem = null;
    try {
      const abs = checkWritable(norm);
      if (exists(abs)) existing = readText(abs);
    } catch (e) { problem = e.message; }

    files.push({
      path: norm || rel, rawPath: rel, lang, content, existing,
      status: problem ? 'blocked' : existing === null ? 'new' : existing === content ? 'same' : 'changed',
      problem, warnings, guessed: guessed || guessedFromHint,
    });
  }
  const clashes = analyzeClashes(files.map((f) => ({ path: f.path, content: f.content, on: f.status !== 'blocked' })));
  files.forEach((f, i) => {
    f.clash = clashes[i];
    if (isActiveComp(f.path)) {
      const idr = idFromSource(f.content, path.basename(f.path));
      f.id = sanitizeId(idr.id);
      if (idr.bad) f.warnings.push(`The id "${idr.id}" has characters Remotion does not allow. Pastecut will change it to "${f.id}" when it applies the file.`);
    }
  });
  return { files, skipped, npm: npmFromText(text), unfenced, build: BUILD, seen: { chars: text.length, lines: lines.length, head: text.trim().slice(0, 60) } };
}

/* ------------------------------------------------------------------ */
/* prompts                                                             */
/* ------------------------------------------------------------------ */
const REPLY_REMINDER =
  'REPLY FORMAT: every file in its own fenced code block; first line inside the block is "// FILE: src/..." (the real path); send COMPLETE files only (no "...", no diffs); ' +
  'one line "NPM: package-name" outside the blocks for any new package; keep other text to a sentence or two. ' +
  'Remotion rules: animate only from useCurrentFrame(); no Math.random, Date.now, timers or CSS animations (use random("seed")).';

function fenceFor(content) {
  const runs = content.match(/`+/g) || [];
  return '`'.repeat(Math.max(3, ...runs.map((r) => r.length + 1)));
}
function fileBlock(rel) {
  const abs = checkReadable(rel);
  return blockFor(rel, readText(abs));
}
function blockFor(rel, text) {
  const content = String(text).replace(/\s+$/, '') + '\n';
  const ext = path.extname(rel).slice(1) || 'txt';
  const f = fenceFor(content);
  if (['tsx', 'ts', 'jsx', 'js', 'mjs'].includes(ext)) return `${f}${ext}\n// FILE: ${rel}\n${content}${f}`;
  if (ext === 'css' || ext === 'scss') return `${f}${ext}\n/* FILE: ${rel} */\n${content}${f}`;
  return `${f}${ext} title="${rel}"\n${content}${f}`;
}
/** Text contributed by optional modules (Voice). Empty when unused. */
function moduleText() {
  const out = [];
  for (const f of ctx.promptHooks) {
    try { const s = f(); if (s) out.push(s); } catch (e) { log('prompt', 'prompt hook failed: ' + e.message, 'err'); }
  }
  return out.join('\n\n');
}
function primer() {
  let t = readText(path.join(ROOT, 'prompts', 'PRIMER.md'));
  const comps = compositionFiles().map(compositionInfo).filter((c) => !c.disabled);
  const compsText = comps.length
    ? comps.map((c) => `- ${c.path}  (id "${c.id}"${c.width ? `, ${c.width}x${c.height}` : ''}${c.fps ? `, ${c.fps} fps` : ''}${c.durationInFrames ? `, ${c.durationInFrames} frames` : ''})`).join('\n')
    : '(none yet)';
  const assets = listAssets();
  const extra = moduleText();
  // {{VOICE}} sits on its own line; when there is no voice text the whole line (and its blank line) goes away
  t = extra ? t.replace(/{{VOICE}}/g, () => extra) : t.replace(/\n*{{VOICE}}\n*/g, '\n\n');
  const transitionNames = TRANSITION_FILES.map((f) => path.basename(f, '.tsx'));
  const tcat = Object.fromEntries(transitionCatalog().map((c) => [c.name, c]));
  t = t.replace('{{PHASE_G_TRANSITIONS}}', transitionNames.map((n) => `- ${n}${tcat[n] ? ` (${tcat[n].kind}): ${tcat[n].desc}. Props: ${tcat[n].props}. ` : ': '}import {${n}} from '../components/transitions/${n}'`).join('\n'));
  return t
    .replace(/{{PROJECT}}/g, () => pm.primerBlock(ACTIVE))
    .replace(/{{REMOTION_VERSION}}/g, remotionVersion())
    .replace(/{{PACKAGES}}/g, projectDeps().join(', '))
    .replace(/{{COMPOSITIONS}}/g, compsText)
    .replace(/{{ASSETS}}/g, assets.length ? assets.map((a) => `- ${a}   -> staticFile('${a}')`).join('\n') : '(none yet)');
}
function buildPrompt({ request = '', errors = '', paths = [], full = false, inline = [] }) {
  const parts = [];
  parts.push(full ? primer() : REPLY_REMINDER + '\n' + pm.briefLine(ACTIVE));
  if (String(request).trim()) parts.push('WHAT I WANT\n' + String(request).trim());
  if (String(errors).trim()) {
    const e = String(errors).trim();
    const f = fenceFor(e);
    parts.push('ERRORS I AM SEEING (fix the root cause)\n' + f + '\n' + e + '\n' + f);
  }
  if (!full) {
    const assets = listAssets();
    if (assets.length) parts.push('FILES IN public/ (load with staticFile)\n' + assets.map((a) => '- ' + a).join('\n'));
    const extra = moduleText();
    if (extra) parts.push(extra);
  }
  const list = Array.isArray(paths) ? paths.slice(0, 40) : [];
  if (list.length) parts.push('MY CURRENT FILES\n\n' + list.map((p) => fileBlock(cleanRel(p))).join('\n\n'));
  if (inline.length) parts.push('THE FILES I PASTED (they were NOT applied)\n\n' + inline.map((f) => blockFor(f.path, f.content)).join('\n\n'));
  return parts.join('\n\n');
}

function collectErrors() {
  const chunks = [];
  const chk = lastRun.check;
  if (chk && chk.code !== 0 && chk.code !== null) chunks.push('--- type check (tsc) ---\n' + chk.tail.join('\n'));
  const rnd = lastRun.render;
  if (rnd && rnd.code !== 0 && rnd.code !== null) chunks.push('--- last render failed ---\n' + rnd.tail.filter((l) => !/^Rendered \d+\/\d+/.test(l)).slice(-40).join('\n'));
  const inst = lastRun.install;
  if (inst && inst.code !== 0 && inst.code !== null) chunks.push('--- npm install failed ---\n' + inst.tail.slice(-25).join('\n'));
  const studio = logBuffer.filter((l) => l.src === 'studio').slice(-250).map((l) => l.text);
  const bad = [];
  studio.forEach((l, i) => {
    if (/error|failed|can't resolve|cannot find|not found|unexpected|TS\d{4}|syntax/i.test(l)) {
      for (let k = Math.max(0, i - 1); k <= Math.min(studio.length - 1, i + 2); k++) if (!bad.includes(k)) bad.push(k);
    }
  });
  if (bad.length) chunks.push('--- preview / bundler output ---\n' + bad.sort((a, b) => a - b).map((k) => studio[k]).slice(-40).join('\n'));
  return chunks.join('\n\n') || '';
}

/* ------------------------------------------------------------------ */
/* status                                                              */
/* ------------------------------------------------------------------ */
function status() {
  const j = {};
  for (const [k, v] of Object.entries(jobs)) j[k] = { running: true, progress: v.progress, started: v.started };
  const out = {
    hasDeps: hasDeps(),
    studio: { running: !!jobs.studio, ready: studioReady, port: studioPort },
    jobs: j,
    history: historySummary(),
    remotion: remotionVersion(),
    project: { active: ACTIVE, name: (() => { try { return pm.readProject(ACTIVE).name; } catch { return ACTIVE; } })() },
    registryWarnings,
    renderPostprocessing,
    lastRender,
    lastQueue,
    alphaResults: (pm.readConfig().settings || {}).alphaResults || {},
    previewScale: previewScale(),
    renderQueue: renderQueue ? { total: renderQueue.items.length, done: renderQueue.done, failed: renderQueue.failed, current: renderQueue.current, cancelled: renderQueue.cancelled } : null,
  };
  for (const h of ctx.statusHooks) {
    try { Object.assign(out, h()); } catch { /* a module must never break status */ }
  }
  return out;
}
function emitStatus() { sse('status', status()); }
setInterval(() => { for (const res of sseClients) { try { res.write(': ping\n\n'); } catch { /* closed */ } } }, 15000).unref();

/* ------------------------------------------------------------------ */
/* HTTP                                                                */
/* ------------------------------------------------------------------ */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ico': 'image/x-icon',
};

function serveFile(req, res, file) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (range && (range[1] || range[2])) {
      let start, end;
      if (range[1]) { start = Number(range[1]); end = range[2] ? Math.min(Number(range[2]), st.size - 1) : st.size - 1; }
      else { start = Math.max(0, st.size - Number(range[2])); end = st.size - 1; }
      if (start > end || start >= st.size) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
      res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' });
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  });
}

function readBody(req, limit = 25 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new HttpError(413, 'Request too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req, limit = 25 * 1024 * 1024) {
  const buf = await readBody(req, limit);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString('utf8')); } catch { throw new HttpError(400, 'Body is not valid JSON'); }
}
const json = (res, data, status = 200) => {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
};

function openInOs(target) {
  if (!target || typeof target !== 'string' || target.includes('\0')) return;
  if (IS_WIN) {
    spawn('cmd', ['/c', 'start', '', target], { shell: false, detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } else if (process.platform === 'darwin') {
    spawn('open', [target], { shell: false, detached: true, stdio: 'ignore' }).unref();
  } else {
    spawn('xdg-open', [target], { shell: false, detached: true, stdio: 'ignore' }).unref();
  }
}

/* ---- API handlers ---- */
const api = {};

api['GET /api/state'] = () => {
  const comps = compositionFiles().map(compositionInfo);
  return { build: BUILD, status: status(), files: listFiles(), compositions: comps, assets: listAssets(), generatedPath: GENERATED };
};

api['GET /api/primer'] = () => ({ text: primer() });

// Phase G: optional creative helpers (all paths remain inside the active project).
const TRANSITION_LIBRARY = path.join(ROOT, 'library', 'transitions');
const TRANSITION_FILES = ['Wipe.tsx','ShapeReveal.tsx','Glitch.tsx','Whip.tsx','Zoom.tsx','ColorFlood.tsx','LowerThird.tsx','TitleCard.tsx','Counter.tsx'];
// props, description and a usage example per starter live in library/transitions/catalog.json (CATALOG.md is the human copy)
function transitionCatalog() { try { return JSON.parse(readText(path.join(TRANSITION_LIBRARY, 'catalog.json'))); } catch { return []; } }
function safePublicFolder(folder) { if (!['references','fonts'].includes(folder)) throw new HttpError(400, 'Unsupported upload folder'); return folder; }
// fonts.json (project root) holds optional per-file overrides {family, weight, style}, so e.g. Regular and Bold files can share ONE family name
function readFontMeta() { try { const j = JSON.parse(readText(path.join(PROJECT, 'fonts.json'))); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; } catch { return {}; } }
function fontEntries() {
  const dir = path.join(PROJECT, 'public', 'fonts');
  const files = exists(dir) ? fs.readdirSync(dir).filter((f) => ['.ttf','.otf','.woff','.woff2'].includes(path.extname(f).toLowerCase())).sort() : [];
  const meta = readFontMeta();
  return files.map((f) => {
    const m = meta[f] && typeof meta[f] === 'object' ? meta[f] : {};
    const auto = path.basename(f, path.extname(f)).replace(/[-_]+/g, ' ');
    const family = typeof m.family === 'string' && /^[A-Za-z0-9 _-]{1,60}$/.test(m.family.trim()) ? m.family.trim() : auto;
    const weight = /^[1-9]00$/.test(String(m.weight || '')) ? String(m.weight) : '';
    const style = m.style === 'italic' ? 'italic' : '';
    return { family, autoFamily: auto, file: f, format: ({'.ttf':'truetype','.otf':'opentype','.woff':'woff','.woff2':'woff2'})[path.extname(f).toLowerCase()], weight, style };
  });
}
function writeLocalFontLoader() {
  const entries = fontEntries().map(({ autoFamily, ...e }) => e);
  const source = `// AUTO-GENERATED by Pastecut. Import {LocalFonts} and render it once in a composition.\nimport React, {useEffect, useState} from 'react';\nimport {staticFile, delayRender, continueRender, cancelRender} from 'remotion';\nconst faces = ${JSON.stringify(entries, null, 2)};\nexport const localFontFamilies = Array.from(new Set(faces.map((f) => f.family)));\nexport const LocalFonts: React.FC = () => { const [handle] = useState(() => faces.length ? delayRender('Loading local fonts') : -1); useEffect(() => { if (handle < 0) return; Promise.all(faces.map((f) => document.fonts.load(\`\${f.style || 'normal'} \${f.weight || '400'} 1em \"\${f.family}\"\`))).then(() => continueRender(handle)).catch((err) => cancelRender(err)); }, [handle]); return <style>{faces.map((f) => \`@font-face{font-family:'\${f.family}';src:url('\${staticFile('fonts/' + f.file)}') format('\${f.format}');font-weight:\${f.weight || 'normal'};font-style:\${f.style || 'normal'};font-display:swap;}\`).join('\\n')}</style>; };\n`;
  const target = path.join(PROJECT, 'src', 'lib', 'fonts.generated.tsx'); fs.mkdirSync(path.dirname(target), {recursive:true}); if (!exists(target) || readText(target) !== source) fs.writeFileSync(target, source);
  return entries;
}
api['GET /api/phase-g/state'] = () => {
  const walkPublic = (sub) => { const dir=path.join(PROJECT,'public',sub); return exists(dir) ? walk(dir).map((f)=>({name:toPosix(path.relative(dir,f)),size:fs.statSync(f).size,ext:path.extname(f).toLowerCase()})) : []; };
  return {references:walkPublic('references'),fonts:walkPublic('fonts').map((f)=>{const e=fontEntries().find((x)=>x.file===f.name)||{};return {...f,family:e.family||'',autoFamily:e.autoFamily||'',weight:e.weight||'',style:e.style||''};}),transitions:TRANSITION_FILES.map((f)=>{const c=transitionCatalog().find((x)=>x.name===f.replace('.tsx',''))||{};return {name:f,installed:exists(path.join(PROJECT,'src','components','transitions',f)),differs:exists(path.join(PROJECT,'src','components','transitions',f))&&readText(path.join(PROJECT,'src','components','transitions',f))!==readText(path.join(TRANSITION_LIBRARY,f)),kind:c.kind||'',desc:c.desc||'',props:c.props||'',example:c.example||'',preview:exists(path.join(TRANSITION_LIBRARY,'previews',f.replace('.tsx','.jpg')))};}),fontFamilies:[...new Set(writeLocalFontLoader().map(x=>x.family))],packages:(()=>{try{const d=JSON.parse(readText(path.join(ENGINE,'package.json'))).dependencies||{};return {lottie:!!d['@remotion/lottie'],rive:!!d['@remotion/rive'],googleFonts:!!d['@remotion/google-fonts'],gif:!!d['@remotion/gif'],mediaUtils:!!d['@remotion/media-utils'],three:!!d['@remotion/three']&&!!d['three']&&!!d['@react-three/fiber']};}catch{return {};}})(),three:{usesThree:projectUsesThree(),glMode:threeGlMode(),glModes:THREE_GL_MODES,compositions:threeCompositions()}};
};
api['POST /api/phase-g/scaffold-scenes'] = async () => {
  const gen=path.join(PROJECT,'src','voice.generated.ts');
  if(!exists(gen)) throw new HttpError(400,'No generated voice timeline yet. Generate the voiceover first.');
  const src=readText(gen); const match=src.match(/export const voice[^=]*= ([\s\S]*?);\nexport const captionDefaults/);
  if(!match) throw new HttpError(400,'Could not read the generated voice timeline.');
  let voice; try { voice=JSON.parse(match[1]); } catch { throw new HttpError(400,'Voice timeline is not valid JSON.'); }
  const segs=Array.isArray(voice.segments)?voice.segments:[];
  if(!segs.length) throw new HttpError(400,'No voiced segments found. Generate audio first.');
  const dir=path.join(PROJECT,'src','compositions'); fs.mkdirSync(dir,{recursive:true});
  const project=pm.readProject(ACTIVE); const fps=project.fps||30; const made=[]; const taken=new Set(compositionFiles().map(f=>effectiveId(compositionInfo(f))));
  // a second click must not create copies: remember segments that already have a scene (marker comment, or the plain Scene-<id>.tsx name used by older builds)
  const scaffolded=new Set(); for(const f of compositionFiles()){ try{ const m=readText(path.join(PROJECT,f)).match(/^\/\/ pastecut-scene: (.*)$/m); if(m) scaffolded.add(m[1].trim()); }catch{} }
  for(const seg of segs){
    const segKey=String(seg.id||'').replace(/[^A-Za-z0-9 _-]/g,'').trim(); if(scaffolded.has(segKey)) continue;
    const base=String(seg.id||'Scene').replace(/[^A-Za-z0-9-]/g,'-').replace(/-+/g,'-').replace(/^-|-$/g,'')||'Scene';
    if(exists(path.join(dir,'Scene-'+base+'.tsx'))||exists(path.join(dir,'_Scene-'+base+'.tsx'))) continue;
    let id='Scene-'+base; let n=2; while(taken.has(id)||made.some(x=>x.id===id)) id='Scene-'+base+'-'+n++;
    const frames=Math.max(1,Math.ceil(Number(seg.seconds||1)*fps)); const rel='src/compositions/'+id+'.tsx'; const file=path.join(PROJECT,rel);
    if(exists(file)) continue;
    const component=id.replace(/-/g,'');
    const segmentId=String(seg.id||'').replace(/[^A-Za-z0-9 _-]/g,'');
    const visibleText=String(seg.text||'').replace(/[<>`$\\{}]/g,' ').slice(0,1000);
    const start=Number(seg.start||0); const end=Number(seg.end||start+Number(seg.seconds||0));
    const content=`// pastecut-scene: ${segmentId}\nimport React from 'react';\nimport {AbsoluteFill, useCurrentFrame, useVideoConfig} from 'remotion';\nexport const meta = {id:${JSON.stringify(id)}, durationInFrames:${frames}, fps:${fps}, width:${project.width}, height:${project.height}, defaultProps:{}};\nconst ${component}: React.FC = () => { const frame=useCurrentFrame(); const {width,height}=useVideoConfig(); return <AbsoluteFill style={{background:'#151926',color:'#fff',fontFamily:'Arial, sans-serif',justifyContent:'center',alignItems:'center',padding:width*.08}}><div style={{fontSize:height*.055,fontWeight:800,textAlign:'center'}}>Scene: ${segmentId}</div><div style={{fontSize:height*.026,marginTop:height*.025,maxWidth:'85%',textAlign:'center',opacity:.8}}>${visibleText}</div><div style={{position:'absolute',bottom:height*.05,fontSize:height*.018,opacity:.45}}>Voice segment ${segmentId} · ${start.toFixed(2)}s–${end.toFixed(2)}s · frame {frame}</div></AbsoluteFill>; };\nexport default ${component};\n`;
    made.push({id,file:rel,start,seconds:seg.seconds,content}); scaffolded.add(segKey);
  }
  if(made.length){ snapshot('Create scene scaffolds from voice',made.map(x=>x.file)); for(const item of made){const dest=path.join(PROJECT,item.file);fs.writeFileSync(dest,item.content);} genRegistry(); sse('files',{}); }
  return {created:made.map(({content,...x})=>x),skipped:segs.length-made.length};
};
/** Re-reads the voice timeline and sets durationInFrames in every scene that carries a `// pastecut-scene:` marker. Only that one number changes; the rest of the file (which the user or an LLM may have rewritten) is untouched. */
api['POST /api/phase-g/refresh-scene-timing'] = async () => {
  const gen=path.join(PROJECT,'src','voice.generated.ts');
  if(!exists(gen)) throw new HttpError(400,'No generated voice timeline yet. Generate the voiceover first.');
  const match=readText(gen).match(/export const voice[^=]*= ([\s\S]*?);\nexport const captionDefaults/);
  if(!match) throw new HttpError(400,'Could not read the generated voice timeline.');
  let voice; try { voice=JSON.parse(match[1]); } catch { throw new HttpError(400,'Voice timeline is not valid JSON.'); }
  const bySeg=new Map((Array.isArray(voice.segments)?voice.segments:[]).map((sg)=>[String(sg.id||'').replace(/[^A-Za-z0-9 _-]/g,'').trim(),sg]));
  const project=pm.readProject(ACTIVE); const projFps=project.fps||30;
  const updated=[], same=[], orphaned=[], unreadable=[], pending=[];
  for(const rel of compositionFiles()){
    const abs=path.join(PROJECT,rel); let text; try{ text=readText(abs); }catch{ continue; }
    const m=text.match(/^\/\/ pastecut-scene: (.*)$/m); if(!m) continue;
    const label=path.basename(rel).replace(/\.tsx?$/,'');
    const sg=bySeg.get(m[1].trim()); if(!sg){ orphaned.push(label); continue; }
    const metaAt=text.search(/export const meta\s*=/); const durRe=/durationInFrames\s*:\s*(\d+)/g; durRe.lastIndex=Math.max(0,metaAt);
    const dm=metaAt>=0?durRe.exec(text):null; if(!dm){ unreadable.push(label); continue; }
    const fm=text.slice(metaAt,metaAt+dm.index+200).match(/\bfps\s*:\s*(\d+)/); const fps=fm?Number(fm[1]):projFps;
    const frames=Math.max(1,Math.ceil(Number(sg.seconds||1)*fps));
    if(frames===Number(dm[1])){ same.push(label); continue; }
    pending.push({rel,abs,label,from:Number(dm[1]),to:frames,text:text.slice(0,dm.index)+'durationInFrames:'+frames+text.slice(dm.index+dm[0].length)});
  }
  if(pending.length){ snapshot('Refresh scene timing from voice',pending.map(x=>x.rel)); for(const x of pending){ fs.writeFileSync(x.abs,x.text); updated.push({scene:x.label,from:x.from,to:x.to}); } genRegistry(); sse('files',{}); }
  return {updated,unchanged:same.length,orphaned,unreadable};
};
api['POST /api/phase-g/font-update'] = async (req) => {
  const b = await readJson(req);
  const file = String(b.file || '');
  const entry = fontEntries().find((e) => e.file === file);
  if (!entry) throw new HttpError(404, 'That font file is not in public/fonts.');
  const family = String(b.family || '').trim() || entry.autoFamily;
  if (!/^[A-Za-z0-9 _-]{1,60}$/.test(family)) throw new HttpError(400, 'Family name: letters, numbers, spaces, - and _ only (max 60).');
  const weight = String(b.weight || '');
  if (weight && !/^[1-9]00$/.test(weight)) throw new HttpError(400, 'Weight must be 100 to 900 (400 = regular, 700 = bold) or empty.');
  const style = b.style === 'italic' ? 'italic' : '';
  snapshot('Font settings ' + file, ['fonts.json', 'src/lib/fonts.generated.tsx']);
  const meta = readFontMeta();
  const keep = {}; for (const f of fontEntries()) if (meta[f.file]) keep[f.file] = meta[f.file]; // drops entries of deleted files
  keep[file] = { ...(family !== entry.autoFamily ? { family } : {}), ...(weight ? { weight } : {}), ...(style ? { style } : {}) };
  if (!Object.keys(keep[file]).length) delete keep[file];
  fs.writeFileSync(path.join(PROJECT, 'fonts.json'), JSON.stringify(keep, null, 2) + '\n');
  writeLocalFontLoader(); sse('files', {});
  return { ok: true, font: fontEntries().find((e) => e.file === file) };
};
api['POST /api/phase-g/copy-transition'] = async (req) => { const body=await readJson(req); const name=String(body.name||''); if(!TRANSITION_FILES.includes(name)) throw new HttpError(400,'Unknown starter component'); const from=path.join(TRANSITION_LIBRARY,name); if(!exists(from)) throw new HttpError(404,'Starter component missing'); const rel='src/components/transitions/'+name; const dest=path.join(PROJECT,rel); if(exists(dest)&&!body.replace) throw new HttpError(409,'This component is already in your project'); snapshot((exists(dest)?'Update starter transition ':'Copy starter transition ')+name,[rel]); fs.mkdirSync(path.dirname(dest),{recursive:true}); fs.copyFileSync(from,dest); sse('files',{}); return {path:rel}; };
/* ---- Phase H: Three.js (opt-in) ------------------------------------------------ */
// Pinned set known to work together with React 19 and Remotion 4.0.547 (checked on a real install).
// @remotion/three follows the engine's Remotion version; the other three are pinned here.
const THREE_PINS = { three: '0.180.0', '@react-three/fiber': '9.4.0', '@types/three': '0.180.0' };
const THREE_GL_MODES = ['auto', 'angle', 'swangle', 'egl', 'swiftshader', 'vulkan', 'angle-egl'];
function threeCompositions() {
  try { return compositionFiles().filter((f) => !path.basename(f).startsWith('_') && /@remotion\/three/.test(readText(path.join(PROJECT, f)))).map((f) => compositionInfo(f).id).filter(Boolean); }
  catch { return []; }
}
function projectUsesThree() { return threeCompositions().length > 0; }
function threeGlMode() { const m = (pm.readConfig().settings || {}).glMode; return THREE_GL_MODES.includes(m) ? m : 'auto'; }
/** The --gl flag for a render, or null. 'auto' = angle, but only when this project imports @remotion/three (plain projects render exactly as before). */
function glFlag() { const m = threeGlMode(); if (m === 'auto') return projectUsesThree() ? 'angle' : null; return m; }
async function installThreeGroup(version) {
  const pkg = JSON.parse(readText(path.join(ENGINE, 'package.json')));
  const d = pkg.dependencies || {};
  if (d['@remotion/three'] && d.three && d['@react-three/fiber']) return { installed: true, already: true, version: d['@remotion/three'] };
  const specs = [`@remotion/three@${version}`, `three@${THREE_PINS.three}`, `@react-three/fiber@${THREE_PINS['@react-three/fiber']}`].map(q).join(' ');
  const r = await runJob('install', `npm install --prefix ${q(ENGINE)} --save-exact ${specs}`, { timeoutMs: 900000 });
  if (r.skipped) throw new HttpError(409, 'Another install is already running. Wait for it to finish, then try again.');
  if (r.code !== 0) throw new HttpError(500, '3D package install failed: ' + r.tail.slice(-8).join('\n'));
  const r2 = await runJob('install', `npm install --prefix ${q(ENGINE)} --save-exact --save-dev ${q('@types/three@' + THREE_PINS['@types/three'])}`, { timeoutMs: 900000 });
  if (!r2.skipped && r2.code !== 0) throw new HttpError(500, '3D type definitions failed to install: ' + r2.tail.slice(-8).join('\n'));
  return { installed: true, version: JSON.parse(readText(path.join(ENGINE, 'package.json'))).dependencies['@remotion/three'] };
}
api['POST /api/three/gl-mode'] = async (req) => {
  const b = await readJson(req);
  if (!THREE_GL_MODES.includes(b.mode)) throw new HttpError(400, 'Unknown WebGL mode.');
  const cfg = pm.readConfig(); cfg.settings = cfg.settings || {}; cfg.settings.glMode = b.mode; pm.writeConfig(cfg);
  return { ok: true, glMode: b.mode, flag: glFlag() };
};
api['POST /api/phase-g/install-character-package'] = async (req) => { const body=await readJson(req); const name=String(body.name||''); const version=remotionVersion(); if(name==='three') return installThreeGroup(version); if(!['@remotion/lottie','@remotion/rive','@remotion/google-fonts','@remotion/gif','@remotion/media-utils'].includes(name)) throw new HttpError(400,'Package not on the optional allowlist'); const pkg=JSON.parse(readText(path.join(ENGINE,'package.json'))); if(pkg.dependencies?.[name]) return {installed:true,already:true,version:pkg.dependencies[name]}; const r=await runJob('install',`npm install --prefix ${q(ENGINE)} --save-exact ${q(name+'@'+version)}`,{timeoutMs:900000}); if(r.skipped) throw new HttpError(409,'Another install is already running. Wait for it to finish, then try again.'); if(r.code!==0) throw new HttpError(500,'Optional package install failed: '+r.tail.slice(-8).join('\n')); const updated=JSON.parse(readText(path.join(ENGINE,'package.json'))); return {installed:true,version:updated.dependencies?.[name]||version}; };


api['GET /api/errors'] = () => ({ text: collectErrors() });

api['GET /api/file'] = (req, res, url) => {
  const rel = cleanRel(url.searchParams.get('path'));
  const abs = checkReadable(rel);
  if (!exists(abs)) throw new HttpError(404, 'No such file');
  const st = fs.statSync(abs);
  if (st.size > 1024 * 1024 || !TEXT_EXT.has(path.extname(rel).toLowerCase())) throw new HttpError(400, 'Not a readable text file');
  return { path: rel, content: readText(abs) };
};

function listRenderFiles(dir = RENDERS, prefix = '') {
  const out = [];
  if (!exists(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith('.')) continue;
    const abs = path.join(dir, ent.name), rel = prefix ? `${prefix}/${ent.name}` : ent.name;
    if (ent.isDirectory()) {
      const frames = frameFiles(abs);
      if (frames.length) { // a PNG sequence folder shows as ONE entry
        const size = frames.reduce((n, f) => { try { return n + fs.statSync(path.join(abs, f)).size; } catch { return n; } }, 0);
        out.push({ name: rel.replace(/\\/g, '/'), size, mtime: fs.statSync(abs).mtimeMs, kind: 'sequence', frames: frames.length });
      } else out.push(...listRenderFiles(abs, rel));
    }
    else { const st = fs.statSync(abs); out.push({ name: rel.replace(/\\/g, '/'), size: st.size, mtime: st.mtimeMs }); }
  }
  return out;
}
api['GET /api/renders'] = () => ({ items: listRenderFiles().sort((a, b) => b.mtime - a.mtime) });

function renderPacksPath() { return path.join(PROJECT, 'render-packs.json'); }
function readRenderPacks() {
  try { const v = JSON.parse(readText(renderPacksPath())); return Array.isArray(v) ? v : []; } catch { return []; }
}
api['GET /api/render-packs'] = () => ({ packs: readRenderPacks() });
api['POST /api/render-packs'] = async (req) => {
  const b = await readJson(req);
  const name = String(b.name || '').trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').slice(0, 48);
  const compositions = [...new Set((Array.isArray(b.compositions) ? b.compositions : []).map(String).filter((x) => /^[A-Za-z0-9-]+$/.test(x)))];
  if (!name || !compositions.length) throw new HttpError(400, 'Give the pack a name and select at least one composition.');
  const comps = new Set(compositionFiles().map(compositionInfo).filter((c) => !c.disabled).map((c) => c.id));
  const valid = compositions.filter((id) => comps.has(id));
  if (!valid.length) throw new HttpError(400, 'None of those compositions are available in this project.');
  const packs = readRenderPacks();
  const index = packs.findIndex((x) => x.name.toLowerCase() === name.toLowerCase());
  const pack = { name, compositions: valid, updated: new Date().toISOString() };
  if (index >= 0) packs[index] = pack; else packs.push(pack);
  fs.writeFileSync(renderPacksPath(), JSON.stringify(packs, null, 2) + '\n');
  return { ok: true, packs };
};

api['POST /api/parse'] = async (req) => {
  const { text } = await readJson(req);
  if (typeof text !== 'string' || !text.trim()) throw new HttpError(400, 'Nothing to read');
  const parsed = parseReply(text);
  if (ctx.sfx) {
    const known = new Set(ctx.sfx.catalog().map(x => x.id));
    const names = [...known];
    const distance = (a,b) => { const row=Array.from({length:b.length+1},(_,i)=>i); for(let i=1;i<=a.length;i++){let prev=row[0];row[0]=i;for(let j=1;j<=b.length;j++){const v=row[j];row[j]=Math.min(row[j]+1,row[j-1]+1,prev+(a[i-1]===b[j-1]?0:1));prev=v;}}return row[b.length]; };
    for (const f of parsed.files) {
      const cueBlock=f.content.match(/export\s+const\s+sfx\s*=\s*(\[[\s\S]*?\])\s*;?/);
      if (!cueBlock) continue;
      const cueIds=[...cueBlock[1].matchAll(/\bid\s*:\s*['"]([^'"]+)['"]/g)];
      if (cueIds.length>6) f.warnings.push(`This composition has ${cueIds.length} SFX cues; keep it to about six for deliberate sound design.`);
      for (const m of cueIds) {
        if (known.has(m[1])) continue;
        const nearest=names.map(id=>({id,d:distance(m[1],id)})).sort((a,b)=>a.d-b.d).slice(0,3).filter(x=>x.d<=Math.max(4,Math.floor(m[1].length*.35)));
        f.warnings.push(`Unknown SFX id "${m[1]}". It will not be substituted.${nearest.length?' Closest catalog ids: '+nearest.map(x=>x.id).join(', '):' Open the SFX Library to see available ids.'}`);
      }
      for (const m of cueBlock[1].matchAll(/\bat\s*:\s*([^,}]+)/g)) { const n=Number(m[1].trim()); if(!Number.isFinite(n)||n<0) f.warnings.push(`Invalid SFX cue time "${m[1].trim()}"; use non-negative seconds.`); }
      for (const m of cueBlock[1].matchAll(/\bvol\s*:\s*(-?[\d.]+)/g)) { const n=Number(m[1]); if(n<0||n>2) f.warnings.push(`SFX cue volume ${n} is outside the allowed 0–2 range.`); }
    }
  }
  if (ctx.music) {
    for (const f of parsed.files) {
      const m = f.content.match(/export\s+const\s+music\s*(?::[^=]+)?=\s*\{([\s\S]*?)\}/);
      if (!m) continue;
      const id = (m[1].match(/\bid\s*:\s*['"]([^'"]+)['"]/) || [])[1];
      if (id && !ctx.music.find(id)) f.warnings.push(`Unknown music id "${id}". Open the Music tab to see the tracks you have; nothing will play until the id exists.`);
      if (!/<MusicTrack[\s/>]/.test(f.content)) f.warnings.push('This file has a music literal but never renders <MusicTrack {...music} />, so no music will play.');
      const vol = (m[1].match(/\bvol\s*:\s*(-?[\d.]+)/) || [])[1];
      if (vol !== undefined && (Number(vol) < 0 || Number(vol) > 2)) f.warnings.push(`Music volume ${vol} is outside the allowed 0 to 2 range.`);
    }
  }
  return parsed;
};

api['POST /api/inspect'] = async (req) => {
  const { path: raw } = await readJson(req);
  const rel = guessRel(raw);
  try {
    const abs = checkWritable(rel);
    return { ok: true, path: rel, existing: exists(abs) ? readText(abs) : null };
  } catch (e) {
    return { ok: false, path: rel || raw, reason: e.message, existing: null };
  }
};

/* ---- safe apply: write, check, roll back if the project breaks ---- */

/** Runs a job and waits for it. Resolves { skipped, code, tail } and never rejects. */
function runJob(name, command, opts = {}) {
  return new Promise((resolve) => {
    if (jobs[name]) return resolve({ skipped: true, code: null, tail: [] });
    let timer = null;
    try {
      const job = startJob(name, command, {
        cwd: opts.cwd,
        onExit: (code, j) => { clearTimeout(timer); resolve({ skipped: false, code, tail: j.tail.slice() }); },
      });
      if (opts.timeoutMs) timer = setTimeout(() => { log(name, `stopped after ${Math.round(opts.timeoutMs / 1000)} s`, 'err'); killTree(job.proc); }, opts.timeoutMs);
    } catch (e) { resolve({ skipped: true, code: null, tail: [e.message] }); }
  });
}

const TSC_LINE = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/;

/**
 * Checks the project after files were written. Returns
 * { ok, ran[], skipped[], errors[], warnings[], culprits[], errorText }
 * Only problems in the files that were just written (or in the files Pastecut generates) fail the check;
 * problems in other files are reported as warnings so an old, unrelated error never blocks a paste.
 */
async function stagingCheck(writtenRels, { deep = false } = {}) {
  const res = { ok: true, ran: [], skipped: [], errors: [], warnings: [], culprits: [], errorText: '' };
  const text = [];
  const mine = new Set(writtenRels.filter((r) => !path.basename(r).startsWith('_')));
  const fail = (msg, file) => { res.errors.push(msg); if (file && isActiveComp(file) && !res.culprits.includes(file)) res.culprits.push(file); };

  // 1. ids (instant, and the cause of the old "bundle dies after regenerating clips" crashes)
  genRegistry();
  res.ran.push('ids');
  for (const w of registryWarnings) {
    const msg = `Two compositions use the id "${w.id}": ${w.usedBy} and ${w.file}.`;
    fail(msg, w.file); text.push(msg);
  }

  // 2. type check
  const tsc = tscScript();
  if (!hasDeps() || !tsc) res.skipped.push('type check (dependencies are not installed yet)');
  else {
    const r = await runJob('check', `node ${q(tsc)} --noEmit --pretty false -p .`, { timeoutMs: 180000 });
    if (r.skipped) res.skipped.push('type check (another check was already running)');
    else if (r.code === 0) res.ran.push('type check');
    else {
      const parsed = r.tail.map((l) => l.match(TSC_LINE) || l.match(/^()()()error (TS\d+): (.*)$/)).filter(Boolean);
      if (!parsed.length) res.skipped.push('type check (it could not run: ' + (r.tail.slice(-1)[0] || 'no output') + ')');
      else {
        res.ran.push('type check');
        for (const m of parsed) {
          const file = m[1].replace(/\\/g, '/');
          const line = file ? `${file}(${m[2]},${m[3]}): ${m[4]}: ${m[5]}` : `${m[4]}: ${m[5]}`;
          const mine1 = !file || mine.has(file) || file === 'src/Root.tsx' || file === GENERATED;
          if (mine1) { fail(line, file); text.push(line); }
          else res.warnings.push(line);
        }
      }
    }
  }

  // 3. ask Remotion itself (slow: starts a headless browser). Off unless the user turned it on.
  if (deep) {
    if (!hasDeps() || !binScript('@remotion/cli', 'remotion')) res.skipped.push('Remotion check (dependencies are not installed yet)');
    else {
      const browser = process.env.PASTECUT_BROWSER && !/["\r\n]/.test(process.env.PASTECUT_BROWSER) ? ` --browser-executable=${q(process.env.PASTECUT_BROWSER)}` : '';
      const r = await runJob('deepcheck', remotionCmd(`compositions src/index.ts ${publicDirArg()}${browser}`), { timeoutMs: 240000 });
      if (r.skipped) res.skipped.push('Remotion check (could not start)');
      else if (r.code === 0) res.ran.push('Remotion check');
      else {
        res.ran.push('Remotion check');
        const lines = r.tail.filter((l) => l.trim()).slice(-14);
        const msg = 'Remotion could not list the compositions:\n' + lines.join('\n');
        // the named file, if any
        const named = (lines.join('\n').match(/src\/[\w./@-]+\.(?:tsx|jsx|ts)/g) || []).map((x) => x.replace(/\\/g, '/'));
        fail(msg, named.find((n) => mine.has(n)) || named[0]);
        text.push(msg);
      }
    }
  }

  res.ok = res.errors.length === 0;
  res.errorText = text.join('\n');
  return res;
}

function fixPromptFor(check, inline) {
  return buildPrompt({
    request: 'My last paste was rolled back automatically because the project check failed (errors below). Fix the root cause and send the complete files again. Keep the same file paths and the same composition ids.',
    errors: check.errorText || check.errors.join('\n'),
    inline,
  });
}

api['POST /api/clashes'] = async (req) => {
  const { files = [] } = await readJson(req);
  if (!Array.isArray(files)) throw new HttpError(400, 'Bad request');
  const items = files.slice(0, 60).map((f) => ({ path: guessRel(f.path), content: String(f.content || ''), on: f.on !== false }));
  return { clashes: analyzeClashes(items) };
};

api['POST /api/apply'] = async (req) => {
  const { files = [], npm = [], note = '', anyway = false, disable = [] } = await readJson(req);
  if (!Array.isArray(files) || (!files.length && !npm.length)) throw new HttpError(400, 'Nothing to apply');
  const disableSet = new Set((Array.isArray(disable) ? disable : []).map((p) => guessRel(p)));
  const targets = [];
  const seen = new Set();
  for (const f of files) {
    let rel = guessRel(f.path);
    checkWritable(rel);
    if (typeof f.content !== 'string') throw new HttpError(400, `${rel}: missing content`);
    if (disableSet.has(rel) && /^src\/compositions\//.test(rel) && !path.basename(rel).startsWith('_')) {
      rel = path.posix.join(path.posix.dirname(rel), '_' + path.posix.basename(rel)); // written, but kept out of the preview
    }
    const abs = checkWritable(rel);
    if (seen.has(rel)) throw new HttpError(400, `${rel} appears twice in this batch`);
    seen.add(rel);
    targets.push({ rel, abs, content: f.content, idAction: f.idAction, orig: guessRel(f.path) });
  }
  const pkgs = npm.filter((p) => typeof p === 'string' && PKG_RE.test(p)).slice(0, 12);

  // id hygiene, then clash resolution
  const notes = [];
  for (const t of targets) {
    if (!isActiveComp(t.rel)) continue;
    const idr = idFromSource(t.content, path.basename(t.rel));
    if (idr.bad) { const fixed = sanitizeId(idr.id); t.content = rewriteId(t.content, fixed); notes.push(`${t.rel}: id "${idr.id}" changed to "${fixed}"`); }
  }
  const clashes = analyzeClashes(targets.map((t) => ({ path: t.rel, content: t.content, on: true })));
  const deletes = [];
  targets.forEach((t, i) => {
    const c = clashes[i];
    if (!c) return;
    const action = t.idAction || c.defaultAction;
    if (action === 'replace' && c.disk.length && !c.paste.length) {
      for (const d of c.disk) if (!deletes.includes(d)) deletes.push(d);
      notes.push(`${t.rel}: replaced ${c.disk.join(', ')} (same id "${c.id}")`);
    } else if (action === 'keep') {
      t.content = rewriteId(t.content, c.suggestion);
      notes.push(`${t.rel}: id "${c.id}" is taken, now "${c.suggestion}"`);
    } else {
      throw new HttpError(400, `${t.rel} uses the id "${c.id}", which another composition already has. Choose Replace, Keep both, or skip the file.`);
    }
  });

  // a paste that imports a starter (components/transitions/Wipe) works even if the starter was never copied: add it now
  for (const t of [...targets]) {
    if (!/\.(tsx|jsx|ts)$/.test(t.rel)) continue;
    for (const m of t.content.matchAll(/from\s+['"][./]*components\/transitions\/(\w+)['"]/g)) {
      const file = m[1] + '.tsx';
      const rel = 'src/components/transitions/' + file;
      if (!TRANSITION_FILES.includes(file) || seen.has(rel) || exists(path.join(PROJECT, rel))) continue;
      const from = path.join(TRANSITION_LIBRARY, file);
      if (!exists(from)) continue;
      seen.add(rel);
      targets.push({ rel, abs: checkWritable(rel), content: readText(from), orig: rel });
      notes.push(`Copied the starter ${m[1]} into the project (your code imports it)`);
    }
  }

  const allRels = [...targets.map((t) => t.rel), ...deletes];
  const label = note || `Applied ${targets.length} file${targets.length > 1 ? 's' : ''}: ${targets.map((t) => path.basename(t.rel)).join(', ')}`;
  let snapId = null;
  if (allRels.length) {
    snapId = snapshot(label, allRels);
    for (const d of deletes) { const abs = path.join(PROJECT, d); fs.rmSync(abs, { force: true }); pruneEmptyDirs(abs); log('apply', `removed ${d} (replaced)`, 'ok'); }
    for (const t of targets) {
      fs.mkdirSync(path.dirname(t.abs), { recursive: true });
      fs.writeFileSync(t.abs, t.content);
      log('apply', `wrote ${t.rel}`, 'ok');
    }
    genRegistry();
    if (ctx.sfx) { try { ctx.sfx.collectCues(); } catch (e) { log('sfx', 'Could not refresh cue catalog: '+e.message, 'warn'); } }
    if (ctx.music) { try { ctx.music.collect(); } catch (e) { log('music', 'Could not refresh music catalog: '+e.message, 'warn'); } }
  }

  // packages first, so the type check can see them
  let installed = false;
  if (pkgs.length) {
    if (!hasDeps()) throw new HttpError(400, 'Install dependencies first, then add packages.');
    const version = remotionVersion();
    const spec = pkgs.map((p) => (p.startsWith('@remotion/') && !/@[\d^~]/.test(p.slice(1)) ? `${p}@${version}` : p));
    const r = await runJob('install', `npm install --no-audit --no-fund ${spec.join(' ')}`, { cwd: ENGINE, timeoutMs: 15 * 60 * 1000 });
    installed = !r.skipped && r.code === 0;
    if (!installed) notes.push('npm install did not finish: ' + (r.skipped ? 'another install was running' : (r.tail.slice(-1)[0] || 'see the log')));
    pm.ensureEngineLink();
  }

  // check, and undo everything if the project is now broken
  let check = null;
  if (allRels.length && !anyway) {
    emitStatus();
    check = await stagingCheck(targets.map((t) => t.rel), { deep: !!pm.readConfig().settings.deepCheck });
    if (!check.ok) {
      const m = readManifests().find((x) => x.id === snapId);
      if (m) restoreSnapshot(m, `Rolled back: ${label}`);
      genRegistry();
      sse('files', {});
      emitStatus();
      log('apply', 'The paste broke the project, so it was rolled back. Nothing was changed.', 'err');
      const inline = targets.filter((t) => !check.culprits.length || check.culprits.includes(t.rel)).map((t) => ({ path: t.orig, content: t.content }));
      return {
        ok: false, rolledBack: true, errors: check.errors, errorText: check.errorText, culprits: check.culprits.map((c) => targets.find((t) => t.rel === c) ? (targets.find((t) => t.rel === c).orig) : c),
        check: { ran: check.ran, skipped: check.skipped, warnings: check.warnings }, fixPrompt: fixPromptFor(check, inline), notes,
      };
    }
  }

  if (installed && jobs.studio) restartStudio().catch(() => {});
  sse('files', {});
  emitStatus();
  return {
    ok: true, id: snapId, written: targets.map((t) => t.rel), deleted: deletes, notes, installing: false,
    check: check ? { ran: check.ran, skipped: check.skipped, warnings: check.warnings } : { ran: [], skipped: anyway ? ['all checks (Apply anyway)'] : [], warnings: [] },
  };
};

api['POST /api/undo'] = () => {
  const m = undoLatest();
  log('apply', `undid: ${m.note}`, 'ok');
  sse('files', {});
  emitStatus();
  return { undone: m.note };
};

api['POST /api/file-action'] = async (req) => {
  const { path: raw, action } = await readJson(req);
  const rel = cleanRel(raw);
  const abs = checkWritable(rel, { allowMedia: action === 'delete' });
  if (!exists(abs)) throw new HttpError(404, 'No such file');
  if (action === 'delete') {
    if (fs.statSync(abs).size <= 50 * 1024 * 1024) snapshot(`Deleted ${rel}`, [rel]); // big media is not copied into History
    fs.rmSync(abs, { force: true });
    pruneEmptyDirs(abs);
    if (rel.startsWith('public/fonts/')) writeLocalFontLoader();
  } else if (action === 'disable' || action === 'enable') {
    if (!/^src\/compositions\//.test(rel)) throw new HttpError(400, 'Only composition files can be disabled');
    const base = path.basename(rel);
    const nextBase = action === 'disable' ? (base.startsWith('_') ? base : '_' + base) : base.replace(/^_+/, '');
    if (nextBase === base) return { ok: true };
    const next = path.posix.join(path.posix.dirname(rel), nextBase);
    const nextAbs = checkWritable(next);
    if (exists(nextAbs)) throw new HttpError(400, `${next} already exists`);
    snapshot(`${action === 'disable' ? 'Disabled' : 'Enabled'} ${rel}`, [rel, next]);
    fs.renameSync(abs, nextAbs);
  } else throw new HttpError(400, 'Unknown action');
  genRegistry();
  sse('files', {});
  emitStatus();
  return { ok: true };
};

api['POST /api/prompt'] = async (req) => {
  const body = await readJson(req);
  const text = buildPrompt(body);
  return { text, chars: text.length };
};

api['POST /api/studio'] = async (req) => {
  const { action } = await readJson(req);
  if (action === 'start') await startStudio();
  else if (action === 'stop') await stopStudio();
  else if (action === 'restart') await restartStudio();
  else throw new HttpError(400, 'Unknown action');
  emitStatus();
  return { ok: true };
};

api['POST /api/install'] = () => {
  startJob('install', 'npm install --no-audit --no-fund', {
    cwd: ENGINE, // one shared install for every project
    onExit: (code) => {
      if (code === 0) {
        const l = pm.ensureEngineLink();
        if (!l.ok) log('projects', 'Installed, but could not link the shared install into projects/: ' + l.reason, 'err');
        startStudio().catch((e) => log('studio', e.message, 'err'));
        sse('files', {});
      }
    },
  });
  return { ok: true };
};

api['POST /api/check'] = () => {
  if (!hasDeps()) throw new HttpError(400, 'Install dependencies first.');
  genRegistry();
  const tsc = tscScript();
  if (!tsc) throw new HttpError(400, 'The TypeScript checker was not found in the shared install. Click "Install dependencies".');
  startJob('check', `node ${q(tsc)} --noEmit --pretty false -p .`, {
    onExit: (code) => { if (code === 0) log('check', 'No type errors.', 'ok'); },
  });
  return { ok: true };
};

function cleanRenderFolder(value) {
  const v = String(value || 'Batch').trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').replace(/\.+/g, '.').slice(0, 48);
  return v || 'Batch';
}
const RENDER_FORMATS = {
  h264: ['mp4', 'h264'], h265: ['mp4', 'h265'], vp9: ['webm', 'vp9'], prores: ['mov', 'prores'], gif: ['gif', 'gif'],
  png_mov: ['mov', 'png-mov'], alpha_prores: ['mov', 'prores'], alpha_vp9: ['webm', 'vp9'], sequence: ['png', 'sequence'],
};
const ALPHA_FORMATS = ['png_mov', 'alpha_prores', 'alpha_vp9', 'sequence'];
const ALPHA_TEST_ENTRY = 'src/_alpha-test/entry.tsx';
const ALPHA_TEST_SOURCE = `import React from 'react';
import {AbsoluteFill, Composition, interpolate, registerRoot, useCurrentFrame} from 'remotion';

// Pastecut alpha test: a moving orange ball with a soft glow, a frame and a caption on a TRANSPARENT background.
const Test: React.FC = () => {
  const f = useCurrentFrame();
  const x = interpolate(f, [0, 29], [12, 88]);
  return (
    <AbsoluteFill>
      <div style={{position: 'absolute', left: '8%', top: '8%', right: '8%', bottom: '8%', border: '6px solid #ff7a00', borderRadius: 24, boxSizing: 'border-box'}} />
      <div style={{position: 'absolute', left: x + '%', top: '55%', width: 140, height: 140, marginLeft: -70, marginTop: -70, borderRadius: 70, background: 'rgba(255,122,0,0.85)', boxShadow: '0 0 60px rgba(255,122,0,0.6)'}} />
      <div style={{position: 'absolute', top: '16%', width: '100%', textAlign: 'center', color: '#ffffff', fontSize: 64, fontWeight: 800, fontFamily: 'sans-serif', textShadow: '0 4px 16px rgba(0,0,0,0.6)'}}>ALPHA TEST</div>
    </AbsoluteFill>
  );
};
registerRoot(() => <Composition id="PastecutAlphaTest" component={Test} durationInFrames={30} fps={30} width={1280} height={720} />);
`;
function makeRenderSpec(item, index = 0) {
  const id = String(item.composition || '');
  if (!/^[A-Za-z0-9-]+$/.test(id)) throw new HttpError(400, 'A render item has an invalid composition id.');
  const alphaTest = item.alphaTest === true;
  const compInfo = alphaTest ? { transparent: true, fps: 30 } : compositionFiles().map(compositionInfo).find((c) => c.id === id);
  const backgroundMode = ['auto', 'opaque', 'transparent'].includes(item.background) ? item.background : 'auto';
  let wanted = item.format === 'matte' ? 'png_mov' : item.format; // 'matte' (color+matte pair) was removed: the bundled ffmpeg cannot extract alpha
  let format = RENDER_FORMATS[wanted] ? wanted : (RENDER_FORMATS[item.codec] ? item.codec : 'h264');
  if (backgroundMode === 'auto' && compInfo && compInfo.transparent && !ALPHA_FORMATS.includes(format)) format = format === 'vp9' ? 'alpha_vp9' : 'png_mov';
  if (backgroundMode === 'transparent' && !ALPHA_FORMATS.includes(format)) throw new HttpError(400, 'Choose MOV (PNG alpha), ProRes 4444, WebM VP9 alpha or PNG sequence for transparent output.');
  const [ext, codec] = RENDER_FORMATS[format];
  const still = item.mode === 'still' && !alphaTest;
  const ratio = item.ratio && typeof item.ratio === 'object' ? item.ratio : null;
  const width = ratio && Number.isInteger(ratio.width) && ratio.width >= 128 && ratio.width <= 8192 ? ratio.width : null;
  const height = ratio && Number.isInteger(ratio.height) && ratio.height >= 128 && ratio.height <= 8192 ? ratio.height : null;
  const ratioTag = width && height ? `${width}x${height}` : '';
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  const folder = cleanRenderFolder(item.folder || '');
  const base = `${id}${ratioTag ? '-' + ratioTag : ''}-${stamp}-${index + 1}`;
  const stableBase = alphaTest ? `alpha-test-${format}` : item.batch === true ? `${id}${ratioTag ? '-' + ratioTag : ''}` : base;
  const frameNo = Math.max(0, Number(item.frame) || 0);
  const isDir = !still && format === 'sequence';
  const filename = still ? (item.batch === true ? `${id}${ratioTag ? '-' + ratioTag : ''}-frame${frameNo}.png` : `${id}-frame${frameNo}-${stamp}.png`) : isDir ? `${stableBase}-frames` : `${stableBase}.${ext}`;
  const relative = item.folder ? `${folder}/${filename}` : filename;
  const abs = path.resolve(RENDERS, relative);
  const root = path.resolve(RENDERS) + path.sep;
  if (!abs.startsWith(root)) throw new HttpError(400, 'Invalid render output path.');
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const wrap = !still && format === 'png_mov' ? { dir: path.resolve(RENDERS, '.frames', `${stableBase}-${process.pid}-${index}`), out: abs, fps: (compInfo && compInfo.fps) || 30 } : null;
  const target = wrap ? wrap.dir : abs; // what Remotion writes to
  const args = [];
  const entry = alphaTest ? ALPHA_TEST_ENTRY : 'src/index.ts';
  if (still) {
    args.push('still', entry, id, q(toPosix(path.relative(PROJECT, abs))), `--frame=${frameNo}`);
    if (width && height) args.push(`--width=${width}`, `--height=${height}`);
  } else {
    args.push('render', entry, id, q(toPosix(path.relative(PROJECT, target))));
    if (isDir || wrap) args.push('--sequence'); else args.push(`--codec=${codec}`);
    if (item.frames && /^\d+(-\d+)?$/.test(String(item.frames))) args.push(`--frames=${item.frames}`);
    if (item.muted === true || alphaTest || isDir || wrap) args.push('--muted');
    if (ALPHA_FORMATS.includes(format) && backgroundMode === 'opaque' && (format !== 'sequence' || (compInfo && compInfo.transparent))) throw new HttpError(400, 'Alpha formats cannot be combined with an Opaque background. Pick a normal video format or set Background to Auto/Transparent.');
    if (ALPHA_FORMATS.includes(format) || backgroundMode === 'transparent') args.push('--image-format=png');
    if (format === 'alpha_prores') args.push('--pixel-format=yuva444p10le', '--prores-profile=4444');
    else if (format === 'alpha_vp9') args.push('--pixel-format=yuva420p');
    if (width && height) args.push(`--width=${width}`, `--height=${height}`);
  }
  const scale = Number(item.scale);
  if ([0.25, 0.5, 0.75, 1, 1.5, 2].includes(scale) && scale !== 1) args.push(`--scale=${scale}`);
  { const gl = glFlag(); if (gl && !alphaTest) args.push(`--gl=${gl}`); }
  if (process.env.PASTECUT_BROWSER && !/["\r\n]/.test(process.env.PASTECUT_BROWSER)) args.push(`--browser-executable=${q(process.env.PASTECUT_BROWSER)}`);
  args.push(publicDirArg());
  return { id, format, filename: relative.replace(/\\/g, '/'), abs, isDir, wrap, args };
}
const FRAME_RE = /^element-(\d+)\.png$/;
function frameFiles(dir) { try { return fs.readdirSync(dir).filter((n) => FRAME_RE.test(n)); } catch { return []; } }
/** Wraps Remotion's element-N.png sequence into a MOV with PNG-compressed RGBA frames (alpha kept, bundled ffmpeg has the encoder). */
async function wrapFramesToMov(wrap) {
  const names = frameFiles(wrap.dir);
  if (!names.length) throw new Error('Remotion produced no frames.');
  const nums = names.map((n) => Number(n.match(FRAME_RE)[1]));
  const lens = new Set(names.map((n) => n.match(FRAME_RE)[1].length));
  const pattern = lens.size === 1 ? `element-%0${[...lens][0]}d.png` : 'element-%d.png';
  await ctx.media.ff(['-framerate', String(wrap.fps), '-start_number', String(Math.min(...nums)), '-i', toPosix(path.join(wrap.dir, pattern)), '-c:v', 'png', '-pix_fmt', 'rgba', '-an', toPosix(wrap.out)]);
}
function advanceRenderQueue(queue, total) {
  if (queue.cancelled || queue.cursor >= queue.items.length) return finishRenderQueue();
  const index = queue.cursor++;
  runRenderItem(queue.items[index], index, total, queue);
}
function renderOutputExists(spec) {
  if (spec.isDir) return frameFiles(spec.abs).length > 0;
  return exists(spec.abs);
}
async function completeRenderItem(code, spec, item, queue, total) {
  let finalCode = code;
  if (code === 0 && spec.wrap) {
    renderPostprocessing = 'Packing frames into a MOV…'; emitStatus();
    try { await wrapFramesToMov(spec.wrap); }
    catch (e) { finalCode = 1; log('render', `frames rendered but the MOV could not be made: ${e.message}`, 'err'); }
    finally { renderPostprocessing = false; emitStatus(); }
  }
  if (spec.wrap) { try { fs.rmSync(spec.wrap.dir, { recursive: true, force: true }); } catch { /* temp frames */ } }
  if (finalCode === 0) log('render', `saved renders/${spec.filename}`, 'ok');
  else if (queue) queue.errors.push({ item, error: `Render or post-processing exited with code ${finalCode}` });
  lastRender = { file: spec.filename, ok: finalCode === 0, at: Date.now(), isDir: !!spec.isDir, alphaTest: item.alphaTest === true, format: spec.format };
  sse('renders', {});
  if (queue) {
    if (finalCode === 0) queue.completed++; else if (!queue.cancelled) queue.failed++;
    queue.done++; queue.current = null; emitStatus();
    advanceRenderQueue(queue, total);
  } else emitStatus();
}
function runRenderItem(item, index, total, queue) {
  if (queue && queue.cancelled) { finishRenderQueue(); return; }
  let spec;
  try { spec = makeRenderSpec(item, index); }
  catch (e) { lastRender = { file: String((item && item.composition) || ''), ok: false, error: e.message, at: Date.now() }; if (queue) { queue.failed++; queue.done++; queue.errors.push({ item: item || {}, error: e.message }); emitStatus(); return advanceRenderQueue(queue, total); } throw e; }
  if (queue && item.skipExisting && renderOutputExists(spec)) {
    queue.done++; queue.skipped++; queue.current = null; emitStatus();
    return advanceRenderQueue(queue, total);
  }
  genRegistry();
  const label = queue ? `Batch ${queue.done + 1}/${total}: ${spec.id}` : spec.id;
  startJob('render', remotionCmd(spec.args.join(' ')), {
    onLine: (line, job) => {
      const m = line.match(/(\d+)\/(\d+)/);
      if (m && /render|encod|stitch|frame/i.test(line)) {
        job.progress = { done: Number(m[1]), total: Number(m[2]), label: queue ? `${label} · ${/encod|stitch/i.test(line) ? 'Encoding' : 'Rendering'}` : (/encod|stitch/i.test(line) ? 'Encoding' : 'Rendering') };
        const now = Date.now(); if (!job.lastEmit || now - job.lastEmit > 400) { job.lastEmit = now; emitStatus(); }
        return false;
      }
    },
    onExit: (code) => { completeRenderItem(code, spec, item, queue, total).catch((e) => log('render', e.message, 'err')); },
  });
  if (queue) { queue.current = { composition: spec.id, output: spec.filename }; emitStatus(); }
}
function finishRenderQueue() {
  if (!renderQueue) return;
  const qstate = renderQueue;
  renderQueue = null;
  lastQueue = { completed: qstate.completed, failed: qstate.failed, skipped: qstate.skipped, cancelled: qstate.cancelled, errors: qstate.errors.slice(0, 5).map((e) => `${e.item.composition || '?'}: ${e.error}`), at: Date.now() };
  log('render', qstate.cancelled ? `Queue cancelled: ${qstate.completed} rendered, ${qstate.failed} failed, ${qstate.skipped} skipped.` : `Queue finished: ${qstate.completed} rendered, ${qstate.failed} failed, ${qstate.skipped} skipped.`, qstate.failed ? 'err' : 'ok');
  if (qstate.errors.length) log('render', qstate.errors.map((e) => `${e.item.composition}: ${e.error}`).join(' | '), 'err');
  emitStatus();
}
api['POST /api/render'] = async (req) => {
  if (!hasDeps()) throw new HttpError(400, 'Install dependencies first.');
  const b = await readJson(req);
  if (jobs.render || renderQueue || renderPostprocessing) throw new HttpError(409, 'A render is already running.');
  if (Array.isArray(b.items)) {
    if (!b.items.length) throw new HttpError(400, 'Select at least one composition to render.');
    if (b.items.length > 120) throw new HttpError(400, 'A render queue is limited to 120 outputs at a time.');
    const items = b.items.map((item) => ({ ...item, alphaTest: false, batch: true, folder: b.folder || item.folder || '' }));
    // Validate all ids and dimensions before starting the queue.
    items.forEach((item) => { if (!/^[A-Za-z0-9-]+$/.test(String(item.composition || ''))) throw new HttpError(400, 'A render item has an invalid composition id.'); });
    renderQueue = { items, cursor: 0, done: 0, completed: 0, failed: 0, skipped: 0, current: null, cancelled: false, errors: [] };
    const first = renderQueue.items[0]; renderQueue.cursor = 1;
    runRenderItem(first, 0, items.length, renderQueue);
    return { ok: true, queued: items.length };
  }
  const item = { ...b, alphaTest: false, format: b.format || b.codec, folder: '' };
  runRenderItem(item, 0, 1, null);
  return { ok: true };
};
api['POST /api/cancel'] = async (req) => {
  const { job } = await readJson(req);
  if (!['render', 'install', 'check', 'deepcheck', 'voice-setup'].includes(job)) throw new HttpError(400, 'Unknown job');
  if (job === 'render' && renderQueue) renderQueue.cancelled = true;
  if (jobs[job]) killTree(jobs[job].proc);
  return { ok: true };
};

api['GET /api/status'] = () => status();
api['POST /api/render-test-overlay'] = async (req) => {
  if (!hasDeps()) throw new HttpError(400, 'Install dependencies first.');
  const b = await readJson(req);
  if (jobs.render || renderQueue || renderPostprocessing) throw new HttpError(409, 'A render is already running.');
  const format = ALPHA_FORMATS.includes(b.format) ? b.format : 'png_mov';
  const entry = path.join(PROJECT, ALPHA_TEST_ENTRY);
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  if (!exists(entry) || readText(entry) !== ALPHA_TEST_SOURCE) fs.writeFileSync(entry, ALPHA_TEST_SOURCE);
  runRenderItem({ alphaTest: true, composition: 'PastecutAlphaTest', format, background: 'transparent', folder: 'Test overlays', batch: true, muted: true }, 0, 1, null);
  return { ok: true, format };
};
api['POST /api/alpha-result'] = async (req) => {
  const b = await readJson(req);
  const format = String(b.format || ''), editor = String(b.editor || '');
  if (!ALPHA_FORMATS.includes(format) || !['videopad', 'premiere', 'other'].includes(editor) || !['ok', 'bad', 'clear'].includes(b.result)) throw new HttpError(400, 'Bad alpha result.');
  const cfg = pm.readConfig(); cfg.settings = cfg.settings || {}; cfg.settings.alphaResults = cfg.settings.alphaResults || {};
  if (b.result === 'clear') delete cfg.settings.alphaResults[`${format}|${editor}`]; else cfg.settings.alphaResults[`${format}|${editor}`] = b.result;
  pm.writeConfig(cfg); emitStatus();
  return { ok: true };
};

api['POST /api/open-folder'] = async (req) => {
  const { which } = await readJson(req);
  const target = which === 'renders' ? RENDERS : which === 'test' ? (fs.mkdirSync(path.join(RENDERS, 'Test overlays'), { recursive: true }), path.join(RENDERS, 'Test overlays')) : which === 'zips' ? (fs.mkdirSync(pm.ZIPS, { recursive: true }), pm.ZIPS) : which === 'trash' ? (fs.mkdirSync(pm.TRASH, { recursive: true }), pm.TRASH) : PROJECT;
  openInOs(target);
  return { ok: true };
};

/* ---- projects ---- */
function busyReason() {
  if (renderPostprocessing) return 'A render is still packing its MOV. Wait for it to finish first.';
  for (const n of ['render', 'install', 'check', 'deepcheck', 'voice-setup']) if (jobs[n]) return `${n === 'voice-setup' ? 'The voice setup' : 'A ' + n} is still running. Wait for it to finish or cancel it first.`;
  const v = (ctx.statusHooks.map((h) => { try { return h(); } catch { return {}; } }).find((x) => x.voice) || {}).voice;
  if (v && v.busy) return 'The voice module is busy. Wait for it to finish first.';
  return null;
}
function projectsState() {
  const cfg = pm.readConfig();
  return {
    active: ACTIVE,
    projects: pm.listProjects().map((p) => ({ slug: p.slug, name: p.name, kind: p.kind, width: p.width, height: p.height, fps: p.fps })),
    kinds: Object.fromEntries(Object.entries(pm.KINDS).map(([k, v]) => [k, { label: v.label, width: v.width, height: v.height, fps: v.fps, transparent: v.transparent }])),
    settings: cfg.settings,
    migration: migrationReport && migrationReport.ran ? { problems: migrationReport.problems } : null,
  };
}
async function switchProject(slug) {
  if (!pm.validSlug(slug)) throw new HttpError(400, 'Unknown project');
  pm.dirOf(slug);
  if (slug === ACTIVE) return;
  const busy = busyReason();
  if (busy) throw new HttpError(409, busy);
  const wasRunning = !!jobs.studio;
  await stopStudio();
  setActive(slug);
  pm.writeConfig({ ...pm.readConfig(), active: slug });
  pm.ensureManaged(slug);
  genRegistry();
  for (const f of ctx.projectHooks) { try { f(); } catch (e) { log('projects', 'a module could not follow the project switch: ' + e.message, 'err'); } }
  log('projects', `Switched to project "${pm.readProject(slug).name}"`, 'ok');
  if (hasDeps() && (wasRunning || !jobs.studio)) startStudio().catch((e) => log('studio', e.message, 'err'));
  sse('files', {}); sse('renders', {}); sse('project', {});
  emitStatus();
}

api['GET /api/projects'] = () => projectsState();
api['GET /api/project'] = () => ({ slug: ACTIVE, project: pm.readProject(ACTIVE) });
api['POST /api/project/update'] = async (req) => {
  const { project } = await readJson(req);
  if (!project || typeof project !== 'object') throw new HttpError(400, 'Nothing to save');
  const p = pm.writeProject(ACTIVE, project);
  sse('project', {}); emitStatus();
  return { project: p };
};
api['POST /api/settings'] = async (req) => {
  const b = await readJson(req);
  const cfg = pm.readConfig();
  if (typeof b.deepCheck === 'boolean') cfg.settings.deepCheck = b.deepCheck;
  if (b.previewScale !== undefined) {
    const v = Number(b.previewScale);
    if (!PREVIEW_SCALES.includes(v)) throw new HttpError(400, 'Unknown preview quality.');
    cfg.settings.previewScale = v;
    pm.writeConfig(cfg);
    writePreviewScale(); // the running Studio hot-reloads this file
    emitStatus();
    return { settings: cfg.settings };
  }
  pm.writeConfig(cfg);
  return { settings: cfg.settings };
};
api['POST /api/projects/switch'] = async (req) => {
  const { slug } = await readJson(req);
  await switchProject(String(slug || ''));
  return projectsState();
};
api['POST /api/projects/create'] = async (req) => {
  const b = await readJson(req);
  const slug = pm.createProject({ name: String(b.name || '').trim() || 'New project', kind: b.kind, width: b.width, height: b.height, fps: b.fps, transparent: b.transparent, brand: b.brand, notes: b.notes });
  log('projects', `Created project "${pm.readProject(slug).name}"`, 'ok');
  if (b.open !== false) await switchProject(slug);
  return projectsState();
};
api['POST /api/projects/duplicate'] = async (req) => {
  const { slug, name } = await readJson(req);
  const busy = busyReason();
  if (busy) throw new HttpError(409, busy);
  const next = pm.duplicateProject(String(slug || ACTIVE), name ? String(name) : undefined);
  await switchProject(next);
  return projectsState();
};
api['POST /api/projects/rename'] = async (req) => {
  const { slug, name } = await readJson(req);
  pm.renameProject(String(slug || ''), name);
  sse('project', {}); emitStatus();
  return projectsState();
};
api['POST /api/projects/trash'] = async (req) => {
  const { slug } = await readJson(req);
  const all = pm.listProjects();
  if (all.length < 2) throw new HttpError(400, 'This is your only project. Make another one first.');
  if (!pm.validSlug(slug)) throw new HttpError(400, 'Unknown project');
  const busy = busyReason();
  if (busy) throw new HttpError(409, busy);
  if (slug === ACTIVE) await switchProject(all.find((p) => p.slug !== slug).slug);
  const dest = pm.trashProject(slug);
  log('projects', `Moved "${slug}" to ${path.relative(ROOT, dest)}. Delete that folder to free the space.`, 'ok');
  return projectsState();
};
api['POST /api/projects/export'] = async (req) => {
  const { slug } = await readJson(req);
  const r = pm.exportProject(String(slug || ACTIVE));
  return { ...r, url: '/media/zips/' + encodeURIComponent(r.name) };
};
api['POST /api/projects/import'] = async (req) => {
  const buf = await readBody(req, 600 * 1024 * 1024);
  let slug;
  try { slug = pm.importProject(buf); } catch (e) { throw e.status ? e : new HttpError(400, e.message); }
  log('projects', `Imported project "${pm.readProject(slug).name}"`, 'ok');
  await switchProject(slug);
  return projectsState();
};

/** Checks that Remotion, React and TypeScript can be found from the active project (the shared install). */
api['POST /api/engine/test'] = async () => {
  const rep = { linked: pm.ensureEngineLink(), resolve: {}, tsc: null };
  const pkgs = ['remotion', '@remotion/cli', 'react', 'typescript', '@types/react'];
  for (const p of pkgs) {
    try { require.resolve(p + '/package.json', { paths: [path.join(PROJECT, 'src')] }); rep.resolve[p] = true; } catch { rep.resolve[p] = false; }
  }
  if (hasDeps() && tscScript()) {
    const r = await runJob('check', `node ${q(tscScript())} --noEmit --pretty false -p .`, { timeoutMs: 180000 });
    rep.tsc = r.skipped ? 'skipped' : r.code === 0 ? 'ok' : r.tail.slice(-6).join('\n');
  }
  rep.ok = hasDeps() && Object.values(rep.resolve).every(Boolean) && (rep.tsc === null || rep.tsc === 'ok' || rep.tsc === 'skipped');
  return rep;
};

api['POST /api/upload'] = async (req, res, url) => {
  const raw = url.searchParams.get('name') || '';
  let name = path.basename(raw).replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '');
  const ext = path.extname(name).toLowerCase();
  if (!name || !MEDIA_EXT.has(ext)) throw new HttpError(400, `Files of type "${ext || 'unknown'}" are not allowed`);
  const folder = url.searchParams.get('folder') ? safePublicFolder(url.searchParams.get('folder')) : '';
  if (folder === 'fonts' && !['.ttf','.otf','.woff','.woff2'].includes(ext)) throw new HttpError(400, 'Fonts must be .ttf, .otf, .woff or .woff2');
  if (folder === 'references' && !['.png','.jpg','.jpeg','.gif','.webp','.svg','.mp4','.webm','.mov'].includes(ext)) throw new HttpError(400, 'Reference files must be images or video');
  const dir = path.join(PROJECT, 'public', folder);
  fs.mkdirSync(dir, { recursive: true });
  let final = name, n = 1;
  while (exists(path.join(dir, final))) final = `${path.basename(name, ext)}-${n++}${ext}`;
  const dest = path.join(dir, final);
  const limit = 800 * 1024 * 1024;
  await new Promise((resolve, reject) => {
    let size = 0;
    const out = fs.createWriteStream(dest);
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { out.destroy(); fs.rmSync(dest, { force: true }); reject(new HttpError(413, 'File is over 800 MB')); req.destroy(); }
    });
    req.pipe(out);
    out.on('finish', resolve);
    out.on('error', reject);
    req.on('error', reject);
  });
  if (folder === 'fonts') writeLocalFontLoader();
  log('apply', `uploaded public/${folder ? folder + '/' : ''}${final}`, 'ok');
  sse('files', {});
  return { name: final, path: (folder ? folder + '/' : '') + final, snippet: `staticFile('${folder ? folder + '/' : ''}${final}')` };
};

const HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`, `[::1]:${PORT}`]);

const server = http.createServer(async (req, res) => {
  try {
    // Guards against other websites talking to this local server (DNS rebinding, cross-site POSTs)
    if (!HOSTS.has(req.headers.host)) throw new HttpError(403, 'Bad host');
    const url = new URL(req.url, `http://${req.headers.host}`);
    const isApi = url.pathname.startsWith('/api/');

    if (req.method === 'POST') {
      if (req.headers['x-pastecut'] !== '1') throw new HttpError(403, 'Missing header');
      const origin = req.headers.origin;
      if (origin && !HOSTS.has(origin.replace(/^https?:\/\//, ''))) throw new HttpError(403, 'Bad origin');
    }

    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write('retry: 2000\n\n');
      for (const l of logBuffer.slice(-300)) res.write(`event: log\ndata: ${JSON.stringify(l)}\n\n`);
      res.write(`event: status\ndata: ${JSON.stringify(status())}\n\n`);
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      res.socket && res.socket.setNoDelay(true);
      return;
    }

    if (isApi) {
      const handler = api[`${req.method} ${url.pathname}`];
      if (!handler) throw new HttpError(404, 'Unknown endpoint');
      const result = await handler(req, res, url);
      return json(res, result ?? { ok: true });
    }

    if (url.pathname.startsWith('/renders/')) {
      const rel = decodeURIComponent(url.pathname.slice(9));
      const file = path.resolve(RENDERS, rel);
      if (!rel || rel.includes('\0') || !file.startsWith(path.resolve(RENDERS) + path.sep)) throw new HttpError(403, 'Forbidden');
      return serveFile(req, res, file);
    }

    if (url.pathname.startsWith('/starter-previews/')) {
      const rel = decodeURIComponent(url.pathname.slice('/starter-previews/'.length));
      const base = path.resolve(TRANSITION_LIBRARY, 'previews');
      const file = path.resolve(base, rel);
      if (!rel || rel.includes('\0') || !file.startsWith(base + path.sep)) throw new HttpError(403, 'Forbidden');
      return serveFile(req, res, file);
    }

    if (url.pathname.startsWith('/project-public/')) {
      const rel = decodeURIComponent(url.pathname.slice('/project-public/'.length));
      const base = path.resolve(PROJECT, 'public');
      const file = path.resolve(base, rel);
      if (!rel || rel.includes('\0') || !file.startsWith(base + path.sep)) throw new HttpError(403, 'Forbidden');
      return serveFile(req, res, file);
    }

    // Module media (/media/audio/, /media/lab/, /media/voices/, /media/exports/): resolved inside the registered dir only
    for (const [prefix, dirOrFn] of Object.entries(ctx.mediaDirs)) {
      if (!url.pathname.startsWith(prefix)) continue;
      const dir = typeof dirOrFn === 'function' ? dirOrFn() : dirOrFn;
      const rel = decodeURIComponent(url.pathname.slice(prefix.length));
      const file = path.resolve(dir, rel);
      if (!rel || rel.includes('\0') || !file.startsWith(path.resolve(dir) + path.sep)) throw new HttpError(403, 'Forbidden');
      return serveFile(req, res, file);
    }

    if (url.pathname === '/favicon.ico') return serveFile(req, res, path.join(ROOT, 'pastecut.ico'));
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/') rel = '/index.html';
    if (rel.includes('\0')) throw new HttpError(403, 'Forbidden');
    const webBase = path.resolve(WEB);
    const file = path.resolve(webBase, rel.replace(/^\/+/, ''));
    if (!file.startsWith(webBase + path.sep)) throw new HttpError(403, 'Forbidden');
    return serveFile(req, res, file);
  } catch (e) {
    const status = e.status || 500;
    if (status === 500) console.error(e);
    if (!res.headersSent) json(res, { error: e.message || 'Server error' }, status);
    else res.end();
  }
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`Port ${PORT} is already in use. Is Pastecut already running? Or start with: PORT=3400 node server.js`);
  else console.error(e);
  process.exit(1);
});

/* ---- optional modules: Voice + Export. Never touched unless the user opens those tabs. ---- */
const ctx = {
  api, log, sse, emitStatus, HttpError, readJson, ROOT, ENGINE, LIBRARY: pm.LIBRARY, startJob, jobs, killTree, openInOs, snapshot,
  media: require('./media')(() => ENGINE),
  statusHooks: [], promptHooks: [], onShutdown: [], projectHooks: [], mediaDirs: {},
};
// Modules read the ACTIVE project live (never cache these): they change when the user switches project.
Object.defineProperty(ctx, 'PROJECT', { get: () => PROJECT, enumerable: true });
Object.defineProperty(ctx, 'RENDERS', { get: () => RENDERS, enumerable: true });
Object.defineProperty(ctx, 'ACTIVE', { get: () => ACTIVE, enumerable: true });
ctx.mediaDirs['/media/zips/'] = pm.ZIPS;
let voiceModule = null;
try {
  require('./music')(ctx);
} catch (e) {
  console.error('Optional music library failed to load (Pastecut still works without it):', e);
}
try {
  voiceModule = require('./voice')(ctx);
  require('./exports')(ctx, voiceModule);
} catch (e) {
  // A broken optional module must not stop Pastecut itself from running.
  console.error('Voice/Export module failed to load (Pastecut still works without it):', e);
}
try { require('./sfx')(ctx); }
catch (e) { console.error('Optional SFX module failed to load (Pastecut still works without it):', e); }

function runShutdownHooks() {
  for (const f of ctx.onShutdown) { try { f(); } catch { /* ignore */ } }
}
let closing = false;
function shutdown() {
  if (closing) return;
  closing = true;
  for (const j of Object.values(jobs)) killTree(j.proc, true);
  runShutdownHooks();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGHUP', shutdown); // closing the console window on Windows
process.on('SIGBREAK', shutdown);
process.on('exit', () => { for (const j of Object.values(jobs)) killTree(j.proc, true); runShutdownHooks(); });

server.listen(PORT, '127.0.0.1', () => {
  genRegistry();
  const url = `http://localhost:${PORT}`;
  console.log(`\n  Pastecut is running at ${url}\n  (close this window or press Ctrl+C to stop)\n  Made by altzotify - https://github.com/altzotify-cell\n`);
  if (hasDeps()) {
    startStudio().catch((e) => console.error(e.message));
  } else {
    console.log('  First run: click "Install dependencies" in the app (takes a few minutes).\n');
  }
  if (!process.env.NO_OPEN) openInOs(url);
});
