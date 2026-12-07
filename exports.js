'use strict';
/*
 * Pastecut Export module: turns a rendered video + the voiceover (+ optional music) into a project you can
 * open in an editor.
 *
 *   Premiere Pro  ->  <name>.xml   (Final Cut / xmeml v4: File > Import)
 *   VideoPad      ->  <name>.vpj   (File > Open Project; click "Try Load" on the damaged-file prompt)
 *
 * Both are ported from Recap Studio's writers, including the VideoPad template that was copied from a
 * project VideoPad itself saved. Tracks:  V1 = your render | A1 = voiceover (one clip per segment, with markers)
 * | A2 = music bed.  Everything referenced is copied next to the project so the folder is self-contained.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const VPJ = JSON.parse(fs.readFileSync(path.join(__dirname, 'vpj_template.json'), 'utf8'));
const VPJ_FIRST_HANDLE = 3382;
const VIDEO_EXT = ['.mp4', '.mov', '.webm', '.mkv', '.m4v'];
const AUDIO_EXT = ['.mp3', '.wav', '.m4a', '.flac', '.ogg', '.aac'];
const SAMPLE_RATE = 48000;

/* ------------------------------------------------------------------ */
/* Premiere (xmeml) writer                                             */
/* ------------------------------------------------------------------ */
const xesc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

class X {
  constructor(tag, attrs) { this.tag = tag; this.attrs = attrs || {}; this.kids = []; this.text = null; }
  add(tag, text, attrs) {
    const n = new X(tag, attrs);
    if (text !== undefined && text !== null) n.text = String(text);
    this.kids.push(n);
    return n;
  }
  toString(depth = 0) {
    const pad = '  '.repeat(depth);
    const at = Object.entries(this.attrs).map(([k, v]) => ` ${k}="${xesc(v)}"`).join('');
    if (!this.kids.length) return this.text !== null ? `${pad}<${this.tag}${at}>${xesc(this.text)}</${this.tag}>` : `${pad}<${this.tag}${at}/>`;
    return `${pad}<${this.tag}${at}>\n${this.kids.map((k) => k.toString(depth + 1)).join('\n')}\n${pad}</${this.tag}>`;
  }
}

function toPathUrl(p) {
  const clean = path.resolve(p).replace(/\\/g, '/');
  let enc = clean.split('/').map((s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())).join('/').replace(/%3A/g, '%3a');
  if (!enc.startsWith('/')) enc = '/' + enc;
  return 'file://localhost' + enc;
}

function buildPremiereXml(o) {
  const { name, fps, width, height, total, video, voice, music, sfx, embeddedAudio } = o;
  const overlays = o.overlays || [];
  const rate = (parent) => { const r = parent.add('rate'); r.add('timebase', fps); r.add('ntsc', 'FALSE'); };
  const tcode = (parent) => { const t = parent.add('timecode'); rate(t); t.add('string', '00:00:00:00'); t.add('frame', 0); t.add('displayformat', 'NDF'); };
  const vchars = (parent) => {
    const sc = parent.add('samplecharacteristics'); rate(sc);
    sc.add('width', width); sc.add('height', height); sc.add('anamorphic', 'FALSE'); sc.add('pixelaspectratio', 'square'); sc.add('fielddominance', 'none');
  };

  const root = new X('xmeml', { version: '4' });
  const proj = root.add('project');
  proj.add('name', name);
  const seq = proj.add('children').add('sequence', null, { id: 'sequence-1' });
  seq.add('uuid', crypto.randomUUID());
  seq.add('duration', total);
  rate(seq);
  seq.add('name', name);
  const mediaEl = seq.add('media');

  const vEl = mediaEl.add('video');
  vchars(vEl.add('format'));
  const v1 = vEl.add('track');
  const vOv = overlays.map(() => vEl.add('track')); // each transparent overlay gets its own track above the picture (V2, V3...)

  const aEl = mediaEl.add('audio');
  aEl.add('numOutputChannels', 2);
  const asc = aEl.add('format').add('samplecharacteristics');
  asc.add('depth', 16); asc.add('samplerate', SAMPLE_RATE);
  const atrack = () => aEl.add('track', null, { currentExplodedTrackIndex: '0', totalExplodedTrackCount: '1', premiereTrackType: 'Stereo' });

  const hasA1 = embeddedAudio || (voice && voice.length);
  const hasSfx = !!(sfx && sfx.length);
  const a1 = (hasA1 || hasSfx) ? atrack() : null;
  const a2 = (music || hasSfx) ? atrack() : null;
  // Effects start on A3. Effects that overlap in time go to A4, A5... (a single track cannot hold two clips at once)
  const sfxLaneCount = hasSfx ? Math.max(1, ...sfx.map((s) => (s.lane || 0) + 1)) : 0;
  const aS = Array.from({ length: sfxLaneCount }, () => atrack());

  const videoClip = (track, cid, nm, file, start, n, alpha = false) => {
    const vc = track.add('clipitem', null, { id: cid });
    vc.add('masterclipid', 'master-' + cid); vc.add('name', nm); vc.add('enabled', 'TRUE'); vc.add('duration', n); rate(vc);
    vc.add('start', start); vc.add('end', start + n); vc.add('in', 0); vc.add('out', n);
    vc.add('alphatype', alpha ? 'straight' : 'none'); vc.add('pixelaspectratio', 'square'); vc.add('anamorphic', 'FALSE');
    const f = vc.add('file', null, { id: 'file-' + cid });
    f.add('name', path.basename(file)); f.add('pathurl', toPathUrl(file)); rate(f); f.add('duration', n); tcode(f);
    vchars(f.add('media').add('video'));
    return vc;
  };
  const audioClip = (track, cid, nm, file, start, n, srcIn = 0) => {
    const ac = track.add('clipitem', null, { id: cid, premiereChannelType: 'stereo' });
    ac.add('masterclipid', 'master-' + cid); ac.add('name', nm); ac.add('enabled', 'TRUE'); ac.add('duration', n + srcIn); rate(ac);
    ac.add('start', start); ac.add('end', start + n); ac.add('in', srcIn); ac.add('out', srcIn + n);
    const f = ac.add('file', null, { id: 'file-' + cid });
    f.add('name', path.basename(file)); f.add('pathurl', toPathUrl(file)); rate(f); f.add('duration', n + srcIn); tcode(f);
    const am = f.add('media').add('audio');
    const sc = am.add('samplecharacteristics'); sc.add('depth', 16); sc.add('samplerate', SAMPLE_RATE);
    am.add('channelcount', 2);
    const st = ac.add('sourcetrack'); st.add('mediatype', 'audio'); st.add('trackindex', 1);
    return ac;
  };
  const links = (parent) => {
    for (const [mt, cid] of [['video', 'clipitem-v-0'], ['audio', 'clipitem-a-0']]) {
      const ln = parent.add('link'); ln.add('linkclipref', cid); ln.add('mediatype', mt); ln.add('trackindex', 1); ln.add('clipindex', 1);
    }
  };

  const vc = videoClip(v1, 'clipitem-v-0', path.basename(video.path), video.path, 0, video.frames);
  if (embeddedAudio) {
    links(vc);
    const ac = audioClip(a1, 'clipitem-a-0', path.basename(video.path) + ' (audio)', video.path, 0, video.frames);
    links(ac);
  } else if (voice) {
    voice.forEach((s, i) => audioClip(a1, `clipitem-a-voice-${i}`, s.id, s.path, s.start, s.n));
  }
  overlays.forEach((ov, i) => videoClip(vOv[i], `clipitem-ov-${i}`, ov.name, ov.path, ov.start, ov.n, true));
  if (music) audioClip(a2, 'clipitem-m-0', 'music bed', music.path, 0, music.n);
  (sfx || []).forEach((s, i) => audioClip(aS[s.lane || 0], `clipitem-a-sfx-${i}`, s.name || s.id, s.path, s.start, s.n, s.srcIn || 0));

  for (const tr of [v1, ...vOv, a1, a2, ...aS]) if (tr) { tr.add('enabled', 'TRUE'); tr.add('locked', 'FALSE'); }
  tcode(seq);
  for (const s of voice || []) {
    const mk = seq.add('marker');
    mk.add('comment', s.text.length > 240 ? s.text.slice(0, 237) + '...' : s.text); mk.add('name', s.id); mk.add('in', s.start); mk.add('out', -1);
  }
  return '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n' + root.toString() + '\n';
}

/* ------------------------------------------------------------------ */
/* VideoPad (.vpj) writer                                              */
/* ------------------------------------------------------------------ */
const vpjQ = (s) => encodeURIComponent(String(s)).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const vpjMs = (frames, fps) => Math.round((frames * 1000) / fps);

function vpjMediaLines(h, file, durMs, kind, hPair, ctime, nm) {
  const name = vpjQ(nm || path.basename(file)), p = vpjQ(file);
  ctime = Math.floor(ctime || Date.now() / 1000);
  const thumb = durMs > 4500 ? 4500 : Math.floor(durMs / 2);
  const out = [];
  if (kind === 'pair' || kind === 'audio') {
    const link = kind === 'pair' ? `&hlinked=${hPair}` : '';
    const had = kind === 'pair' ? '&hadlinkedvideo=1' : '';
    out.push(`h=${h}&type=5&name=${name}&path=${p}&note=&creationtime=${ctime}&hfolder=7${link}&in=0&out=${durMs}${had}&thumbpos=${thumb}&soundstreamindex=-1&isbackgroundsound=0`);
  }
  if (kind === 'pair' || kind === 'video') {
    const hv = kind === 'pair' ? hPair : h;
    const link = kind === 'pair' ? `&hlinked=${h}` : '';
    const had = kind === 'pair' ? '&hadlinkedaudio=1' : '';
    out.push(`h=${hv}&type=3&sphen=0&sphho=0&sphve=0&name=${name}&path=${p}&note=&creationtime=${ctime}&stereoformat=0&stereostretch=0&hfolder=6${link}&in=0&out=${durMs}&thumb=${thumb}${had}&thumbpos=${thumb}`);
  }
  return out;
}
const vpjClipLine = (h, mediaH, nm, offset, tin, tout, trackH, linkedH) =>
  `h=${h}&type=7&sphen=0&sphho=0&sphve=0&horiginalclip=${mediaH}&name=${vpjQ(nm)}&offset=${offset}&in=${tin}&out=${tout}${linkedH ? `&hlinked=${linkedH}` : ''}&fadeinduration=0&thumbpos=4500&tlstart=0&tlend=0&tlstartoff=0&tlendoff=0&htrack=${trackH}`;
const vpjChainLine = (h, mute = 0) => `size=0&fadepoints=0&speedchangef=1.000000&audiopitchchange=0&voll=0&volr=0&mute=${mute}&hclip=${h}`;

/** media: [{key, path, dur, kind: pair|video|audio, name?}]  clips: [{media, v, a, offset, in, out, name?}] */
function assembleVpj(seqName, totalMs, nV, nA, mediaList, clips, exportPath) {
  let nxt = VPJ_FIRST_HANDLE;
  const nw = () => nxt++;
  const SEQ = 9, SUBT = 10;
  const atr = [11]; for (let i = 1; i < nA; i++) atr.push(nw());
  const vtr = [12]; for (let i = 1; i < nV; i++) vtr.push(nw());
  const trackLines = [];
  atr.forEach((h, i) => trackLines.push(`h=${h}&type=2&name=Audio%20Track%20${i + 1}&output=1&solo=0&volume=100&pan=0&collapsed0=0&collapsed1=0&collapsed2=1&collapsed3=0&collapsed4=0&collapsed5=0&collapsed6=0&collapsed7=0&locked=0&hsequence=${SEQ}`));
  vtr.forEach((h, i) => trackLines.push(`h=${h}&type=1&name=Video%20Track%20${i + 1}&output=1&solo=0&collapsed0=0&collapsed1=0&collapsed2=0&collapsed3=0&collapsed4=1&collapsed5=0&collapsed6=0&collapsed7=0&locked=0&hsequence=${SEQ}`));

  const mh = {}, mediaLines = [], chainH = [];
  for (const m of mediaList) {
    const h = nw();
    const hp = m.kind === 'pair' ? nw() : null;
    mediaLines.push(...vpjMediaLines(h, m.path, m.dur, m.kind, hp, m.ctime, m.name));
    mh[m.key] = m.kind === 'pair' ? { a: h, v: hp } : m.kind === 'audio' ? { a: h } : { v: h };
    chainH.push(...[h, hp].filter(Boolean));
  }
  const clipLines = [], clipH = [];
  for (const c of clips) {
    const m = mh[c.media];
    const src = mediaList.find((x) => x.key === c.media);
    const nm = c.name || src.name || path.basename(src.path);
    const hv = c.v ? nw() : null;
    const ha = c.a ? nw() : null;
    const both = hv && ha;
    if (ha) clipLines.push(vpjClipLine(ha, m.a, nm, c.offset, c.in, c.out, atr[c.a - 1], both ? hv : null));
    if (hv) clipLines.push(vpjClipLine(hv, m.v, nm, c.offset, c.in, c.out, vtr[c.v - 1], both ? ha : null));
    clipH.push(...[ha, hv].filter(Boolean));
  }
  let exportBlob = VPJ.VPJ_EXPORT_BLOB;
  if (exportPath) exportBlob = exportBlob.split(VPJ.VPJ_EXPORT_DEFAULT_PATH).join('Computer_FilePath=' + vpjQ(exportPath));
  const seq = `h=${SEQ}&type=6&sphen=0&sphho=0&sphve=0&name=${vpjQ(seqName)}&note=&hfolder=5&duration=${totalMs}&in=0&out=${totalMs}&thumb=1440000&seqcachename=${VPJ.VPJ_SEQ_CACHE}&thumbpos=1440000&timelinepos=0&selected=1`;
  const chains = [...clipH.map((h) => vpjChainLine(h)), vpjChainLine(SEQ), ...chainH.map((h) => vpjChainLine(h))];
  const L = ['version=11', `hindex=${nxt}`, 'folders=4',
    'h=8&name=Images&hfolder=0&open=0&type=2&foldertype=4&selected=0',
    'h=7&name=Audio%20Files&hfolder=0&open=0&type=5&foldertype=2&selected=0',
    'h=6&name=Video%20Files&hfolder=0&open=1&type=3&foldertype=1&selected=1',
    'h=5&name=Sequences&hfolder=0&open=0&type=6&foldertype=3&selected=0',
    `clips=${1 + mediaLines.length}&relativepaths=0`, seq, ...mediaLines,
    `tracks=${trackLines.length}`, ...trackLines,
    `trackclips=${clipLines.length}`, ...clipLines,
    'subtitletracks=1', `h=${SUBT}&name=&subtitlechannels=0&hsequence=${SEQ}`, 'subtitleclips=0', 'transitions=0', `effectchains=${chains.length}`, ...chains,
    'groups=0', 'bookmarks=0', exportBlob, VPJ.VPJ_EDITOUT + '\r', 'wizardused=0', 'revision=565488', 'checksum=' + '0'.repeat(64)];
  return L.join('\n') + '\n';
}

/** Structural self-check (ported from Recap Studio): counts match, handles exist, links are mutual, trims inside sources. */
function checkVpj(text) {
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  const q = (line) => { const o = {}; for (const part of line.split('&')) { const i = part.indexOf('='); o[i < 0 ? part : part.slice(0, i)] = i < 0 ? '' : part.slice(i + 1); } return o; };
  const bad = [], sec = {};
  if (!lines.length || lines[0] !== 'version=11') bad.push('first line is not version=11');
  for (let i = 0; i < lines.length;) {
    const eq = lines[i].indexOf('=');
    const k = eq < 0 ? lines[i] : lines[i].slice(0, eq), v = eq < 0 ? '' : lines[i].slice(eq + 1);
    if (['folders', 'tracks', 'trackclips', 'subtitletracks', 'subtitleclips', 'transitions', 'effectchains', 'groups', 'bookmarks'].includes(k)) {
      const n = parseInt(v, 10);
      sec[k] = lines.slice(i + 1, i + 1 + n).map(q);
      if (sec[k].length !== n) bad.push(`${k}=${n} but the file ends after ${sec[k].length} lines`);
      i += 1 + n;
    } else if (k === 'clips') {
      const n = parseInt(v.split('&')[0], 10);
      sec[k] = lines.slice(i + 1, i + n + 1).map(q);
      if (sec[k].length !== n) bad.push(`clips=${n} but the file ends after ${sec[k].length} lines`);
      i += 1 + n;
    } else i++;
  }
  for (const need of ['clips', 'tracks', 'trackclips', 'effectchains']) if (!sec[need]) bad.push(`section '${need}' is missing`);
  if (bad.length) return bad;
  const seqs = sec.clips.filter((c) => c.type === '6');
  const mediaMap = {}; for (const c of sec.clips) if (['3', '5', '2'].includes(c.type)) mediaMap[c.h] = c;
  const tracks = {}; for (const t of sec.tracks) tracks[t.h] = t;
  if (seqs.length !== 1) bad.push(`expected 1 sequence record, found ${seqs.length}`);
  const handles = [...sec.clips.map((c) => c.h), ...Object.keys(tracks), ...sec.trackclips.map((c) => c.h)];
  if (new Set(handles).size !== handles.length) bad.push('a handle is used twice');
  let end = 0;
  const byh = {}; for (const c of sec.trackclips) byh[c.h] = c;
  for (const c of sec.trackclips) {
    const m = mediaMap[c.horiginalclip], t = tracks[c.htrack];
    if (!m) { bad.push(`clip ${c.h}: horiginalclip ${c.horiginalclip} is not in the bin`); continue; }
    if (!t) { bad.push(`clip ${c.h}: htrack ${c.htrack} does not exist`); continue; }
    if ((t.type === '1') !== ['3', '2'].includes(m.type)) bad.push(`clip ${c.h}: a ${['3', '2'].includes(m.type) ? 'video' : 'audio'} source sits on a ${t.type === '1' ? 'video' : 'audio'} track`);
    const tin = +c.in, tout = +c.out, off = +c.offset, mout = +(m.out || m.duration || 0);
    if (!(tin >= 0 && tin < tout && tout <= mout)) bad.push(`clip ${c.h}: trim ${tin}-${tout} is outside its source (0-${mout})`);
    end = Math.max(end, off + tout - tin);
    if (c.hlinked && c.hlinked !== '0') { const o = byh[c.hlinked]; if (!o || o.hlinked !== c.h) bad.push(`clip ${c.h}: link to ${c.hlinked} is not mutual`); }
  }
  for (const m of Object.values(mediaMap)) if (m.hlinked && m.hlinked !== '0' && (mediaMap[m.hlinked] || {}).hlinked !== m.h) bad.push(`bin item ${m.h}: link to ${m.hlinked} is not mutual`);
  const chains = sec.effectchains.map((c) => c.hclip).sort();
  const want = [...sec.trackclips.map((c) => c.h), ...(seqs[0] ? [seqs[0].h] : []), ...Object.keys(mediaMap)].sort();
  if (JSON.stringify(chains) !== JSON.stringify(want)) bad.push('effectchains do not cover exactly the clips, the sequence and the bin items');
  if (seqs[0] && (+seqs[0].duration !== end || seqs[0].out !== seqs[0].duration)) bad.push(`sequence is ${seqs[0].duration} ms but its last clip ends at ${end} ms`);
  return bad;
}

/* ------------------------------------------------------------------ */
/* the module                                                          */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* Phase E: speech-aware ducking and loudness-mastered mixdown          */
/* ------------------------------------------------------------------ */
async function detectSpeechIntervals(media, item) {
  const duration = item.n / item.fps;
  let stderr = '';
  try {
    const r = await media.ff(['-loglevel', 'info', '-i', item.path,
      '-af', 'silencedetect=noise=-38dB:d=0.12', '-f', 'null', '-']);
    stderr = r.stderr || '';
  } catch (e) {
    // A silencedetect pass can return non-zero on unusual codecs; retain a conservative full-clip interval.
    return [[0, duration]];
  }
  const events = [];
  const re = /silence_(start|end):\s*([0-9]+(?:\.[0-9]+)?)/g;
  let m;
  while ((m = re.exec(stderr))) events.push({ type: m[1], t: Math.max(0, Math.min(duration, Number(m[2]))) });
  const intervals = [];
  let activeStart = 0, silent = false;
  for (const ev of events) {
    if (ev.type === 'start' && !silent) {
      if (ev.t > activeStart + 0.015) intervals.push([activeStart, ev.t]);
      silent = true;
    } else if (ev.type === 'end' && silent) {
      activeStart = ev.t;
      silent = false;
    }
  }
  if (!silent && duration > activeStart + 0.015) intervals.push([activeStart, duration]);
  return intervals;
}

function duckExpression(intervals, amount, attack, release) {
  const exprs = intervals.map(([s, e]) => {
    const a = Math.max(0.04, attack), r = Math.max(0.08, release);
    const start = Math.max(0, s), end = Math.max(start, e);
    return `if(lt(t,${start.toFixed(3)}),1,if(lt(t,${(start + a).toFixed(3)}),1-(1-${amount})*(t-${start.toFixed(3)})/${a.toFixed(3)},if(lt(t,${end.toFixed(3)}),${amount},if(lt(t,${(end + r).toFixed(3)}),${amount}+(1-${amount})*(t-${end.toFixed(3)})/${r.toFixed(3)},1))))`;
  });
  return exprs.reduce((a, b) => a ? `min(${a},${b})` : b, '1');
}

/** Renders the music bed as one stereo wav that is exactly `dur` seconds long: silence until `at`, then the song (looped), faded, at its volume. */
async function renderMusicBed(media, item, dur) {
  const at = Math.min(dur - 0.1, Math.max(0, item.at || 0)), len = Math.max(0.1, dur - at);
  const fi = Math.min(len / 2, item.fadeIn || 0), fo = Math.min(len / 2, item.fadeOut || 0);
  const parts = [];
  if (fi > 0) parts.push(`min(1,t/${fi.toFixed(3)})`);
  if (fo > 0) parts.push(`if(lt(t,${(len - fo).toFixed(3)}),1,max(0,(${len.toFixed(3)}-t)/${fo.toFixed(3)}))`);
  const chain = [];
  if (parts.length) chain.push(`volume='${parts.join('*')}':eval=frame`);
  chain.push(`volume=${item.volume}`);
  if (at > 0.001) chain.push(`adelay=${Math.round(at * 1000)}:all=1`, 'apad');
  await media.ff(['-stream_loop', '-1', '-i', item.source, '-af', chain.join(','), '-t', dur.toFixed(6),
    '-ar', String(SAMPLE_RATE), '-ac', '2', '-c:a', 'pcm_s16le', item.path]);
}

async function buildMixdown(media, opts) {
  const { voiceItems, musicItem, sfxItems, duration, output, ducking, duckLevel, attack, release, targetLufs } = opts;
  const sources = [];
  const speech = [];
  for (const v of voiceItems || []) {
    const intervals = await detectSpeechIntervals(media, { ...v, fps: opts.fps });
    for (const [a, b] of intervals) speech.push([v.start / opts.fps + a, v.start / opts.fps + b]);
    sources.push({ path: v.path, start: v.start / opts.fps, kind: 'voice' });
  }
  for (const s of sfxItems || []) sources.push({ path: s.path, start: s.start / opts.fps, kind: 'sfx' });
  if (musicItem) sources.push({ path: musicItem.path, start: 0, kind: 'music' });
  if (!sources.length) return null;

  speech.sort((a, b) => a[0] - b[0]);
  const merged = [];
  const mergeGap = Math.max(0.1, Number(release) || 0.7);
  for (const iv of speech) {
    const last = merged[merged.length - 1];
    if (last && iv[0] <= last[1] + mergeGap) last[1] = Math.max(last[1], iv[1]);
    else merged.push(iv.slice());
  }
  const useDuck = !!ducking && !!musicItem && merged.length > 0;
  const amount = Math.min(1, Math.max(0.05, Number(duckLevel) || 0.25));
  const attackSec = Math.min(2, Math.max(0.04, Number(attack) || 0.18));
  const releaseSec = Math.min(4, Math.max(0.08, Number(release) || 0.7));
  const args = [];
  sources.forEach((s) => args.push('-i', s.path));
  const filters = [];
  const labels = [];
  sources.forEach((s, i) => {
    const label = `a${i}`;
    if (s.kind === 'music') {
      const expr = useDuck ? duckExpression(merged, amount, attackSec, releaseSec) : '1';
      filters.push(`[${i}:a]atrim=duration=${duration.toFixed(6)},volume='${expr}':eval=frame,asetpts=PTS-STARTPTS[${label}]`);
    } else {
      const delay = Math.max(0, Math.round(s.start * 1000));
      filters.push(`[${i}:a]adelay=${delay}:all=1,apad,atrim=duration=${duration.toFixed(6)},asetpts=PTS-STARTPTS[${label}]`);
    }
    labels.push(`[${label}]`);
  });
  // No limiter here on purpose: the bundled ffmpeg has no alimiter, and loudnorm below already holds the true peak at -1.5 dBTP.
  filters.push(`${labels.join('')}amix=inputs=${labels.length}:duration=longest:dropout_transition=0:normalize=0[mix]`);
  const graph = filters.join(';');
  const target = Math.min(-8, Math.max(-24, Number(targetLufs) || -14));
  // Pass 1: measure integrated loudness and true peak.
  const measureGraph = `${graph};[mix]loudnorm=I=${target}:TP=-1.5:LRA=11:print_format=json[master]`;
  const measured = await media.ff(['-loglevel', 'info', ...args, '-filter_complex', measureGraph, '-map', '[master]', '-f', 'null', '-']);
  let stats = null;
  const jsonMatches = [...String(measured.stderr || '').matchAll(/\{\s*"input_i"[\s\S]*?\}/g)];
  if (jsonMatches.length) {
    try { stats = JSON.parse(jsonMatches[jsonMatches.length - 1][0]); } catch { stats = null; }
  }
  const norm = stats && ['input_i', 'input_tp', 'input_lra', 'input_thresh', 'target_offset'].every((k) => Number.isFinite(Number(stats[k])));
  const normFilter = norm
    ? `loudnorm=I=${target}:TP=-1.5:LRA=11:measured_I=${stats.input_i}:measured_TP=${stats.input_tp}:measured_LRA=${stats.input_lra}:measured_thresh=${stats.input_thresh}:offset=${stats.target_offset}:linear=true:print_format=summary`
    : `loudnorm=I=${target}:TP=-1.5:LRA=11:print_format=summary`;
  const masterGraph = `${graph};[mix]${normFilter}[master]`;
  await media.ff([...args, '-filter_complex', masterGraph, '-map', '[master]',
    '-ar', String(SAMPLE_RATE), '-ac', '2', '-c:a', 'pcm_s16le', output]);
  return { path: output, targetLufs: target, ducked: useDuck, speechIntervals: merged.length, twoPass: !!norm };
}

module.exports = function initExports(ctx, voice) {
  const { api, log, sse, HttpError, readJson, media } = ctx;
  // Per-project paths, read live so a project switch is picked up.
  const P = {
    get EXPORTS() { const d = path.join(ctx.PROJECT, 'exports'); fs.mkdirSync(d, { recursive: true }); return d; },
    get PUBLIC() { return path.join(ctx.PROJECT, 'public'); },
    get RENDERS() { return ctx.RENDERS; },
  };
  ctx.mediaDirs['/media/exports/'] = () => P.EXPORTS;

  const walkAudio = (dir, base = dir) => {
    const out = [];
    if (!fs.existsSync(dir)) return out;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.') || e.name.startsWith('_')) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) out.push(...walkAudio(p, base));
      else if (AUDIO_EXT.includes(path.extname(e.name).toLowerCase())) out.push(path.relative(base, p).split(path.sep).join('/'));
    }
    return out;
  };

  const walkRenders = (dir, prefix = '') => {
    const out = [];
    let ents = []; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
    for (const e of ents) {
      if (e.name.startsWith('.')) continue;
      const abs = path.join(dir, e.name), rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) out.push(...walkRenders(abs, rel));
      else if (VIDEO_EXT.includes(path.extname(e.name).toLowerCase())) { const st = fs.statSync(abs); out.push({ name: rel, size: st.size, mtime: st.mtimeMs }); }
    }
    return out;
  };
  const resolveRender = (rel) => {
    const abs = path.resolve(P.RENDERS, String(rel || ''));
    return rel && abs.startsWith(path.resolve(P.RENDERS) + path.sep) ? abs : null;
  };
  api['GET /api/export/state'] = () => {
    const all = walkRenders(P.RENDERS).sort((a, b) => b.mtime - a.mtime);
    const renders = all.filter((r) => !r.name.startsWith('Test overlays/'));
    const overlays = all.filter((r) => /\.(mov|webm)$/i.test(r.name));
    const music = walkAudio(P.PUBLIC).filter((f) => !f.startsWith('sfx/') && (!f.startsWith('audio/') || f.startsWith('audio/music/')));
    const tl = voice.timeline();
    const folders = fs.readdirSync(P.EXPORTS, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.'))
      .map((d) => ({ name: d.name, mtime: fs.statSync(path.join(P.EXPORTS, d.name)).mtimeMs, files: fs.readdirSync(path.join(P.EXPORTS, d.name)).filter((f) => /\.(xml|vpj)$/i.test(f)) }))
      .sort((a, b) => b.mtime - a.mtime).slice(0, 8);
    const musicLibrary = ctx.music ? ctx.music.list().map(t => ({ id: t.id, name: t.name, duration: t.duration, license: t.license, favorite: !!t.favorite, vol: t.vol })) : [];
    let compositionMusic = [];
    try { compositionMusic = ctx.music ? ctx.music.collect().filter(x => x.id && x.known) : []; } catch { /* optional */ }
    let sfxCompositions = [];
    try {
      const counts = {};
      for (const c of (ctx.sfx ? ctx.sfx.collectCues() : [])) if (c.id && !c.muted) counts[c.composition] = (counts[c.composition] || 0) + 1;
      sfxCompositions = Object.entries(counts).map(([id, count]) => ({ id, count }));
    } catch { /* optional */ }
    return { renders, overlays, music, musicLibrary, compositionMusic, sfxCompositions, voice: { segments: tl.segments.length, total: tl.total }, exports: folders };
  };

  api['POST /api/export/probe'] = async (req) => {
    const { file } = await readJson(req);
    const p = resolveRender(file);
    if (!p || !fs.existsSync(p)) throw new HttpError(404, 'That render no longer exists.');
    const i = media.probe(p);
    return { fps: i.fps, width: i.width, height: i.height, duration: i.duration, frames: i.frames, hasAudio: i.hasAudio };
  };

  api['POST /api/export/build'] = async (req) => {
    const b = await readJson(req);
    const warnings = [];
    const videoSrc = resolveRender(b.video);
    if (!videoSrc || !fs.existsSync(videoSrc) || !VIDEO_EXT.includes(path.extname(videoSrc).toLowerCase())) throw new HttpError(400, 'Pick a rendered video first (render one on the Render tab).');
    const wantXml = b.premiere !== false, wantVpj = b.videopad !== false;
    if (!wantXml && !wantVpj) throw new HttpError(400, 'Tick Premiere, VideoPad, or both.');
    const preview = b.preview ? { start: Math.max(0, Number(b.preview.start) || 0), length: Math.min(90, Math.max(2, Number(b.preview.length) || 30)) } : null;
    const audioMode = preview ? 'separate' : (['separate', 'embedded', 'none'].includes(b.audioMode) ? b.audioMode : 'separate');

    const info = media.probe(videoSrc);
    if (!info.hasVideo) throw new HttpError(400, 'That file has no picture.');
    let fps = Math.round(info.fps);
    if (!fps) throw new HttpError(400, 'Could not read the frame rate of that video.');
    if (Math.abs(info.fps - fps) > 0.01) warnings.push(`The video runs at ${info.fps.toFixed(3)} fps; the project uses ${fps}.`);
    const videoFrames = info.frames > 0 ? info.frames : Math.max(1, Math.round(info.duration * fps));

    const slug = String(b.name || path.parse(videoSrc).name).replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'project';
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    const dir = preview ? path.join(P.EXPORTS, '.preview') : path.join(P.EXPORTS, `${slug}-${stamp}`);
    if (preview) fs.rmSync(dir, { recursive: true, force: true });
    const mdir = path.join(dir, 'media');
    fs.mkdirSync(mdir, { recursive: true });

    // 1) picture
    const videoPath = path.join(mdir, path.basename(videoSrc));
    if (!preview) fs.copyFileSync(videoSrc, videoPath);

    // 1b) transparent overlays: each becomes its own video track above the picture
    const overlayItems = [];
    for (const [i, o] of (preview || !Array.isArray(b.overlays) ? [] : b.overlays).slice(0, 8).entries()) {
      const src = resolveRender(o && o.file);
      if (!src || !fs.existsSync(src) || !/\.(mov|webm)$/i.test(src)) { warnings.push(`Overlay "${o && o.file}" was not found or is not a .mov/.webm; skipped.`); continue; }
      const oi = media.probe(src);
      if (!oi.hasVideo) { warnings.push(`Overlay "${path.basename(src)}" has no picture; skipped.`); continue; }
      const nOv = oi.frames > 0 ? oi.frames : Math.max(1, Math.round(oi.duration * fps));
      const dest = path.join(mdir, `overlay${i + 1}_${path.basename(src)}`);
      fs.copyFileSync(src, dest);
      const start = Math.max(0, Math.round((Number(o.start) || 0) * fps));
      overlayItems.push({ path: dest, name: path.basename(src), start, n: Math.round(nOv * fps / (oi.fps || fps)) || nOv, durMs: Math.round(oi.duration * 1000) });
    }
    if (overlayItems.length) warnings.push('Overlays are placed above the picture. Alpha in VideoPad is only confirmed once you tried the "Make a test overlay" button on the Render tab; Premiere reads PNG-alpha and ProRes 4444 MOV files.');

    // 2) voiceover: one stereo 48 kHz wav per segment, padded to a whole number of frames
    let voiceItems = null, endFrames = videoFrames;
    if (audioMode === 'separate' && b.voice !== false) {
      const tl = voice.timeline();
      if (tl.segments.length) {
        voiceItems = [];
        let prevEnd = 0;
        for (const s of tl.segments) {
          const start = Math.max(prevEnd, Math.round(s.start * fps));
          const n = Math.max(1, Math.ceil(s.seconds * fps - 1e-6));
          const out = path.join(mdir, `voice_${s.id}.wav`);
          await media.ff(['-i', path.join(P.PUBLIC, s.file), '-af', 'apad', '-t', (n / fps).toFixed(6), '-ar', String(SAMPLE_RATE), '-ac', '2', '-c:a', 'pcm_s16le', out]);
          voiceItems.push({ id: s.id, text: s.text, path: out, start, n });
          prevEnd = start + n;
        }
        endFrames = Math.max(endFrames, prevEnd);
        if (prevEnd > videoFrames) warnings.push(`The voiceover runs ${((prevEnd - videoFrames) / fps).toFixed(1)} s longer than the video. The timeline was extended to fit it.`);
      } else warnings.push('No voiceover has been generated yet, so there is no voice track. (Voice tab > Generate.)');
    }

    // 3) music bed
    let musicItem = null;
    if (audioMode === 'separate' && b.music && b.music.file) {
      const selectedMusic = String(b.music.file);
      let msrc;
      if (selectedMusic.startsWith('library:') && ctx.music) {
        const track = ctx.music.find(selectedMusic.slice('library:'.length));
        msrc = track && ctx.music.filePath(track);
      } else {
        msrc = path.resolve(P.PUBLIC, selectedMusic);
        if (!msrc.startsWith(P.PUBLIC + path.sep)) msrc = null;
      }
      if (!msrc || !fs.existsSync(msrc) || !AUDIO_EXT.includes(path.extname(msrc).toLowerCase())) throw new HttpError(400, 'That music file was not found in the project or music library.');
      const vol = Math.min(2, Math.max(0, Number(b.music.volume ?? 0.15)));
      const at = Math.max(0, Number(b.music.at) || 0);
      if (Number(b.music.from) > 0) warnings.push('The music starts partway into the song in the composition. The export always plays the song from its beginning; use the Trim button in the Music tab to cut the intro for good.');
      musicItem = { path: path.join(mdir, 'music_bed.wav'), n: endFrames, source: msrc, volume: vol, at, fadeIn: Math.max(0, Number(b.music.fadeIn) || 0), fadeOut: Math.max(0, Number(b.music.fadeOut) || 0) };
      await renderMusicBed(media, musicItem, endFrames / fps);
    }

    // 4) SFX: each cue becomes its own editor clip on A3. `at` is the loudest peak.
    let sfxItems = [];
    if (audioMode === 'separate' && ctx.sfx) {
      // optional: only one composition's cues (default '' = all, as before) and a start offset in seconds
      const wantComp = typeof b.sfxComp === 'string' ? b.sfxComp : '';
      const sfxShift = Math.round(Math.max(0, Math.min(3600, Number(b.sfxStart) || 0)) * fps);
      const allCues = ctx.sfx.collectCues();
      if (wantComp && !allCues.some((c) => c.composition === wantComp)) warnings.push(`Sound effects: no composition called "${wantComp}" has cues.`);
      const cues = allCues.filter(c => (!wantComp || c.composition === wantComp) && c.id && !c.muted && Number.isFinite(Number(c.at)));
      for (let i=0;i<cues.length;i++) {
        const cue=cues[i], sound=ctx.sfx.find(cue.id);
        if (!sound) { warnings.push(`Unknown SFX id "${cue.id}" in ${cue.composition}; it was skipped.`); continue; }
        const source=path.join(ctx.LIBRARY,'sfx',sound.file);
        if (!fs.existsSync(source)) { warnings.push(`SFX file for ${cue.id} is missing; it was skipped.`); continue; }
        const peak=Math.max(0,Number(sound.peak_s)||0), at=Math.max(0,Number(cue.at)||0);
        const startSec=Math.max(0,at-peak), srcIn=Math.max(0,peak-at);
        const dur=Math.max(0.02,Number(sound.duration)-srcIn);
        const start=Math.round(startSec*fps)+sfxShift, n=Math.max(1,Math.ceil(dur*fps-1e-6));
        const out=path.join(mdir,`sfx_${i+1}.wav`);
        const bus=Math.min(2,Math.max(0,Number(b.sfxVolume??0.4)));const vol=Math.min(4,Math.max(0,Number(cue.vol??1)*bus*(Number(sound.gain)||1)));
        await media.ff(['-ss',srcIn.toFixed(6),'-i',source,'-t',(n/fps).toFixed(6),'-af',`volume=${vol}`,'-ar',String(SAMPLE_RATE),'-ac','2','-c:a','pcm_s16le',out]);
        sfxItems.push({id:cue.id,name:sound.name,path:out,start,n,srcIn:0,license:sound.license||'unknown',author:sound.author||'',source:sound.source||sound.pack||''});
        endFrames=Math.max(endFrames,start+n);
      }
      if (cues.some(c=>c.missing)) warnings.push(`${cues.filter(c=>c.missing).length} missing SFX cue(s) were not exported.`);
      // lanes: greedy, so a clip only gets a new track when it overlaps one that is still playing
      const laneEnd = [];
      for (const it of [...sfxItems].sort((x, y) => x.start - y.start)) {
        let li = laneEnd.findIndex((e) => e <= it.start);
        if (li < 0) { li = laneEnd.length; laneEnd.push(0); }
        it.lane = li; laneEnd[li] = it.start + it.n;
      }
    }



    // If an SFX cue extends the timeline beyond the voice/video duration, extend the music bed too.
    if (musicItem && musicItem.n < endFrames) {
      await renderMusicBed(media, musicItem, endFrames / fps);
      musicItem.n = endFrames;
    }

    for (const ov of overlayItems) endFrames = Math.max(endFrames, ov.start + ov.n);
    const files = [];

    // 6) Optional final mixdown. This is an extra WAV deliverable; the editor project keeps its
    // editable voice/music/SFX tracks exactly as before.
    let mixItem = null;
    if (audioMode === 'separate' && (b.mixdown || preview)) {
      const hasVoice = !!(voiceItems && voiceItems.length);
      const hasMusic = !!musicItem;
      if (!hasVoice && !hasMusic && !sfxItems.length) {
        warnings.push('Final mixdown was requested, but there is no voice, music or SFX audio to mix.');
      } else {
        const mixPath = path.join(mdir, 'final_mix.wav');
        try {
          mixItem = await buildMixdown(media, {
            voiceItems, musicItem, sfxItems, duration: endFrames / fps, fps, output: mixPath,
            ducking: b.ducking !== false, duckLevel: b.duckLevel, attack: b.duckAttack, release: b.duckRelease,
            targetLufs: b.targetLufs,
          });
          if (mixItem) {
            files.push('media/final_mix.wav');
            if (!mixItem.ducked && hasMusic && !hasVoice) warnings.push('Music ducking was enabled, but no voice track was available to trigger it.');
            if (!mixItem.twoPass) warnings.push('Loudness mastering used FFmpeg single-pass mode because measurement data was unavailable.');
          }
        } catch (e) {
          warnings.push('Final audio mixdown failed: ' + e.message);
          log('export', 'mixdown failed: ' + e.message, 'err');
        }
      }
    }

    if (preview) {
      if (!mixItem) throw new HttpError(400, warnings.filter(w => /mix/i.test(w)).pop() || 'There is nothing to preview yet: no voiceover, music or SFX.');
      const out = path.join(dir, 'preview.wav');
      const start = Math.min(preview.start, Math.max(0, endFrames / fps - 2));
      await media.ff(['-ss', start.toFixed(3), '-t', preview.length.toFixed(3), '-i', mixItem.path, '-c:a', 'pcm_s16le', out]);
      return { preview: { file: 'preview.wav', start, length: Math.min(preview.length, endFrames / fps - start), total: +(endFrames / fps).toFixed(2), targetLufs: mixItem.targetLufs, ducked: mixItem.ducked, hasVoice: !!(voiceItems && voiceItems.length), hasMusic: !!musicItem, sfx: sfxItems.length }, warnings };
    }

    const embedded = audioMode === 'embedded';
    if (embedded && !info.hasAudio) warnings.push('That render has no audio track. Render it again without "Mute audio", or use separate tracks.');
    const embeddedAudio = embedded && info.hasAudio;

    const common = { name: slug, fps, width: info.width, height: info.height };

    // 4) Premiere
    if (wantXml) {
      const xml = buildPremiereXml({ ...common, total: endFrames, video: { path: videoPath, frames: videoFrames }, voice: voiceItems, music: musicItem, sfx: sfxItems, embeddedAudio, overlays: overlayItems });
      fs.writeFileSync(path.join(dir, slug + '.xml'), xml, 'utf8');
      files.push(slug + '.xml');
    }

    // 5) VideoPad
    let problems = [];
    if (wantVpj) {
      const mediaList = [], clips = [];
      const vMs = vpjMs(videoFrames, fps);
      mediaList.push({ key: 'video', path: videoPath, dur: Math.max(vMs, Math.round(info.duration * 1000)), kind: embeddedAudio ? 'pair' : 'video', name: path.basename(videoPath) });
      clips.push({ media: 'video', v: 1, a: embeddedAudio ? 1 : null, offset: 0, in: 0, out: vMs });
      const hasVoice = !!(voiceItems && voiceItems.length);
      const musicTrack = sfxItems.length ? 2 : (embeddedAudio || hasVoice ? 2 : 1);
      let endMs = vMs;
      (voiceItems || []).forEach((s, i) => {
        const off = vpjMs(s.start, fps), dur = vpjMs(s.start + s.n, fps) - off;
        mediaList.push({ key: 'v' + i, path: s.path, dur, kind: 'audio', name: 'voice ' + s.id });
        clips.push({ media: 'v' + i, v: null, a: 1, offset: off, in: 0, out: dur });
        endMs = Math.max(endMs, off + dur);
      });
      if (musicItem) {
        const dur = vpjMs(musicItem.n, fps);
        mediaList.push({ key: 'music', path: musicItem.path, dur, kind: 'audio', name: 'music bed' });
        clips.push({ media: 'music', v: null, a: musicTrack, offset: 0, in: 0, out: dur, name: 'music bed' });
        endMs = Math.max(endMs, dur);
      }
      if (sfxItems.length) {
        sfxItems.forEach((s,i)=>{
          const off=vpjMs(s.start,fps),dur=vpjMs(s.n,fps);
          mediaList.push({key:'sfx'+i,path:s.path,dur,kind:'audio',name:s.name});
          clips.push({media:'sfx'+i,v:null,a:3+(s.lane||0),offset:off,in:0,out:dur,name:s.name});
          endMs=Math.max(endMs,off+dur);
        });
      }
      overlayItems.forEach((ov, i) => {
        const off = vpjMs(ov.start, fps), dur = Math.max(1, Math.min(ov.durMs, vpjMs(ov.n, fps)));
        mediaList.push({ key: 'ov' + i, path: ov.path, dur, kind: 'video', name: ov.name });
        clips.push({ media: 'ov' + i, v: 2 + i, a: null, offset: off, in: 0, out: dur, name: ov.name });
        endMs = Math.max(endMs, off + dur);
      });
      const sfxLaneCount = sfxItems.length ? Math.max(...sfxItems.map((x) => (x.lane || 0) + 1)) : 0;
      const nA = sfxItems.length ? 2 + sfxLaneCount : Math.max(1, (embeddedAudio || hasVoice ? 1 : 0) + (musicItem ? 1 : 0));
      const text = assembleVpj(slug, endMs, 1 + overlayItems.length, nA, mediaList, clips, path.join(dir, slug + '.mp4'));
      problems = checkVpj(text);
      fs.writeFileSync(path.join(dir, slug + '.vpj'), text, { encoding: 'ascii' });
      files.push(slug + '.vpj');
    }

    const creditItems = sfxItems.filter(s => !/^CC0(?:\b|\s)/i.test(String(s.license||'')));
    if (creditItems.length) {
      fs.writeFileSync(path.join(dir, 'credits.txt'), ['SOUND EFFECT CREDITS / LICENSE NOTES', '',
        ...creditItems.map(s => `${s.name} (${s.id})\n  License: ${s.license}\n  Source: ${s.source || 'not recorded'}\n  Author: ${s.author || 'not recorded'}\n  Note: verify the license and attribution requirements before publishing.`),
        '', 'CC0 sounds do not require attribution. Unknown licenses are included as reminders, not as permission to publish.'
      ].join('\n'), 'utf8');
      files.push('credits.txt');
    }

    fs.writeFileSync(path.join(dir, 'README.txt'), [
      `Pastecut export: ${slug}`, '',
      `Video ${info.width}x${info.height} at ${fps} fps, ${(endFrames / fps).toFixed(2)} s.`,
      'Tracks: V1 = your render | A1 = ' + (embeddedAudio ? "the render's own audio" : voiceItems ? 'voiceover (one clip per segment)' : '(none)') + ' | ' + (musicItem ? 'A2 = music bed' : 'no music') + (sfxItems.length ? ` | A3${Math.max(...sfxItems.map((x) => x.lane || 0)) ? '-A' + (3 + Math.max(...sfxItems.map((x) => x.lane || 0))) : ''} = ${sfxItems.length} SFX clips` : ''),
      ...(mixItem ? [`Final mix: media/final_mix.wav | target ${mixItem.targetLufs} LUFS | ${mixItem.ducked ? 'music ducking enabled' : 'no ducking'}.`] : []), '',
      'PREMIERE PRO:  File > Import... and pick the .xml. The voiceover segments appear as markers on the timeline.',
      'VIDEOPAD:      File > Open Project... and pick the .vpj. VideoPad will say the file is "damaged": click "Try Load".',
      '               That message only means the project was not saved by VideoPad itself; nothing is wrong with it.', '',
      'Keep this folder together: both projects point at the files in the media/ folder next to them.', '',
    ].join('\n'));

    log('export', `wrote ${files.join(' and ')} to exports/${path.basename(dir)}`, 'ok');
    if (problems.length) log('export', 'VideoPad self-check: ' + problems.join('; '), 'err');
    sse('exports', {});
    return { dir: path.basename(dir), files, warnings, problems, seconds: +(endFrames / fps).toFixed(2), fps, voiceClips: voiceItems ? voiceItems.length : 0, sfxClips: sfxItems.length, mixdown: mixItem ? { file: 'media/final_mix.wav', targetLufs: mixItem.targetLufs, ducked: mixItem.ducked, speechIntervals: mixItem.speechIntervals, twoPass: mixItem.twoPass } : null };
  };

  api['POST /api/export/open'] = async (req) => {
    const { name } = await readJson(req);
    const p = name ? path.join(P.EXPORTS, path.basename(String(name))) : P.EXPORTS;
    if (!fs.existsSync(p)) throw new HttpError(404, 'No such export');
    ctx.openInOs(p);
    return { ok: true };
  };

  return { checkVpj, buildPremiereXml, assembleVpj };
};

module.exports.checkVpj = checkVpj;
