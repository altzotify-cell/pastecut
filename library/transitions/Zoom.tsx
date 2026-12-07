import React from 'react';
import {AbsoluteFill, Easing, interpolate, useCurrentFrame} from 'remotion';

// Wrap a scene (children). It scales from `from` to `to` over `duration` frames, easing out.
// from 1.35 -> to 1 = zoom out into place. from 0.6 -> to 1 = zoom in from small. fade = also fade in.
export const Zoom: React.FC<{children?: React.ReactNode; from?: number; to?: number; duration?: number; fade?: boolean}> = ({children, from = 1.35, to = 1, duration = 24, fade = false}) => {
  const f = useCurrentFrame();
  const d = Math.max(1, duration);
  const s = interpolate(f, [0, d], [from, to], {easing: Easing.out(Easing.cubic), extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  const o = fade ? interpolate(f, [0, Math.min(d, 12)], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'}) : 1;
  return <AbsoluteFill style={{transform: `scale(${s})`, opacity: o}}>{children}</AbsoluteFill>;
};
