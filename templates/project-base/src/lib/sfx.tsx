// FILE: templates/project-base/src/lib/sfx.tsx
import React from 'react';
import {Audio, Sequence, staticFile, useVideoConfig} from 'remotion';
import {SFX_CATALOG} from '../sfx.generated';

export type SfxCue = {at: number; id?: string; vol?: number; muted?: boolean; missing?: string};

export const SfxTrack: React.FC<{cues: SfxCue[]; volume?: number}> = ({cues, volume = 1}) => {
  const {fps, durationInFrames} = useVideoConfig();
  return (
    <>
      {cues.filter((cue) => cue.id && !cue.muted && Number.isFinite(cue.at)).map((cue, index) => {
        const item = SFX_CATALOG[cue.id];
        if (!item) return null;
        const peakFrame = Math.round(Math.max(0, cue.at) * fps);
        const peakSourceFrame = Math.round(item.peak_s * fps);
        const start = Math.max(0, peakFrame - peakSourceFrame);
        const sourceOffset = Math.max(0, peakSourceFrame - peakFrame);
        const length = Math.max(1, Math.round((item.duration * fps) - sourceOffset));
        const duration = Math.min(length, durationInFrames - start);
        if (duration <= 0) return null;
        return (
          <Sequence key={`${cue.id}-${index}`} from={start} durationInFrames={duration} layout="none">
            <Audio src={staticFile(item.file)} startFrom={sourceOffset} volume={Math.max(0, Math.min(4, Number(cue.vol ?? 1) * volume * (item.gain ?? 1)))}/>
          </Sequence>
        );
      })}
    </>
  );
};
