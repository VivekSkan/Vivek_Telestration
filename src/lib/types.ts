export type ContribType = 'phrase' | 'drawing' | 'guess';

/** [x, y, t]: x and y normalized 0-1, t = ms since the page clock started. */
export type Pt = [number, number, number];
export interface Stroke {
  pts: Pt[];
}

export interface Game {
  id: string;
  createdAt: number;
}

export interface Round {
  id: string;
  gameId: string;
  size: number;
  status: 'active' | 'complete';
  endedEarly: boolean;
  /** Number of players who actually took part (set when complete). */
  playerCount: number;
  createdAt: number;
}

export interface Contribution {
  id: string;
  gameId: string;
  roundId: string;
  /** Always 'main' in v2.0 (single chain); kept so multi-chain rounds can be added later. */
  chainId: string;
  index: number;
  type: ContribType;
  participantName: string;
  image: Blob;
  strokes: Stroke[];
  canvasSize: { w: number; h: number };
  startedAt: number;
  submittedAt: number;
  submitReason: 'done' | 'timeout';
}

export interface Prefs {
  writeSecs: number;
  drawSecs: number;
  guessSecs: number;
  /** How long a player can look at the previous page before their turn starts automatically. */
  reviewSecs: number;
  roundSize: number;
  replaySpeed: number;
}
