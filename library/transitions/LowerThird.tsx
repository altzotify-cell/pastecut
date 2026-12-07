import React from 'react';
import {AbsoluteFill, Easing, interpolate, useCurrentFrame, useVideoConfig} from 'remotion';

// Name / title bar that slides in from the left. Give `duration` (total frames it stays on screen) to make it slide out again;
// leave it at 0 to keep it up until the sequence ends. Sizes come from the video size; on 9:16 it sits above the bottom safe zone.
export const LowerThird: React.FC<{
  title?: string;
  subtitle?: string;
  color?: string;
  accent?: string;
  textColor?: string;
  duration?: number;
}> = ({title = 'Your title', subtitle = '', color = '#151926', accent = '#f0cb45', textColor = '#ffffff', duration = 0}) => {
  const f = useCurrentFrame();
  const {width, height} = useVideoConfig();
  const vertical = height > width;
  const inT = interpolate(f, [0, 18], [0, 1], {easing: Easing.out(Easing.cubic), extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  const outT = duration > 0 ? interpolate(f, [duration - 14, duration], [0, 1], {easing: Easing.in(Easing.cubic), extrapolateLeft: 'clamp', extrapolateRight: 'clamp'}) : 0;
  const x = (1 - inT) * -width * 0.8 + outT * -width * 0.8;
  const u = Math.min(width, height) / 100; // 1 unit = 1% of the short side
  return (
    <AbsoluteFill style={{justifyContent: 'flex-end', alignItems: 'flex-start', paddingLeft: width * 0.06, paddingBottom: vertical ? height * 0.22 : height * 0.08}}>
      <div style={{transform: `translateX(${x}px)`, background: color, color: textColor, borderLeft: `${Math.max(5, u * 0.8)}px solid ${accent}`, padding: `${u * 1.6}px ${u * 3}px`, fontFamily: 'Arial, sans-serif', maxWidth: '80%'}}>
        <div style={{fontSize: u * 5.2, fontWeight: 800, lineHeight: 1.15}}>{title}</div>
        {subtitle ? <div style={{fontSize: u * 2.6, marginTop: u * 0.8, opacity: 0.82}}>{subtitle}</div> : null}
      </div>
    </AbsoluteFill>
  );
};
