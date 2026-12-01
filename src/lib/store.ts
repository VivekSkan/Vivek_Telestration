import { openDB, type IDBPDatabase } from 'idb';
import type { Contribution, Game, Round } from './types';

const DB_NAME = 'vivek-telestrations';
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * All persistence goes through this interface so storage can be swapped later
 * (for example for an online mode) without touching the game logic.
 */
export interface GameStore {
  purgeOld(): Promise<void>;
  currentGame(): Promise<Game | null>;
  createGame(): Promise<Game>;
  deleteGame(gameId: string): Promise<void>;
  listRounds(gameId: string): Promise<Round[]>;
  createRound(round: Round): Promise<void>;
  updateRound(round: Round): Promise<void>;
  deleteRound(roundId: string): Promise<void>;
  listContributions(roundId: string): Promise<Contribution[]>;
  getContribution(roundId: string, index: number): Promise<Contribution | undefined>;
  /** Write-once: rejects if the page already exists. There is deliberately no update method. */
  lockContribution(c: Contribution, roundAfter?: Round): Promise<void>;
  namesInGame(gameId: string): Promise<string[]>;
  getMeta<T>(key: string): Promise<T | undefined>;
  setMeta(key: string, value: unknown): Promise<void>;
}

let dbp: Promise<IDBPDatabase> | null = null;
function db() {
  dbp ??= openDB(DB_NAME, 1, {
    upgrade(d) {
      d.createObjectStore('games', { keyPath: 'id' });
      const rounds = d.createObjectStore('rounds', { keyPath: 'id' });
      rounds.createIndex('gameId', 'gameId');
      const c = d.createObjectStore('contributions', { keyPath: ['roundId', 'index'] });
      c.createIndex('roundId', 'roundId');
      c.createIndex('gameId', 'gameId');
      d.createObjectStore('meta');
    },
  });
  return dbp;
}

export const store: GameStore = {
  async purgeOld() {
    const d = await db();
    const games: Game[] = await d.getAll('games');
    const now = Date.now();
    for (const g of games) if (now - g.createdAt > MAX_AGE_MS) await this.deleteGame(g.id);
  },

  async currentGame() {
    const d = await db();
    const games: Game[] = await d.getAll('games');
    games.sort((a, b) => b.createdAt - a.createdAt);
    return games[0] ?? null;
  },

  async createGame() {
    const d = await db();
    const g: Game = { id: crypto.randomUUID(), createdAt: Date.now() };
    await d.put('games', g);
    return g;
  },

  async deleteGame(gameId) {
    const d = await db();
    const tx = d.transaction(['games', 'rounds', 'contributions'], 'readwrite');
    const rounds = await tx.objectStore('rounds').index('gameId').getAllKeys(gameId);
    for (const r of rounds) await tx.objectStore('rounds').delete(r);
    const cKeys = await tx.objectStore('contributions').index('gameId').getAllKeys(gameId);
    for (const k of cKeys) await tx.objectStore('contributions').delete(k);
    await tx.objectStore('games').delete(gameId);
    await tx.done;
  },

  async listRounds(gameId) {
    const d = await db();
    const rounds: Round[] = await d.getAllFromIndex('rounds', 'gameId', gameId);
    return rounds.sort((a, b) => a.createdAt - b.createdAt);
  },

  async createRound(round) {
    await (await db()).put('rounds', round);
  },

  async updateRound(round) {
    await (await db()).put('rounds', round);
  },

  async deleteRound(roundId) {
    const d = await db();
    const tx = d.transaction(['rounds', 'contributions'], 'readwrite');
    const keys = await tx.objectStore('contributions').index('roundId').getAllKeys(roundId);
    for (const k of keys) await tx.objectStore('contributions').delete(k);
    await tx.objectStore('rounds').delete(roundId);
    await tx.done;
  },

  async listContributions(roundId) {
    const d = await db();
    const all: Contribution[] = await d.getAllFromIndex('contributions', 'roundId', roundId);
    return all.sort((a, b) => a.index - b.index);
  },

  async getContribution(roundId, index) {
    return (await db()).get('contributions', [roundId, index]);
  },

  async lockContribution(c, roundAfter) {
    const d = await db();
    const tx = d.transaction(['contributions', 'rounds'], 'readwrite');
    await tx.objectStore('contributions').add(c); // add() throws if the key exists
    if (roundAfter) await tx.objectStore('rounds').put(roundAfter);
    await tx.done;
  },

  async namesInGame(gameId) {
    const d = await db();
    const all: Contribution[] = await d.getAllFromIndex('contributions', 'gameId', gameId);
    all.sort((a, b) => b.submittedAt - a.submittedAt);
    const seen = new Set<string>();
    const names: string[] = [];
    for (const c of all) {
      const key = c.participantName.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        names.push(c.participantName);
      }
    }
    return names;
  },

  async getMeta(key) {
    return (await (await db()).get('meta', key)) as never;
  },

  async setMeta(key, value) {
    await (await db()).put('meta', value, key);
  },
};
