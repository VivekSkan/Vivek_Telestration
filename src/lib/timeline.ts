import type { Stroke } from './types';

/**
 * Builds a replay timeline. Long pauses between strokes are capped so that a
 * 40-second page doesn't replay as 20 seconds of thinking time at 2x.
 */
export function buildTimeline(strokes: Stroke[], maxGapMs = 400): { strokes: Stroke[]; duration: number } {
  const out: Stroke[] = [];
  let cursor = 0;
  let prevEnd = 0;
  for (const s of strokes) {
    if (s.pts.length === 0) continue;
    const s0 = s.pts[0][2];
    const s1 = s.pts[s.pts.length - 1][2];
    const gap = Math.max(0, s0 - prevEnd);
    const start = cursor + Math.min(gap, maxGapMs);
    out.push({ pts: s.pts.map(([x, y, t]) => [x, y, start + (t - s0)]) });
    cursor = start + (s1 - s0);
    prevEnd = s1;
  }
  return { strokes: out, duration: cursor };
}
