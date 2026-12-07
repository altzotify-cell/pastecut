import React from 'react';
import {AbsoluteFill, Easing, interpolate, useCurrentFrame} from 'remotion';

// A solid colour shape grows from the centre until it covers the screen.
// mode 'inout' (default): grows in `duration` frames, then shrinks away again (total 2 x duration). Cut your scene at the middle.
// mode 'in': grows and stays. mode 'out': starts covered and shrinks away.
export const ShapeReveal: React.FC<{
  color?: string;
  shape?: 'circle' | 'square';
  duration?: number;
  mode?: 'inout' | 'in' | 'out';
}> = ({color = '#f0cb45', shape = 'circle', duration = 24, mode = 'inout'}) => {
  const f = useCurrentFrame();
  const d = Math.max(1, duration);
  const ease = Easing.inOut(Easing.cubic);
  const opts = {easing: ease, extrapolateLeft: 'clamp' as const, extrapolateRight: 'clamp' as const};
  // size: 0 = nothing, 1 = covers every corner
  const size =
    mode === 'in' ? interpolate(f, [0, d], [0, 1], opts)
    : mode === 'out' ? interpolate(f, [0, d], [1, 0], opts)
    : interpolate(f, [0, d, 2 * d], [0, 1, 0], opts);
  if (size <= 0) return null;
  // circle radius is a percentage of sqrt((w^2+h^2)/2); 71% reaches the corners, 75% is safe
  const clip = shape === 'circle' ? `circle(${size * 75}% at 50% 50%)` : `inset(${(1 - size) * 50}% ${(1 - size) * 50}% round ${(1 - size) * 4}%)`;
  return <AbsoluteFill style={{background: color, clipPath: clip}} />;
};
