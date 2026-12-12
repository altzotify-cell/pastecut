import React from 'react';
import {AbsoluteFill, Easing, interpolate, useCurrentFrame} from 'remotion';

// Wrap a scene (children). It whips in from the side with motion blur and settles. direction = side it comes from.
export const Whip: React.FC<{
  children?: React.ReactNode;
  direction?: 'left' | 'right' | 'up' | 'down';
  duration?: number;
  blur?: number; // peak blur in px
}> = ({children, direction = 'left', duration = 18, blur = 18}) => {
  const f = useCurrentFrame();
  const d = Math.max(1, duration);
  const start = direction === 'left' || direction === 'up' ? -110 : 110;
  const pos = interpolate(f, [0, d], [start, 0], {easing: Easing.out(Easing.cubic), extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  const b = interpolate(f, [0, d], [blur, 0], {easing: Easing.out(Easing.quad), extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  const move = direction === 'left' || direction === 'right' ? `translateX(${pos}%)` : `translateY(${pos}%)`;
  return <AbsoluteFill style={{transform: pos === 0 ? undefined : move, filter: b > 0.05 ? `blur(${b}px)` : undefined}}>{children}</AbsoluteFill>;
};
