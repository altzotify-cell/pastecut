import React from 'react';
import {AbsoluteFill, Easing, interpolate, spring, useCurrentFrame, useVideoConfig} from 'remotion';

export const meta = {
  id: 'Hello',
  durationInFrames: 120,
  fps: 30,
  width: 1920,
  height: 1080,
  defaultProps: {title: 'Pastecut works', subtitle: 'Paste code from any LLM, see it here'},
};

type Props = {title: string; subtitle: string};

const Hello: React.FC<Props> = ({title, subtitle}) => {
  const frame = useCurrentFrame();
  const {fps, width, height} = useVideoConfig();
  const u = Math.min(width, height) / 100; // 1 unit = 1% of the short side

  const pop = spring({frame, fps, config: {damping: 14, stiffness: 120}});
  const bar = interpolate(frame, [10, 40], [0, 1], {
    easing: Easing.out(Easing.cubic),
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const sub = interpolate(frame, [30, 55], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});

  return (
    <AbsoluteFill
      style={{
        background: 'linear-gradient(135deg, #151926, #232a3f)',
        justifyContent: 'center',
        alignItems: 'center',
        fontFamily: 'system-ui, Segoe UI, sans-serif',
        color: '#e7eaf3',
      }}
    >
      <div style={{transform: `scale(${0.8 + 0.2 * pop})`, opacity: pop, fontSize: u * 9, fontWeight: 700}}>
        {title}
      </div>
      <div
        style={{
          height: u * 0.8,
          width: u * 40 * bar,
          background: '#f0cb45',
          margin: `${u * 2}px 0`,
          borderRadius: u,
        }}
      />
      <div style={{opacity: sub, transform: `translateY(${(1 - sub) * u * 2}px)`, fontSize: u * 3.4, color: '#8c95b0'}}>
        {subtitle}
      </div>
    </AbsoluteFill>
  );
};

export default Hello;
