import React from 'react';
import {AbsoluteFill, interpolate, random, useCurrentFrame, useVideoConfig} from 'remotion';

// Wrap a scene (children). For `duration` frames it jitters: coloured ghost copies and shifted horizontal slices that
// calm down to a clean picture. After `duration` frames it shows the children untouched. Deterministic (seeded by frame).
export const Glitch: React.FC<{
  children?: React.ReactNode;
  intensity?: number; // peak slice shift, in % of the width
  duration?: number;
  slices?: number;
}> = ({children, intensity = 4, duration = 18, slices = 4}) => {
  const f = useCurrentFrame();
  const {width} = useVideoConfig();
  const calm = interpolate(f, [0, duration], [1, 0], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  if (calm <= 0) return <AbsoluteFill>{children}</AbsoluteFill>;
  const shift = (intensity / 100) * width * calm;
  const bands = Array.from({length: slices}, (_, i) => {
    const top = random(`glitch-top-${f}-${i}`) * 90;
    const h = 3 + random(`glitch-h-${f}-${i}`) * 14;
    const dx = (random(`glitch-dx-${f}-${i}`) - 0.5) * 2 * shift;
    return {top, bottom: Math.max(0, 100 - top - h), dx};
  });
  const ghost = Math.max(2, width * 0.004) * calm * 4;
  return (
    <AbsoluteFill style={{overflow: 'hidden'}}>
      <AbsoluteFill>{children}</AbsoluteFill>
      <AbsoluteFill style={{mixBlendMode: 'screen', opacity: 0.3 * calm, transform: `translateX(${ghost}px)`, filter: 'hue-rotate(160deg) saturate(2)'}}>{children}</AbsoluteFill>
      {bands.map((b, i) => (
        <AbsoluteFill key={i} style={{clipPath: `inset(${b.top}% 0 ${b.bottom}% 0)`, transform: `translateX(${b.dx}px)`}}>{children}</AbsoluteFill>
      ))}
    </AbsoluteFill>
  );
};
