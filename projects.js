'use strict';
/*
 * Project management for Pastecut (build 6).
 *
 *   Pastecut/engine/          ONE package.json + node_modules shared by every project
 *   Pastecut/library/         shared across projects (voices now; sfx, music, ... in later builds)
 *   Pastecut/projects/<slug>/ one folder per project: src/, public/, renders/, exports/, .history/, project.json
 *   Pastecut/pastecut.json    { active, settings }
 *
 * This file knows about folders and project.json only. server.js decides which project is active.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zip = require('./zip');

const IS_WIN = process.platform === 'win32';

const KINDS = {
  blank: { label: 'Blank', width: 1920, height: 1080, fps: 30, transparent: false, primer: '' },
  motion: { label: 'Motion graphics', width: 1920, height: 1080, fps: 30, transparent: false, primer: 'This is a motion-graphics project: typography, shapes and smooth easing. No voiceover is assumed.' },
  explainer: { label: 'Explainer', width: 1920, height: 1080, fps: 30, transparent: false, primer: 'This is an explainer: one idea per scene, simple diagrams, clear hierarchy. If a voiceover exists, build scenes around its segments.' },
  promo: { label: 'Promo', width: 1920, height: 1080, fps: 30, transparent: false, primer: 'This is a promo: punchy pacing, bold type, brand colors, and a clear call to action in the last seconds.' },
  social: { label: 'Social short (9:16)', width: 1080, height: 1920, fps: 30, transparent: false, primer: 'This is a vertical social short: keep text and logos inside the safe zone (leave about 12% free at the top, 22% at the bottom and 8% at the sides), use large type, and make the first two seconds a hook.' },
  character: { label: 'Character animation', width: 1920, height: 1080, fps: 30, transparent: false, primer: 'This is character animation: build characters as SVG or layered React parts driven by transforms (rotate, translate, scale) from useCurrentFrame(); keep rigs in src/components/ so scenes can reuse them.' },
  overlay: { label: 'Overlay / transition pack', width: 1920, height: 1080, fps: 30, transparent: true, primer: 'This is an overlay or transition pack. Every composition must export meta.transparent = true and must NOT paint a full-frame background: the root element has no background color, and only the graphic itself is drawn.' },
};

const DEFAULT_SETTINGS = { deepCheck: false, previewScale: 1 };

module.exports = function createProjects({ ROOT, log = () => {} }) {
  const ENGINE = path.join(ROOT, 'engine');
  const PROJECTS = path.join(ROOT, 'projects');
  const LIBRARY = path.join(ROOT, 'library');
  const TRASH = path.join(ROOT, 'trash');
  const ZIPS = path.join(ROOT, 'project-zips');
  const TEMPLATE = path.join(ROOT, 'templates', 'project-base');
  const CONFIG = path.join(ROOT, 'pastecut.json');

  const exists = (p) => fs.existsSync(p);
  const readJson = (p, fb) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fb; } };
  const writeJson = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v, null, 2)); };

  /* ---------- config ---------- */
  function readConfig() {
    const c = readJson(CONFIG, {});
    return { active: typeof c.active === 'string' ? c.active : null, settings: { ...DEFAULT_SETTINGS, ...(c.settings || {}) } };
  }
  const writeConfig = (c) => writeJson(CONFIG, c);

  /* ---------- names ---------- */
  const slugify = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'project';
  function uniqueSlug(base, dir = PROJECTS) {
    let s = slugify(base), n = 2;
    while (exists(path.join(dir, s)) || s === 'node_modules') s = `${slugify(base)}-${n++}`;
    return s;
  }
  const validSlug = (s) => typeof s === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(s) && s !== 'node_modules';
  const dirOf = (slug) => {
    if (!validSlug(slug)) throw Object.assign(new Error('Unknown project'), { status: 400 });
    const d = path.join(PROJECTS, slug);
    if (!exists(d)) throw Object.assign(new Error('Unknown project'), { status: 404 });
    return d;
  };

  /* ---------- project.json ---------- */
  const HEX = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
  const clampInt = (v, lo, hi, fb) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fb; };
  const cleanText = (s, n) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, n);

  function cleanBrand(b) {
    b = b && typeof b === 'object' ? b : {};
    const colors = (Array.isArray(b.colors) ? b.colors : []).slice(0, 12)
      .map((c) => ({ name: cleanText(c && c.name, 24).replace(/[^\w -]/g, '').trim(), value: cleanText(c && c.value, 9).trim() }))
      .filter((c) => c.name && HEX.test(c.value));
    const font = (s) => cleanText(s, 60).replace(/[^\w ,'-]/g, '').trim();
    const logo = cleanText(b.logo, 120).replace(/\\/g, '/').replace(/^\/+/, '');
    return {
      colors,
      fonts: { heading: font(b.fonts && b.fonts.heading), body: font(b.fonts && b.fonts.body) },
      logo: logo && !logo.includes('..') && /^[\w./ -]+$/.test(logo) ? logo : '',
      tone: cleanText(b.tone, 400).trim(),
    };
  }
  function cleanProject(p, prev = {}) {
    p = p || {};
    const kind = KINDS[p.kind] ? p.kind : KINDS[prev.kind] ? prev.kind : 'blank';
    const k = KINDS[kind];
    return {
      name: cleanText(p.name ?? prev.name ?? 'Project', 60).trim() || 'Project',
      kind,
      width: clampInt(p.width ?? prev.width, 16, 7680, k.width),
      height: clampInt(p.height ?? prev.height, 16, 7680, k.height),
      fps: clampInt(p.fps ?? prev.fps, 1, 120, k.fps),
      transparent: typeof p.transparent === 'boolean' ? p.transparent : typeof prev.transparent === 'boolean' ? prev.transparent : k.transparent,
      brand: cleanBrand(p.brand ?? prev.brand),
      notes: cleanText(p.notes ?? prev.notes, 1500),
      created: prev.created || p.created || Date.now(),
    };
  }
  const readProject = (slug) => cleanProject(readJson(path.join(dirOf(slug), 'project.json'), {}));
  function writeProject(slug, p) {
    const dir = dirOf(slug);
    const next = cleanProject(p, readJson(path.join(dir, 'project.json'), {}));
    writeJson(path.join(dir, 'project.json'), next);
    writeTheme(dir, next);
    return next;
  }

  function listProjects() {
    if (!exists(PROJECTS)) return [];
    return fs.readdirSync(PROJECTS, { withFileTypes: true })
      .filter((e) => e.isDirectory() && validSlug(e.name) && exists(path.join(PROJECTS, e.name, 'src')))
      .map((e) => {
        const p = cleanProject(readJson(path.join(PROJECTS, e.name, 'project.json'), {}));
        return { slug: e.name, ...p };
      })
      .sort((a, b) => a.created - b.created);
  }

  /* ---------- theme.ts from the brand kit ---------- */
  const camel = (s) => s.replace(/[^A-Za-z0-9]+(.)?/g, (_, c) => (c ? c.toUpperCase() : '')).replace(/^[A-Z]/, (c) => c.toLowerCase()) || 'color';
  function themeTs(p) {
    const colors = {};
    const used = new Set();
    for (const c of p.brand.colors) {
      let k = camel(c.name), n = 2;
      if (/^\d/.test(k)) k = 'c' + k;
      while (used.has(k)) k = camel(c.name) + n++;
      used.add(k); colors[k] = c.value;
    }
    const stack = (f, generic) => (f ? `${JSON.stringify(f)}, ${generic}` : generic);
    return [
      "// AUTO-GENERATED from the project's brand kit (Files tab > Project). Do not edit: it is rewritten when the brand kit changes.",
      'export const theme = {',
      `  colors: ${JSON.stringify(colors, null, 2).replace(/\n/g, '\n  ')} as Record<string, string>,`,
      `  palette: ${JSON.stringify(p.brand.colors.map((c) => c.value))} as string[],`,
      '  fonts: {',
      `    heading: ${JSON.stringify(stack(p.brand.fonts.heading, 'system-ui, sans-serif'))},`,
      `    body: ${JSON.stringify(stack(p.brand.fonts.body, 'system-ui, sans-serif'))},`,
      '  },',
      `  logo: ${JSON.stringify(p.brand.logo || null)} as string | null, // load with staticFile(theme.logo)`,
      `  tone: ${JSON.stringify(p.brand.tone)},`,
      '};',
      '',
    ].join('\n');
  }
  function writeTheme(dir, p) {
    const file = path.join(dir, 'src', 'lib', 'theme.ts');
    const next = themeTs(p);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (!exists(file) || fs.readFileSync(file, 'utf8') !== next) fs.writeFileSync(file, next);
  }

  /** Text for the "PROJECT" block of the LLM primer. */
  function primerBlock(slug) {
    let p;
    try { p = readProject(slug); } catch { return '(no project)'; }
    const k = KINDS[p.kind];
    const lines = [`- Name: ${p.name}${p.kind !== 'blank' ? ` (${k.label})` : ''}`,
      `- Video size: ${p.width}x${p.height} at ${p.fps} fps. Use these in meta unless I ask for something else.`];
    if (p.transparent) lines.push('- Compositions here are transparent overlays: export meta.transparent = true and never paint a full-frame background.');
    if (k.primer) lines.push('- ' + k.primer);
    const b = p.brand;
    if (b.colors.length || b.fonts.heading || b.fonts.body || b.logo || b.tone) {
      lines.push("- Brand kit: import {theme} from '../lib/theme' (generated, do not write it): theme.colors, theme.palette, theme.fonts.heading / .body, theme.logo (a file in public/, use staticFile).");
      if (b.colors.length) lines.push('  Colors: ' + b.colors.map((c) => `${c.name} ${c.value}`).join(', '));
      if (b.fonts.heading || b.fonts.body) lines.push(`  Fonts: heading "${b.fonts.heading || 'system'}", body "${b.fonts.body || 'system'}"`);
      if (b.logo) lines.push('  Logo: public/' + b.logo);
      if (b.tone) lines.push('  Tone: ' + b.tone);
    }
    if (p.notes.trim()) lines.push('- Notes: ' + p.notes.trim().replace(/\n+/g, ' '));
    return lines.join('\n');
  }
  const briefLine = (slug) => {
    try { const p = readProject(slug); return `PROJECT: ${p.name}, ${p.width}x${p.height} at ${p.fps} fps${p.transparent ? ', transparent overlays' : ''}`; } catch { return ''; }
  };

  /* ---------- files every project needs ---------- */
  const TINY_PACKAGE = (slug) => JSON.stringify({ name: 'pastecut-' + slug, version: '1.0.0', private: true, description: 'A Pastecut project. Dependencies live in ../../engine.' }, null, 2) + '\n';
  const MANAGED = ['src/Root.tsx', 'src/index.ts', 'src/lib/layout.ts']; // Pastecut owns these: rewritten when the template changes

  /** Makes sure the files Pastecut manages exist and are current. Safe to call often. */
  function ensureManaged(slug) {
    const dir = dirOf(slug);
    for (const rel of MANAGED) {
      const src = path.join(TEMPLATE, rel), dst = path.join(dir, rel);
      const want = fs.readFileSync(src, 'utf8');
      if (!exists(dst) || fs.readFileSync(dst, 'utf8') !== want) { fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.writeFileSync(dst, want); }
    }
    for (const rel of ['remotion.config.ts', 'tsconfig.json']) {
      const dst = path.join(dir, rel);
      if (!exists(dst)) fs.copyFileSync(path.join(TEMPLATE, rel), dst);
    }
    if (!exists(path.join(dir, 'package.json'))) fs.writeFileSync(path.join(dir, 'package.json'), TINY_PACKAGE(slug));
    for (const d of ['src/compositions', 'src/components', 'src/lib', 'public', 'renders', 'exports']) fs.mkdirSync(path.join(dir, d), { recursive: true });
    const gen = path.join(dir, 'src', 'registry.generated.ts');
    if (!exists(gen)) fs.copyFileSync(path.join(TEMPLATE, 'src', 'registry.generated.ts'), gen);
    const pg = path.join(dir, 'src', 'preview.generated.ts');
    if (!exists(pg)) fs.copyFileSync(path.join(TEMPLATE, 'src', 'preview.generated.ts'), pg);
    const vg = path.join(dir, 'src', 'voice.generated.ts');
    if (!exists(vg)) fs.copyFileSync(path.join(TEMPLATE, 'src', 'voice.generated.ts'), vg);
    const vt = path.join(dir, 'src', 'lib', 'voice.tsx');
    const legacyVoiceHelperHash = 'd470cdff8b3fa59179a68d2382d40b2356217e339625ca71bc54c96cb82732c6';
    const legacyVoiceHelper = exists(vt) && crypto.createHash('sha256').update(fs.readFileSync(vt)).digest('hex') === legacyVoiceHelperHash;
    if (!exists(vt) || legacyVoiceHelper) fs.copyFileSync(path.join(TEMPLATE, 'src', 'lib', 'voice.tsx'), vt);
    const lay = path.join(dir, 'src', 'lib', 'layout.ts');
    if (!exists(lay)) fs.copyFileSync(path.join(TEMPLATE, 'src', 'lib', 'layout.ts'), lay);
    const pronunciation = path.join(dir, 'pronunciation.json');
    if (!exists(pronunciation)) fs.writeFileSync(pronunciation, '{}\n');
    writeTheme(dir, readProject(slug));
  }

  /** Links projects/node_modules -> engine/node_modules so Remotion, tsc and webpack find the shared install. */
  function ensureEngineLink() {
    const target = path.join(ENGINE, 'node_modules');
    const link = path.join(PROJECTS, 'node_modules');
    if (!exists(target)) return { ok: false, reason: 'not installed yet' };
    try {
      let st = null;
      try { st = fs.lstatSync(link); } catch { /* none */ }
      if (st) {
        if (exists(link)) return { ok: true, existing: true };
        fs.rmSync(link, { force: true }); // dangling link
      }
      fs.mkdirSync(PROJECTS, { recursive: true });
      fs.symlinkSync(IS_WIN ? target : path.relative(PROJECTS, target), link, IS_WIN ? 'junction' : 'dir');
      return { ok: true, created: true };
    } catch (e) {
      return { ok: false, reason: e.message };
    }
  }

  /* ---------- create / duplicate / rename / trash ---------- */
  function createProject(opts = {}) {
    const slug = uniqueSlug(opts.name || 'project');
    const dir = path.join(PROJECTS, slug);
    const kind = KINDS[opts.kind] ? opts.kind : 'blank';
    const meta = cleanProject({ ...opts, kind, name: opts.name || 'Project' }, {});
    // size/fps/transparent default to the kind's when the caller did not set them
    for (const k of ['width', 'height', 'fps', 'transparent']) if (opts[k] === undefined || opts[k] === '') meta[k] = KINDS[kind][k];
    fs.cpSync(TEMPLATE, dir, { recursive: true });
    const hello = path.join(dir, 'src', 'compositions', 'Hello.tsx');
    let h = fs.readFileSync(hello, 'utf8');
    h = h.replace(/width:\s*\d+/, `width: ${meta.width}`).replace(/height:\s*\d+/, `height: ${meta.height}`).replace(/fps:\s*\d+/, `fps: ${meta.fps}`);
    if (meta.transparent) h = h.replace(/(durationInFrames:\s*\d+,)/, '$1\n  transparent: true,').replace(/background: 'linear-gradient\([^']*\)',\n\s*/, '');
    fs.writeFileSync(hello, h);
    writeJson(path.join(dir, 'project.json'), meta);
    fs.writeFileSync(path.join(dir, 'package.json'), TINY_PACKAGE(slug));
    ensureManaged(slug);
    return slug;
  }

  function duplicateProject(slug, newName) {
    const src = dirOf(slug);
    const p = readProject(slug);
    const next = uniqueSlug(newName || p.name + ' copy');
    const dst = path.join(PROJECTS, next);
    const skip = new Set(['node_modules', '.history', 'renders', 'exports']);
    fs.cpSync(src, dst, { recursive: true, filter: (s) => !skip.has(path.basename(s)) });
    writeJson(path.join(dst, 'project.json'), { ...p, name: cleanText(newName || p.name + ' copy', 60), created: Date.now() });
    fs.writeFileSync(path.join(dst, 'package.json'), TINY_PACKAGE(next));
    ensureManaged(next);
    return next;
  }

  function renameProject(slug, name) {
    const n = cleanText(name, 60).trim();
    if (!n) throw Object.assign(new Error('Give the project a name.'), { status: 400 });
    return writeProject(slug, { ...readProject(slug), name: n });
  }

  function moveDir(from, to) {
    try { fs.renameSync(from, to); }
    catch (e) {
      if (e.code !== 'EXDEV' && e.code !== 'EPERM' && e.code !== 'EBUSY') throw e;
      fs.cpSync(from, to, { recursive: true });
      fs.rmSync(from, { recursive: true, force: true });
    }
  }
  function trashProject(slug) {
    const dir = dirOf(slug);
    fs.mkdirSync(TRASH, { recursive: true });
    const dest = path.join(TRASH, `${slug}-${new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)}`);
    moveDir(dir, dest);
    return dest;
  }

  /* ---------- zip export / import ---------- */
  function exportProject(slug) {
    const dir = dirOf(slug);
    const skipTop = new Set(['node_modules', '.history', 'renders', 'exports']);
    const buf = zip.zipDir(dir, (rel) => skipTop.has(rel.split('/')[0]), slug + '/');
    fs.mkdirSync(ZIPS, { recursive: true });
    const name = `${slug}-${new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)}.zip`;
    fs.writeFileSync(path.join(ZIPS, name), buf);
    return { name, size: buf.length };
  }
  function importProject(buf) {
    const entries = zip.readZip(buf);
    const clean = [];
    for (const e of entries) {
      const n = e.name.replace(/\\/g, '/');
      if (n.startsWith('/') || /^[A-Za-z]:/.test(n) || n.split('/').some((s) => s === '..')) throw Object.assign(new Error('The zip contains an unsafe path.'), { status: 400 });
      clean.push({ name: n, data: e.data });
    }
    const pj = clean.find((e) => /(^|\/)project\.json$/.test(e.name) && e.name.split('/').length <= 2);
    const root = pj ? pj.name.slice(0, pj.name.length - 'project.json'.length) : (clean.find((e) => /(^|\/)src\/Root\.tsx$/.test(e.name)) || {}).name?.replace(/src\/Root\.tsx$/, '');
    if (root === undefined) throw Object.assign(new Error('This zip is not a Pastecut project (no project.json or src/Root.tsx).'), { status: 400 });
    const meta = pj ? readJsonBuf(pj.data) : {};
    const slug = uniqueSlug(meta.name || root.replace(/\/$/, '') || 'imported');
    const dir = path.join(PROJECTS, slug);
    for (const e of clean) {
      if (!e.name.startsWith(root)) continue;
      const rel = e.name.slice(root.length);
      if (!rel || rel.split('/').some((s) => s === 'node_modules' || s === '.history')) continue;
      const dst = path.join(dir, rel);
      if (!dst.startsWith(dir + path.sep)) continue;
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, e.data);
    }
    if (!exists(path.join(dir, 'project.json'))) writeJson(path.join(dir, 'project.json'), cleanProject({ name: meta.name || slug }));
    fs.writeFileSync(path.join(dir, 'package.json'), TINY_PACKAGE(slug));
    ensureManaged(slug);
    return slug;
  }
  function readJsonBuf(b) { try { return JSON.parse(b.toString('utf8')); } catch { return {}; } }

  /* ---------- migration from build 5 (single project/ folder) ---------- */
  function migrate() {
    const old = path.join(ROOT, 'project');
    const target = path.join(PROJECTS, 'default');
    const report = { ran: false, steps: [], problems: [] };
    if (listProjects().length || !exists(path.join(old, 'src'))) return report;
    report.ran = true;
    const step = (label, fn) => { try { fn(); report.steps.push(label); } catch (e) { report.problems.push(`${label}: ${e.message}`); log('migrate', `${label} failed: ${e.message}`, 'err'); } };
    fs.mkdirSync(PROJECTS, { recursive: true });
    fs.mkdirSync(LIBRARY, { recursive: true });

    step('backup of the old project folder', () => {
      const bk = path.join(ROOT, 'backup-build5');
      if (!exists(bk)) fs.cpSync(old, bk, { recursive: true, filter: (s) => path.basename(s) !== 'node_modules' });
    });
    step('moved node_modules to engine/', () => {
      const nm = path.join(old, 'node_modules');
      if (exists(nm) && !exists(path.join(ENGINE, 'node_modules'))) { fs.mkdirSync(ENGINE, { recursive: true }); moveDir(nm, path.join(ENGINE, 'node_modules')); }
    });
    step('moved package.json to engine/', () => {
      const pk = path.join(old, 'package.json');
      if (exists(pk)) {
        fs.mkdirSync(ENGINE, { recursive: true });
        const j = readJson(pk, null);
        if (j) { j.name = 'pastecut-engine'; j.description = 'Shared Remotion install used by every project in projects/. Pastecut adds packages here.'; writeJson(path.join(ENGINE, 'package.json'), j); }
        const lock = path.join(old, 'package-lock.json');
        if (exists(lock)) fs.copyFileSync(lock, path.join(ENGINE, 'package-lock.json'));
        fs.rmSync(pk, { force: true }); fs.rmSync(lock, { force: true });
      }
    });
    let moved = false;
    step('moved project/ to projects/default/', () => { moveDir(old, target); moved = true; });
    if (!moved) {
      // Could not move (a file was locked, for example). Start from a fresh copy of the old files instead; the original stays untouched.
      step('copied project/ to projects/default/', () => fs.cpSync(old, target, { recursive: true, filter: (s) => path.basename(s) !== 'node_modules' }));
    }
    if (exists(target)) {
      step('wrote project.json', () => {
        const comps = path.join(target, 'src', 'compositions');
        let w = 1920, h = 1080, f = 30;
        try {
          const first = fs.readdirSync(comps).find((n) => /\.(tsx|jsx)$/.test(n) && !n.startsWith('_'));
          const src = first ? fs.readFileSync(path.join(comps, first), 'utf8') : '';
          const at = src.search(/export\s+const\s+meta\b/);
          const ch = at >= 0 ? src.slice(at, at + 600) : '';
          const num = (k) => { const m = ch.match(new RegExp(k + '\\s*:\\s*(\\d+)')); return m ? Number(m[1]) : null; };
          w = num('width') || w; h = num('height') || h; f = num('fps') || f;
        } catch { /* defaults */ }
        writeJson(path.join(target, 'project.json'), cleanProject({ name: 'Default', kind: 'blank', width: w, height: h, fps: f, created: Date.now() }));
      });
      step('refreshed remotion.config.ts', () => fs.copyFileSync(path.join(TEMPLATE, 'remotion.config.ts'), path.join(target, 'remotion.config.ts')));
      step('wrote project package.json', () => fs.writeFileSync(path.join(target, 'package.json'), TINY_PACKAGE('default')));
      const mv = (from, to, label) => step(label, () => {
        if (!exists(from)) return;
        fs.mkdirSync(to, { recursive: true });
        for (const n of fs.readdirSync(from)) { if (n === '.gitkeep') continue; moveDir(path.join(from, n), path.join(to, n)); }
      });
      mv(path.join(ROOT, 'renders'), path.join(target, 'renders'), 'moved renders/');
      mv(path.join(ROOT, 'exports'), path.join(target, 'exports'), 'moved exports/');
      step('moved .history/', () => {
        const h = path.join(ROOT, '.history');
        if (exists(h) && !exists(path.join(target, '.history'))) moveDir(h, path.join(target, '.history'));
      });
      mv(path.join(ROOT, 'voices'), path.join(LIBRARY, 'voices'), 'moved voices/ to library/voices/');
      step('checked project files', () => ensureManaged('default'));
      writeConfig({ ...readConfig(), active: 'default' });
    }
    return report;
  }

  /** First start on a brand-new install: make a default project. */
  function ensureAtLeastOne() {
    if (listProjects().length) return;
    const slug = createProject({ name: 'Default', kind: 'blank' });
    writeConfig({ ...readConfig(), active: slug });
  }

  return {
    ENGINE, PROJECTS, LIBRARY, TRASH, ZIPS, TEMPLATE, KINDS,
    readConfig, writeConfig, listProjects, readProject, writeProject, dirOf, validSlug,
    createProject, duplicateProject, renameProject, trashProject, exportProject, importProject,
    ensureManaged, ensureEngineLink, migrate, ensureAtLeastOne, primerBlock, briefLine, cleanProject,
  };
};
