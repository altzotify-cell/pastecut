'use strict';
/* Projects: top-bar switcher, "New project" dialog, the Project card on the Files tab, warnings bar. Loaded after app.js. */

const proj = { list: [], active: null, kinds: {}, settings: {}, detail: null };

async function loadProjects() {
  const r = await api('/api/projects');
  Object.assign(proj, { list: r.projects, active: r.active, kinds: r.kinds, settings: r.settings });
  renderProjBar();
  const dc = $('#deepCheck'); if (dc) dc.checked = !!r.settings.deepCheck;
  let told = false;
  try { told = !!localStorage.getItem('pc_migration_told'); } catch { /* storage blocked: tell again, harmless */ }
  if (r.migration && !told && !loadProjects.told) {
    loadProjects.told = true;
    try { localStorage.setItem('pc_migration_told', '1'); } catch { /* ignore */ }
    toast(r.migration.problems.length ? 'Your old project was moved into projects/default, but ' + r.migration.problems.length + ' step(s) had problems. See the log.' : 'Your project now lives in projects/default. A backup is in backup-build5/.', r.migration.problems.length ? 'err' : 'ok');
  }
}
function renderProjBar() {
  const sel = $('#projSel');
  sel.replaceChildren(...proj.list.map((p) => el('option', { value: p.slug, text: p.name + (p.kind !== 'blank' ? ` · ${p.width}x${p.height}` : '') })));
  sel.value = proj.active;
  $('#pmTrash').disabled = proj.list.length < 2;
}
async function projAction(path, body, okMsg) {
  const r = await api(path, body);
  Object.assign(proj, { list: r.projects, active: r.active, kinds: r.kinds, settings: r.settings });
  renderProjBar();
  if (okMsg) toast(okMsg, 'ok');
  await refresh();
  await loadProjectDetail();
  return r;
}
const curProject = () => proj.list.find((p) => p.slug === proj.active);

$('#projSel').addEventListener('change', (e) => guard(async () => {
  try { await projAction('/api/projects/switch', { slug: e.target.value }, 'Switched project'); }
  catch (err) { e.target.value = proj.active; throw err; }
}));
$('#btnProjNew').addEventListener('click', () => openNewProject());
const closeMenu = () => { $('#projMenu').open = false; };
$('#pmDuplicate').addEventListener('click', () => { closeMenu(); const n = prompt('Name for the copy', curProject().name + ' copy'); if (n) guard(() => projAction('/api/projects/duplicate', { slug: proj.active, name: n }, 'Duplicated (renders are not copied)')); });
$('#pmRename').addEventListener('click', () => { closeMenu(); const n = prompt('New name', curProject().name); if (n) guard(() => projAction('/api/projects/rename', { slug: proj.active, name: n }, 'Renamed')); });
$('#pmExport').addEventListener('click', () => { closeMenu(); guard(async () => {
  const r = await api('/api/projects/export', { slug: proj.active });
  const a = el('a', { href: r.url, download: r.name }); document.body.append(a); a.click(); a.remove();
  toast(`Exported ${r.name} (${fmtSize(r.size)}, without node_modules or renders). It is also in the project-zips folder.`, 'ok');
}); });
$('#pmImport').addEventListener('click', () => { closeMenu(); $('#projZipInput').click(); });
$('#projZipInput').addEventListener('change', (e) => guard(async () => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  const res = await fetch('/api/projects/import', { method: 'POST', headers: { 'x-pastecut': '1' }, body: f });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || 'Import failed');
  Object.assign(proj, { list: j.projects, active: j.active });
  renderProjBar(); await refresh(); await loadProjectDetail();
  toast('Imported and opened', 'ok');
}));
$('#pmFolder').addEventListener('click', () => { closeMenu(); guard(() => api('/api/open-folder', { which: 'project' })); });
$('#pmTrash').addEventListener('click', () => { closeMenu(); if (confirm(`Move "${curProject().name}" to the trash folder? Nothing is deleted; you can move it back by hand.`)) guard(() => projAction('/api/projects/trash', { slug: proj.active }, 'Moved to trash/')); });
document.addEventListener('click', (e) => { const m = $('#projMenu'); if (m.open && !m.contains(e.target)) m.open = false; });

/* ---------- New project dialog ---------- */
function openNewProject() {
  let dlg = $('#newProj');
  if (!dlg) { dlg = el('dialog', { id: 'newProj' }); dlg.style.width = 'min(520px, 92vw)'; document.body.append(dlg); }
  const kinds = Object.entries(proj.kinds);
  const name = el('input', { type: 'text', value: '', placeholder: 'My project', maxlength: '60' });
  const kind = el('select', {}, kinds.map(([k, v]) => el('option', { value: k, text: v.label })));
  const w = el('input', { type: 'number', min: '16', max: '7680' }), h = el('input', { type: 'number', min: '16', max: '7680' }), fps = el('input', { type: 'number', min: '1', max: '120' });
  const tr = el('input', { type: 'checkbox' });
  const sync = () => { const k = proj.kinds[kind.value]; w.value = k.width; h.value = k.height; fps.value = k.fps; tr.checked = !!k.transparent; };
  kind.addEventListener('change', sync); sync();
  const presets = el('div', { class: 'seg' }, [['16:9', 1920, 1080], ['9:16', 1080, 1920], ['1:1', 1080, 1080], ['4:5', 1080, 1350]].map(([t, a, b]) => el('button', { class: 'btn small', type: 'button', text: t, onclick: () => { w.value = a; h.value = b; } })));
  dlg.replaceChildren(
    el('div', { class: 'viewer-head' }, el('b', { text: 'New project' }), el('span', { class: 'grow' }), el('button', { class: 'btn ghost', text: 'Cancel', onclick: () => dlg.close() })),
    el('div', { class: 'dlg-body' },
      el('label', { class: 'field' }, 'Name', name),
      el('label', { class: 'field' }, 'Starting point', kind, el('span', { class: 'muted small', text: 'Only sets size, frame rate and a few lines in the LLM rules. You can make anything in any project.' })),
      el('div', { class: 'field' }, 'Size', presets, el('div', { class: 'grid3' }, el('label', {}, 'Width', w), el('label', {}, 'Height', h), el('label', {}, 'FPS', fps))),
      el('label', { class: 'check' }, tr, ' Transparent overlays (compositions must not paint a background)'),
      el('div', { class: 'row' }, el('button', { class: 'btn primary', text: 'Create and open', onclick: () => guard(async () => {
        await projAction('/api/projects/create', { name: name.value || 'New project', kind: kind.value, width: Number(w.value), height: Number(h.value), fps: Number(fps.value), transparent: tr.checked }, 'Project created');
        dlg.close(); showTab('files');
      }) }))
    )
  );
  dlg.showModal(); name.focus();
}

/* ---------- Project card (Files tab): details, brand kit, checks ---------- */
async function loadProjectDetail() {
  const r = await api('/api/project');
  proj.detail = r.project;
  renderProjCard();
}
function renderProjCard() {
  const box = $('#projCard'); const p = proj.detail;
  if (!box || !p) return;
  const assets = (state.assets || []).filter((a) => /\.(png|jpe?g|svg|webp|gif)$/i.test(a));
  const name = el('input', { type: 'text', value: p.name, maxlength: '60' });
  const kind = el('select', {}, Object.entries(proj.kinds).map(([k, v]) => el('option', { value: k, text: v.label })));
  kind.value = p.kind;
  const w = el('input', { type: 'number', value: p.width }), h = el('input', { type: 'number', value: p.height }), fps = el('input', { type: 'number', value: p.fps });
  const tr = el('input', { type: 'checkbox' }); tr.checked = p.transparent;
  const notes = el('textarea', { rows: '2', placeholder: 'Anything the LLM should always know about this project', maxlength: '1500' }); notes.value = p.notes;
  const colors = p.brand.colors.map((c) => ({ ...c }));
  const colorBox = el('div', { class: 'colors' });
  const drawColors = () => {
    colorBox.replaceChildren(...colors.map((c, i) => {
      const nm = el('input', { type: 'text', value: c.name, class: 'cname', maxlength: '24', 'aria-label': 'Color name' });
      const v = el('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(c.value) ? c.value : '#888888', 'aria-label': 'Color' });
      nm.addEventListener('input', () => { c.name = nm.value; }); v.addEventListener('input', () => { c.value = v.value; });
      return el('div', { class: 'crow' }, v, nm, el('button', { class: 'link', text: 'remove', onclick: () => { colors.splice(i, 1); drawColors(); } }));
    }), el('button', { class: 'link', text: '+ add a color', onclick: () => { colors.push({ name: colors.length ? 'Color ' + (colors.length + 1) : 'Primary', value: '#f0cb45' }); drawColors(); } }));
  };
  drawColors();
  const fh = el('input', { type: 'text', value: p.brand.fonts.heading, placeholder: 'Heading font, e.g. Inter' });
  const fb = el('input', { type: 'text', value: p.brand.fonts.body, placeholder: 'Body font' });
  const logo = el('select', {}, el('option', { value: '', text: '(none)' }), assets.map((a) => el('option', { value: a, text: a })));
  logo.value = assets.includes(p.brand.logo) ? p.brand.logo : '';
  const tone = el('input', { type: 'text', value: p.brand.tone, placeholder: 'Tone, e.g. confident, short sentences', maxlength: '400' });
  const dc = el('input', { type: 'checkbox' }); dc.checked = !!proj.settings.deepCheck;
  dc.addEventListener('change', () => guard(async () => { await api('/api/settings', { deepCheck: dc.checked }); proj.settings.deepCheck = dc.checked; const t = $('#deepCheck'); if (t) t.checked = dc.checked; }));
  const result = el('pre', { class: 'fail-text', hidden: true });

  box.replaceChildren(
    el('h3', { text: 'Project' }),
    el('details', { open: false },
      el('summary', { text: `${p.name} · ${p.width}x${p.height} · ${p.fps} fps` + (p.transparent ? ' · transparent' : '') }),
      el('div', { class: 'proj-form' },
        el('label', { class: 'field' }, 'Name', name),
        el('div', { class: 'grid2' }, el('label', { class: 'field' }, 'Starting point', kind), el('label', { class: 'check' }, tr, ' Transparent overlays')),
        el('div', { class: 'grid3' }, el('label', {}, 'Width', w), el('label', {}, 'Height', h), el('label', {}, 'FPS', fps)),
        el('div', { class: 'muted small', text: 'These go into the LLM rules ("Copy project rules") so it picks the right size.' }),
        el('label', { class: 'field' }, 'Notes for the LLM', notes),
        el('h3', { text: 'Brand kit' }),
        el('div', { class: 'muted small', text: 'The LLM gets these, and src/lib/theme.ts is generated so compositions can import them.' }),
        colorBox,
        el('div', { class: 'grid2' }, el('label', { class: 'field' }, 'Heading font', fh), el('label', { class: 'field' }, 'Body font', fb)),
        el('label', { class: 'field' }, 'Logo (upload images on this tab first)', logo),
        el('label', { class: 'field' }, 'Tone', tone),
        el('div', { class: 'row' }, el('button', { class: 'btn primary', text: 'Save project', onclick: () => guard(async () => {
          await api('/api/project/update', { project: { name: name.value, kind: kind.value, width: Number(w.value), height: Number(h.value), fps: Number(fps.value), transparent: tr.checked, notes: notes.value, brand: { colors, fonts: { heading: fh.value, body: fb.value }, logo: logo.value, tone: tone.value } } });
          toast('Project saved', 'ok'); await loadProjects(); await loadProjectDetail();
        }) }))
      )
    ),
    el('div', { class: 'row' },
      el('label', { class: 'check small', title: 'After every apply, also ask Remotion itself to list the compositions (slower, starts a headless browser)' }, dc, ' Deep check after applying'),
      el('span', { class: 'grow' }),
      el('button', { class: 'btn small', text: 'Check setup', title: 'Tests that Remotion, React and TypeScript are found from this project', onclick: () => guard(async () => {
        result.hidden = false; result.textContent = 'Checking…';
        const r = await api('/api/engine/test', {});
        result.textContent = (r.ok ? 'All good.\n' : 'Problem found.\n') + Object.entries(r.resolve).map(([k, v]) => `${v ? 'found  ' : 'MISSING'} ${k}`).join('\n') + `\nshared install link: ${r.linked.ok ? 'ok' : 'not ok (' + r.linked.reason + ')'}` + (r.tsc && r.tsc !== 'ok' ? '\ntype check: ' + r.tsc : r.tsc === 'ok' ? '\ntype check: ok' : '');
      }) })
    ),
    result
  );
}
tabHooks.files = () => { loadProjectDetail().catch(() => {}); };

/* ---------- warnings bar (duplicate ids the registry had to skip) ---------- */
statusHooks.push((s) => {
  const bar = $('#warnBar'); const w = s.registryWarnings || [];
  bar.hidden = !w.length;
  if (w.length) {
    bar.replaceChildren(el('b', { text: 'Left out of the preview: ' }), w.map((x, i) => el('span', {}, (i ? '; ' : ''), `${x.file.replace('src/compositions/', '')} (id "${x.id}" is also used by ${x.usedBy.replace('src/compositions/', '')})`)), ' ', el('button', { class: 'link', text: 'Open the Files tab', onclick: () => showTab('files') }));
  }
  if (s.project && proj.active && s.project.active !== proj.active) loadProjects().catch(() => {});
});
es.addEventListener('project', () => { loadProjects().catch(() => {}); if (!$('#tab-files').hidden) loadProjectDetail().catch(() => {}); });

loadProjects().then(loadProjectDetail).catch((e) => toast(e.message, 'err'));
