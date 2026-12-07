'use strict';
/* Shared helpers for editing literals and JSX inside composition files (SFX cues, music). */

function stripComments(src) {
  let out = '', q = null;
  for (let i = 0; i < src.length; i++) {
    const c = src[i], n = src[i + 1];
    if (q) { out += c; if (c === '\\') out += src[++i] ?? ''; else if (c === q) q = null; continue; }
    if (c === '"' || c === "'" || c === '`') { q = c; out += c; continue; }
    if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') i++; out += '\n'; continue; }
    if (c === '/' && n === '*') { i += 2; while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++; i++; continue; }
    out += c;
  }
  return out;
}
function parseLiteral(srcRaw) {
  const src = stripComments(srcRaw); let i = 0;
  const ws = () => { while (/\s/.test(src[i] || '')) i++; };
  const str = () => { const q = src[i++]; let out = ''; while (i < src.length) { const c = src[i++]; if (c === q) return out; if (c === '\\') { const n = src[i++]; out += n === 'n' ? '\n' : n === 't' ? '\t' : n; } else out += c; } throw Error('string'); };
  const value = () => {
    ws(); const c = src[i];
    if (c === '[') { i++; const a = []; for (;;) { ws(); if (src[i] === ']') { i++; return a; } a.push(value()); ws(); if (src[i] === ',') i++; else if (src[i] !== ']') throw Error('array'); } }
    if (c === '{') { i++; const o = {}; for (;;) { ws(); if (src[i] === '}') { i++; return o; } let k; if (src[i] === '"' || src[i] === "'") k = str(); else { const m = src.slice(i).match(/^[$A-Za-z_][$\w]*/); if (!m) throw Error('key'); k = m[0]; i += k.length; } ws(); if (src[i++] !== ':') throw Error('colon'); o[k] = value(); ws(); if (src[i] === ',') i++; else if (src[i] !== '}') throw Error('object'); } }
    if (c === '"' || c === "'") return str();
    const m = src.slice(i).match(/^(true|false|null|-?\d*\.?\d+(?:e[+-]?\d+)?)/i);
    if (m) { i += m[0].length; return m[0] === 'true' ? true : m[0] === 'false' ? false : m[0] === 'null' ? null : Number(m[0]); }
    throw Error('literal');
  };
  const out = value(); ws(); if (i !== src.length) throw Error('trailing'); return out;
}

const hasTag = (src, tag) => new RegExp('<' + tag + '[\\s/>]').test(src.replace(/\/\*[\s\S]*?\*\/|(^|[^:])\/\/.*$/gm, '$1'));

// Put <SfxTrack cues={sfx} /> just inside the root element of the main component (the last `return (<Tag ...>`), add the import if missing.
function insertJsx(src, { tag, jsx, importPath }) {
  if (hasTag(src, tag)) return src;
  const re = /return\s*\(\s*(<[A-Za-z][\w.]*|<>)/g;
  let m, last = null; while ((m = re.exec(src))) last = m;
  if (!last) return null;
  let i = last.index + last[0].length;
  if (last[1] !== '<>') {
    let depth = 0, q = null;
    for (; i < src.length; i++) {
      const ch = src[i];
      if (q) { if (ch === q && src[i - 1] !== '\\') q = null; continue; }
      if (ch === '"' || ch === "'" || ch === '`') { q = ch; continue; }
      if (ch === '{') depth++; else if (ch === '}') depth--;
      else if (ch === '>' && depth === 0) { if (src[i - 1] === '/') return null; i++; break; }
    }
    if (i >= src.length) return null;
  }
  let out = src.slice(0, i) + '\n      ' + jsx + src.slice(i);
  if (!new RegExp('import[^;]*\\b' + tag + '\\b[^;]*from').test(out)) {
    const imps = [...out.matchAll(/^import[\s\S]*?;\s*$/gm)];
    const line = `import {${tag}} from '${importPath}';`;
    if (imps.length) { const e = imps[imps.length - 1]; out = out.slice(0, e.index + e[0].length) + '\n' + line + out.slice(e.index + e[0].length); }
    else out = line + '\n' + out;
  }
  return out;
}
module.exports = { stripComments, parseLiteral, hasTag, insertJsx };
