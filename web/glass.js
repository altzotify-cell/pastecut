'use strict';
/* Liquid Glass refraction engine.

   Real liquid glass bends the picture behind it near its rim, like a thick convex lens. CSS cannot do that, but a
   backdrop-filter that points at an SVG filter can (Chrome, Edge and other Chromium browsers; Firefox and Safari
   ignore it and simply show the plain glass look from style.css).

   For every glass surface we draw a small "displacement map" (a picture where red and green say how far to shift
   each pixel), wrap it in an <feDisplacementMap> filter sized to that surface and hand the filter to the surface
   through the CSS variable --lg-url. Three shifted copies (red, green, blue) give the faint colour fringe that real
   glass has. Maps are cached by size, redrawn when a surface is resized and only used at Liquid (3) and Pure (4).

   Nothing here touches the app: it only reads sizes and writes the --lg-url variable and one data-lg attribute. */
(() => {
  const root = document.documentElement;
  const SURFACES = '.top, .subnav, .card, .home-proj-card, .guide-card, dialog, .sx-card';
  const NS = 'http://www.w3.org/2000/svg';
  const MAX_SURFACES = 60;

  const isChromium = (() => {
    try {
      if (navigator.userAgentData && navigator.userAgentData.brands) return navigator.userAgentData.brands.some((b) => /Chromium|Google Chrome|Microsoft Edge/i.test(b.brand));
    } catch { /* fall through */ }
    return /Chrome\/|Chromium\/|Edg\//.test(navigator.userAgent) && !/Firefox\//.test(navigator.userAgent);
  })();
  window.pastecutGlass = { supported: isChromium };

  let svg = null;
  const mapCache = new Map();    // "w,h,r,b" -> data URL
  const known = new Map();        // element -> { id, key }
  let seq = 0;
  let level = 2, sharp = false;
  let ro = null, mo = null, scheduled = false;

  const active = () => isChromium && !sharp && level >= 3;

  function ensureSvg() {
    if (svg) return svg;
    svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('width', '0'); svg.setAttribute('height', '0');
    svg.setAttribute('aria-hidden', 'true');
    svg.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;pointer-events:none;overflow:hidden';
    svg.appendChild(document.createElementNS(NS, 'defs'));
    document.body.appendChild(svg);
    return svg;
  }

  /* Displacement map for a rounded rectangle w x h (corner radius r, bezel width b), drawn at reduced size.
     Inside the bezel every pixel points inward along the edge normal; the push is strongest at the very edge
     and eases to zero. Outside the bezel there is no push (neutral grey 128,128). */
  function makeMap(w, h, r, b) {
    const key = [w, h, r, b].join(',');
    if (mapCache.has(key)) return mapCache.get(key);
    const k = Math.min(1, 360 / Math.max(w, h));            // map resolution (the filter scales it back up smoothly)
    const W = Math.max(2, Math.round(w * k)), H = Math.max(2, Math.round(h * k));
    const R = Math.min(r * k, W / 2, H / 2), B = Math.max(1, b * k);
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const cx = cv.getContext('2d');
    const img = cx.createImageData(W, H), d = img.data;
    const hx = W / 2, hy = H / 2;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const px = x + 0.5 - hx, py = y + 0.5 - hy;
        const qx = Math.abs(px) - (hx - R), qy = Math.abs(py) - (hy - R);
        const ox = Math.max(qx, 0), oy = Math.max(qy, 0);
        const sdf = Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - R;   // < 0 inside
        const inside = -sdf;                                                 // distance from the edge, inward
        let dx = 0, dy = 0;
        if (inside < B) {
          const t = Math.max(0, inside) / B;                                  // 0 at the edge .. 1 at the bezel's inner side
          const mag = Math.pow(1 - t, 2.3);                                   // convex-lens style falloff
          let nx, ny;                                                         // outward normal
          if (qx > 0 && qy > 0) { const l = Math.hypot(qx, qy) || 1; nx = (qx / l) * Math.sign(px); ny = (qy / l) * Math.sign(py); }
          else if (qx > qy) { nx = Math.sign(px); ny = 0; }
          else { nx = 0; ny = Math.sign(py); }
          dx = -nx * mag; dy = -ny * mag;                                     // inward
        }
        const i = (y * W + x) * 4;
        d[i] = Math.round(128 + dx * 127); d[i + 1] = Math.round(128 + dy * 127); d[i + 2] = 128; d[i + 3] = 255;
      }
    }
    cx.putImageData(img, 0, 0);
    const url = cv.toDataURL('image/png');
    if (mapCache.size > 80) mapCache.delete(mapCache.keys().next().value);
    mapCache.set(key, url);
    return url;
  }

  function filterMarkup(id, w, h, url, scale) {
    const ch = (s, m) => `<feDisplacementMap in="SourceGraphic" in2="map" scale="${s.toFixed(1)}" xChannelSelector="R" yChannelSelector="G" result="d${m}"/>` +
      `<feColorMatrix in="d${m}" type="matrix" values="${m === 'r' ? '1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0' : m === 'g' ? '0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0' : '0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0'}" result="c${m}"/>`;
    return `<filter id="${id}" x="0" y="0" width="${w}" height="${h}" filterUnits="userSpaceOnUse" primitiveUnits="userSpaceOnUse" color-interpolation-filters="sRGB">` +
      `<feImage href="${url}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="none" result="map"/>` +
      ch(scale, 'r') + ch(scale * 0.93, 'g') + ch(scale * 0.86, 'b') +
      `<feBlend in="cr" in2="cg" mode="screen" result="rg"/><feBlend in="rg" in2="cb" mode="screen"/></filter>`;
  }

  function radiusOf(el) {
    const v = parseFloat(getComputedStyle(el).borderTopLeftRadius);
    return Number.isFinite(v) ? v : 0;
  }

  function update(el) {
    const w = Math.round(el.offsetWidth), h = Math.round(el.offsetHeight);
    if (!active() || w < 24 || h < 24) { clear(el); return; }
    const r = Math.min(Math.round(radiusOf(el)), Math.floor(Math.min(w, h) / 2));
    const b = Math.max(8, Math.min(28, Math.round(Math.min(w, h) * 0.3)));
    const strong = level >= 4;
    const scale = b * (strong ? 2.0 : 1.2);
    const key = [w, h, r, b, strong ? 1 : 0].join(',');
    let rec = known.get(el);
    if (rec && rec.key === key) return;
    if (!rec) {
      if (known.size >= MAX_SURFACES) return;
      rec = { id: 'lg' + (++seq), key: '' };
      known.set(el, rec);
    }
    const defs = ensureSvg().firstChild;
    let f = defs.querySelector('#' + rec.id);
    if (f) f.remove();
    const tmp = document.createElementNS(NS, 'svg');
    tmp.innerHTML = filterMarkup(rec.id, w, h, makeMap(w, h, r, b), scale);
    defs.appendChild(tmp.firstChild);
    rec.key = key;
    el.style.setProperty('--lg-url', `url(#${rec.id})`);
    el.setAttribute('data-lg', '');
  }

  function clear(el) {
    const rec = known.get(el);
    if (el.hasAttribute('data-lg')) { el.removeAttribute('data-lg'); el.style.removeProperty('--lg-url'); }
    if (rec) {
      if (svg) { const f = svg.firstChild.querySelector('#' + rec.id); if (f) f.remove(); }
      known.delete(el);
    }
  }

  function scan() {
    scheduled = false;
    if (!ro) return;
    for (const el of document.querySelectorAll(SURFACES)) { if (!el.__lgObserved) { el.__lgObserved = true; ro.observe(el); } }
    for (const el of [...known.keys()]) if (!el.isConnected) { known.delete(el); }
  }
  const scheduleScan = () => { if (!scheduled) { scheduled = true; requestAnimationFrame(scan); } };

  function start() {
    if (ro) return;
    ro = new ResizeObserver((entries) => { for (const e of entries) update(e.target); });
    mo = new MutationObserver(scheduleScan);
    mo.observe(document.body, { childList: true, subtree: true });
    scan();
  }

  function refresh() {
    if (!active()) {
      root.removeAttribute('data-fx');
      for (const el of [...known.keys()]) clear(el);
      return;
    }
    root.setAttribute('data-fx', 'refract');
    start();
    scan();
    for (const el of document.querySelectorAll(SURFACES)) { if (el.__lgObserved) update(el); }
  }

  /* called by ui.js whenever the appearance changes */
  window.pastecutGlass.apply = (opts) => {
    level = Number(opts.glass) || 0; sharp = !!opts.sharp;
    refresh();
  };
  window.addEventListener('resize', () => { if (active()) scheduleScan(); });
})();
