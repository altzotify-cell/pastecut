'use strict';
/* Views (home page, workspace, guide), the interactive Director-Bot and the Appearance settings
   (style, theme, accent, liquid glass, glass tint). Loaded last: it only adds behaviour around the app. */
(function () {
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const root = document.documentElement;

  const views = { home: $('#homeView'), workspace: $('#projectView'), guide: $('#guideView') };
  const projSel = $('#projSel');
  const homeGrid = $('#homeProjGrid');
  const homeCount = $('#homeProjCount');
  let current = 'home';
  let cameFrom = 'home';          // where "Back" in the guide returns to
  let enterOnNewProject = false;  // set when the user asks for a new / imported project from the home page

  /* ---------------------------------------------------------------- views */
  function show(name, opts = {}) {
    if (!views[name]) return;
    if (name === 'guide' && current !== 'guide') cameFrom = current;
    current = name;
    for (const [k, v] of Object.entries(views)) if (v) v.hidden = k !== name;
    if (name === 'home') renderHomeProjects();
    if (name === 'workspace') window.dispatchEvent(new Event('resize'));
    if (name === 'guide' && opts.section && window.PastecutGuide) window.PastecutGuide.goto(opts.section);
    try { history.replaceState(null, '', name === 'home' ? location.pathname + location.search : '#' + (name === 'guide' ? 'guide' : name)); } catch { /* file:// etc. */ }
    enterOnNewProject = false;
  }
  const openGuide = (section) => { $('#settingsDlg')?.open && $('#settingsDlg').close(); show('guide', { section }); };
  const guideBack = () => show(cameFrom === 'guide' ? 'home' : cameFrom);

  $('#btnBackHome')?.addEventListener('click', () => show('home'));
  $('#btnHomeOpenActive')?.addEventListener('click', () => show('workspace'));
  $('#btnHomeNew')?.addEventListener('click', () => { enterOnNewProject = true; $('#btnProjNew')?.click(); });
  $('#btnHomeImport')?.addEventListener('click', () => { enterOnNewProject = true; $('#pmImport')?.click(); });
  $('#btnHomeGuide')?.addEventListener('click', () => openGuide());
  $('#btnHomeGuide2')?.addEventListener('click', () => openGuide());
  $('#pmGuide')?.addEventListener('click', () => { const m = $('#projMenu'); if (m) m.open = false; openGuide(); });
  $('#btnSettingsGuide')?.addEventListener('click', () => openGuide());
  $('#btnGuideBack')?.addEventListener('click', guideBack);

  document.addEventListener('keydown', (e) => {
    const t = e.target;
    const typing = t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
    const dialogOpen = $$('dialog').some((d) => d.open);
    if (e.key === '?' && !typing && !dialogOpen && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); if (current !== 'guide') openGuide(); else window.PastecutGuide?.focusSearch(); }
    else if (e.key === 'Escape' && current === 'guide' && !dialogOpen && !typing) guideBack();
  });

  /* ---------------------------------------------------------------- home: project cards */
  function renderHomeProjects() {
    if (!homeGrid || !projSel) return;
    const opts = [...projSel.options];
    const active = projSel.value;
    if (homeCount) homeCount.textContent = opts.length ? `${opts.length} project${opts.length === 1 ? '' : 's'}` : '';

    if (!opts.length) {
      const empty = document.createElement('div');
      empty.className = 'home-proj-empty muted';
      empty.textContent = 'No projects loaded yet. Click "+ New project" to start.';
      homeGrid.replaceChildren(empty);
      return;
    }

    const cards = opts.map((opt) => {
      const parts = opt.textContent.split(' · ');
      const title = parts[0] || opt.value;
      const dims = parts[1] || 'blank';
      const isActive = opt.value === active;

      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'home-proj-card' + (isActive ? ' active' : '');
      card.innerHTML = '<div class="hpc-top"><span class="hpc-name"></span>' + (isActive ? '<span class="hpc-active-tag">Active</span>' : '') + '</div><div class="hpc-meta mono small muted"></div>';
      card.querySelector('.hpc-name').textContent = title;
      card.querySelector('.hpc-meta').textContent = `${opt.value} · ${dims}`;
      card.addEventListener('click', () => {
        if (projSel.value !== opt.value) {
          projSel.value = opt.value;
          projSel.dispatchEvent(new Event('change', { bubbles: true }));
        }
        show('workspace');
      });
      return card;
    });
    homeGrid.replaceChildren(...cards);
  }

  if (projSel) {
    let lastCount = projSel.options.length;
    new MutationObserver(() => {
      if (current === 'home') renderHomeProjects();
      // a project the user just created / imported from the home page opens straight away
      if (enterOnNewProject && projSel.options.length > lastCount && current === 'home') show('workspace');
      lastCount = projSel.options.length;
    }).observe(projSel, { childList: true, attributes: true, subtree: true });
    projSel.addEventListener('change', () => { if (current === 'home') renderHomeProjects(); });
  }

  /* status dot on the home page mirrors the workspace one */
  const studioPill = $('#studioPill'), homePill = $('#homeStudioPill');
  if (studioPill && homePill) {
    const sync = () => { homePill.className = studioPill.className.replace('pill', 'status-text'); homePill.textContent = studioPill.textContent; };
    new MutationObserver(sync).observe(studioPill, { childList: true, attributes: true, characterData: true, subtree: true });
    sync();
  }

  /* ---------------------------------------------------------------- Director-Bot (home page background) */
  const botHead = $('#botHead'), botEyes = $('#botEyes'), botClapper = $('#botClapper');
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (botEyes && !reduceMotion) {
    let tx = 0, ty = 0, cx = 0, cy = 0, hx = 0, hy = 0, tiltT = 0, tiltC = 0, running = false;
    window.addEventListener('pointermove', (e) => {
      if (current !== 'home') return;
      const nx = (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
      const ny = (e.clientY / Math.max(1, window.innerHeight)) * 2 - 1;
      tx = nx * 18; ty = ny * 13; tiltT = Math.max(-8, Math.min(2.5, -ny * 5));
      kick();
    }, { passive: true });
    document.addEventListener('pointerleave', () => { tx = ty = tiltT = 0; kick(); });
    function tick() {
      cx += (tx - cx) * 0.1; cy += (ty - cy) * 0.1;
      hx += (tx * 0.35 - hx) * 0.06; hy += (ty * 0.35 - hy) * 0.06;
      tiltC += (tiltT - tiltC) * 0.08;
      if (botHead) botHead.style.transform = `translate(${hx.toFixed(2)}px, ${hy.toFixed(2)}px)`;
      botEyes.style.transform = `translate(${cx.toFixed(2)}px, ${cy.toFixed(2)}px)`;
      if (botClapper) botClapper.style.transform = `rotate(${tiltC.toFixed(2)}deg)`;
      const settled = Math.abs(tx - cx) + Math.abs(ty - cy) + Math.abs(tiltT - tiltC) < 0.02;
      if (settled || current !== 'home' || root.getAttribute('data-shape') === 'sharp' || document.hidden) { running = false; return; }
      requestAnimationFrame(tick);
    }
    function kick() { if (!running && root.getAttribute('data-shape') !== 'sharp') { running = true; requestAnimationFrame(tick); } }
  }

  /* ---------------------------------------------------------------- Appearance */
  const GLASS_LABELS = ['Solid', 'Frosted', 'Matte glass', 'Liquid glass', 'Pure liquid glass'];
  const GLASS_HINTS = [
    'Flat panels, no blur.',
    'A light frosted blur.',
    'Soft blur with a lit rim. The default.',
    'Clear glass that bends what is behind it at the edges.',
    'The clearest glass with the strongest bending and rim light.',
  ];
  const DEFAULTS = { shape: 'round', theme: 'original', accent: '#f0cb45', glass: 2, tint: 'neutral' };
  const dlg = $('#settingsDlg');
  const glassSlider = $('#glassSlider'), glassLabel = $('#glassLevelLabel'), glassHint = $('#glassHint');
  const tintPicker = $('#tintPicker'), accentPicker = $('#accentPicker');
  const FONT_URL = 'https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;600&family=Inter:wght@400;500;600;700&display=swap';

  const hexToRgb = (hex) => { const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || ''); return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null; };
  const contrastInk = (hex) => { const c = hexToRgb(hex); if (!c) return '#1b1600'; return (0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]) / 255 > 0.56 ? '#141206' : '#ffffff'; };

  const load = () => {
    const p = { ...DEFAULTS };
    try {
      p.shape = localStorage.getItem('pastecut.shape') || p.shape;
      p.theme = localStorage.getItem('pastecut.theme') || p.theme;
      p.accent = localStorage.getItem('pastecut.accent') || p.accent;
      const g = localStorage.getItem('pastecut.glass'); if (g !== null) p.glass = Number(g);
      p.tint = localStorage.getItem('pastecut.tint') || p.tint;
    } catch { /* storage blocked: defaults */ }
    return p;
  };
  let prefs = load();

  function applyPrefs() {
    const shape = prefs.shape === 'sharp' ? 'sharp' : 'round';
    const theme = ['original', 'dark', 'light'].includes(prefs.theme) ? prefs.theme : 'original';
    const accent = /^#[0-9a-f]{6}$/i.test(prefs.accent || '') ? prefs.accent : DEFAULTS.accent;
    const glass = Math.max(0, Math.min(4, Number.isFinite(Number(prefs.glass)) ? Math.round(Number(prefs.glass)) : 2));
    const tint = prefs.tint || 'neutral';
    Object.assign(prefs, { shape, theme, accent, glass, tint });

    root.setAttribute('data-shape', shape);
    root.setAttribute('data-theme', theme);
    root.setAttribute('data-glass', String(glass));
    root.style.setProperty('--accent', accent);
    root.style.setProperty('--accent-ink', contrastInk(accent));
    const rgb = hexToRgb(accent); if (rgb) root.style.setProperty('--accent-rgb', rgb.join(', '));

    if (tint === 'neutral') { root.style.removeProperty('--glass-tint-rgb'); root.style.setProperty('--glass-tint-strength', '0'); }
    else { const t = hexToRgb(tint); if (t) { root.style.setProperty('--glass-tint-rgb', t.join(', ')); root.style.setProperty('--glass-tint-strength', theme === 'light' ? '0.16' : '0.2'); } }

    // web fonts only exist in the Rounded style (the Sustainable style never downloads them)
    const fontLink = document.getElementById('webfonts');
    if (shape === 'sharp' && fontLink) fontLink.remove();
    if (shape !== 'sharp' && !fontLink) { const l = document.createElement('link'); l.rel = 'stylesheet'; l.id = 'webfonts'; l.href = FONT_URL; document.head.appendChild(l); }

    $$('#shapeSeg .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.shape === shape));
    const sl = $('#shapeLabel'); if (sl) sl.textContent = shape === 'sharp' ? 'Sustainable' : 'Rounded';
    const sh = $('#shapeHint'); if (sh) sh.textContent = shape === 'sharp'
      ? 'Plain and flat: square corners, solid colours, system fonts, no blur, shadows or animation. Lighter on your GPU and battery. Glass settings are off.'
      : 'Pill-shaped buttons and fields with soft corners.';
    $$('#themeSeg .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.theme === theme));
    $$('.accent-swatch').forEach((s) => s.classList.toggle('active', s.dataset.accent.toLowerCase() === accent.toLowerCase()));
    if (accentPicker) accentPicker.value = accent;
    if (glassSlider) glassSlider.value = String(glass);
    if (glassLabel) glassLabel.textContent = GLASS_LABELS[glass];
    if (glassHint) {
      const supported = !window.pastecutGlass || window.pastecutGlass.supported;
      glassHint.textContent = GLASS_HINTS[glass] + (glass >= 3 && !supported ? ' (This browser cannot bend the backdrop, so you get clear glass without the bending. Chrome or Edge show the full effect.)' : '');
    }
    $$('.tint-swatch').forEach((s) => s.classList.toggle('active', s.dataset.tint.toLowerCase() === tint.toLowerCase()));
    if (tintPicker && /^#[0-9a-f]{6}$/i.test(tint)) tintPicker.value = tint;

    try { for (const k of ['shape', 'theme', 'accent', 'glass', 'tint']) localStorage.setItem('pastecut.' + k, String(prefs[k])); } catch { /* ignore */ }
    if (window.pastecutGlass) window.pastecutGlass.apply({ glass, sharp: shape === 'sharp' });
  }

  const set = (patch) => { Object.assign(prefs, patch); applyPrefs(); };
  $$('#shapeSeg .seg-btn').forEach((b) => b.addEventListener('click', () => set({ shape: b.dataset.shape })));
  $$('#themeSeg .seg-btn').forEach((b) => b.addEventListener('click', () => set({ theme: b.dataset.theme })));
  $$('.accent-swatch').forEach((s) => s.addEventListener('click', () => set({ accent: s.dataset.accent })));
  accentPicker?.addEventListener('input', () => set({ accent: accentPicker.value }));
  $('#accentReset')?.addEventListener('click', () => set({ accent: DEFAULTS.accent }));
  glassSlider?.addEventListener('input', () => set({ glass: Number(glassSlider.value) }));
  $$('.tint-swatch').forEach((s) => s.addEventListener('click', () => set({ tint: s.dataset.tint })));
  tintPicker?.addEventListener('input', () => set({ tint: tintPicker.value }));
  $('#tintReset')?.addEventListener('click', () => set({ tint: 'neutral' }));
  $('#btnPrefsReset')?.addEventListener('click', () => set({ ...DEFAULTS }));

  const openSettings = () => { if (dlg && !dlg.open) dlg.showModal(); };
  $('#btnOpenSettingsHome')?.addEventListener('click', openSettings);
  $('#btnOpenSettings')?.addEventListener('click', openSettings);
  $('#btnOpenSettingsGuide')?.addEventListener('click', openSettings);
  $('#settingsClose')?.addEventListener('click', () => dlg?.close());
  dlg?.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });

  applyPrefs();

  /* ---------------------------------------------------------------- start view (supports #guide / #workspace links) */
  const h = (location.hash || '').replace(/^#/, '');
  if (h.startsWith('guide')) show('guide', { section: h.split('/')[1] });
  else if (h === 'workspace') show('workspace');
  else show('home');
})();
