import React from 'react';
import {AbsoluteFill, interpolate, useCurrentFrame} from 'remotion';

// The whole screen fades to a colour and back. `duration` = frames to fade in; it fades out in the same time (total 2 x duration).
// Cut your scene at the middle. Use hold to keep the full colour for a few extra frames.
export const ColorFlood: React.FC<{color?: string; duration?: number; hold?: number}> = ({color = '#f0cb45', duration = 12, hold = 0}) => {
  const f = useCurrentFrame();
  const d = Math.max(1, duration);
  const h = Math.max(0, Math.round(hold));
  const clamp = {extrapolateLeft: 'clamp' as const, extrapolateRight: 'clamp' as const};
  // the range must strictly increase, so a zero hold has no repeated point
  const opacity = h > 0 ? interpolate(f, [0, d, d + h, 2 * d + h], [0, 1, 1, 0], clamp) : interpolate(f, [0, d, 2 * d], [0, 1, 0], clamp);
  if (opacity <= 0) return null;
  return <AbsoluteFill style={{background: color, opacity}} />;
};
