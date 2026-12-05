import type { ContribType, Prefs } from './types';

export const MIN_ROUND = 3;
export const MAX_ROUND = 19; // largest odd number up to 20
export const DEFAULT_ROUND = 5;

export const SPEEDS = [1, 1.5, 2, 2.5, 3];

export const DEFAULT_PREFS: Prefs = {
  writeSecs: 30,
  drawSecs: 40,
  guessSecs: 30,
  reviewSecs: 30,
  roundSize: DEFAULT_ROUND,
  replaySpeed: 2,
};

export function validRoundSize(n: number): boolean {
  return Number.isInteger(n) && n >= MIN_ROUND && n <= MAX_ROUND && n % 2 === 1;
}

/** Strict alternation: write, then draw / guess / draw / guess ... */
export function activityFor(index: number): ContribType {
  if (index === 0) return 'phrase';
  return index % 2 === 1 ? 'drawing' : 'guess';
}

/** A round may only end when the count is odd, at least 3, and the last page is a guess. */
export function canEndRound(types: ContribType[]): boolean {
  const n = types.length;
  return n >= MIN_ROUND && n % 2 === 1 && types[n - 1] === 'guess';
}

export function secsFor(type: ContribType, p: Prefs): number {
  return type === 'phrase' ? p.writeSecs : type === 'drawing' ? p.drawSecs : p.guessSecs;
}

export const LABEL: Record<ContribType, string> = {
  phrase: 'Phrase',
  drawing: 'Drawing',
  guess: 'Guess',
};

export const INSTRUCTION: Record<ContribType, string> = {
  phrase: 'Write a phrase with your finger',
  drawing: 'Draw what you see',
  guess: 'Write what you think this drawing shows',
};

export function sequenceText(size: number): string {
  const parts = ['Write'];
  for (let i = 1; i < size; i++) parts.push(i % 2 === 1 ? 'Draw' : 'Guess');
  return parts.join(' \u2192 ');
}
