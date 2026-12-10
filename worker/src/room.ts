import { DurableObject } from 'cloudflare:workers';
import {
  DEFAULT_SETTINGS,
  MAX_NAME_LENGTH,
  MAX_PLAYERS,
  MIN_PLAYERS_TO_START,
  type ClientMsg,
  type EndReason,
  type Kind,
  type PageType,
  type PlayerView,
  type RoundPage,
  type RoundView,
  type ShareLevel,
  type ServerMsg,
  type Settings,
  type Stroke,
  type TurnEndReason,
  type TurnInfo,
} from './protocol';

/** Defaults, in seconds. Tests shorten them with environment variables. */
const DEFAULT_IDLE_SECS = 6 * 60 * 60;
const DEFAULT_HOST_AWAY_SECS = 10 * 60;
const DEFAULT_NUDGE_SECS = 5 * 60;
/** At most this many messages from one connection in a short window. */
const FLOOD_WINDOW_MS = 2000;
const FLOOD_MAX_MESSAGES = 25;
const MAX_MESSAGE_CHARS = 700_000;
const MAX_SMALL_MESSAGE_CHARS = 4096;
/** A page may arrive this long after its deadline (network delay). */
const SUBMIT_GRACE_MS = 4000;
/** A player who just disconnected still counts as available for this long. */
const AVAILABLE_GRACE_MS = 120_000;
const MAX_STROKES = 600;
const MAX_POINTS = 30_000;

export interface RoomEnv {
  /** Lowest timer a host may set, in seconds. Only lowered in automated tests. */
  MIN_SECS?: string;
  /** Idle seconds before a room is deleted (default 6 hours). */
  IDLE_SECS?: string;
  /** Seconds a host can be away before the room host may take over (default 10 minutes). */
  HOST_AWAY_SECS?: string;
  /** Seconds an open turn may sit unclaimed before the round host is nudged (default 5 minutes). */
  NUDGE_SECS?: string;
  /** Automatic round limit: one active round per this many players (default 2). */
  PLAYERS_PER_ROUND?: string;
  /** Highest number of rounds that can be active at once (default 6). */
  MAX_ACTIVE_ROUNDS?: string;
}

type Meta = 'created' | 'lastActive' | 'hostKey' | 'hostId' | 'settings';

interface PlayerRow {
  id: string;
  name: string;
  token: string;
  watching: number;
  joined_at: number;
  last_seen: number;
  /** What this player last completed: a drawing, or a writing-type page (phrase or guess). */
  last_kind: 'draw' | 'write' | null;
}
interface RoundRow {
  id: string;
  host_id: string;
  host_name: string;
  status: 'active' | 'finished';
  created_at: number;
  ended_at: number | null;
  ended_reason: EndReason | null;
  host_seen: number;
  share: ShareLevel;
  open_since: number | null;
  nudged: number;
  next_idx: number;
  claim_player: string | null;
  claim_name: string | null;
  phase: 'review' | 'work' | null;
  deadline: number | null;
  restarts: number;
  work_started: number | null;
}
interface PageRow {
  round_id: string;
  idx: number;
  player_id: string;
  name: string;
  type: PageType;
  strokes: string;
}
interface Attachment {
  playerId?: string;
}

const typeFor = (idx: number): PageType => (idx === 0 ? 'phrase' : idx % 2 === 1 ? 'drawing' : 'guess');
const kindFor = (idx: number): Kind => (idx === 0 ? 'write' : idx % 2 === 1 ? 'draw' : 'guess');
const secsFor = (kind: Kind, s: Settings) => (kind === 'write' ? s.writeSecs : kind === 'draw' ? s.drawSecs : s.guessSecs);

function randomHex(bytes: number): string {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Compares two strings without leaking where they differ. */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function cleanName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LENGTH);
}

/** Checks and tidies strokes from a phone. Returns null if anything is off. */
function validateStrokes(raw: unknown): Stroke[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_STROKES) return null;
  const out: Stroke[] = [];
  let total = 0;
  for (const s of raw) {
    const pts = (s as { pts?: unknown } | null)?.pts;
    if (!Array.isArray(pts) || pts.length === 0) return null;
    total += pts.length;
    if (total > MAX_POINTS) return null;
    const clean: Stroke['pts'] = [];
    for (const p of pts) {
      if (!Array.isArray(p) || p.length !== 3) return null;
      const [x, y, t] = p as unknown[];
      if (typeof x !== 'number' || typeof y !== 'number' || typeof t !== 'number') return null;
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(t)) return null;
      clean.push([Math.min(1, Math.max(0, x)), Math.min(1, Math.max(0, y)), Math.max(0, Math.min(600_000, Math.round(t)))]);
    }
    out.push({ pts: clean });
  }
  return out;
}

export class Room extends DurableObject<RoomEnv> {
  /** Message counts per connection, used to cut off floods. Reset when the object restarts, which is fine. */
  private floods = new WeakMap<WebSocket, { start: number; count: number }>();

  constructor(ctx: DurableObjectState, env: RoomEnv) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => this.createSchema());
  }

  /** Creates the tables. Also run again after a room expires, so the object stays usable. */
  private createSchema() {
      const sql = this.ctx.storage.sql;
      sql.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
      sql.exec(
        'CREATE TABLE IF NOT EXISTS players (id TEXT PRIMARY KEY, name TEXT NOT NULL, token TEXT NOT NULL, watching INTEGER NOT NULL DEFAULT 0, joined_at INTEGER NOT NULL, last_seen INTEGER NOT NULL DEFAULT 0, last_kind TEXT)',
      );
      try {
        sql.exec('ALTER TABLE players ADD COLUMN last_seen INTEGER NOT NULL DEFAULT 0');
      } catch {
        /* column already exists */
      }
      sql.exec(
        `CREATE TABLE IF NOT EXISTS rounds (
          id TEXT PRIMARY KEY, host_id TEXT NOT NULL, host_name TEXT NOT NULL, status TEXT NOT NULL,
          created_at INTEGER NOT NULL, ended_at INTEGER, ended_reason TEXT, host_seen INTEGER NOT NULL DEFAULT 0, share TEXT NOT NULL DEFAULT 'me', open_since INTEGER, nudged INTEGER NOT NULL DEFAULT 0,
          next_idx INTEGER NOT NULL DEFAULT 0, claim_player TEXT, claim_name TEXT, phase TEXT, deadline INTEGER,
          restarts INTEGER NOT NULL DEFAULT 0, work_started INTEGER)`,
      );
      sql.exec(
        'CREATE TABLE IF NOT EXISTS pages (round_id TEXT NOT NULL, idx INTEGER NOT NULL, player_id TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL, strokes TEXT NOT NULL, submitted_at INTEGER NOT NULL, PRIMARY KEY (round_id, idx))',
      );
      try {
        sql.exec("ALTER TABLE rounds ADD COLUMN share TEXT NOT NULL DEFAULT 'me'");
      } catch {
        /* column already exists */
      }
      for (const alter of ['ALTER TABLE players ADD COLUMN last_kind TEXT', 'ALTER TABLE rounds ADD COLUMN open_since INTEGER', 'ALTER TABLE rounds ADD COLUMN nudged INTEGER NOT NULL DEFAULT 0']) {
        try {
          sql.exec(alter);
        } catch {
          /* column already exists */
        }
      }
      sql.exec('CREATE TABLE IF NOT EXISTS participation (round_id TEXT NOT NULL, player_id TEXT NOT NULL, PRIMARY KEY (round_id, player_id))');
  }

  // ---------- storage helpers ----------
  private q<T>(sql: string, ...args: unknown[]): T[] {
    return this.ctx.storage.sql.exec(sql, ...args).toArray() as unknown as T[];
  }
  private run(sql: string, ...args: unknown[]) {
    this.ctx.storage.sql.exec(sql, ...args);
  }
  private getMeta(key: Meta): string | undefined {
    return this.q<{ value: string }>('SELECT value FROM meta WHERE key = ?', key)[0]?.value;
  }
  private setMeta(key: Meta, value: string) {
    this.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
  }
  private deleteMeta(key: Meta) {
    this.run('DELETE FROM meta WHERE key = ?', key);
  }
  private markActive() {
    this.setMeta('lastActive', String(Date.now()));
  }
  private secsFromEnv(value: string | undefined, fallback: number): number {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  }
  private idleMs(): number {
    return this.secsFromEnv(this.env.IDLE_SECS, DEFAULT_IDLE_SECS) * 1000;
  }
  private hostAwayMs(): number {
    return this.secsFromEnv(this.env.HOST_AWAY_SECS, DEFAULT_HOST_AWAY_SECS) * 1000;
  }
  private nudgeMs(): number {
    return this.secsFromEnv(this.env.NUDGE_SECS, DEFAULT_NUDGE_SECS) * 1000;
  }
  /** True when this player has been disconnected for longer than the away limit (or is gone). */
  private isAway(playerId: string, connected: Set<string>, now: number): boolean {
    const p = this.player(playerId);
    return !p || (!connected.has(p.id) && now - p.last_seen >= this.hostAwayMs());
  }
  private intFromEnv(value: string | undefined, fallback: number): number {
    const n = Number(value);
    return Number.isInteger(n) && n >= 1 ? n : fallback;
  }
  /** The most rounds the room can ever run at once. */
  private roundsCeiling(): number {
    return this.intFromEnv(this.env.MAX_ACTIVE_ROUNDS, 6);
  }
  /** How many rounds may be active now: the host's choice, or one per N players. */
  private roundsCap(): number {
    const ceiling = this.roundsCeiling();
    const chosen = this.settings().roundsAtOnce;
    if (chosen !== null && Number.isInteger(chosen)) return Math.min(ceiling, Math.max(1, chosen));
    const perRound = this.intFromEnv(this.env.PLAYERS_PER_ROUND, 2);
    return Math.min(ceiling, Math.max(1, Math.floor(this.players().length / perRound)));
  }
  private minSecs(): number {
    const n = Number(this.env.MIN_SECS);
    return Number.isFinite(n) && n >= 1 ? n : 5;
  }
  private settings(): Settings {
    try {
      return { ...DEFAULT_SETTINGS, ...(JSON.parse(this.getMeta('settings') ?? '{}') as Partial<Settings>) };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }
  private players(): PlayerRow[] {
    return this.q<PlayerRow>('SELECT * FROM players ORDER BY joined_at, id');
  }
  private player(id: string): PlayerRow | undefined {
    return this.q<PlayerRow>('SELECT * FROM players WHERE id = ?', id)[0];
  }
  private rounds(): RoundRow[] {
    return this.q<RoundRow>('SELECT * FROM rounds ORDER BY created_at, id');
  }
  private round(id: string): RoundRow | undefined {
    return this.q<RoundRow>('SELECT * FROM rounds WHERE id = ?', id)[0];
  }
  private activeRounds(): RoundRow[] {
    return this.q<RoundRow>("SELECT * FROM rounds WHERE status = 'active' ORDER BY created_at, id");
  }
  private claimOf(playerId: string): RoundRow | undefined {
    return this.q<RoundRow>("SELECT * FROM rounds WHERE status = 'active' AND claim_player = ?", playerId)[0];
  }
  private pages(roundId: string): PageRow[] {
    return this.q<PageRow>('SELECT * FROM pages WHERE round_id = ? ORDER BY idx', roundId);
  }
  private tookPart(roundId: string, playerId: string): boolean {
    return this.q('SELECT 1 FROM participation WHERE round_id = ? AND player_id = ?', roundId, playerId).length > 0;
  }
  private markTookPart(roundId: string, playerId: string) {
    this.run('INSERT OR IGNORE INTO participation (round_id, player_id) VALUES (?, ?)', roundId, playerId);
  }

  /** The round host can end a round. So can the room host once the round host has left or been away too long. */
  private canEndRound(r: RoundRow, playerId: string, connected: Set<string>, now: number): boolean {
    if (r.status !== 'active') return false;
    if (r.host_id === playerId) return true;
    return this.getMeta('hostId') === playerId && this.isAway(r.host_id, connected, now);
  }

  /** The round host always can. Others only once the host has shared it with them. */
  private canView(r: RoundRow, playerId: string): boolean {
    if (r.status !== 'finished') return false;
    if (r.host_id === playerId) return true;
    if (r.share === 'lobby') return true;
    if (r.share === 'players') return this.pages(r.id).some((p) => p.player_id === playerId);
    return false;
  }

  // ---------- sockets ----------
  private attachment(ws: WebSocket): Attachment {
    return (ws.deserializeAttachment() as Attachment | null) ?? {};
  }
  private socketsOf(playerId: string): WebSocket[] {
    return this.ctx.getWebSockets().filter((ws) => this.attachment(ws).playerId === playerId);
  }
  private connectedIds(): Set<string> {
    const ids = new Set<string>();
    for (const ws of this.ctx.getWebSockets()) {
      const id = this.attachment(ws).playerId;
      if (id) ids.add(id);
    }
    return ids;
  }
  private send(ws: WebSocket, msg: ServerMsg) {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      /* socket already closed */
    }
  }
  private sendTo(playerId: string, msg: ServerMsg) {
    for (const ws of this.socketsOf(playerId)) this.send(ws, msg);
  }
  private error(ws: WebSocket, code: string, message: string) {
    this.send(ws, { type: 'error', code, message });
  }
  private detach(ws: WebSocket) {
    try {
      ws.serializeAttachment({} satisfies Attachment);
    } catch {
      /* already closed */
    }
  }

  // ---------- lobby ----------
  /**
   * Alternation: after writing (a phrase or a guess), a player must take an open drawing before more writing.
   * It only applies while a drawing is actually open to them, so it can never deadlock the room.
   */
  private mustDrawFirst(playerId: string): boolean {
    if (this.player(playerId)?.last_kind !== 'write' || this.claimOf(playerId)) return false;
    return this.activeRounds().some((r) => r.next_idx > 0 && kindFor(r.next_idx) === 'draw' && !r.claim_player && !this.tookPart(r.id, playerId));
  }

  private canStartReason(playerId: string): string | null {
    const count = this.players().length;
    if (count < MIN_PLAYERS_TO_START) return `At least ${MIN_PLAYERS_TO_START} players are needed to start a round.`;
    if (this.claimOf(playerId)) return 'Finish your current turn first.';
    const cap = this.roundsCap();
    if (this.activeRounds().length >= cap) {
      const noun = cap === 1 ? 'round' : 'rounds';
      return this.settings().roundsAtOnce !== null ? `The room is limited to ${cap} active ${noun} at a time.` : `With ${count} players, the room can have ${cap} active ${noun} at a time.`;
    }
    if (this.mustDrawFirst(playerId)) return 'A drawing is waiting. Take it first.';
    return null;
  }

  private lobbyFor(playerId: string): ServerMsg {
    const connected = this.connectedIds();
    const hostId = this.getMeta('hostId') ?? null;
    const allRounds = this.rounds();
    const busy = new Set(allRounds.filter((r) => r.status === 'active' && r.claim_player).map((r) => r.claim_player as string));
    const players: PlayerView[] = this.players().map((p) => ({
      id: p.id,
      name: p.name,
      watching: p.watching === 1,
      connected: connected.has(p.id),
      isHost: p.id === hostId,
      busy: busy.has(p.id),
    }));
    const iHaveClaim = busy.has(playerId);
    const mustDraw = this.mustDrawFirst(playerId);
    const now = Date.now();
    const rounds: RoundView[] = [];
    for (const r of allRounds) {
      const mine = r.host_id === playerId;
      if (r.status === 'finished' && !this.canView(r, playerId)) continue;
      const active = r.status === 'active';
      const taken = this.tookPart(r.id, playerId);
      const open = active && r.next_idx > 0 && !r.claim_player && !taken && !iHaveClaim;
      const blocked = open && mustDraw && kindFor(r.next_idx) === 'guess';
      rounds.push({
        id: r.id,
        hostId: r.host_id,
        hostName: r.host_name,
        status: r.status,
        pages: this.pages(r.id).length,
        waiting: active ? kindFor(r.next_idx) : null,
        claimedBy: active ? r.claim_name : null,
        claimable: open && !blocked,
        taken,
        needsDrawFirst: blocked,
        mine,
        canEnd: this.canEndRound(r, playerId, connected, now),
        share: r.share,
        reason: r.ended_reason ?? undefined,
        unseen: mine && r.status === 'finished' && r.host_seen === 0 ? true : undefined,
      });
    }
    return { type: 'lobby', players, hostId, settings: this.settings(), rounds, canStart: this.canStartReason(playerId), maxRounds: this.roundsCap(), roundsCeiling: this.roundsCeiling() };
  }

  private broadcastLobby() {
    for (const ws of this.ctx.getWebSockets()) {
      const id = this.attachment(ws).playerId;
      if (id) this.send(ws, this.lobbyFor(id));
    }
  }

  // ---------- turns ----------
  private turnFor(r: RoundRow, notice?: string): TurnInfo {
    const s = this.settings();
    const kind = kindFor(r.next_idx);
    let prompt: Stroke[] | null = null;
    if (r.next_idx > 0) {
      const prev = this.q<PageRow>('SELECT * FROM pages WHERE round_id = ? AND idx = ?', r.id, r.next_idx - 1)[0];
      prompt = prev ? (JSON.parse(prev.strokes) as Stroke[]) : [];
    }
    return {
      roundId: r.id,
      kind,
      phase: r.phase ?? 'work',
      deadline: r.deadline ?? Date.now(),
      serverNow: Date.now(),
      workSecs: secsFor(kind, s),
      reviewSecs: s.reviewSecs,
      prompt,
      notice,
    };
  }

  private sendTurn(r: RoundRow, notice?: string) {
    if (r.claim_player) this.sendTo(r.claim_player, { type: 'turn', turn: this.turnFor(r, notice) });
  }

  private clearClaim(roundId: string) {
    this.run(
      'UPDATE rounds SET claim_player = NULL, claim_name = NULL, phase = NULL, deadline = NULL, restarts = 0, work_started = NULL, open_since = ?, nudged = 0 WHERE id = ?',
      Date.now(),
      roundId,
    );
  }

  /** Returns the claimed turn to the pool (or cancels the round if it was the opening phrase). */
  private releaseClaim(r: RoundRow, reason: TurnEndReason, message: string) {
    const who = r.claim_player;
    this.clearClaim(r.id);
    if (who) this.sendTo(who, { type: 'turn_ended', reason, message });
    if (r.next_idx === 0) this.cancelRound(r);
    else this.evaluateRoundEnd(r.id);
  }

  private cancelRound(r: RoundRow) {
    this.run('DELETE FROM pages WHERE round_id = ?', r.id);
    this.run('DELETE FROM participation WHERE round_id = ?', r.id);
    this.run('DELETE FROM rounds WHERE id = ?', r.id);
    this.sendTo(r.host_id, { type: 'round_ended', roundId: r.id, reason: 'cancelled', pages: 0 });
  }

  /** Finalizes a round at its last completed guess. A round with no guess is cancelled. */
  private endRound(r: RoundRow, reason: EndReason) {
    const pages = this.pages(r.id);
    const lastGuess = pages.reduce((acc, p) => (p.type === 'guess' ? p.idx : acc), -1);
    if (r.claim_player) {
      this.sendTo(r.claim_player, { type: 'turn_ended', reason: 'round_ended', message: 'This round has ended.' });
    }
    if (lastGuess < 0) {
      this.cancelRound(r);
      return;
    }
    for (const p of pages) {
      if (p.idx > lastGuess) {
        this.sendTo(p.player_id, {
          type: 'notice',
          message: `Your drawing in ${r.host_name}'s round was not guessed, so it will not appear in the reveal.`,
        });
      }
    }
    this.run('DELETE FROM pages WHERE round_id = ? AND idx > ?', r.id, lastGuess);
    this.clearClaim(r.id);
    this.run("UPDATE rounds SET status = 'finished', ended_at = ?, ended_reason = ?, host_seen = 0 WHERE id = ?", Date.now(), reason, r.id);
    this.sendTo(r.host_id, { type: 'round_ended', roundId: r.id, reason, pages: lastGuess + 1 });
  }

  /** Players who can still take turns: connected (or just dropped) and not marked Just watching. */
  private availablePlayers(): PlayerRow[] {
    const connected = this.connectedIds();
    const now = Date.now();
    return this.players().filter((p) => p.watching === 0 && (connected.has(p.id) || now - p.last_seen < AVAILABLE_GRACE_MS));
  }

  /** Auto-ends a round that can no longer be extended to finish on a guess. */
  private evaluateRoundEnd(roundId: string) {
    const r = this.round(roundId);
    if (!r || r.status !== 'active' || r.claim_player) return;
    const pages = this.pages(r.id);
    const last = pages[pages.length - 1];
    if (!last) return;
    const remaining = this.availablePlayers().filter((p) => !this.tookPart(r.id, p.id)).length;
    const need = last.type === 'drawing' ? 1 : 2;
    if (remaining < need) this.endRound(r, remaining === 0 ? 'everyone_played' : 'not_enough_players');
  }

  private evaluateAll() {
    for (const r of this.activeRounds()) this.evaluateRoundEnd(r.id);
  }

  /** Moves claims along when their deadlines pass. */
  private processDeadlines(now: number) {
    for (const r of this.activeRounds()) {
      if (!r.claim_player || r.deadline === null) continue;
      if (r.phase === 'review' && now >= r.deadline) {
        const secs = secsFor(kindFor(r.next_idx), this.settings());
        this.run("UPDATE rounds SET phase = 'work', deadline = ?, work_started = ? WHERE id = ?", now + secs * 1000, now, r.id);
        this.sendTurn(this.round(r.id) as RoundRow);
      } else if (r.phase === 'work' && now >= r.deadline + SUBMIT_GRACE_MS) {
        this.releaseClaim(r, 'timeout', 'Time ran out, so the turn went back to the pool.');
      }
    }
  }

  /** Tells a round host when nobody has picked up their next turn for a while. */
  private processNudges(now: number) {
    for (const r of this.activeRounds()) {
      if (r.claim_player || r.next_idx === 0 || r.open_since === null || r.nudged === 1) continue;
      if (now >= r.open_since + this.nudgeMs()) {
        this.run('UPDATE rounds SET nudged = 1 WHERE id = ?', r.id);
        this.sendTo(r.host_id, { type: 'notice', message: 'Nobody has picked up the next turn in your round for a while. You can end it from Your rounds.' });
      }
    }
  }

  /** If the room host has been away too long, the longest-standing connected player takes over. */
  private processRoomHost(now: number) {
    const hostId = this.getMeta('hostId');
    if (!hostId) return;
    const connected = this.connectedIds();
    if (!this.isAway(hostId, connected, now)) return;
    const next = this.players().find((p) => p.id !== hostId && connected.has(p.id));
    if (next) this.setMeta('hostId', next.id);
  }

  private async reschedule() {
    const now = Date.now();
    let wake = Number(this.getMeta('lastActive') ?? now) + this.idleMs();
    for (const r of this.activeRounds()) {
      if (r.claim_player && r.deadline !== null) wake = Math.min(wake, r.phase === 'work' ? r.deadline + SUBMIT_GRACE_MS : r.deadline);
    }
    for (const r of this.activeRounds()) {
      if (!r.claim_player && r.next_idx > 0 && r.open_since !== null && r.nudged === 0) wake = Math.min(wake, r.open_since + this.nudgeMs());
    }
    const connected = this.connectedIds();
    for (const p of this.players()) {
      if (connected.has(p.id)) continue;
      if (now - p.last_seen < AVAILABLE_GRACE_MS) wake = Math.min(wake, p.last_seen + AVAILABLE_GRACE_MS);
      if (now - p.last_seen < this.hostAwayMs()) wake = Math.min(wake, p.last_seen + this.hostAwayMs());
    }
    await this.ctx.storage.setAlarm(Math.max(wake, now + 50));
  }

  // ---------- HTTP ----------
  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);

    if (url.pathname === '/init' && req.method === 'POST') {
      if (this.getMeta('created')) return new Response('exists', { status: 409 });
      let hostKey = '';
      try {
        const body = (await req.json()) as { hostKey?: unknown };
        if (typeof body.hostKey === 'string') hostKey = body.hostKey;
      } catch {
        /* no body */
      }
      this.setMeta('created', String(Date.now()));
      if (hostKey) this.setMeta('hostKey', hostKey);
      this.markActive();
      await this.reschedule();
      return new Response('ok', { status: 201 });
    }

    if (!this.getMeta('created')) return new Response('not found', { status: 404 });

    if (url.pathname === '/info') {
      return Response.json({
        createdAt: Number(this.getMeta('created')),
        connections: this.ctx.getWebSockets().length,
        players: this.players().length,
        maxPlayers: MAX_PLAYERS,
      });
    }

    if (url.pathname === '/ws' && req.headers.get('Upgrade') === 'websocket') {
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1]);
      pair[1].serializeAttachment({} satisfies Attachment);
      this.markActive();
      this.send(pair[1], { type: 'hello' });
      return new Response(null, { status: 101, webSocket: pair[0] });
    }

    return new Response('not found', { status: 404 });
  }

  // ---------- WebSocket events ----------
  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    if (typeof message !== 'string' || message.length > MAX_MESSAGE_CHARS) {
      ws.close(1009, 'message not allowed');
      return;
    }
    let msg: ClientMsg;
    try {
      msg = JSON.parse(message) as ClientMsg;
    } catch {
      ws.close(1003, 'bad json');
      return;
    }
    if (typeof msg !== 'object' || msg === null || typeof msg.type !== 'string') {
      ws.close(1003, 'bad message');
      return;
    }
    if (msg.type !== 'submit' && message.length > MAX_SMALL_MESSAGE_CHARS) {
      ws.close(1009, 'message too large');
      return;
    }
    const nowMs = Date.now();
    const flood = this.floods.get(ws);
    if (!flood || nowMs - flood.start > FLOOD_WINDOW_MS) this.floods.set(ws, { start: nowMs, count: 1 });
    else if (++flood.count > FLOOD_MAX_MESSAGES) {
      ws.close(1008, 'too many messages');
      return;
    }
    this.markActive();
    const me = this.attachment(ws).playerId;

    if (msg.type === 'ping') {
      this.send(ws, { type: 'pong' });
      return;
    }
    if (msg.type === 'join') {
      this.handleJoin(ws, msg);
    } else if (!me) {
      this.error(ws, 'not_joined', 'Join the room first.');
      return;
    } else {
      switch (msg.type) {
        case 'set_watching':
          this.run('UPDATE players SET watching = ? WHERE id = ?', msg.watching === true ? 1 : 0, me);
          this.evaluateAll();
          this.broadcastLobby();
          break;
        case 'set_settings':
          this.handleSettings(ws, me, msg.settings);
          break;
        case 'start_round':
          this.handleStartRound(ws, me);
          break;
        case 'claim':
          this.handleClaim(ws, me, msg.roundId);
          break;
        case 'ready':
          this.handleReady(me);
          break;
        case 'pass':
          this.handlePass(ws, me);
          break;
        case 'submit':
          this.handleSubmit(ws, me, msg.strokes);
          break;
        case 'end_round':
          this.handleEndRound(ws, me, msg.roundId);
          break;
        case 'ack_round':
          this.run('UPDATE rounds SET host_seen = 1 WHERE id = ? AND host_id = ?', msg.roundId, me);
          this.broadcastLobby();
          break;
        case 'get_round':
          this.handleGetRound(ws, me, msg.roundId);
          break;
        case 'share_round':
          this.handleShare(ws, me, msg.roundId, msg.level);
          break;
        case 'remove_player':
          this.handleRemove(ws, me, msg.playerId);
          break;
        case 'leave':
          this.handleLeave(ws, me);
          break;
        default:
          this.error(ws, 'unknown_message', 'Unknown message.');
      }
    }
    await this.reschedule();
  }

  private handleJoin(ws: WebSocket, msg: Extract<ClientMsg, { type: 'join' }>) {
    if (this.attachment(ws).playerId) return this.error(ws, 'already_joined', 'Already in the room.');
    const now = Date.now();

    // Rejoin with a private token stored on the phone.
    if (typeof msg.playerId === 'string' && typeof msg.token === 'string') {
      const p = this.player(msg.playerId);
      if (!p || !safeEqual(p.token, msg.token)) {
        return this.error(ws, 'rejoin_failed', 'You are no longer in this room.');
      }
      // A newer connection replaces any older one for the same player.
      for (const other of this.socketsOf(p.id)) {
        if (other !== ws) {
          this.detach(other);
          try {
            other.close(1000, 'replaced');
          } catch {
            /* ignore */
          }
        }
      }
      this.run('UPDATE players SET last_seen = ? WHERE id = ?', now, p.id);
      ws.serializeAttachment({ playerId: p.id } satisfies Attachment);
      this.send(ws, { type: 'joined', you: { id: p.id, token: p.token, name: p.name, isHost: p.id === this.getMeta('hostId') } });
      const claim = this.claimOf(p.id);
      if (claim) this.sendTurn(claim);
      this.broadcastLobby();
      return;
    }

    if (this.players().length >= MAX_PLAYERS) return this.error(ws, 'room_full', `This room is full (${MAX_PLAYERS} players).`);

    const base = cleanName(msg.name);
    if (!base) return this.error(ws, 'bad_name', 'Enter a name.');
    const taken = new Set(this.players().map((p) => p.name.toLowerCase()));
    let name = base;
    for (let n = 2; taken.has(name.toLowerCase()); n++) {
      const suffix = ` ${n}`;
      name = base.slice(0, MAX_NAME_LENGTH - suffix.length) + suffix;
    }

    const id = crypto.randomUUID();
    const token = randomHex(16);
    this.run('INSERT INTO players (id, name, token, watching, joined_at, last_seen) VALUES (?, ?, ?, 0, ?, ?)', id, name, token, now, now);

    // The creator proves they made the room with a secret key, so nobody can snipe the host role.
    const hostKey = this.getMeta('hostKey');
    if (!this.getMeta('hostId') && hostKey && typeof msg.hostKey === 'string' && safeEqual(hostKey, msg.hostKey)) {
      this.setMeta('hostId', id);
    }

    ws.serializeAttachment({ playerId: id } satisfies Attachment);
    this.send(ws, { type: 'joined', you: { id, token, name, isHost: id === this.getMeta('hostId') } });
    this.broadcastLobby();
  }

  private handleSettings(ws: WebSocket, me: string, raw: unknown) {
    if (me !== this.getMeta('hostId')) return this.error(ws, 'forbidden', 'Only the room host can change timers.');
    const min = this.minSecs();
    const s = raw as Partial<Settings> | null;
    const keys = ['writeSecs', 'drawSecs', 'guessSecs', 'reviewSecs'] as const;
    const next: Settings = { ...this.settings() };
    for (const k of keys) {
      const v = s?.[k];
      if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > 300) {
        return this.error(ws, 'bad_settings', `Timers must be whole seconds from ${min} to 300.`);
      }
      next[k] = v;
    }
    if (s && 'roundsAtOnce' in s && s.roundsAtOnce !== undefined) {
      const v = s.roundsAtOnce;
      if (v !== null && (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > this.roundsCeiling())) {
        return this.error(ws, 'bad_settings', `Rounds at once must be from 1 to ${this.roundsCeiling()}.`);
      }
      next.roundsAtOnce = v;
    }
    this.setMeta('settings', JSON.stringify(next));
    this.broadcastLobby();
  }

  private handleStartRound(ws: WebSocket, me: string) {
    const blocked = this.canStartReason(me);
    if (blocked) return this.error(ws, 'cannot_start', blocked);
    const p = this.player(me);
    if (!p) return;
    const now = Date.now();
    const id = crypto.randomUUID();
    const secs = this.settings().writeSecs;
    this.run(
      "INSERT INTO rounds (id, host_id, host_name, status, created_at, next_idx, claim_player, claim_name, phase, deadline, restarts, work_started) VALUES (?, ?, ?, 'active', ?, 0, ?, ?, 'work', ?, 0, ?)",
      id,
      me,
      p.name,
      now,
      me,
      p.name,
      now + secs * 1000,
      now,
    );
    this.markTookPart(id, me);
    this.run('UPDATE players SET watching = 0 WHERE id = ?', me);
    this.sendTurn(this.round(id) as RoundRow);
    this.broadcastLobby();
  }

  private handleClaim(ws: WebSocket, me: string, roundId: unknown) {
    const r = typeof roundId === 'string' ? this.round(roundId) : undefined;
    if (!r || r.status !== 'active' || r.next_idx === 0) return this.error(ws, 'round_not_found', 'That round is no longer open.');
    if (r.claim_player) return this.error(ws, 'already_claimed', 'Someone else just took that turn.');
    if (this.claimOf(me)) return this.error(ws, 'already_busy', 'Finish your current turn first.');
    if (this.tookPart(r.id, me)) return this.error(ws, 'already_taken_part', 'You have already taken part in that round.');
    if (kindFor(r.next_idx) === 'guess' && this.mustDrawFirst(me)) return this.error(ws, 'draw_first', 'A drawing is waiting. Take it first.');
    const p = this.player(me);
    if (!p) return;
    const now = Date.now();
    this.run(
      "UPDATE rounds SET claim_player = ?, claim_name = ?, phase = 'review', deadline = ?, restarts = 0, work_started = NULL, open_since = NULL, nudged = 0 WHERE id = ?",
      me,
      p.name,
      now + this.settings().reviewSecs * 1000,
      r.id,
    );
    this.markTookPart(r.id, me);
    this.run('UPDATE players SET watching = 0 WHERE id = ?', me);
    this.sendTurn(this.round(r.id) as RoundRow);
    this.broadcastLobby();
  }

  private handleReady(me: string) {
    const r = this.claimOf(me);
    if (!r || r.phase !== 'review') return;
    const now = Date.now();
    const secs = secsFor(kindFor(r.next_idx), this.settings());
    this.run("UPDATE rounds SET phase = 'work', deadline = ?, work_started = ? WHERE id = ?", now + secs * 1000, now, r.id);
    this.sendTurn(this.round(r.id) as RoundRow);
  }

  private handlePass(ws: WebSocket, me: string) {
    const r = this.claimOf(me);
    if (!r || r.phase !== 'review' || r.next_idx === 0) return this.error(ws, 'cannot_pass', 'You can only pass while reviewing.');
    this.releaseClaim(r, 'passed', 'You passed. You cannot take another turn in that round.');
    this.broadcastLobby();
  }

  private handleSubmit(ws: WebSocket, me: string, raw: unknown) {
    const r = this.claimOf(me);
    if (!r || r.phase !== 'work' || r.deadline === null) return this.error(ws, 'no_active_turn', 'You have no active turn.');
    const now = Date.now();
    if (now > r.deadline + SUBMIT_GRACE_MS) return this.error(ws, 'too_late', 'Time has run out.');
    const strokes = validateStrokes(raw);
    if (!strokes) return this.error(ws, 'bad_strokes', 'That page could not be saved.');

    if (strokes.length === 0) {
      // Blank page: the timer restarts once, then the turn goes back to the pool.
      if (r.restarts < 1) {
        const secs = secsFor(kindFor(r.next_idx), this.settings());
        this.run('UPDATE rounds SET restarts = 1, deadline = ?, work_started = ? WHERE id = ?', now + secs * 1000, now, r.id);
        this.sendTurn(this.round(r.id) as RoundRow, 'Nothing on the page, so the timer restarted. This only happens once.');
        return;
      }
      this.releaseClaim(r, 'blank', 'The page was blank again, so the turn went back to the pool.');
      this.broadcastLobby();
      return;
    }

    this.run(
      'INSERT INTO pages (round_id, idx, player_id, name, type, strokes, submitted_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      r.id,
      r.next_idx,
      me,
      r.claim_name ?? this.player(me)?.name ?? 'Player',
      typeFor(r.next_idx),
      JSON.stringify(strokes),
      now,
    );
    this.run('UPDATE rounds SET next_idx = next_idx + 1 WHERE id = ?', r.id);
    this.run('UPDATE players SET last_kind = ? WHERE id = ?', typeFor(r.next_idx) === 'drawing' ? 'draw' : 'write', me);
    this.clearClaim(r.id);
    this.send(ws, { type: 'turn_ended', reason: 'submitted', message: 'Page saved.' });
    this.evaluateRoundEnd(r.id);
    this.broadcastLobby();
  }

  private handleEndRound(ws: WebSocket, me: string, roundId: unknown) {
    const r = typeof roundId === 'string' ? this.round(roundId) : undefined;
    if (!r || r.status !== 'active') return this.error(ws, 'round_not_found', 'That round is no longer active.');
    if (!this.canEndRound(r, me, this.connectedIds(), Date.now())) {
      return this.error(ws, 'forbidden', 'Only the round host can end this round.');
    }
    this.endRound(r, 'host_ended');
    this.broadcastLobby();
  }

  private handleGetRound(ws: WebSocket, me: string, roundId: unknown) {
    const r = typeof roundId === 'string' ? this.round(roundId) : undefined;
    if (!r || r.status !== 'finished') return this.error(ws, 'round_not_found', 'That round is not available.');
    if (!this.canView(r, me)) return this.error(ws, 'forbidden', 'This reveal has not been shared with you.');
    const pages: RoundPage[] = this.pages(r.id).map((p) => ({ idx: p.idx, type: p.type, name: p.name, strokes: JSON.parse(p.strokes) as Stroke[] }));
    this.send(ws, { type: 'round_pages', roundId: r.id, reason: r.ended_reason ?? 'host_ended', pages });
  }

  private handleRemove(ws: WebSocket, me: string, targetId: unknown) {
    if (me !== this.getMeta('hostId')) return this.error(ws, 'forbidden', 'Only the room host can remove players.');
    if (typeof targetId !== 'string' || targetId === me || !this.player(targetId)) return this.error(ws, 'bad_player', 'That player cannot be removed.');
    const claim = this.claimOf(targetId);
    if (claim) this.releaseClaim(claim, 'removed', 'You were removed from the room.');
    this.run('DELETE FROM players WHERE id = ?', targetId);
    for (const sock of this.socketsOf(targetId)) {
      this.send(sock, { type: 'removed' });
      this.detach(sock);
      try {
        sock.close(1000, 'removed');
      } catch {
        /* ignore */
      }
    }
    this.evaluateAll();
    this.broadcastLobby();
  }

  private handleShare(ws: WebSocket, me: string, roundId: unknown, level: unknown) {
    const r = typeof roundId === 'string' ? this.round(roundId) : undefined;
    if (!r || r.status !== 'finished') return this.error(ws, 'round_not_found', 'That round is not available.');
    if (r.host_id !== me) return this.error(ws, 'forbidden', 'Only the round host can share a reveal.');
    const rank: Record<string, number> = { me: 0, players: 1, lobby: 2 };
    if (typeof level !== 'string' || !(level in rank)) return this.error(ws, 'bad_level', 'Choose who can watch.');
    if (rank[level] < rank[r.share]) return this.error(ws, 'cannot_narrow', 'A reveal can be shared more widely, but not taken back.');
    this.run('UPDATE rounds SET share = ? WHERE id = ?', level, r.id);
    this.broadcastLobby();
  }

  private handleLeave(ws: WebSocket, me: string) {
    const claim = this.claimOf(me);
    if (claim) this.releaseClaim(claim, 'removed', 'You left the room.');
    this.run('DELETE FROM players WHERE id = ?', me);
    this.detach(ws);
    if (this.getMeta('hostId') === me) {
      // Pass the host role to the longest-standing player who is still connected, else the oldest player.
      const connected = this.connectedIds();
      const rest = this.players();
      const next = rest.find((p) => connected.has(p.id)) ?? rest[0];
      if (next) this.setMeta('hostId', next.id);
      else this.deleteMeta('hostId');
    }
    this.send(ws, { type: 'left' });
    try {
      ws.close(1000, 'left');
    } catch {
      /* ignore */
    }
    this.evaluateAll();
    this.broadcastLobby();
  }

  private async onDisconnect(ws: WebSocket) {
    const id = this.attachment(ws).playerId;
    this.detach(ws);
    if (id && this.player(id)) {
      this.run('UPDATE players SET last_seen = ? WHERE id = ?', Date.now(), id);
      this.broadcastLobby();
      await this.reschedule();
    }
  }

  async webSocketClose(ws: WebSocket, code: number) {
    await this.onDisconnect(ws);
    try {
      // 1005 and 1006 are reserved and cannot be sent in a close frame.
      ws.close(code === 1005 || code === 1006 ? 1000 : code, 'closing');
    } catch {
      /* already closed */
    }
  }

  async webSocketError(ws: WebSocket) {
    await this.onDisconnect(ws);
    try {
      ws.close(1011, 'error');
    } catch {
      /* ignore */
    }
  }

  async alarm() {
    const now = Date.now();
    const last = Number(this.getMeta('lastActive') ?? 0);
    if (now >= last + this.idleMs()) {
      for (const ws of this.ctx.getWebSockets()) {
        try {
          ws.close(1000, 'room expired');
        } catch {
          /* ignore */
        }
      }
      await this.ctx.storage.deleteAll();
      this.createSchema();
      return;
    }
    this.processDeadlines(now);
    this.processNudges(now);
    this.processRoomHost(now);
    this.evaluateAll();
    this.broadcastLobby();
    await this.reschedule();
  }
}
