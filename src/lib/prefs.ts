import { DEFAULT_PREFS, validRoundSize } from './rules';
import type { Prefs } from './types';

const KEY = 'vt_prefs';

const clamp = (n: unknown, lo: number, hi: number, fallback: number) =>
  typeof n === 'number' && isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : fallback;

export function loadPrefs(): Prefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    const d = DEFAULT_PREFS;
    return {
      writeSecs: clamp(raw.writeSecs, 5, 300, d.writeSecs),
      drawSecs: clamp(raw.drawSecs, 5, 300, d.drawSecs),
      guessSecs: clamp(raw.guessSecs, 5, 300, d.guessSecs),
      reviewSecs: clamp(raw.reviewSecs, 5, 300, d.reviewSecs),
      roundSize: validRoundSize(raw.roundSize) ? raw.roundSize : d.roundSize,
      replaySpeed: typeof raw.replaySpeed === 'number' ? raw.replaySpeed : d.replaySpeed,
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function savePrefs(p: Prefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    /* storage unavailable: keep playing with in-memory prefs */
  }
}

const HINT_KEY = 'vt_install_hint_dismissed';
export const installHintDismissed = () => {
  try {
    return localStorage.getItem(HINT_KEY) === '1';
  } catch {
    return false;
  }
};
export const dismissInstallHint = () => {
  try {
    localStorage.setItem(HINT_KEY, '1');
  } catch {
    /* ignore */
  }
};
