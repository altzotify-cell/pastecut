// FILE: templates/project-base/src/lib/music.tsx
import React from 'react';
import {Audio, Sequence, staticFile, useVideoConfig} from 'remotion';
import {MUSIC_CATALOG} from '../music.generated';
import {voice} from '../voice.generated';

/**
 * Background music for a composition. Pastecut edits the `music` literal for you (Music tab), so keep it a plain object:
 *   export const music = {id: 'music/my-song-01', vol: 0.25, at: 0, fadeIn: 1, fadeOut: 2, duck: true};
 * and render ONE <MusicTrack {...music} /> inside the main component.
 *   id       music library id (Music tab shows it)
 *   vol      0 to 2, level of the bed (0.2 to 0.35 is a normal bed under speech)
 *   at       seconds into the video where the music starts
 *   from     seconds into the song where playback starts (skip a slow intro)
 *   fadeIn / fadeOut   seconds
 *   loop     repeat the song until the video ends (default true)
 *   duck     lower the music while the voiceover speaks (default true); duckTo = level while speaking, 0.05 to 1 (default 0.3)
 *   muted    silence it without deleting it
 */
export type MusicProps = {id?: string; vol?: number; at?: number; from?: number; fadeIn?: number; fadeOut?: number; loop?: boolean; duck?: boolean; duckTo?: number; muted?: boolean};

// Speech intervals in video seconds, from the generated voice timing. Short pauses inside a sentence do not release the duck.
const speech: Array<[number, number]> = (() => {
  const out: Array<[number, number]> = [];
  for (const seg of voice.segments) {
    const words = seg.words && seg.words.length ? seg.words.map((w) => [seg.start + w.s, seg.start + w.e] as [number, number]) : [[seg.start, seg.end] as [number, number]];
    for (const [s, e] of words) {
      const last = out[out.length - 1];
      if (last && s - last[1] < 0.45) last[1] = Math.max(last[1], e);
      else out.push([s, e]);
    }
  }
  return out;
})();

const ATTACK = 0.18;
const RELEASE = 0.7;

/** 1 when nobody speaks, `to` while speaking, smooth in between. Same shape the Export tab's final mix uses. */
export const duckGain = (t: number, to: number): number => {
  let g = 1;
  for (const [s, e] of speech) {
    let v = 1;
    if (t >= s && t < s + ATTACK) v = 1 - (1 - to) * ((t - s) / ATTACK);
    else if (t >= s + ATTACK && t < e) v = to;
    else if (t >= e && t < e + RELEASE) v = to + (1 - to) * ((t - e) / RELEASE);
    if (v < g) g = v;
  }
  return g;
};

export const MusicTrack: React.FC<MusicProps> = ({id, vol = 0.25, at = 0, from = 0, fadeIn = 0, fadeOut = 0, loop = true, duck = true, duckTo = 0.3, muted = false}) => {
  const {fps, durationInFrames} = useVideoConfig();
  const item = id ? MUSIC_CATALOG[id] : undefined;
  if (!item || muted) return null;
  const start = Math.max(0, Math.round(at * fps));
  const length = durationInFrames - start;
  if (length <= 0) return null;
  const total = length / fps; // seconds of music we play
  const level = Math.max(0, Math.min(4, vol * (item.gain ?? 1)));
  const to = Math.max(0.05, Math.min(1, duckTo));
  const volume = (frame: number) => {
    const t = frame / fps; // seconds since the music started
    let g = level;
    if (fadeIn > 0) g *= Math.min(1, t / fadeIn);
    if (fadeOut > 0) g *= Math.max(0, Math.min(1, (total - t) / fadeOut));
    if (duck) g *= duckGain(at + t, to);
    return Math.max(0, g);
  };
  return (
    <Sequence from={start} durationInFrames={length} layout="none">
      <Audio src={staticFile(item.file)} startFrom={Math.round(Math.max(0, from) * fps)} loop={loop} loopVolumeCurveBehavior="extend" volume={volume} />
    </Sequence>
  );
};
