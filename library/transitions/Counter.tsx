import React from 'react';
import {AbsoluteFill, Easing, interpolate, useCurrentFrame, useVideoConfig} from 'remotion';

// A number that counts from `from` to `to` over `duration` frames (easing out), then stays. prefix/suffix e.g. '$' and '%'.
export const Counter: React.FC<{
  from?: number;
  to?: number;
  color?: string;
  prefix?: string;
  suffix?: string;
  decimals?: number;
  duration?: number;
}> = ({from = 0, to = 100, color = '#ffffff', prefix = '', suffix = '', decimals = 0, duration = 60}) => {
  const f = useCurrentFrame();
  const {width, height} = useVideoConfig();
  const v = interpolate(f, [0, Math.max(1, duration)], [from, to], {easing: Easing.out(Easing.cubic), extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  const text = v.toLocaleString('en-US', {minimumFractionDigits: decimals, maximumFractionDigits: decimals});
  return (
    <AbsoluteFill style={{alignItems: 'center', justifyContent: 'center', fontFamily: 'Arial, sans-serif', fontSize: Math.min(width, height) * 0.2, fontWeight: 900, color, fontVariantNumeric: 'tabular-nums'}}>
      {prefix}{text}{suffix}
    </AbsoluteFill>
  );
};
