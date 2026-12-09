/** Messages between phones and a room. Keep in sync with src/online/protocol.ts in the app. */

export type Kind = 'write' | 'draw' | 'guess';
export type PageType = 'phrase' | 'drawing' | 'guess';

/** [x, y, t]: x and y normalized 0-1, t = ms since the page clock started. */
export type Pt = [number, number, number];
export interface Stroke {
  pts: Pt[];
}

export interface Settings {
  writeSecs: number;
  drawSecs: number;
  guessSecs: number;
  reviewSecs: number;
}
export const DEFAULT_SETTINGS: Settings = { writeSecs: 30, drawSecs: 40, guessSecs: 30, reviewSecs: 30 };

export type ClientMsg =
  | { type: 'ping' }
  | { type: 'join'; name: string; playerId?: string; token?: string; hostKey?: string }
  | { type: 'set_watching'; watching: boolean }
  | { type: 'set_settings'; settings: Settings }
  | { type: 'start_round' }
  | { type: 'claim'; roundId: string }
  | { type: 'ready' }
  | { type: 'pass' }
  | { type: 'submit'; strokes: Stroke[] }
  | { type: 'end_round'; roundId: string }
  | { type: 'ack_round'; roundId: string }
  | { type: 'get_round'; roundId: string }
  | { type: 'share_round'; roundId: string; level: ShareLevel }
  | { type: 'remove_player'; playerId: string }
  | { type: 'leave' };

export interface PlayerView {
  id: string;
  name: string;
  watching: boolean;
  connected: boolean;
  isHost: boolean;
  /** Currently holding a claimed turn. */
  busy: boolean;
}

export interface RoundView {
  id: string;
  hostId: string;
  hostName: string;
  status: 'active' | 'finished';
  pages: number;
  /** What the round needs next while active. */
  waiting: Kind | null;
  /** Name of the player currently working on its next turn. */
  claimedBy: string | null;
  /** True if this viewer can claim the open turn right now. */
  claimable: boolean;
  /** True if this viewer has already taken part in the round. */
  taken: boolean;
  /** A guess this viewer could take, but must first take an open drawing (they last wrote). */
  needsDrawFirst: boolean;
  mine: boolean;
  /** True if this viewer may end the round (its host, or the room host when the round host is gone). */
  canEnd: boolean;
  /** Who may watch the finished round. */
  share: ShareLevel;
  /** Finished rounds only. */
  reason?: EndReason;
  /** Host only: true until the host has seen that the round ended. */
  unseen?: boolean;
}

export type ShareLevel = 'me' | 'players' | 'lobby';

export type EndReason = 'host_ended' | 'everyone_played' | 'not_enough_players';

export interface TurnInfo {
  roundId: string;
  kind: Kind;
  phase: 'review' | 'work';
  /** Server clock (ms) when this phase ends. */
  deadline: number;
  serverNow: number;
  workSecs: number;
  reviewSecs: number;
  /** The single page to interpret (null when writing the first phrase). */
  prompt: Stroke[] | null;
  notice?: string;
}

export type TurnEndReason = 'submitted' | 'passed' | 'blank' | 'timeout' | 'round_ended' | 'removed';

export interface RoundPage {
  idx: number;
  type: PageType;
  name: string;
  strokes: Stroke[];
}

export type ServerMsg =
  | { type: 'hello' }
  | { type: 'pong' }
  | { type: 'joined'; you: { id: string; token: string; name: string; isHost: boolean } }
  | { type: 'lobby'; players: PlayerView[]; hostId: string | null; settings: Settings; rounds: RoundView[]; canStart: string | null; maxRounds: number }
  | { type: 'left' }
  | { type: 'removed' }
  | { type: 'turn'; turn: TurnInfo }
  | { type: 'turn_ended'; reason: TurnEndReason; message: string }
  | { type: 'round_ended'; roundId: string; reason: EndReason | 'cancelled'; pages: number }
  | { type: 'notice'; message: string }
  | { type: 'round_pages'; roundId: string; reason: EndReason; pages: RoundPage[] }
  | { type: 'error'; code: string; message: string };

export const MAX_PLAYERS = 19;
export const MAX_NAME_LENGTH = 24;
export const MIN_PLAYERS_TO_START = 3;
/** One active round per 3 players, at least 1 and at most 6. Smaller rooms play fewer rounds at once. */
export const MAX_ROUNDS_CAP = 6;
export const maxActiveRounds = (players: number): number => Math.min(MAX_ROUNDS_CAP, Math.max(1, Math.floor(players / 3)));
