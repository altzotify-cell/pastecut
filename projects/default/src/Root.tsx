// Pastecut owns this file: it registers every file in src/compositions automatically.
import React from 'react';
import {AbsoluteFill, Composition, Sequence, getRemotionEnvironment} from 'remotion';
import {compositions} from './registry.generated';
import {PREVIEW_SCALE} from './preview.generated';

// Remotion refuses to start when two compositions share an id. Skip the second one (with a warning)
// instead of letting one bad file take the whole preview down.
const seen = new Set<string>();

// Preview quality (Studio only). The Studio canvas is made PREVIEW_SCALE times the real size and the
// video is drawn inside it with a CSS scale. The composition still sees its real width/height through
// useVideoConfig(), so layouts do not change. `remotion render` / `still` never scale (isRendering).
const envScale = (): number => {
  try {
    const env: any = getRemotionEnvironment();
    if (env.isRendering || !env.isStudio) return 1;
  } catch {
    return 1;
  }
  const s = Number(PREVIEW_SCALE);
  return Number.isFinite(s) && s > 0 && s <= 4 ? s : 1;
};

const Scaled: React.FC<{Comp: React.ComponentType<any>; W: number; H: number; s: number; [k: string]: any}> = ({Comp, W, H, s, ...props}) => (
  <AbsoluteFill style={{overflow: 'hidden'}}>
    <div style={{width: W, height: H, transform: `scale(${s})`, transformOrigin: '0 0', position: 'absolute', left: 0, top: 0}}>
      <Sequence layout="none" width={W} height={H} showInTimeline={false}>
        <Comp {...props} />
      </Sequence>
    </div>
  </AbsoluteFill>
);

export const Root: React.FC = () => {
  seen.clear();
  const s = envScale();
  return (
    <>
      {compositions.map(({file, mod}) => {
        if (!mod || typeof mod.default !== 'function') {
          console.warn(`[pastecut] ${file} has no default export component, skipped`);
          return null;
        }
        const m = mod.meta ?? {};
        const rawId = String(m.id ?? file.split('/').pop()!);
        const id = rawId.replace(/[^A-Za-z0-9-]/g, '-');
        if (seen.has(id)) {
          console.warn(`[pastecut] ${file} uses the id "${id}" which another composition already has, skipped`);
          return null;
        }
        seen.add(id);
        const Comp: any = Composition;
        const W: number = m.width ?? 1920;
        const H: number = m.height ?? 1080;
        const scaled = s !== 1;
        const Inner: any = mod.default;
        const Wrapped: React.FC<any> = (props) => <Scaled Comp={Inner} W={W} H={H} s={s} {...props} />;
        return (
          <Comp
            key={file + ':' + s}
            id={id}
            component={scaled ? Wrapped : mod.default}
            durationInFrames={m.durationInFrames ?? 150}
            fps={m.fps ?? 30}
            width={scaled ? Math.max(2, Math.round(W * s)) : W}
            height={scaled ? Math.max(2, Math.round(H * s)) : H}
            defaultProps={m.defaultProps ?? {}}
          />
        );
      })}
    </>
  );
};
