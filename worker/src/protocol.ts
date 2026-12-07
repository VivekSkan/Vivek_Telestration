/** Messages between phones and a room. Keep in sync with src/online/protocol.ts in the app. */

export type ClientMsg =
  | { type: 'ping' }
  | { type: 'join'; name: string; playerId?: string; token?: string; hostKey?: string }
  | { type: 'set_watching'; watching: boolean }
  | { type: 'leave' };

export interface PlayerView {
  id: string;
  name: string;
  watching: boolean;
  connected: boolean;
  isHost: boolean;
}

export type ServerMsg =
  | { type: 'hello' }
  | { type: 'pong' }
  | { type: 'joined'; you: { id: string; token: string; name: string; isHost: boolean } }
  | { type: 'lobby'; players: PlayerView[]; hostId: string | null }
  | { type: 'left' }
  | { type: 'error'; code: string; message: string };

export const MAX_PLAYERS = 19;
export const MAX_NAME_LENGTH = 24;
