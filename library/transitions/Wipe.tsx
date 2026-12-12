import React from 'react';
import {AbsoluteFill, Easing, interpolate, useCurrentFrame, useVideoConfig} from 'remotion';

// A solid colour panel slides across the screen.
// mode 'inout' (default): covers the screen in `duration` frames, then slides away (total 2 x duration). Cut your scene at the middle.
// mode 'in': covers and stays. mode 'out': starts covered and slides away.
// direction = the side the panel comes from (and leaves towards).
export const Wipe: React.FC<{
  color?: string;
  direction?: 'left' | 'right' | 'up' | 'down';
  duration?: number;
  mode?: 'inout' | 'in' | 'out';
}> = ({color = '#f0cb45', direction = 'left', duration = 24, mode = 'inout'}) => {
  const f = useCurrentFrame();
  const {width, height} = useVideoConfig();
  const d = Math.max(1, duration);
  const ease = Easing.inOut(Easing.cubic);
  // cover: 0 = off screen, 1 = fully covering
  let cover: number;
  if (mode === 'in') cover = interpolate(f, [0, d], [0, 1], {easing: ease, extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  else if (mode === 'out') cover = interpolate(f, [0, d], [1, 0], {easing: ease, extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  else cover = interpolate(f, [0, d, 2 * d], [0, 1, 0], {easing: ease, extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  const off = 1 - cover;
  const x = direction === 'left' ? -off * width : direction === 'right' ? off * width : 0;
  const y = direction === 'up' ? -off * height : direction === 'down' ? off * height : 0;
  if (cover <= 0) return null;
  return <AbsoluteFill style={{background: color, transform: `translate(${x}px, ${y}px)`}} />;
};
