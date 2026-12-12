import React from 'react';
import {AbsoluteFill, Easing, interpolate, useCurrentFrame, useVideoConfig} from 'remotion';

// Centered title with an optional subtitle. Fades and rises in. Give `duration` (total frames) to fade out at the end.
// background 'transparent' (default) makes it an overlay; give a colour for a full title card.
export const TitleCard: React.FC<{
  title?: string;
  subtitle?: string;
  color?: string;
  background?: string;
  duration?: number;
}> = ({title = 'Title', subtitle = '', color = '#ffffff', background = 'transparent', duration = 0}) => {
  const f = useCurrentFrame();
  const {width, height} = useVideoConfig();
  const u = Math.min(width, height) / 100;
  const inT = interpolate(f, [0, 14], [0, 1], {easing: Easing.out(Easing.cubic), extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  const outT = duration > 0 ? interpolate(f, [duration - 12, duration], [1, 0], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'}) : 1;
  return (
    <AbsoluteFill style={{background, alignItems: 'center', justifyContent: 'center', textAlign: 'center', fontFamily: 'Arial, sans-serif', color, opacity: inT * outT, padding: '8%'}}>
      <div style={{transform: `translateY(${(1 - inT) * u * 3}px)`}}>
        <div style={{fontSize: u * 9, fontWeight: 900, lineHeight: 1.1}}>{title}</div>
        {subtitle ? <div style={{fontSize: u * 3.4, marginTop: u * 2, opacity: 0.85}}>{subtitle}</div> : null}
      </div>
    </AbsoluteFill>
  );
};
