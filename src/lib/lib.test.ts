import { describe, expect, it } from 'vitest';
import { activityFor, canEndRound, sequenceText, validRoundSize } from './rules';
import { buildTimeline } from './timeline';
import type { ContribType, Stroke } from './types';

describe('rules', () => {
  it('accepts only odd sizes from 3 to 19', () => {
    expect([3, 5, 7, 19].every(validRoundSize)).toBe(true);
    expect([2, 4, 6, 18, 20, 1, 21, -3, 5.5].some(validRoundSize)).toBe(false);
  });

  it('alternates activities strictly', () => {
    const seq = Array.from({ length: 7 }, (_, i) => activityFor(i));
    expect(seq).toEqual(['phrase', 'drawing', 'guess', 'drawing', 'guess', 'drawing', 'guess']);
  });

  it('only allows ending after an odd turn >= 3 that is a guess', () => {
    const upTo = (n: number): ContribType[] => Array.from({ length: n }, (_, i) => activityFor(i));
    expect([0, 1, 2, 4, 6].map((n) => canEndRound(upTo(n)))).toEqual([false, false, false, false, false]);
    expect([3, 5, 7].map((n) => canEndRound(upTo(n)))).toEqual([true, true, true]);
  });

  it('property: any round that can end is odd length and ends with a guess', () => {
    for (let n = 0; n <= 19; n++) {
      const types = Array.from({ length: n }, (_, i) => activityFor(i));
      if (canEndRound(types)) {
        expect(n % 2).toBe(1);
        expect(types[n - 1]).toBe('guess');
      }
    }
  });

  it('describes the sequence', () => {
    expect(sequenceText(5)).toBe('Write \u2192 Draw \u2192 Guess \u2192 Draw \u2192 Guess');
  });
});

describe('timeline', () => {
  const s = (t0: number, t1: number): Stroke => ({ pts: [[0, 0, t0], [1, 1, t1]] });

  it('caps long pauses and preserves stroke durations', () => {
    const { strokes, duration } = buildTimeline([s(5000, 5500), s(20000, 20300)], 400);
    expect(strokes[0].pts[0][2]).toBe(400);
    expect(strokes[0].pts[1][2]).toBe(900);
    expect(strokes[1].pts[0][2]).toBe(1300);
    expect(duration).toBe(1600);
  });

  it('handles empty input', () => {
    expect(buildTimeline([]).duration).toBe(0);
  });
});
