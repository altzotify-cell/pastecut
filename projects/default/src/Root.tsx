// Pastecut owns this file: it registers every file in src/compositions automatically.
import React from 'react';
import {Composition} from 'remotion';
import {compositions} from './registry.generated';

// Remotion refuses to start when two compositions share an id. Skip the second one (with a warning)
// instead of letting one bad file take the whole preview down.
const seen = new Set<string>();

export const Root: React.FC = () => {
  seen.clear();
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
        return (
          <Comp
            key={file}
            id={id}
            component={mod.default}
            durationInFrames={m.durationInFrames ?? 150}
            fps={m.fps ?? 30}
            width={m.width ?? 1920}
            height={m.height ?? 1080}
            defaultProps={m.defaultProps ?? {}}
          />
        );
      })}
    </>
  );
};
