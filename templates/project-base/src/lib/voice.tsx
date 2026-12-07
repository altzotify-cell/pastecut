// Pastecut voice helpers. Managed by Pastecut: pasted code cannot overwrite src/voice.generated.ts,
// but this file is yours to read and import from compositions.
import React from 'react';
import {Audio, Sequence, interpolate, staticFile, useCurrentFrame, useVideoConfig} from 'remotion';
import {voice, captionDefaults, segmentCaptions} from '../voice.generated';
import type {VoiceSegment, VoiceWord} from '../voice.generated';

export type {VoiceSegment, VoiceWord};

export const secondsToFrames = (seconds: number, fps: number): number => Math.round(seconds * fps);

export const getSegment = (id: string): VoiceSegment | undefined => voice.segments.find((s) => s.id === id);

/** Plays the recorded voice. Put ONE <Voiceover /> inside the main composition. `only` limits it to some segment ids. */
export const Voiceover: React.FC<{volume?: number; only?: string[]}> = ({volume = 1, only}) => {
  const {fps} = useVideoConfig();
  return (
    <>
      {voice.segments
        .filter((s) => !only || only.includes(s.id))
        .map((s) => (
          <Sequence key={s.id} from={secondsToFrames(s.start, fps)} durationInFrames={Math.max(1, Math.ceil(s.seconds * fps) + 1)} layout="none">
            <Audio src={staticFile(s.file)} volume={volume} />
          </Sequence>
        ))}
    </>
  );
};

export type SegmentInfo = {
  /** false when the id does not exist (nothing recorded yet) */
  found: boolean;
  /** first frame of the segment in the main timeline */
  from: number;
  durationInFrames: number;
  /** frame relative to the start of the segment (negative before it, can pass the end) */
  localFrame: number;
  /** 0 to 1 while the segment is speaking */
  progress: number;
  /** index into segment.words of the word being spoken, or -1 */
  activeWord: number;
  words: VoiceWord[];
  text: string;
};

/** Timing for one voice segment, relative to the current frame of the main composition. */
export const useSegment = (id: string): SegmentInfo => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const seg = getSegment(id);
  if (!seg) return {found: false, from: 0, durationInFrames: 1, localFrame: frame, progress: 0, activeWord: -1, words: [], text: ''};
  const from = secondsToFrames(seg.start, fps);
  const durationInFrames = Math.max(1, Math.ceil(seg.seconds * fps));
  const localFrame = frame - from;
  const t = localFrame / fps;
  let activeWord = -1;
  for (let i = 0; i < seg.words.length; i++) if (t >= seg.words[i].s) activeWord = i;
  if (activeWord >= 0 && t > seg.words[activeWord].e + 0.35) activeWord = -1;
  return {found: true, from, durationInFrames, localFrame, progress: interpolate(localFrame, [0, durationInFrames], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'}), activeWord, words: seg.words, text: seg.text};
};

export type CaptionStyle = 'karaoke' | 'pop' | 'plain' | 'bold' | 'clean' | 'boxed' | 'pill' | 'oneword' | 'off';
export type CaptionPosition = 'top' | 'middle' | 'bottom';
export type CaptionsProps = {
  /** one segment id, or leave out to follow whichever segment is speaking */
  id?: string;
  style?: CaptionStyle;
  /** words shown at a time */
  maxWords?: number;
  color?: string;
  highlight?: string;
  /** text colour on the highlight pill (style 'pill') */
  highlightText?: string;
  /** explicit pixel size; otherwise the project preset's frame-height fraction is used */
  fontSize?: number;
  fontFamily?: string;
  fontWeight?: number;
  bottom?: number;
  outline?: boolean;
  uppercase?: boolean;
  align?: 'center' | 'left' | 'right';
  position?: CaptionPosition;
  safeZone?: boolean;
  containerStyle?: React.CSSProperties;
};

/** Preset-driven word captions. Timing is sourced from the voice manifest, never guessed by the LLM. */
export const Captions: React.FC<CaptionsProps> = (props) => {
  const frame = useCurrentFrame();
  const {fps, height, width} = useVideoConfig();
  const t = frame / fps;
  const seg = props.id
    ? getSegment(props.id)
    : voice.segments.find((s) => t >= s.start - 0.05 && t < s.end + 0.35);
  if (!seg) return null;

  const preset = {
    ...captionDefaults,
    ...(((segmentCaptions as Record<string, any>)[seg.id]) || {}),
    ...Object.fromEntries(Object.entries(props).filter(([, value]) => value !== undefined)),
  } as Record<string, any>;
  const style = (preset.style || 'karaoke') as CaptionStyle;
  if (style === 'off') return null;
  const local = t - seg.start;
  const words: VoiceWord[] = seg.words.length ? seg.words : [{w: seg.text, s: 0, e: seg.seconds}];
  const maxWords = style === 'oneword' ? 1 : Math.max(1, preset.maxWords || 5);
  const chunks: VoiceWord[][] = [];
  for (let i = 0; i < words.length; i += maxWords) chunks.push(words.slice(i, i + maxWords));
  let ci = 0;
  for (let i = 0; i < chunks.length; i++) if (local >= chunks[i][0].s) ci = i;
  const chunk = chunks[ci];
  const size = props.fontSize ?? Math.round(height * (preset.fontSize || 0.06) * (style === 'oneword' ? 1.35 : 1));
  const safe = preset.safeZone !== false;
  const position = (preset.position || 'bottom') as CaptionPosition;
  const defaultBottom = safe && height > width ? Math.round(height * 0.22) : Math.round(height * 0.1);
  const top = safe && height > width ? Math.round(height * 0.12) : Math.round(height * 0.07);
  const vertical = position === 'top' ? {top: top} : position === 'middle' ? {top: '50%', transform: 'translateY(-50%)'} : {bottom: props.bottom ?? defaultBottom};
  const color = preset.color || '#ffffff';
  const highlight = preset.highlight || '#f0cb45';
  const outline = props.outline ?? (style !== 'clean' && style !== 'plain' && style !== 'boxed');
  const highlightText = preset.highlightText || '#111111';
  const shadow = outline ? `0 0 ${Math.round(size * 0.12)}px rgba(0,0,0,0.9), 0 ${Math.round(size * 0.04)}px ${Math.round(size * 0.2)}px rgba(0,0,0,0.7)` : undefined;
  const boxed = style === 'boxed';
  const weight = props.fontWeight ?? (style === 'clean' || style === 'plain' ? 600 : style === 'bold' ? 900 : 800);

  return (
    <div style={{position: 'absolute', left: 0, right: 0, ...vertical, display: 'flex', justifyContent: 'center', padding: '0 8%', ...props.containerStyle}}>
      <div style={{fontFamily: props.fontFamily || 'system-ui, sans-serif', fontWeight: weight, fontSize: size, lineHeight: 1.2, textAlign: props.align || 'center', textTransform: preset.uppercase ? 'uppercase' : 'none', color, textShadow: shadow, maxWidth: '100%', background: boxed ? 'rgba(0,0,0,0.72)' : undefined, borderRadius: boxed ? Math.round(size * 0.28) : undefined, padding: boxed ? `${Math.round(size * 0.22)}px ${Math.round(size * 0.45)}px` : undefined}}>
        {chunk.map((w, i) => {
          const spoken = local >= w.s;
          const next = chunk[i + 1];
          const tight = local >= w.s && local < Math.max(w.e, w.s + 0.12); // unchanged timing for karaoke/pop/bold
          // pill/oneword stay on a word until the next one starts, so the highlight never flickers off in the gaps
          const sticky = local >= w.s && local < (next ? Math.max(next.s, w.s + 0.05) : Math.max(w.e, w.s + 0.12) + 0.15);
          const active = style === 'pill' || style === 'oneword' ? sticky : tight;
          const k = active ? interpolate(local - w.s, [0, 0.1], [0.94, 1.06], {extrapolateRight: 'clamp'}) : 1;
          let st: React.CSSProperties = {};
          if (style === 'karaoke') st = {color: spoken ? highlight : color};
          else if (style === 'pop') st = {color: active ? highlight : color, display: 'inline-block', transform: `scale(${active ? interpolate(local - w.s, [0, 0.12], [1, 1.18], {extrapolateRight: 'clamp'}) : 1})`};
          else if (style === 'bold') st = {color: active ? highlight : color, fontWeight: 900};
          else if (style === 'pill') st = {display: 'inline-block', color: active ? highlightText : color, background: active ? highlight : 'transparent', borderRadius: 9999, padding: '0 0.25em', margin: '0 -0.2em', textShadow: active ? 'none' : undefined, transform: `scale(${k})`};
          else if (style === 'oneword') st = {display: 'inline-block', color: active ? highlight : color, transform: `scale(${k})`};
          return <React.Fragment key={ci + '-' + i}><span style={st}>{w.w}</span>{i < chunk.length - 1 ? ' ' : ''}</React.Fragment>;
        })}
      </div>
    </div>
  );
};
