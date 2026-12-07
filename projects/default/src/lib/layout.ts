// Pastecut owns this file (it is rewritten when Pastecut updates). Import it from compositions: import {useLayout} from '../lib/layout';
import {useVideoConfig} from 'remotion';

/**
 * useLayout(): orientation, safe zones and size helpers for the current composition size.
 * Safe zones are in pixels and follow the 9:16 social-app rule of thumb: keep text and logos
 * out of the top 12%, bottom 22% and the 8% side margins (apps draw buttons and captions there).
 * For 16:9 and square the margins are small (5%).
 *
 *   const {orientation, safe, u, unit, pick, safeStyle} = useLayout();
 *   - u:         1% of the short side (fontSize: 6 * u)
 *   - unit:      1 = a 1080 px short side (fontSize: 64 * unit), the same idea on a different scale
 *   - pick(landscape, portrait, square?): choose a value per orientation, e.g. pick(120, 80)
 *   - safeStyle: spread into an <AbsoluteFill style={{...safeStyle}}> to keep content inside the safe area
 *   <div style={{position: 'absolute', left: safe.left, right: safe.right, top: safe.top, bottom: safe.bottom}}>...</div>
 */
export type Layout = {
  orientation: 'landscape' | 'portrait' | 'square';
  width: number;
  height: number;
  ratio: number;
  safe: {top: number; bottom: number; left: number; right: number};
  /** 1 unit = 1% of the short side, so sizes scale with the composition */
  u: number;
  /** 1 = a 1080 px short side */
  unit: number;
  isLandscape: boolean;
  isPortrait: boolean;
  isSquare: boolean;
  pick: <T>(landscape: T, portrait: T, square?: T) => T;
  safeStyle: {paddingTop: number; paddingBottom: number; paddingLeft: number; paddingRight: number};
};

export const useLayout = (): Layout => {
  const {width, height} = useVideoConfig();
  const orientation = width === height ? 'square' : height > width ? 'portrait' : 'landscape';
  const portrait = orientation === 'portrait';
  const safe = portrait
    ? {top: height * 0.12, bottom: height * 0.22, left: width * 0.08, right: width * 0.08}
    : {top: height * 0.05, bottom: height * 0.05, left: width * 0.05, right: width * 0.05};
  const pick = <T,>(landscape: T, portraitValue: T, square?: T): T =>
    orientation === 'landscape' ? landscape : orientation === 'portrait' ? portraitValue : square !== undefined ? square : landscape;
  return {
    orientation, width, height, ratio: width / height, safe,
    u: Math.min(width, height) / 100,
    unit: Math.min(width, height) / 1080,
    isLandscape: orientation === 'landscape', isPortrait: portrait, isSquare: orientation === 'square',
    pick,
    safeStyle: {paddingTop: safe.top, paddingBottom: safe.bottom, paddingLeft: safe.left, paddingRight: safe.right},
  };
};
