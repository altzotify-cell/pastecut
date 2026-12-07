'use strict';
/*
 * Pastecut front end: the optional Voice and Export tabs.
 * Loaded after app.js and uses its helpers ($, $$, el, api, toast, guard, copy, fmtSize, es, tabHooks, statusHooks).
 * If nobody ever opens these tabs, none of this talks to the server.
 */
(() => {
  const vroot = $('#tab-voice');
  const xroot = $('#tab-export');
  if (!vroot || !xroot) return;

  /* ------------------------------------------------------------------ */
  /* catalogues (from Recap Studio)                                      */
  /* ------------------------------------------------------------------ */
  const ENGINES = [
    ['edge', 'Edge TTS: free, needs internet, 400+ voices'],
    ['kokoro', 'Kokoro: free, local, fast'],
    ['chatterbox', 'Chatterbox: local, voice cloning, best with a GPU'],
    ['pocket', 'Pocket TTS: local, light, voice cloning'],
    ['elevenlabs', 'ElevenLabs: paid API, most expressive'],
    ['minimax', 'MiniMax: paid API'],
  ];
  const EDGE_VOICES = [
    ['en-US-ChristopherNeural', 'Christopher (classic narrator)'], ['en-US-GuyNeural', 'Guy (natural, documentary)'],
    ['en-US-EricNeural', 'Eric (deep, serious)'], ['en-US-JennyNeural', 'Jenny (clear female narrator)'],
    ['en-US-AriaNeural', 'Aria (US female, expressive)'], ['en-US-DavisNeural', 'Davis (US male, warm)'],
    ['en-US-JasonNeural', 'Jason (US male)'], ['en-GB-RyanNeural', 'Ryan (UK male)'], ['en-GB-SoniaNeural', 'Sonia (UK female)'],
    ['en-AU-WilliamNeural', 'William (Australian male)'], ['en-AU-NatashaNeural', 'Natasha (Australian female)'],
  ];
  const KOKORO_VOICES = [
    ['af_heart', 'Heart: US female, warm'], ['af_bella', 'Bella: US female, expressive'], ['af_nicole', 'Nicole: US female, soft'],
    ['af_sarah', 'Sarah: US female, clear'], ['af_aoede', 'Aoede: US female'], ['af_kore', 'Kore: US female'], ['af_alloy', 'Alloy: US female'],
    ['af_nova', 'Nova: US female'], ['af_sky', 'Sky: US female'], ['af_jessica', 'Jessica: US female'], ['af_river', 'River: US female'],
    ['am_michael', 'Michael: US male, narrator'], ['am_fenrir', 'Fenrir: US male, deep'], ['am_puck', 'Puck: US male, lively'],
    ['am_adam', 'Adam: US male'], ['am_echo', 'Echo: US male'], ['am_eric', 'Eric: US male'], ['am_liam', 'Liam: US male'],
    ['am_onyx', 'Onyx: US male'], ['am_santa', 'Santa: US male'],
    ['bf_emma', 'Emma: UK female'], ['bf_isabella', 'Isabella: UK female'], ['bf_alice', 'Alice: UK female'], ['bf_lily', 'Lily: UK female'],
    ['bm_george', 'George: UK male'], ['bm_fable', 'Fable: UK male'], ['bm_lewis', 'Lewis: UK male'], ['bm_daniel', 'Daniel: UK male'],
  ];
  const POCKET_VOICES = ['alba', 'marius', 'javert', 'jean', 'fantine', 'cosette', 'eponine', 'azelma'];
  const CB_VARIANTS = [
    ['turbo', 'Turbo: fast, performs [laugh] style tags'], ['nano', 'Nano: smallest, performs tags'],
    ['english', 'English: original, exaggeration control'], ['multilingual', 'Multilingual: 23 languages'],
  ];
  const CB_LANGS = [['en', 'English'], ['ar', 'Arabic'], ['da', 'Danish'], ['de', 'German'], ['el', 'Greek'], ['es', 'Spanish'], ['fi', 'Finnish'], ['fr', 'French'], ['he', 'Hebrew'],
    ['hi', 'Hindi'], ['it', 'Italian'], ['ja', 'Japanese'], ['ko', 'Korean'], ['ms', 'Malay'], ['nl', 'Dutch'], ['no', 'Norwegian'], ['pl', 'Polish'], ['pt', 'Portuguese'],
    ['ru', 'Russian'], ['sv', 'Swedish'], ['sw', 'Swahili'], ['tr', 'Turkish'], ['zh', 'Chinese']];
  const CB_TAGS = ['laugh', 'chuckle', 'cough', 'sigh', 'gasp', 'groan', 'yawn', 'sniff', 'clearing_throat'];
  const MINIMAX_VOICES = [['male-qn-qingse', 'Male Qingse (calm, clear narrator)'], ['presenter_male', 'Presenter Male (broadcast)'], ['Wise_Woman', 'Wise Woman (mature narrative)'], ['audiobook_male_1', 'Audiobook Male (deep storyteller)']];
  const ELEVEN_MODELS = ['eleven_v3', 'eleven_multilingual_v2', 'eleven_turbo_v2_5', 'eleven_flash_v2_5'];
  const MINIMAX_MODELS = ['speech-2.6-hd', 'speech-2.6-turbo', 'speech-02-hd', 'speech-02-turbo'];
  const SETUP_ROWS = [
    ['edge', 'Edge TTS', '~1 MB'], ['kokoro', 'Kokoro', '~350 MB'], ['pocket', 'Pocket TTS', '~1 GB'], ['whisper', 'Word timing (Whisper)', '~150 MB'],
  ];
  const SETUP_CB = [['nano', 'Chatterbox Nano', '~1 GB'], ['turbo', 'Chatterbox Turbo', '~2 GB'], ['english', 'Chatterbox English', '~3 GB'], ['multilingual', 'Chatterbox Multilingual', '~3 GB']];
  const KEY_LABELS = { ELEVENLABS_API_KEY: 'ElevenLabs', MINIMAX_API_KEY: 'MiniMax', HF_TOKEN: 'Hugging Face (Pocket cloning)' };

  /* ------------------------------------------------------------------ */
  /* state                                                               */
  /* ------------------------------------------------------------------ */
  const V = { st: null, loaded: false, profile: null, segments: [], gap: 0.4, captions: {}, pronunciation: { global: {}, project: {} }, rows: {}, timeline: null, busy: null, setupRunning: false, edge: null, eleven: null, dirty: false, refSig: '', engSig: '' };
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const tts = () => V.profile.tts;
  const common = () => V.profile.common;
  const engineReady = (e) => {
    const en = V.st?.engines || {};
    if (e === 'edge') return !!en.edge;
    if (e === 'kokoro') return !!en.kokoro;
    if (e === 'pocket') return !!en.pocket;
    if (e === 'chatterbox') return (en.chatterbox || []).length > 0;
    if (e === 'elevenlabs') return !!V.st?.keys?.ELEVENLABS_API_KEY?.set;
    if (e === 'minimax') return !!V.st?.keys?.MINIMAX_API_KEY?.set;
    return true;
  };

  let saveTimer = null;
  let chain = Promise.resolve();
  function scheduleSave() {
    V.dirty = true;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => flush().catch((e) => toast(e.message, 'err')), 700);
  }
  function flush() {
    clearTimeout(saveTimer);
    chain = chain.catch(() => {}).then(async () => {
      if (!V.dirty) return;
      V.dirty = false;
      const r = await api('/api/voice/project', {
        profile: V.profile,
        segments: V.segments.map((s) => ({ id: s.id, text: s.text, ...(s.pause_before === undefined ? {} : { pause_before: s.pause_before }), ...(s.captions ? { captions: s.captions } : {}) })),
        gap: V.gap, captions: V.captions,
      });
      applyRows(r.segments, r.timeline);
    });
    return chain;
  }

  /* ------------------------------------------------------------------ */
  /* small control builders                                              */
  /* ------------------------------------------------------------------ */
  function field(label, control, hint, valNode) {
    return el('div', { class: 'v-field' }, el('div', { class: 'lab' }, el('span', { text: label }), valNode || null), control, hint ? el('div', { class: 'v-hint', text: hint }) : null);
  }
  function selectEl(options, cur, onchange) {
    const sel = el('select');
    const list = options.map((o) => (Array.isArray(o) ? o : [o, o]));
    if (cur !== undefined && cur !== null && !list.some((o) => String(o[0]) === String(cur))) list.unshift([cur, String(cur) + ' (current)']);
    for (const [v, t] of list) sel.append(el('option', { value: v, text: t }));
    sel.value = String(cur ?? '');
    sel.addEventListener('change', () => onchange(sel.value));
    return sel;
  }
  function slider(o) {
    const cur = o.get();
    const inp = el('input', { type: 'range', min: Math.min(o.min, cur), max: Math.max(o.max, cur), step: o.step });
    inp.value = cur;
    const val = el('span', { class: 'val' });
    const show = () => { val.textContent = (o.fmt ? o.fmt(+inp.value) : inp.value) + (o.unit || ''); };
    show();
    inp.addEventListener('input', () => { show(); o.set(+inp.value); });
    const reset = el('button', { class: 'link small', text: 'reset', title: 'Back to the default', onclick: () => { inp.value = o.def; show(); o.set(o.def); } });
    return field(o.label, inp, o.hint, el('span', {}, val, ' ', reset));
  }
  const num = (v, d) => (Number.isFinite(Number(v)) && v !== '' ? Number(v) : d);
  function strSlider(key, o) { // "+10%" / "-5Hz" style values
    const parse = () => { const m = String(tts()[key] ?? '').match(/-?\d+(\.\d+)?/); return m ? Number(m[0]) : 0; };
    return slider({ ...o, get: parse, set: (n) => { tts()[key] = (n >= 0 ? '+' : '') + n + o.unit; scheduleSave(); }, fmt: (n) => (n >= 0 ? '+' : '') + n, def: 0 });
  }
  function numSlider(key, o) {
    return slider({ ...o, get: () => num(tts()[key], o.def), set: (n) => { tts()[key] = n; scheduleSave(); } });
  }
  function textField(key, label, o = {}) {
    const inp = el('input', { type: o.number ? 'number' : 'text', placeholder: o.placeholder || '', value: tts()[key] ?? '', spellcheck: 'false' });
    if (o.list) inp.setAttribute('list', o.list);
    inp.addEventListener('input', () => { tts()[key] = o.number ? (inp.value === '' ? 0 : Number(inp.value)) : inp.value; scheduleSave(); });
    return field(label, inp, o.hint);
  }
  function selField(key, label, options, o = {}) {
    return field(label, selectEl(options, tts()[key], (v) => { tts()[key] = v; scheduleSave(); if (o.rebuild) buildEngineControls(); }), o.hint);
  }
  function checkField(label, get, set, hint) {
    const c = el('input', { type: 'checkbox' });
    c.checked = !!get();
    c.addEventListener('change', () => { set(c.checked); scheduleSave(); });
    return el('div', { class: 'v-field' }, el('label', { class: 'check' }, c, label), hint ? el('div', { class: 'v-hint', text: hint }) : null);
  }
  const tune = (title, ...kids) => el('details', { class: 'v-tune' }, el('summary', { text: title }), ...kids);
  const note = (text) => el('div', { class: 'v-note', text });
  const alertBox = (text, kind = '') => el('div', { class: 'v-alert ' + kind, text });
  const refNames = () => (V.st?.refs || []).map((r) => r.name);

  /* ------------------------------------------------------------------ */
  /* per-engine controls                                                 */
  /* ------------------------------------------------------------------ */
  function voiceSelectWithAll() {
    const t = tts();
    let options;
    if (V.edge) {
      const groups = {};
      for (const v of V.edge) (groups[v.locale || 'other'] ||= []).push(v);
      const sel = el('select');
      if (!V.edge.some((v) => v.id === t.edge_voice)) sel.append(el('option', { value: t.edge_voice, text: t.edge_voice + ' (current)' }));
      for (const [loc, vs] of Object.entries(groups)) {
        const g = el('optgroup', { label: loc });
        for (const v of vs) g.append(el('option', { value: v.id, text: `${(v.name || v.id).replace(/^Microsoft /, '').replace(/ Online \(Natural\).*/, '')} · ${v.gender || ''}${v.tags?.length ? ' · ' + v.tags.slice(0, 3).join(', ') : ''}` }));
        sel.append(g);
      }
      sel.value = t.edge_voice;
      sel.addEventListener('change', () => { t.edge_voice = sel.value; scheduleSave(); });
      options = sel;
    } else options = selectEl(EDGE_VOICES, t.edge_voice, (v) => { t.edge_voice = v; scheduleSave(); });
    const btn = el('button', { class: 'btn', text: V.edge ? 'Reload list' : 'Load all voices', title: 'Fetches every Edge voice (needs Edge TTS installed and internet)', onclick: () => guard(async () => {
      btn.disabled = true;
      try { const r = await api('/api/voice/edge-voices' + (V.edge ? '?refresh=1' : '')); V.edge = r.voices; toast(`${r.voices.length} voices loaded`, 'ok'); buildEngineControls(); }
      finally { btn.disabled = false; }
    }) });
    return field('Voice', el('div', { class: 'v-inline' }, options, btn), 'Short list by default. "Load all voices" adds every language.');
  }

  function pocketVoiceField() {
    const t = tts();
    const refs = refNames();
    const builtin = POCKET_VOICES;
    const known = new Set([...builtin, ...refs]);
    const isCustom = t.pocket_voice && !known.has(t.pocket_voice);
    const opts = [...builtin.map((v) => [v, v + ' (built-in)']), ...refs.map((r) => [r, r + ' (my clip)']), ['__custom', 'Custom path or hf:// link…']];
    const txt = el('input', { type: 'text', placeholder: 'hf://… or full path to a wav', value: isCustom ? t.pocket_voice : '', spellcheck: 'false' });
    txt.hidden = !isCustom;
    txt.style.marginTop = '6px';
    const sel = selectEl(opts, isCustom ? '__custom' : t.pocket_voice, (v) => {
      if (v === '__custom') { txt.hidden = false; txt.focus(); } else { txt.hidden = true; t.pocket_voice = v; scheduleSave(); }
    });
    txt.addEventListener('input', () => { t.pocket_voice = txt.value.trim() || 'alba'; scheduleSave(); });
    return field('Voice', el('div', {}, sel, txt), 'A built-in voice, one of your clips (below), or a custom path. Cloning needs a free Hugging Face token (Setup).');
  }

  function elevenVoiceField() {
    const t = tts();
    const id = el('input', { type: 'text', value: t.elevenlabs_voice_id, placeholder: 'voice id', spellcheck: 'false' });
    id.addEventListener('input', () => { t.elevenlabs_voice_id = id.value.trim(); scheduleSave(); });
    const btn = el('button', { class: 'btn', text: 'Fetch my voices', onclick: () => guard(async () => {
      btn.disabled = true;
      try { const r = await api('/api/voice/eleven-voices', {}); V.eleven = r.voices; buildEngineControls(); toast(`${r.voices.length} voices`, 'ok'); }
      finally { btn.disabled = false; }
    }) });
    const kids = [el('div', { class: 'v-inline' }, id, btn)];
    if (V.eleven) {
      const sel = selectEl([['', 'Pick one of your voices…'], ...V.eleven.map((v) => [v.id, `${v.name}${v.info ? ' · ' + v.info : ''}`])], V.eleven.some((v) => v.id === t.elevenlabs_voice_id) ? t.elevenlabs_voice_id : '', (v) => { if (v) { t.elevenlabs_voice_id = v; id.value = v; scheduleSave(); } });
      sel.style.marginTop = '6px';
      kids.push(sel);
    }
    return field('Voice ID', el('div', {}, ...kids), 'Needs an ElevenLabs key (Setup > API keys).');
  }

  function datalist(id, items) {
    return el('datalist', { id }, items.map((v) => el('option', { value: v })));
  }

  function engineControls(engine) {
    const t = tts();
    const box = [];
    if (engine === 'edge') {
      box.push(voiceSelectWithAll());
      box.push(strSlider('edge_rate', { label: 'Rate', min: -50, max: 100, step: 5, unit: '%', hint: 'Positive is faster.' }));
      box.push(tune('Fine-tuning',
        strSlider('edge_pitch', { label: 'Pitch', min: -50, max: 50, step: 2, unit: 'Hz' }),
        strSlider('edge_volume', { label: 'Volume', min: -50, max: 50, step: 5, unit: '%' })));
      box.push(note('Free Microsoft voices through the edge-tts package. Needs an internet connection. Audio tags are stripped; [pause] works.'));
    } else if (engine === 'kokoro') {
      box.push(selField('kokoro_voice', 'Voice', KOKORO_VOICES));
      box.push(numSlider('kokoro_speed', { label: 'Speed', min: 0.6, max: 1.6, step: 0.05, def: 1, unit: '×', hint: '1.0 is normal, 1.15 is brisker.' }));
      box.push(tune('Fine-tuning',
        selField('kokoro_voice2', 'Blend in a second voice', [['', 'none'], ...KOKORO_VOICES], { hint: 'Mixes two voices into a new one.' }),
        numSlider('kokoro_mix', { label: 'How much of voice 2', min: 0, max: 100, step: 5, def: 0, unit: '%', hint: '0 is off. 30 to 50 gives an in-between voice.' }),
        numSlider('kokoro_sentence_pause', { label: 'Pause after a sentence', min: 0, max: 1, step: 0.05, def: 0.25, unit: ' s', hint: 'Lower sounds more conversational.' }),
        numSlider('kokoro_clause_pause', { label: 'Pause after a comma', min: 0, max: 0.6, step: 0.05, def: 0.1, unit: ' s' })));
      box.push(note('Runs on your PC. The first install downloads the ~350 MB model once. Audio tags are stripped; [pause] and [long pause] work.'));
    } else if (engine === 'chatterbox') {
      const variants = V.st?.engines?.chatterbox || [];
      box.push(selField('chatterbox_variant', 'Model', CB_VARIANTS.map(([v, l]) => [v, l + (variants.includes(v) ? '' : ' (not installed)')]), { rebuild: true }));
      if (t.chatterbox_variant === 'multilingual') box.push(selField('chatterbox_language', 'Language', CB_LANGS));
      box.push(selField('chatterbox_voice', 'Reference voice', [['', 'Built-in voice'], ...refNames()], { hint: 'Clone a voice from a clean 5 to 15 s clip (upload one below). Blank is the built-in voice.' }));
      box.push(numSlider('chatterbox_speed', { label: 'Speed', min: 0.6, max: 1.6, step: 0.05, def: 1, unit: '×' }));
      const fine = [];
      if (['english', 'multilingual'].includes(t.chatterbox_variant)) {
        fine.push(numSlider('chatterbox_exaggeration', { label: 'Exaggeration', min: 0, max: 2, step: 0.05, def: 0.5, hint: '0.25 flat, 0.5 normal, 1+ dramatic.' }));
        fine.push(numSlider('chatterbox_cfg_weight', { label: 'Pacing (CFG)', min: 0, max: 1, step: 0.05, def: 0.5, hint: 'Lower is slower and more deliberate.' }));
      }
      fine.push(numSlider('chatterbox_temperature', { label: 'Variation (temperature)', min: 0.1, max: 1.5, step: 0.05, def: 0.8 }));
      fine.push(numSlider('chatterbox_sentence_pause', { label: 'Pause between sentences', min: 0, max: 1.5, step: 0.05, def: 0.25, unit: ' s' }));
      fine.push(textField('chatterbox_seed', 'Seed', { number: true, hint: '0 is random. A fixed number repeats the same take.' }));
      fine.push(selField('chatterbox_device', 'Device', ['auto', 'cuda', 'mps', 'cpu']));
      fine.push(textField('chatterbox_repetition_penalty', 'Repetition penalty', { placeholder: 'auto', hint: 'Leave blank unless you know you need it.' }));
      fine.push(textField('chatterbox_top_p', 'Top-p', { placeholder: 'auto' }));
      fine.push(textField('chatterbox_top_k', 'Top-k', { placeholder: 'auto' }));
      box.push(tune('Fine-tuning', ...fine));
      box.push(note('Runs on your PC (an NVIDIA GPU is strongly recommended). Nano and Turbo perform tags written in the script: ' + CB_TAGS.map((x) => '[' + x + ']').join(' ') + '. [pause] works on every model. Output carries Resemble AI\'s inaudible watermark.'));
    } else if (engine === 'pocket') {
      box.push(pocketVoiceField());
      box.push(numSlider('pocket_speed', { label: 'Speed', min: 0.6, max: 1.6, step: 0.05, def: 1, unit: '×' }));
      box.push(tune('Fine-tuning',
        numSlider('pocket_temperature', { label: 'Variation (temperature)', min: 0.1, max: 1.5, step: 0.05, def: 0.7 }),
        numSlider('pocket_lsd_steps', { label: 'Quality steps', min: 1, max: 8, step: 1, def: 1, hint: '1 is fast, 3 to 5 is cleaner.' }),
        numSlider('pocket_eos_threshold', { label: 'Stop sensitivity', min: -8, max: 0, step: 0.5, def: -4, hint: '-4 is the default. Higher ends sooner.' }),
        numSlider('pocket_sentence_pause', { label: 'Pause between sentences', min: 0, max: 1.5, step: 0.05, def: 0.25, unit: ' s' })));
      box.push(note('Tiny model that runs faster than real time on a normal CPU. English only, tags are stripped, [pause] works.'));
    } else if (engine === 'elevenlabs') {
      box.push(elevenVoiceField());
      box.push(textField('elevenlabs_model', 'Model', { list: 'dlEleven', hint: 'eleven_v3 understands tags like [excited] and works best with stability 0, 0.5 or 1.' }));
      box.push(datalist('dlEleven', ELEVEN_MODELS));
      box.push(numSlider('elevenlabs_stability', { label: 'Stability', min: 0, max: 1, step: 0.05, def: 0.5, hint: 'Lower is more expressive, higher is steadier.' }));
      box.push(tune('Fine-tuning',
        numSlider('elevenlabs_similarity', { label: 'Similarity', min: 0, max: 1, step: 0.05, def: 0.75 }),
        numSlider('elevenlabs_style', { label: 'Style exaggeration', min: 0, max: 1, step: 0.05, def: 0 }),
        numSlider('elevenlabs_speed', { label: 'Speed', min: 0.7, max: 1.2, step: 0.05, def: 1, unit: '×' }),
        checkField('Speaker boost', () => t.elevenlabs_speaker_boost, (v) => { t.elevenlabs_speaker_boost = v; })));
      box.push(note('Paid service (a free tier exists with a monthly character limit). Paste one or several keys under Setup > API keys; Pastecut switches to the next key when one runs out.'));
    } else if (engine === 'minimax') {
      box.push(textField('minimax_voice', 'Voice id', { list: 'dlMiniVoice', hint: 'Pick one or type any MiniMax voice id.' }));
      box.push(datalist('dlMiniVoice', MINIMAX_VOICES.map((v) => v[0])));
      box.push(note('Suggestions: ' + MINIMAX_VOICES.map((v) => `${v[0]} (${v[1].replace(/^.*\(|\)$/g, '')})`).join(', ')));
      box.push(textField('minimax_model', 'Model', { list: 'dlMiniModel' }));
      box.push(datalist('dlMiniModel', MINIMAX_MODELS));
      box.push(numSlider('minimax_speed', { label: 'Speed', min: 0.5, max: 2, step: 0.05, def: 1, unit: '×' }));
      box.push(tune('Fine-tuning',
        numSlider('minimax_vol', { label: 'Volume', min: 0.1, max: 10, step: 0.1, def: 1 }),
        numSlider('minimax_pitch', { label: 'Pitch', min: -12, max: 12, step: 1, def: 0 })));
      box.push(note('Paid service. Add your key under Setup > API keys.'));
    }
    if (!engineReady(engine)) {
      const msg = engine === 'elevenlabs' || engine === 'minimax' ? 'No API key yet. Add one in Setup > API keys.' : 'Not installed yet. Tick it in the Setup card above and click Install.';
      box.unshift(alertBox(msg));
    }
    return box;
  }

  function commonControls() {
    const c = common();
    return [
      checkField('Level every clip to the same loudness', () => c.normalize, (v) => { c.normalize = v; }),
      slider({ label: 'Silence at the start', min: 0, max: 2, step: 0.05, def: 0, unit: ' s', get: () => c.lead, set: (n) => { c.lead = n; scheduleSave(); } }),
      slider({ label: 'Silence at the end', min: 0, max: 2, step: 0.05, def: 0.15, unit: ' s', get: () => c.tail, set: (n) => { c.tail = n; scheduleSave(); } }),
      field('Audio tags in the script', selectEl([['perform', 'Perform them (when the engine can), strip the rest'], ['strip', 'Strip all tags']], c.tag_mode, (v) => { c.tag_mode = v; scheduleSave(); }), '[pause] and [long pause] always become silence.'),
      field('File format', selectEl([['wav', 'WAV (exact length, best for editors)'], ['mp3', 'MP3 (smaller)']], c.format, (v) => { c.format = v; scheduleSave(); })),
      field('Word timing (for captions)', selectEl([['auto', 'Automatic: engine, then Whisper, then an even estimate'], ['even', 'Even estimate only (fast)']], c.timing, (v) => { c.timing = v; scheduleSave(); })),
      field('Whisper model', selectEl([['tiny', 'tiny (fastest)'], ['base', 'base'], ['small', 'small (most accurate)']], c.whisper_model, (v) => { c.whisper_model = v; scheduleSave(); })),
      field('Language code for Whisper', el('input', { type: 'text', value: c.language, maxlength: 3, placeholder: 'blank = detect', onchange: (e) => { c.language = e.target.value.trim().toLowerCase(); scheduleSave(); } })),
    ];
  }

  /* ------------------------------------------------------------------ */
  /* cards                                                               */
  /* ------------------------------------------------------------------ */
  const el$ = {}; // named containers

  function setupCard() {
    const st = V.st;
    const py = st.python;
    const en = st.engines || {};
    const kids = [];
    kids.push(py
      ? alertBox(`Python ${py.version} found.`, 'good')
      : alertBox('Python 3.10 or newer was not found. Install it from python.org (tick "Add python.exe to PATH"), then restart Pastecut. Chatterbox needs Python 3.11 or 3.10.', 'bad'));
    if (!st.ffmpeg) kids.push(alertBox('ffmpeg was not found. Click "Install dependencies" at the top first: Pastecut uses the one that comes with Remotion.', 'bad'));
    kids.push(el('p', { class: 'hint', text: 'Pick what you want. Everything is optional and installs into Pastecut\'s own folder (venvs/ and models/), nothing else on your PC is touched.' }));
    const boxes = {};
    const row = (id, label, size, installed) => {
      const c = el('input', { type: 'checkbox' });
      c.disabled = V.setupRunning;
      boxes[id] = c;
      return el('label', {}, c, el('span', { text: label }), el('span', { class: 'sz', text: size }), installed ? el('span', { class: 'ok', text: '✓ installed' }) : null);
    };
    const cbInstalled = en.chatterbox || [];
    const grid = el('div', { class: 'v-engines' },
      SETUP_ROWS.map(([id, l, s]) => row(id, l, s, !!en[id])),
      SETUP_CB.map(([id, l, s]) => row('cb:' + id, l, s, cbInstalled.includes(id))));
    kids.push(grid);
    const gpu = selectEl([['auto', 'Detect my GPU'], ['yes', 'I have an NVIDIA GPU'], ['no', 'CPU only']], 'auto', () => {});
    kids.push(field('GPU (Chatterbox only)', gpu));
    const install = el('button', { class: 'btn primary', text: V.setupRunning ? 'Installing…' : 'Install selected', disabled: V.setupRunning || !py });
    install.addEventListener('click', () => guard(async () => {
      const engines = [], variants = [];
      for (const [k, c] of Object.entries(boxes)) {
        if (!c.checked) continue;
        if (k.startsWith('cb:')) variants.push(k.slice(3)); else engines.push(k);
      }
      if (variants.length) engines.push('chatterbox');
      if (!engines.length) return toast('Tick at least one thing to install', 'err');
      $('#logs').classList.remove('collapsed');
      await api('/api/voice/setup', { engines, variants, gpu: gpu.value });
      toast('Installing. Progress is in the log below; big models take a while.', 'ok');
    }));
    const cancel = el('button', { class: 'btn ghost', text: 'Cancel install', hidden: !V.setupRunning, onclick: () => guard(() => api('/api/cancel', { job: 'voice-setup' })) });
    kids.push(el('div', { class: 'row' }, install, cancel));
    return el('details', { class: 'card', open: !engineReady('edge') && !engineReady('kokoro') && !engineReady('pocket') && !engineReady('chatterbox') || V.setupRunning }, el('summary', { class: 'h3sum', text: 'Setup: engines' }), ...kids);
  }

  function keysCard() {
    const keys = V.st.keys || {};
    const rows = Object.keys(KEY_LABELS).map((name) => {
      const k = keys[name] || { set: false, count: 0 };
      const inp = el('input', { type: 'password', placeholder: k.set ? 'paste a new value to replace' : 'paste your key (several allowed, comma-separated)', autocomplete: 'off', spellcheck: 'false' });
      const save = el('button', { class: 'btn', text: 'Save', onclick: () => guard(async () => {
        if (!inp.value.trim()) return toast('Paste a key first', 'err');
        await api('/api/voice/keys', { name, value: inp.value.trim() });
        inp.value = ''; toast(KEY_LABELS[name] + ' key saved', 'ok'); await reloadState();
      }) });
      const rm = k.set ? el('button', { class: 'btn ghost', text: 'Remove', onclick: () => guard(async () => { await api('/api/voice/keys', { name, value: '' }); await reloadState(); }) }) : null;
      return field(KEY_LABELS[name] + (k.set ? `: set (${k.count} key${k.count === 1 ? '' : 's'})` : ': not set'), el('div', { class: 'v-inline' }, inp, save, rm));
    });
    return el('details', { class: 'card' }, el('summary', { class: 'h3sum', text: 'API keys (optional, paid engines)' }),
      el('p', { class: 'hint', text: 'Keys are saved in keys.env next to server.js on your PC and are never shown again or sent to the browser. ElevenLabs and MiniMax are paid (ElevenLabs has a small free tier). Everything else here is free.' }), ...rows);
  }

  function buildEngineControls() {
    if (!el$.engineBox) return;
    el$.engineBox.replaceChildren(...engineControls(V.profile.engine));
  }

  function voiceCard() {
    const sel = el('select');
    for (const [v, l] of ENGINES) sel.append(el('option', { value: v, text: l }));
    sel.value = V.profile.engine;
    if (!ENGINES.some((e) => e[0] === sel.value)) sel.value = 'edge';
    sel.addEventListener('change', () => { V.profile.engine = sel.value; scheduleSave(); buildEngineControls(); });
    el$.engineSel = sel;
    el$.engineBox = el('div');
    buildEngineControls();
    return el('div', { class: 'card' }, el('h3', { text: 'Voice' }), field('Engine', sel), el$.engineBox,
      el('details', { class: 'v-tune' }, el('summary', { text: 'Output and timing options' }), ...commonControls()));
  }

  function refsCard() {
    const list = el('div', { class: 'list' });
    el$.refList = list;
    const dz = el('div', { class: 'drop' }, 'Drop a voice clip here (wav, mp3, m4a, flac, ogg)', el('br'), el('button', { class: 'link', text: 'or choose files', onclick: () => input.click() }));
    const input = el('input', { type: 'file', multiple: true, hidden: true, accept: '.wav,.mp3,.m4a,.flac,.ogg' });
    const up = async (files) => {
      for (const f of files) {
        await guard(async () => {
          const r = await fetch('/api/voice/ref-upload?name=' + encodeURIComponent(f.name), { method: 'POST', headers: { 'x-pastecut': '1' }, body: f });
          const j = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(j.error || r.statusText);
          toast(`Saved ${j.name}. ${j.note || ''}`, 'ok');
        });
      }
      await reloadState();
    };
    ['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('over'); }));
    dz.addEventListener('drop', (e) => up([...e.dataTransfer.files]));
    input.addEventListener('change', () => { up([...input.files]); input.value = ''; });
    renderRefs();
    return el('details', { class: 'card' }, el('summary', { class: 'h3sum', text: 'My reference voices (cloning)' }),
      el('p', { class: 'hint', text: 'A clean recording of one person, 5 to 15 seconds, no music. Chatterbox and Pocket TTS can speak in that voice. Pick it in the Voice card above.' }), dz, input, list);
  }
  function renderRefs() {
    if (!el$.refList) return;
    const refs = V.st.refs || [];
    el$.refList.replaceChildren(...(refs.length ? refs.map((r) => el('div', { class: 'v-ref' },
      el('span', { class: 'name', text: r.name, title: r.name }),
      el('span', { class: 'muted small', text: fmtSize(r.size) }),
      el('audio', { controls: true, preload: 'none', src: '/media/voices/' + encodeURIComponent(r.name) }),
      el('button', { class: 'link', text: 'delete', onclick: () => { if (confirm('Delete ' + r.name + '?')) guard(async () => { await api('/api/voice/ref-delete', { name: r.name }); await reloadState(); }); } }))) : [el('div', { class: 'empty', text: 'No clips yet' })]));
  }

  function presetsCard() {
    const box = el('div');
    el$.presets = box;
    renderPresets();
    return el('details', { class: 'card' }, el('summary', { class: 'h3sum', text: 'Voice presets' }), box);
  }
  function renderPresets() {
    const presets = V.st.presets || {};
    const names = Object.keys(presets).sort();
    const sel = selectEl([['', names.length ? 'Pick a preset…' : 'No presets saved yet'], ...names], '', () => {});
    const nameIn = el('input', { type: 'text', placeholder: 'Name for the current voice settings', maxlength: 60 });
    el$.presets.replaceChildren(
      el('div', { class: 'v-inline' }, sel,
        el('button', { class: 'btn', text: 'Load', onclick: () => { if (!sel.value) return; V.profile = clone(presets[sel.value]); el$.engineSel.value = V.profile.engine; buildEngineControls(); rebuildCommon(); scheduleSave(); toast('Loaded ' + sel.value, 'ok'); } }),
        el('button', { class: 'btn ghost', text: 'Delete', onclick: () => { if (sel.value && confirm('Delete preset ' + sel.value + '?')) guard(async () => { await api('/api/voice/preset', { action: 'delete', name: sel.value }); await reloadState(); }); } })),
      el('div', { class: 'v-inline', style: 'margin-top:8px' }, nameIn,
        el('button', { class: 'btn', text: 'Save preset', onclick: () => guard(async () => { await api('/api/voice/preset', { action: 'save', name: nameIn.value, profile: V.profile }); toast('Preset saved', 'ok'); await reloadState(); }) })));
  }
  function rebuildCommon() { // the Output and timing options live inside the voice card
    const card = el$.voiceHost;
    if (!card) return;
    card.replaceChildren(voiceCard());
  }

  function labCard() {
    const ta = el('textarea', { rows: 3, spellcheck: 'false', placeholder: 'Type a line to hear the current voice' });
    ta.value = 'This is a quick test of how my voice will sound.';
    const audio = el('audio', { controls: true, class: 'v-audio', hidden: true });
    const info = el('span', { class: 'muted small' });
    const btn = el('button', { class: 'btn primary', text: 'Speak' });
    el$.speak = btn;
    btn.addEventListener('click', () => guard(async () => {
      btn.disabled = true; btn.textContent = 'Working…';
      try {
        await flush();
        const r = await api('/api/voice/say', { text: ta.value, profile: V.profile });
        audio.src = r.url; audio.hidden = false; audio.play().catch(() => {});
        info.textContent = r.seconds.toFixed(1) + ' s';
      } finally { btn.textContent = 'Speak'; updateBusyUi(); }
    }));
    return el('div', { class: 'card' }, el('h3', { text: 'Voice lab' }), ta, el('div', { class: 'row' }, btn, info), audio);
  }

  /* ---- script ---- */
  const segEls = {};
  function uniqueId(base) {
    let n = 1;
    const used = new Set(V.segments.map((s) => s.id));
    while (used.has(base + n)) n++;
    return base + n;
  }
  function scriptCard() {
    const list = el('div');
    el$.segList = list;
    const prog = el('div', { class: 'progress', hidden: true }, el('div', { class: 'bar' }), el('span', { class: 'small' }));
    el$.vprog = prog;
    el$.total = el('div', { class: 'muted small' });
    const full = el('audio', { controls: true, class: 'v-audio', hidden: true });
    const btnAll = el('button', { class: 'btn primary', text: 'Generate all', title: 'Re-records every segment' });
    const btnStale = el('button', { class: 'btn', text: 'Generate missing and changed', title: 'Skips segments that are already up to date' });
    const btnCancel = el('button', { class: 'btn ghost', text: 'Cancel', hidden: true });
    const btnFull = el('button', { class: 'btn', text: 'Build one full voiceover file' });
    el$.btnAll = btnAll; el$.btnStale = btnStale; el$.btnCancel = btnCancel; el$.btnFull = btnFull;
    btnAll.addEventListener('click', () => guard(() => generate(null, true)));
    btnStale.addEventListener('click', () => guard(() => generate(null, false)));
    btnCancel.addEventListener('click', () => guard(() => api('/api/voice/cancel', {})));
    btnFull.addEventListener('click', () => guard(async () => {
      await flush();
      const r = await api('/api/voice/build-full', {});
      full.src = '/media/audio/_voiceover_full.wav?t=' + Date.now(); full.hidden = false;
      toast(`Built public/audio/_voiceover_full.wav (${r.seconds} s)`, 'ok');
    }));

    const gap = el('input', { type: 'number', min: 0, max: 10, step: 0.05, value: V.gap, style: 'width:80px' });
    gap.addEventListener('input', () => { V.gap = num(gap.value, 0.4); scheduleSave(); });

    const paste = el('textarea', { rows: 5, spellcheck: 'false', placeholder: 'Paste a whole script here. It is split into segments at blank lines or lines with ---.' });
    const split = (replace) => {
      const parts = paste.value.split(/\r?\n[ \t]*-{3,}[ \t]*\r?\n|\r?\n[ \t]*\r?\n/).map((p) => p.trim()).filter(Boolean);
      if (!parts.length) return toast('Paste some script first', 'err');
      if (replace) {
        if (V.segments.some((s) => s.text.trim()) && !confirm('Replace all current segments? Their recordings are deleted.')) return;
        V.segments = [];
      }
      for (const text of parts) V.segments.push({ id: uniqueId('s'), text });
      paste.value = '';
      renderSegments(); scheduleSave();
      toast(`${parts.length} segment${parts.length === 1 ? '' : 's'} added`, 'ok');
    };

    renderSegments();
    return el('div', { class: 'card' },
      el('h3', { text: 'Script' }),
      el('p', { class: 'hint', text: 'Each segment is one voice clip. Short segments (one scene or one thought each) are easier to edit and re-record. Type [pause] or [long pause] inside a segment for a silence.' }),
      list,
      el('div', { class: 'row' },
        el('button', { class: 'btn', text: '+ Add segment', onclick: () => { V.segments.push({ id: uniqueId('s'), text: '' }); renderSegments(); scheduleSave(); } }),
        el('span', { class: 'grow' }),
        el('label', { class: 'small muted' }, 'Gap between segments ', gap, ' s')),
      el('details', { class: 'v-tune' }, el('summary', { text: 'Paste a whole script' }), paste,
        el('div', { class: 'row' }, el('button', { class: 'btn', text: 'Add as segments', onclick: () => split(false) }), el('button', { class: 'btn ghost', text: 'Replace all segments', onclick: () => split(true) }))),
      el('div', { class: 'row' }, btnAll, btnStale, btnCancel),
      prog, el$.total,
      el('div', { class: 'row' }, btnFull), full);
  }

  async function generate(ids, force) {
    await flush();
    $('#logs').classList.remove('collapsed');
    await api('/api/voice/generate', { ids, force });
  }

  function renderSegments() {
    for (const k of Object.keys(segEls)) delete segEls[k];
    const list = el$.segList;
    if (!V.segments.length) { list.replaceChildren(el('div', { class: 'empty', text: 'No segments yet. Add one, or paste a whole script below.' })); updateTotals(); return; }
    list.replaceChildren(...V.segments.map((s, i) => {
      const idIn = el('input', { type: 'text', class: 'id', value: s.id, spellcheck: 'false', title: 'Segment id (letters, numbers, - and _). Your animation can refer to it with useSegment("id").' });
      idIn.addEventListener('change', () => {
        const v = idIn.value.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
        if (!v || V.segments.some((o, k) => k !== i && o.id === v)) { idIn.value = s.id; return toast('That id is empty or already used', 'err'); }
        s.id = v; idIn.value = v; renderSegments(); scheduleSave();
      });
      const badge = el('span', { class: 'badge missing', text: 'missing' });
      const play = el('button', { class: 'icon-btn', text: '▶', title: 'Play this segment', disabled: true });
      const audio = new Audio();
      play.addEventListener('click', () => { const row = V.rows[s.id]; if (!row?.file) return; audio.src = '/media/audio/' + encodeURIComponent(row.file) + '?t=' + Date.now(); audio.play().catch(() => {}); });
      const ta = el('textarea', { rows: 3, spellcheck: 'true', placeholder: 'What the voice says' });
      ta.value = s.text;
      ta.addEventListener('input', () => { s.text = ta.value; scheduleSave(); const b = segEls[s.id]; if (b && V.rows[s.id]?.state === 'ready') setBadge(b, 'stale'); });
      const pause = el('input', { type: 'number', min: 0, max: 20, step: 0.1, placeholder: String(V.gap), value: s.pause_before ?? '' });
      pause.addEventListener('input', () => { if (pause.value === '') delete s.pause_before; else s.pause_before = Math.max(0, Number(pause.value)); scheduleSave(); });
      const regen = el('button', { class: 'link', text: 'record again', onclick: () => guard(() => generate([s.id], true)) });
      const info = el('span', { class: 'muted small' });
      const err = el('div', { class: 'err', hidden: true });
      const up = el('button', { class: 'icon-btn', text: '↑', title: 'Move up', disabled: i === 0, onclick: () => { [V.segments[i - 1], V.segments[i]] = [V.segments[i], V.segments[i - 1]]; renderSegments(); scheduleSave(); } });
      const down = el('button', { class: 'icon-btn', text: '↓', title: 'Move down', disabled: i === V.segments.length - 1, onclick: () => { [V.segments[i + 1], V.segments[i]] = [V.segments[i], V.segments[i + 1]]; renderSegments(); scheduleSave(); } });
      const del = el('button', { class: 'icon-btn', text: '✕', title: 'Delete this segment', onclick: () => { if (!s.text.trim() || confirm('Delete segment ' + s.id + '?')) { V.segments.splice(i, 1); renderSegments(); scheduleSave(); } } });
      const override = selectEl([['','Use project default'], ...CAPTION_STYLE_OPTIONS], s.captions?.style || '', v => { if (!v) delete s.captions; else s.captions = { ...(s.captions || {}), style: v }; scheduleSave(); });
      const card = el('div', { class: 'v-seg' },
        el('div', { class: 'v-seg-top' }, idIn, badge, info, el('span', { class: 'grow' }), play, up, down, del), ta,
        el('div', { class: 'v-seg-foot' }, el('label', {}, 'Pause before ', pause, ' s'), regen),
        el('div', { class: 'v-seg-caption' }, field('Caption preset override', override)), err);
      segEls[s.id] = { badge, play, info, err, regen, card };
      return card;
    }));
    updateSegmentStates();
  }
  function setBadge(b, state) { b.badge.className = 'badge ' + state; b.badge.textContent = state; }
  function updateSegmentStates() {
    for (const s of V.segments) {
      const b = segEls[s.id]; if (!b) continue;
      const row = V.rows[s.id];
      setBadge(b, row?.state || 'missing');
      b.play.disabled = !row?.file;
      b.info.textContent = row?.seconds ? `${row.seconds.toFixed(1)} s${row.external ? ' · imported speech' : row.method ? ' · timing: ' + row.method : ''}` : '';
      b.regen.hidden = !!row?.external;
      b.err.hidden = !row?.error;
      b.err.textContent = row?.error || '';
    }
    updateTotals();
  }
  function updateTotals() {
    if (!el$.total) return;
    const states = V.segments.map((s) => V.rows[s.id]?.state || 'missing');
    const c = (k) => states.filter((x) => x === k).length;
    const total = V.timeline?.total || 0;
    el$.total.textContent = V.segments.length ? `${V.segments.length} segments: ${c('ready')} ready, ${c('stale')} changed, ${c('missing')} missing · voiceover length ${total.toFixed(1)} s` : '';
  }
  function applyRows(rows, timeline) {
    V.rows = Object.fromEntries((rows || []).map((r) => [r.id, r]));
    if (timeline) V.timeline = timeline;
    updateSegmentStates();
  }
  function updateBusyUi() {
    const b = V.busy;
    for (const k of ['btnAll', 'btnStale', 'btnFull']) if (el$[k]) el$[k].disabled = !!b;
    if (el$.btnCancel) el$.btnCancel.hidden = !b;
    if (el$.speak) el$.speak.disabled = !!b;
    if (el$.vprog) {
      el$.vprog.hidden = !b;
      if (b) {
        $('.bar', el$.vprog).style.width = Math.max(3, Math.round(((b.done || 0) / Math.max(1, b.total || 1)) * 100)) + '%';
        $('span', el$.vprog).textContent = `${b.label || 'Working'} ${b.done || 0} / ${b.total || 1}`;
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* load / reload                                                       */
  /* ------------------------------------------------------------------ */
  function downloadText(filename, content) {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob); const a = el('a', { href: url, download: filename });
    document.body.append(a); a.click(); a.remove(); URL.revokeObjectURL(url);
  }
  const CAPTION_STYLE_OPTIONS = [['plain','Plain white text'],['clean','Clean (soft, no outline)'],['bold','Bold: spoken word recoloured'],['karaoke','Karaoke: words recolour and stay'],['pop','Pop: spoken word recoloured and bigger'],['pill','Pill: spoken word in a pill-shaped box'],['boxed','Boxed: dark box behind the lines'],['oneword','One big word at a time'],['off','Off']];
  const SAMPLE_WORDS = 'This is how your captions will look on screen'.split(' ').map((w, i) => ({ w, s: i * 0.38, e: i * 0.38 + 0.32 }));
  /** Small live preview that mirrors the Remotion <Captions> component (same styles, same sticky pill timing). */
  function captionPreview(getSettings) {
    const box = el('div', { class: 'cap-prev' });
    const inner = el('div', { class: 'cap-prev-inner' });
    box.append(inner);
    let portrait = false, raf = 0, t0 = 0, words = SAMPLE_WORDS;
    const aspect = selectEl([['land', '16:9'], ['port', '9:16']], 'land', (v) => { portrait = v === 'port'; draw(((performance.now() - t0) / 1000) % total()); });
    const total = () => words[words.length - 1].e + 0.8;
    function draw(local) {
      const c = { style: 'karaoke', position: 'bottom', fontSize: 0.06, maxWords: 5, color: '#ffffff', highlight: '#f0cb45', highlightText: '#111111', ...getSettings() };
      const H = portrait ? 320 : 180, W = portrait ? 180 : 320;
      box.style.width = W + 'px'; box.style.height = H + 'px';
      const style = c.style;
      inner.replaceChildren();
      if (style === 'off') { inner.textContent = '(captions off)'; inner.style.cssText = 'color:#888;font-size:12px;position:absolute;left:0;right:0;bottom:8px;text-align:center'; return; }
      const mw = style === 'oneword' ? 1 : Math.max(1, c.maxWords);
      const chunks = []; for (let i = 0; i < words.length; i += mw) chunks.push(words.slice(i, i + mw));
      let ci = 0; chunks.forEach((ch, i) => { if (local >= ch[0].s) ci = i; });
      const size = Math.round(H * c.fontSize * (style === 'oneword' ? 1.35 : 1));
      const outline = style !== 'clean' && style !== 'plain' && style !== 'boxed';
      const weight = style === 'clean' || style === 'plain' ? 600 : style === 'bold' ? 900 : 800;
      const pos = c.position === 'top' ? 'top:' + Math.round(H * (portrait ? 0.12 : 0.07)) + 'px' : c.position === 'middle' ? 'top:50%;transform:translateY(-50%)' : 'bottom:' + Math.round(H * (portrait ? 0.22 : 0.1)) + 'px';
      inner.style.cssText = `position:absolute;left:8%;right:8%;${pos};text-align:center;line-height:1.2;font:${weight} ${size}px/1.2 system-ui,sans-serif;color:${c.color};${c.uppercase ? 'text-transform:uppercase;' : ''}${outline ? `text-shadow:0 0 ${size * 0.12}px rgba(0,0,0,.9),0 ${size * 0.04}px ${size * 0.2}px rgba(0,0,0,.7);` : ''}${style === 'boxed' ? `background:rgba(0,0,0,.72);border-radius:${size * 0.28}px;padding:${size * 0.22}px ${size * 0.45}px;left:50%;right:auto;transform:translateX(-50%)${c.position === 'middle' ? ' translateY(-50%)' : ''};width:max-content;max-width:84%;` : ''}`;
      chunks[ci].forEach((w, i, ch) => {
        const spoken = local >= w.s, next = ch[i + 1];
        const tight = local >= w.s && local < Math.max(w.e, w.s + 0.12);
        const sticky = local >= w.s && local < (next ? Math.max(next.s, w.s + 0.05) : Math.max(w.e, w.s + 0.12) + 0.15);
        const active = style === 'pill' || style === 'oneword' ? sticky : tight;
        const sp = el('span', { text: w.w });
        if (style === 'karaoke') sp.style.color = spoken ? c.highlight : c.color;
        else if (style === 'pop') { sp.style.color = active ? c.highlight : c.color; sp.style.display = 'inline-block'; sp.style.transform = `scale(${active ? 1.12 : 1})`; }
        else if (style === 'bold') sp.style.color = active ? c.highlight : c.color;
        else if (style === 'pill') { sp.style.cssText = `display:inline-block;border-radius:9999px;padding:0 .25em;margin:0 -.2em;color:${active ? c.highlightText : c.color};background:${active ? c.highlight : 'transparent'};${active ? 'text-shadow:none;' : ''}`; }
        else if (style === 'oneword') { sp.style.color = active ? c.highlight : c.color; }
        inner.append(sp, i < ch.length - 1 ? ' ' : '');
      });
    }
    const playBtn = el('button', { class: 'btn ghost', text: 'Play preview', onclick: () => {
      cancelAnimationFrame(raf); t0 = performance.now();
      const loop = () => { const t = (performance.now() - t0) / 1000; if (t > total()) { draw(0); return; } draw(t); raf = requestAnimationFrame(loop); };
      loop();
    } });
    const seg = (V.timeline?.segments || []).find((x) => x.words && x.words.length > 2);
    if (seg) words = seg.words.slice(0, 14);
    draw(words[Math.min(3, words.length - 1)].s + 0.05);
    const node = el('div', { class: 'cap-prev-wrap' }, box, el('div', { class: 'row' }, playBtn, aspect, el('span', { class: 'muted small', text: seg ? 'uses words from your first segment' : 'sample words' })));
    node.redraw = () => draw(words[Math.min(3, words.length - 1)].s + 0.05);
    return node;
  }
  function captionSettingsCard() {
    const c = V.captions || (V.captions = {});
    let prev = null;
    const changed = () => { scheduleSave(); if (prev) prev.redraw(); };
    const style = selectEl(CAPTION_STYLE_OPTIONS, c.style || 'karaoke', v => { c.style = v; changed(); });
    const pos = selectEl([['bottom','Bottom'],['middle','Middle'],['top','Top']], c.position || 'bottom', v => { c.position = v; changed(); });
    const words = el('input', { type: 'number', min: 1, max: 12, value: c.maxWords || 5 });
    words.addEventListener('change', () => { c.maxWords = Math.max(1, Math.min(12, Number(words.value) || 5)); changed(); });
    const size = el('input', { type: 'number', min: 0.02, max: 0.14, step: 0.005, value: c.fontSize || 0.06 });
    size.addEventListener('change', () => { c.fontSize = Math.max(0.02, Math.min(0.14, Number(size.value) || 0.06)); changed(); });
    const color = el('input', { type: 'color', value: c.color || '#ffffff' });
    color.addEventListener('input', () => { c.color = color.value; changed(); });
    const hi = el('input', { type: 'color', value: c.highlight || '#f0cb45' });
    hi.addEventListener('input', () => { c.highlight = hi.value; changed(); });
    const hiText = el('input', { type: 'color', value: c.highlightText || '#111111' });
    hiText.addEventListener('input', () => { c.highlightText = hiText.value; changed(); });
    const upper = el('input', { type: 'checkbox', checked: !!c.uppercase });
    upper.addEventListener('change', () => { c.uppercase = upper.checked; changed(); });
    const safe = el('input', { type: 'checkbox', checked: c.safeZone !== false });
    safe.addEventListener('change', () => { c.safeZone = safe.checked; scheduleSave(); });
    const exportSrt = el('button', { class: 'btn', text: 'Export SRT', onclick: () => guard(async () => { await flush(); const r = await api('/api/voice/captions-export', { format: 'srt' }); downloadText(r.filename, r.content); toast(`Exported ${r.cues} caption cues`, 'ok'); }) });
    const exportVtt = el('button', { class: 'btn ghost', text: 'Export VTT', onclick: () => guard(async () => { await flush(); const r = await api('/api/voice/captions-export', { format: 'vtt' }); downloadText(r.filename, r.content); toast(`Exported ${r.cues} caption cues`, 'ok'); }) });
    prev = captionPreview(() => ({ ...c, ...(c.style ? {} : { style: 'karaoke' }) }));
    return el('div', { class: 'card' }, el('h3', { text: 'Captions' }),
      el('p', { class: 'hint', text: 'Voice word timings drive the captions. The LLM can style captions in Remotion, or use these project defaults. Real spelling is retained even when TTS uses pronunciation respelling.' }),
      el('div', { class: 'grid2' }, field('Preset', style), field('Position', pos), field('Max words per cue', words), field('Font size (fraction of frame height)', size), field('Text color', color), field('Highlight color (or pill)', hi), field('Text color on the pill', hiText)),
      prev,
      el('div', { class: 'row' }, el('label', { class: 'check' }, upper, ' Uppercase'), el('label', { class: 'check' }, safe, ' Portrait safe zone'), exportSrt, exportVtt),
      el('p', { class: 'v-hint', text: 'Each segment can override its preset in the segment card below. SRT/VTT export follows word timings.' }));
  }
  function pronunciationCard() {
    const globalText = el('textarea', { rows: 5, spellcheck: 'false', placeholder: 'Acme = Ak-mee\nSQL = sequel' });
    const projectText = el('textarea', { rows: 5, spellcheck: 'false', placeholder: 'Nginx = engine ex' });
    const toLines = obj => Object.entries(obj || {}).map(([k,v]) => `${k} = ${typeof v === 'string' ? v : (v.default || '')}`).join('\n');
    globalText.value = toLines(V.pronunciation.global); projectText.value = toLines(V.pronunciation.project);
    const parseLines = value => Object.fromEntries(value.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#') && l.includes('=')).map(l => { const i=l.indexOf('='); return [l.slice(0,i).trim(), l.slice(i+1).trim()]; }).filter(([a,b]) => a && b));
    const save = el('button', { class: 'btn primary', text: 'Save pronunciation rules', onclick: () => guard(async () => {
      const global = parseLines(globalText.value), project = parseLines(projectText.value);
      const r = await api('/api/voice/pronunciation', { global, project }); V.pronunciation = r.pronunciation;
      toast('Pronunciation rules saved. Affected voice segments are now marked changed.', 'ok'); await reloadState();
    }) });
    const chips = el('div', { class: 'chips' });
    const COMMON = new Set('The This That These Those There Then Them They Their What When Where Which While With Without Will Would Your You Yours And But For Not Are Was Were Has Have Had How Why Who Its Our One Two Three Let Here Just Now Also Some Many Most More Each Every Even Only Over Into From After Before Because Still Never Always Today Tomorrow Yesterday'.split(' '));
    const known = () => new Set([...Object.keys(parseLines(globalText.value)), ...Object.keys(parseLines(projectText.value))].map((k) => k.toLowerCase()));
    const suggest = el('button', { class: 'btn ghost', text: 'Suggest candidates', onclick: () => {
      const text = V.segments.map((x) => x.text).join(' ').replace(/\[[^\]]*\]/g, ' ');
      const have = known(), found = new Map();
      // words at the start of a sentence are capitalised anyway, so only count them if they also appear capitalised mid-sentence
      for (const m of text.matchAll(/(?<=[a-z,;:'"()]\s)(?:[A-Z]{2,}s?|[A-Z][a-z]*[A-Z][A-Za-z]*|[A-Z][a-z]{2,}|\d[\d,.]*%?)(?![\w])/g)) found.set(m[0], (found.get(m[0]) || 0) + 1);
      for (const m of text.matchAll(/\b(?:[A-Z]{2,}s?|[A-Z][a-z]*[A-Z][A-Za-z]*)\b/g)) found.set(m[0], found.get(m[0]) || 1);
      const list = [...found.keys()].filter((w) => !COMMON.has(w) && !have.has(w.toLowerCase())).slice(0, 60);
      chips.replaceChildren(...(list.length ? list.map((w) => el('button', { class: 'chip', type: 'button', text: w, title: 'Add to this project’s rules', onclick: (ev) => {
        projectText.value = (projectText.value.trim() ? projectText.value.replace(/\s*$/, '\n') : '') + w + ' = ';
        projectText.focus(); projectText.setSelectionRange(projectText.value.length, projectText.value.length); ev.currentTarget.remove();
      } })) : [el('span', { class: 'muted small', text: 'No obvious candidates: names, acronyms and numbers in your script are already covered or absent.' })]));
    } });
    const testWord = el('input', { type: 'text', placeholder: 'Test: Nginx   or   Nginx = engine ex', style: 'min-width:240px' });
    const audio = el('audio', { controls: true, class: 'v-audio', hidden: true });
    const test = el('button', { class: 'btn', text: 'Test word', onclick: () => guard(async () => {
      const raw = testWord.value.trim();
      if (!raw) throw new Error('Type a word to test first, or "word = respelling" to try one without saving it.');
      const i = raw.indexOf('='), extra = i > 0 ? { [raw.slice(0, i).trim()]: raw.slice(i + 1).trim() } : null;
      const word = extra ? raw.slice(0, i).trim() : raw;
      // saved rules are sent with the request, so what you hear is what the segments will get, without touching any file
      const rules = { ...parseLines(globalText.value), ...parseLines(projectText.value), ...(extra || {}) };
      test.disabled = true; test.textContent = 'Working…';
      try {
        await flush();
        const r = await api('/api/voice/say', { text: `${word}. ${word}. The word is ${word}.`, profile: V.profile, pronunciation: rules });
        audio.src = r.url; audio.hidden = false; audio.play().catch(() => {});
      } finally { test.disabled = false; test.textContent = 'Test word'; }
    }) });
    testWord.addEventListener('keydown', (e) => { if (e.key === 'Enter') test.click(); });
    return el('div', { class: 'card' }, el('h3', { text: 'Say it differently' }),
      el('p', { class: 'hint', text: 'Rules change only the text sent to TTS. Your script, generated captions and displayed spelling stay unchanged. Project rules override global rules. Saving a rule marks the segments that contain it as changed, so they get re-recorded.' }),
      field('Global dictionary · shared by projects', globalText, 'One entry per line: word = respelling. Whole words only, not case sensitive.'),
      field('This project · overrides global', projectText, 'Simple respelling works across all installed TTS engines.'),
      el('div', { class: 'row' }, save),
      el('div', { class: 'row' }, testWord, test), audio,
      el('p', { class: 'v-hint', text: 'Type a word to hear it with your rules, or "word = respelling" to try a respelling before you save it.' }),
      el('div', { class: 'row' }, suggest), chips);
  }
  function transcribeCard() {
    const input = el('input', { type: 'file', accept: 'audio/*,video/*,.wav,.mp3,.m4a,.ogg,.flac,.mp4,.mov,.mkv,.webm' });
    const go = el('button', { class: 'btn primary', text: 'Transcribe with Whisper', onclick: () => guard(async () => {
      const f = input.files?.[0]; if (!f) return toast('Choose an audio or video file first.', 'err');
      go.disabled = true; go.textContent = 'Transcribing…';
      try {
        const r = await fetch('/api/voice/transcribe?name=' + encodeURIComponent(f.name), { method: 'POST', headers: { 'x-pastecut': '1', 'content-type': 'application/octet-stream' }, body: f });
        const j = await r.json(); if (!r.ok) throw new Error(j.error || r.statusText);
        V.loaded = false; await loadVoice(); toast(`Created ${j.id} with ${j.words} timed words.`, 'ok');
      } finally { go.disabled = false; go.textContent = 'Transcribe with Whisper'; }
    }) });
    return el('div', { class: 'card' }, el('h3', { text: 'Transcribe imported speech' }),
      el('p', { class: 'hint', text: 'Drop an audio or video file to extract its speech with the optional local Whisper engine. Pastecut adds it as a timed voice segment; captions then work on real footage speech too.' }),
      input, el('div', { class: 'row' }, go), el('div', { class: 'v-hint', text: 'Requires Whisper installed from Voice > Setup. Files are processed locally.' }));
  }
  function mountVoice() {
    el$.voiceHost = el('div');
    el$.setupHost = el('div');
    el$.keysHost = el('div');
    vroot.replaceChildren(
      el('p', { class: 'hint', text: 'Optional. Record a voiceover from a script, then use it in your animation (the Ask tab tells your LLM how) and in your video editor (Export tab). Free engines need no account.' }),
      el$.setupHost, el$.keysHost, el$.voiceHost, refsCard(), presetsCard(), labCard(), scriptCard(), captionSettingsCard(), pronunciationCard(), transcribeCard());
    paintHosts();
    el$.voiceHost.replaceChildren(voiceCard());
  }
  function paintHosts() {
    el$.setupHost.replaceChildren(setupCard());
    el$.keysHost.replaceChildren(keysCard());
  }

  async function loadVoice() {
    const st = await api('/api/voice/state');
    V.st = st;
    if (!V.loaded) {
      V.profile = clone(st.project.profile);
      V.segments = st.project.segments.map((s) => ({ id: s.id, text: s.text, ...(s.pause_before === undefined ? {} : { pause_before: s.pause_before }), ...(s.captions ? { captions: s.captions } : {}) }));
      V.gap = st.project.gap; V.captions = clone(st.project.captions || {}); V.pronunciation = clone(st.pronunciation || { global: {}, project: {} });
      V.rows = Object.fromEntries(st.project.segments.map((r) => [r.id, r]));
      V.timeline = st.timeline;
      V.busy = st.busy;
      V.setupRunning = !!state.status?.jobs?.['voice-setup'];
      V.loaded = true;
      mountVoice();
      updateBusyUi();
    }
    V.refSig = JSON.stringify(st.refs); V.engSig = JSON.stringify([st.engines, Object.values(st.keys).map((k) => k.count)]);
  }
  async function reloadState() {
    if (!V.loaded) return loadVoice();
    const before = { ref: V.refSig, eng: V.engSig };
    const st = await api('/api/voice/state');
    V.st = st;
    V.refSig = JSON.stringify(st.refs);
    V.engSig = JSON.stringify([st.engines, Object.values(st.keys).map((k) => k.count)]);
    V.timeline = st.timeline;
    // only the status of segments comes from the server; the text and settings you are editing stay as they are
    V.rows = Object.fromEntries(st.project.segments.map((r) => [r.id, r]));
    updateSegmentStates();
    if (before.eng !== V.engSig) paintHosts();
    renderRefs();
    renderPresets();
    if (before.ref !== V.refSig || before.eng !== V.engSig) buildEngineControls();
    updateBusyUi();
  }
  let reloadTimer = null;
  const reloadSoon = () => {
    if (!V.loaded) return;
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => reloadState().catch(() => {}), 250);
  };

  tabHooks.voice = () => guard(async () => { if (!V.loaded) await loadVoice(); else await reloadState(); });
  statusHooks.push((s) => {
    const b = s.voice && s.voice.busy ? s.voice : null;
    const setup = !!s.jobs?.['voice-setup'];
    const setupChanged = setup !== V.setupRunning;
    V.busy = b; V.setupRunning = setup;
    if (V.loaded) {
      updateBusyUi();
      if (setupChanged && el$.setupHost) paintHosts();
    }
  });
  es.addEventListener('voice', () => { reloadSoon(); if (!xroot.hidden) loadExport().catch(() => {}); });
  es.addEventListener('project', () => { V.loaded = false; if (!vroot.hidden) loadVoice().catch((e) => toast(e.message, 'err')); });

  /* ------------------------------------------------------------------ */
  /* EXPORT tab                                                          */
  /* ------------------------------------------------------------------ */
  const X = { st: null, mounted: false, f: {} };

  function mountExport() {
    const f = X.f;
    f.video = el('select');
    f.probe = el('div', { class: 'muted small' });
    f.premiere = el('input', { type: 'checkbox', checked: true });
    f.vpj = el('input', { type: 'checkbox', checked: true });
    f.mode = selectEl([['separate', 'Separate tracks (recommended)'], ['embedded', 'Use the render\'s own audio'], ['none', 'Picture only']], 'separate', () => syncExport());
    f.voiceChk = el('input', { type: 'checkbox', checked: true });
    f.voiceInfo = el('span', { class: 'muted small' });
    f.music = el('select');
    f.vol = el('input', { type: 'number', min: 0, max: 2, step: 0.05, value: 0.25 });
    f.volSlider = el('input', { type: 'range', min: 0, max: 100, step: 1, value: 12 });
    f.at = el('input', { type: 'number', min: 0, step: 0.5, value: 0 });
    f.musicHint = el('div', { class: 'v-hint' });
    f.preStart = el('input', { type: 'number', min: 0, step: 1, value: 0 });
    f.preLen = el('input', { type: 'number', min: 2, max: 90, step: 1, value: 30 });
    f.preAuto = el('input', { type: 'checkbox', checked: true });
    f.preBtn = el('button', { class: 'btn', text: '▶ Preview the mix', onclick: () => guard(() => previewMix()) });
    f.preAudio = el('audio', { controls: '', style: 'width:100%;margin-top:8px', hidden: '' });
    f.preInfo = el('div', { class: 'v-hint' });
    f.sfxVol = el('input', { type: 'number', min: 0, max: 2, step: 0.05, value: 0.4 });
    f.sfxComp = el('select');
    f.sfxStart = el('input', { type: 'number', min: 0, step: 0.5, value: 0 });
    f.mixdown = el('input', { type: 'checkbox' });
    f.ducking = el('input', { type: 'checkbox', checked: true });
    f.duckLevel = el('input', { type: 'number', min: 5, max: 100, step: 5, value: 25 });
    f.targetLufs = el('input', { type: 'number', min: -24, max: -8, step: 1, value: -14 });
    f.fin = el('input', { type: 'number', min: 0, max: 30, step: 0.5, value: 1 });
    f.fout = el('input', { type: 'number', min: 0, max: 30, step: 0.5, value: 2 });
    f.name = el('input', { type: 'text', placeholder: 'defaults to the video name', maxlength: 50 });
    f.audioBox = el('div');
    f.build = el('button', { class: 'btn primary', text: 'Build export', onclick: () => guard(buildExport) });
    f.result = el('div');
    f.recent = el('div', { class: 'list' });
    f.video.addEventListener('change', () => probeVideo());
    f.mode.addEventListener('change', () => probeVideo());
    f.music.addEventListener('change', () => { pickMusic(); schedulePreview(); });
    f.vol.addEventListener('input', () => { f.volSlider.value = Math.round(Number(f.vol.value) / 2 * 100); });
    f.volSlider.addEventListener('input', () => { f.vol.value = (Number(f.volSlider.value) / 100 * 2).toFixed(2); });
    for (const c of [f.vol, f.volSlider, f.sfxVol, f.sfxComp, f.sfxStart, f.fin, f.fout, f.at, f.ducking, f.duckLevel, f.targetLufs, f.voiceChk]) c.addEventListener('change', schedulePreview);
    f.overlayBox = el('div', { class: 'list' });
    f.advBox = el('details', { class: 'fold' },
      el('summary', { text: 'Final mix, ducking and loudness' }),
      el('label', { class: 'check' }, f.mixdown, 'Also create a mastered final_mix.wav'),
      el('p', { class: 'v-hint', text: 'An extra mixed file for quick playback or delivery. The editable voice, music and SFX tracks stay separate in Premiere / VideoPad.' }),
      el('div', { class: 'grid3' },
        field('Music ducking', el('label', { class: 'check' }, f.ducking, 'Lower music under speech')),
        field('Music level while speaking (%)', f.duckLevel, '25% of the selected music-bed volume.'),
        field('Loudness target (LUFS)', f.targetLufs, 'Online-video default: -14 LUFS. True peak is limited to -1.5 dBTP.')),
      el('div', { class: 'v-hint', text: 'Ducking detects speech activity, then smooths the music attack and return. Loudness is measured and mastered with FFmpeg loudnorm.' }));
    f.audioBox.append(
      el('label', { class: 'check' }, f.voiceChk, 'Include the voiceover ', f.voiceInfo),
      el('div', { class: 'grid3' }, field('Music', f.music, 'Pick the music your composition already uses, a library track, or a project file. It loops to fill the video.'),
        field('Music volume (0 to 2)', el('div', { class: 'row' }, f.vol, f.volSlider), '0.25 sits under a voice. Press Preview the mix to hear it.'),
        field('SFX bus volume', f.sfxVol, 'Default 0.4; each cue volume is multiplied by this.')),
      el('div', { class: 'grid3' }, field('Music starts at (s)', f.at), field('Music fade in (s)', f.fin), field('Music fade out (s)', f.fout)),
      el('div', { class: 'grid3' }, field('SFX from', f.sfxComp, 'Which composition\'s sound cues go in the export. All compositions is the default.'),
        field('SFX start offset (s)', f.sfxStart, 'Shifts every sound effect later, for when your render does not start at the beginning of the composition.')),
      el('div', { class: 'v-hint', text: 'Sound effects that overlap each other are put on extra tracks (A4, A5...) so no clip hides another.' }),
      f.musicHint,
      el('div', { class: 'pre-box' }, el('b', { text: 'Hear the mix' }),
        el('p', { class: 'v-hint', text: 'Builds a short excerpt with your voice, music and SFX at the levels above (same ducking and loudness as the final mix) so you can judge the balance before building. Nothing is exported.' }),
        el('div', { class: 'row' }, field('From (s)', f.preStart), field('Length (s)', f.preLen), f.preBtn),
        el('label', { class: 'check' }, f.preAuto, 'Update the preview when I change a level'),
        f.preAudio, f.preInfo),
      f.advBox);
    xroot.replaceChildren(
      el('p', { class: 'hint', text: 'Turns a rendered video plus your voiceover, music and SFX cues into an editable Premiere Pro or VideoPad project. Work down the cards, then press Build.' }),
      el('div', { class: 'card' },
        el('h3', { text: '1 · Picture' }),
        field('Rendered video', f.video, 'Render one on the Render tab first. Tick "Mute audio" there if the sound comes from the tracks below.'), f.probe,
        el('div', { class: 'v-field' }, el('label', { class: 'check' }, f.premiere, 'Premiere Pro (.xml)'), el('label', { class: 'check' }, f.vpj, 'VideoPad (.vpj)'))),
      el('div', { class: 'card' },
        el('h3', { text: '2 · Transparent overlays (optional)' }),
        el('p', { class: 'v-hint', text: 'Tick transparent clips (MOV or WebM) to place on their own tracks above the picture. Set when each one starts. Make one on the Render tab.' }),
        f.overlayBox),
      el('div', { class: 'card' },
        el('h3', { text: '3 · Sound' }),
        field('Audio', f.mode), f.audioBox,
        el('div', { class: 'v-hint', text: 'Embedded audio needs a render made without "Mute audio". Separate tracks work with either.' })),
      el('div', { class: 'card' },
        el('h3', { text: '4 · Build' }),
        field('Project name', f.name),
        el('div', { class: 'row' }, f.build), f.result),
      el('details', { class: 'card' },
        el('summary', {}, el('b', { text: 'How to open it' })),
        el('ol', { class: 'v-steps' },
          el('li', { text: 'Premiere Pro: File > Import, pick the .xml. The voice segments show up as markers.' }),
          el('li', { text: 'VideoPad: File > Open Project, pick the .vpj. If it says the file is damaged, click "Try Load". That only means VideoPad did not save it itself.' }),
          el('li', { text: 'Keep the whole export folder together: the projects point at the files in its media/ folder.' }))),
      el('div', { class: 'card' }, el('h3', { text: 'Recent exports' }), f.recent,
        el('div', { class: 'row' }, el('button', { class: 'btn ghost', text: 'Open exports folder', onclick: () => guard(() => api('/api/export/open', {})) }))));
    X.mounted = true;
  }
  function syncExport() {
    const f = X.f;
    f.audioBox.hidden = f.mode.value !== 'separate';
  }
  function fillSelect(sel, options, keep) {
    sel.replaceChildren(...options.map(([v, t]) => el('option', { value: v, text: t })));
    if (keep && options.some((o) => o[0] === keep)) sel.value = keep;
  }
  async function loadExport() {
    const st = await api('/api/export/state');
    X.st = st;
    if (!X.mounted) mountExport();
    const f = X.f;
    fillSelect(f.video, st.renders.length ? st.renders.map((r) => [r.name, `${r.name} (${fmtSize(r.size)})`]) : [['', 'No rendered video yet']], f.video.value);
    fillSelect(f.sfxComp, [['', 'All compositions'], ...(st.sfxCompositions || []).map((c) => [c.id, `${c.id} (${c.count} cue${c.count === 1 ? '' : 's'})`])], f.sfxComp.value);
    X.compMusic = Object.fromEntries((st.compositionMusic || []).map((m) => ['comp:' + m.composition, m]));
    const libName = (id) => (st.musicLibrary.find((t) => t.id === id) || {}).name || id;
    const hadChoice = !!f.music.value;
    fillSelect(f.music, [['', 'No music'],
      ...(st.compositionMusic || []).map((m) => ['comp:' + m.composition, `From composition ${m.composition} · ${libName(m.id)}`]),
      ...st.musicLibrary.map((m) => ['library:' + m.id, `Music Library · ${m.name} (${m.duration.toFixed(1)}s)`]),
      ...st.music.map((m) => [m, 'Project asset · ' + m])], f.music.value);
    if (!hadChoice && (st.compositionMusic || []).length) { f.music.value = 'comp:' + st.compositionMusic[0].composition; pickMusic(); }
    else pickMusic(true);
    f.voiceInfo.textContent = st.voice.segments ? `(${st.voice.segments} segments, ${st.voice.total.toFixed(1)} s)` : '(none recorded yet: Voice tab)';
    f.build.disabled = !st.renders.length;
    const keepOv = new Map([...f.overlayBox.querySelectorAll('.item')].map((r) => [r.dataset.file, { on: r.querySelector('input[type=checkbox]').checked, at: r.querySelector('input[type=number]').value }]));
    f.overlayBox.replaceChildren(...(st.overlays.length ? st.overlays.map((o) => {
      const prev = keepOv.get(o.name) || { on: false, at: '0' };
      const cb = el('input', { type: 'checkbox', value: o.name }); cb.checked = prev.on;
      const at = el('input', { type: 'number', min: 0, step: 0.1, value: prev.at, title: 'Start time in seconds', style: 'width:70px' });
      const row = el('div', { class: 'item' }, el('label', { class: 'check name', title: o.name }, cb, o.name), el('span', { class: 'meta', text: fmtSize(o.size) }), el('span', { class: 'meta', text: 'starts at (s)' }), at);
      row.dataset.file = o.name;
      return row;
    }) : [el('div', { class: 'empty', text: 'No transparent .mov or .webm renders yet' })]));
    f.recent.replaceChildren(...(st.exports.length ? st.exports.map((e) => el('div', { class: 'item' },
      el('span', { class: 'name', text: e.name, title: e.name }),
      el('span', { class: 'meta', text: e.files.join(', ') }),
      el('button', { class: 'link', text: 'open folder', onclick: () => guard(() => api('/api/export/open', { name: e.name })) }))) : [el('div', { class: 'empty', text: 'Nothing exported yet' })]));
    syncExport();
    await probeVideo();
  }
  async function probeVideo() {
    const f = X.f;
    if (!f.video.value) { f.probe.textContent = ''; return; }
    try {
      const p = await api('/api/export/probe', { file: f.video.value });
      f.probe.textContent = `${p.width}×${p.height} · ${p.fps} fps · ${p.duration.toFixed(1)} s · ${p.hasAudio ? 'has audio' : 'silent picture'}`;
      if (p.hasAudio && f.mode.value === 'separate') f.probe.append(el('div', { class: 'warn-line', text: 'This render already contains sound (for example the composition\'s music). With separate tracks you would hear it twice. Render again with "Mute audio" ticked, or pick "Use the render\'s own audio".' }));
    } catch (e) { f.probe.textContent = e.message; }
  }
  /* music choice -> fields */
  function musicBody() {
    const f = X.f, v = f.music.value;
    if (!v) return undefined;
    const c = (X.compMusic || {})[v];
    return { file: c ? 'library:' + c.id : v, volume: num(f.vol.value, 0.25), at: num(f.at.value, 0), from: c ? num(c.from, 0) : 0, fadeIn: num(f.fin.value, 0), fadeOut: num(f.fout.value, 0) };
  }
  // Selecting the composition's own music copies its level, start, fades and ducking into the fields, so the export matches the preview.
  function pickMusic(quiet) {
    const f = X.f, v = f.music.value, c = (X.compMusic || {})[v];
    if (c && !quiet) {
      f.vol.value = Number(c.vol ?? 0.25); f.volSlider.value = Math.round(Number(f.vol.value) / 2 * 100);
      f.at.value = c.at ?? 0; f.fin.value = c.fadeIn ?? 1; f.fout.value = c.fadeOut ?? 2;
      f.ducking.checked = c.duck !== false; f.duckLevel.value = Math.round((c.duckTo ?? 0.3) * 100);
    } else if (!quiet && v.startsWith('library:')) {
      const t = (X.st.musicLibrary || []).find((m) => 'library:' + m.id === v);
      if (t && t.vol) { f.vol.value = t.vol; f.volSlider.value = Math.round(t.vol / 2 * 100); }
    }
    f.musicHint.textContent = c ? 'Using the same level, start, fades and ducking as the composition. Changing them here changes the export only; edit the composition in the Music tab to change the preview and render too.' : (v ? 'Music fades and ducking here apply to the export. To hear it in the video preview, add it to a composition in the Music tab.' : 'No music. To use a song, import it in the Music tab and add it to a composition, or pick it here.');
  }

  /* mix preview */
  let preTimer = null, preBusy = false, preMade = false;
  function schedulePreview() {
    const f = X.f;
    if (!preMade || !f.preAuto.checked) return;
    clearTimeout(preTimer);
    preTimer = setTimeout(() => guard(() => previewMix(true)), 900);
  }
  async function previewMix(again) {
    const f = X.f;
    if (preBusy) { if (again) schedulePreview(); return; }
    if (!f.video.value) throw new Error('Pick a rendered video first (it sets how long the timeline is).');
    preBusy = true;
    const wasPlaying = !f.preAudio.hidden && !f.preAudio.paused, pos = f.preAudio.currentTime || 0;
    f.preBtn.disabled = true; f.preBtn.textContent = 'Mixing…';
    try {
      const body = {
        video: f.video.value, preview: { start: num(f.preStart.value, 0), length: num(f.preLen.value, 30) },
        voice: f.voiceChk.checked, music: musicBody(), sfxVolume: num(f.sfxVol.value, 0.4), sfxComp: f.sfxComp.value, sfxStart: num(f.sfxStart.value, 0),
        ducking: f.ducking.checked, duckLevel: num(f.duckLevel.value, 25) / 100, targetLufs: num(f.targetLufs.value, -14),
      };
      const r = (await api('/api/export/build', body)).preview;
      f.preAudio.src = '/media/exports/.preview/' + r.file + '?t=' + Date.now();
      f.preAudio.hidden = false; preMade = true;
      f.preAudio.addEventListener('loadedmetadata', () => { if (again && pos < f.preAudio.duration) f.preAudio.currentTime = pos; if (!again || wasPlaying) f.preAudio.play().catch(() => {}); }, { once: true });
      f.preInfo.textContent = `${r.start.toFixed(0)} to ${(r.start + r.length).toFixed(0)} s of ${r.total} s · ${[r.hasVoice ? 'voice' : null, r.hasMusic ? 'music' : null, r.sfx ? r.sfx + ' SFX' : null].filter(Boolean).join(' + ')} · mastered to ${r.targetLufs} LUFS${r.ducked ? ' · music ducks under speech' : ''}`;
    } finally { preBusy = false; f.preBtn.disabled = false; f.preBtn.textContent = '▶ Preview the mix'; }
  }

  async function buildExport() {
    const f = X.f;
    f.build.disabled = true; f.build.textContent = 'Building…';
    f.result.replaceChildren();
    try {
      const mode = f.mode.value;
      const body = {
        overlays: [...f.overlayBox.querySelectorAll('.item')].filter((r) => r.querySelector('input[type=checkbox]').checked).map((r) => ({ file: r.dataset.file, start: num(r.querySelector('input[type=number]').value, 0) })),
        video: f.video.value, premiere: f.premiere.checked, videopad: f.vpj.checked, audioMode: mode, name: f.name.value.trim() || undefined,
        voice: mode === 'separate' && f.voiceChk.checked,
        music: mode === 'separate' ? musicBody() : undefined,
        sfxVolume: mode === 'separate' ? num(f.sfxVol.value, 0.4) : 0,
        sfxComp: f.sfxComp.value, sfxStart: num(f.sfxStart.value, 0),
        mixdown: mode === 'separate' && f.mixdown.checked,
        ducking: f.ducking.checked,
        duckLevel: num(f.duckLevel.value, 25) / 100,
        targetLufs: num(f.targetLufs.value, -14),
      };
      const r = await api('/api/export/build', body);
      f.result.append(
        alertBox(`Done: exports/${r.dir} (${r.files.join(' and ')}, ${r.seconds} s at ${r.fps} fps, ${r.voiceClips} voice clips and ${r.sfxClips || 0} SFX clips${r.mixdown ? `; final mix mastered to ${r.mixdown.targetLufs} LUFS${r.mixdown.ducked ? ', with music ducking' : ''}` : ''}).`, 'good'),
        ...r.warnings.map((w) => alertBox(w)),
        ...r.problems.map((p) => alertBox('VideoPad self-check: ' + p, 'bad')),
        el('div', { class: 'row' }, el('button', { class: 'btn', text: 'Open the folder', onclick: () => guard(() => api('/api/export/open', { name: r.dir })) })));
      await loadExport();
    } finally { f.build.textContent = 'Build export'; f.build.disabled = !X.st?.renders.length; }
  }

  tabHooks.export = () => guard(loadExport);
  es.addEventListener('exports', () => { if (!xroot.hidden) loadExport().catch(() => {}); });
  es.addEventListener('renders', () => { if (!xroot.hidden) loadExport().catch(() => {}); });
})();
