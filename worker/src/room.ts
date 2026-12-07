import { DurableObject } from 'cloudflare:workers';
import { MAX_NAME_LENGTH, MAX_PLAYERS, type ClientMsg, type PlayerView, type ServerMsg } from './protocol';

/** Rooms are deleted after this long without activity. */
const IDLE_MS = 6 * 60 * 60 * 1000;
const MAX_MESSAGE_CHARS = 4096;

type Meta = 'created' | 'lastActive' | 'hostKey' | 'hostId';
interface PlayerRow {
  id: string;
  name: string;
  token: string;
  watching: number;
  joined_at: number;
}
interface Attachment {
  playerId?: string;
}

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

/**
 * One Durable Object per room. Milestone 2: players, presence, "just watching", rejoin.
 * Rounds, claims and reveals arrive in later milestones.
 */
export class Room extends DurableObject {
  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    ctx.blockConcurrencyWhile(async () => {
      const sql = ctx.storage.sql;
      sql.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
      sql.exec(
        'CREATE TABLE IF NOT EXISTS players (id TEXT PRIMARY KEY, name TEXT NOT NULL, token TEXT NOT NULL, watching INTEGER NOT NULL DEFAULT 0, joined_at INTEGER NOT NULL)',
      );
    });
  }

  // ---------- storage helpers ----------
  private getMeta(key: Meta): string | undefined {
    const row = this.ctx.storage.sql.exec('SELECT value FROM meta WHERE key = ?', key).toArray()[0];
    return row ? (row.value as string) : undefined;
  }
  private setMeta(key: Meta, value: string) {
    this.ctx.storage.sql.exec(
      'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      key,
      value,
    );
  }
  private deleteMeta(key: Meta) {
    this.ctx.storage.sql.exec('DELETE FROM meta WHERE key = ?', key);
  }
  private markActive() {
    this.setMeta('lastActive', String(Date.now()));
  }
  private players(): PlayerRow[] {
    return this.ctx.storage.sql.exec('SELECT * FROM players ORDER BY joined_at, id').toArray() as unknown as PlayerRow[];
  }
  private player(id: string): PlayerRow | undefined {
    return this.players().find((p) => p.id === id);
  }

  // ---------- sockets ----------
  private attachment(ws: WebSocket): Attachment {
    return (ws.deserializeAttachment() as Attachment | null) ?? {};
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
  private error(ws: WebSocket, code: string, message: string) {
    this.send(ws, { type: 'error', code, message });
  }
  private lobbyMessage(): ServerMsg {
    const connected = this.connectedIds();
    const hostId = this.getMeta('hostId') ?? null;
    const players: PlayerView[] = this.players().map((p) => ({
      id: p.id,
      name: p.name,
      watching: p.watching === 1,
      connected: connected.has(p.id),
      isHost: p.id === hostId,
    }));
    return { type: 'lobby', players, hostId };
  }
  private broadcastLobby() {
    const msg = this.lobbyMessage();
    for (const ws of this.ctx.getWebSockets()) {
      if (this.attachment(ws).playerId) this.send(ws, msg);
    }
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
      await this.ctx.storage.setAlarm(Date.now() + IDLE_MS);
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
    if (typeof msg !== 'object' || msg === null) {
      ws.close(1003, 'bad message');
      return;
    }
    this.markActive();

    const me = this.attachment(ws).playerId;
    switch (msg.type) {
      case 'ping':
        this.send(ws, { type: 'pong' });
        return;
      case 'join':
        this.handleJoin(ws, msg);
        return;
      case 'set_watching': {
        if (!me) return this.error(ws, 'not_joined', 'Join the room first.');
        this.ctx.storage.sql.exec('UPDATE players SET watching = ? WHERE id = ?', msg.watching === true ? 1 : 0, me);
        this.broadcastLobby();
        return;
      }
      case 'leave': {
        if (!me) return;
        this.removePlayer(me);
        this.send(ws, { type: 'left' });
        ws.serializeAttachment({} satisfies Attachment);
        try {
          ws.close(1000, 'left');
        } catch {
          /* ignore */
        }
        this.broadcastLobby();
        return;
      }
      default:
        this.error(ws, 'unknown_message', 'Unknown message.');
    }
  }

  private handleJoin(ws: WebSocket, msg: Extract<ClientMsg, { type: 'join' }>) {
    if (this.attachment(ws).playerId) return this.error(ws, 'already_joined', 'Already in the room.');

    // Rejoin with a private token stored on the phone.
    if (typeof msg.playerId === 'string' && typeof msg.token === 'string') {
      const p = this.player(msg.playerId);
      if (!p || !safeEqual(p.token, msg.token)) {
        return this.error(ws, 'rejoin_failed', 'You are no longer in this room.');
      }
      // A newer connection replaces any older one for the same player.
      for (const other of this.ctx.getWebSockets()) {
        if (other !== ws && this.attachment(other).playerId === p.id) {
          other.serializeAttachment({} satisfies Attachment);
          try {
            other.close(1000, 'replaced');
          } catch {
            /* ignore */
          }
        }
      }
      ws.serializeAttachment({ playerId: p.id } satisfies Attachment);
      this.send(ws, { type: 'joined', you: { id: p.id, token: p.token, name: p.name, isHost: p.id === this.getMeta('hostId') } });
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
    this.ctx.storage.sql.exec('INSERT INTO players (id, name, token, watching, joined_at) VALUES (?, ?, ?, 0, ?)', id, name, token, Date.now());

    // The creator proves they made the room with a secret key, so nobody can snipe the host role.
    const hostKey = this.getMeta('hostKey');
    if (!this.getMeta('hostId') && hostKey && typeof msg.hostKey === 'string' && safeEqual(hostKey, msg.hostKey)) {
      this.setMeta('hostId', id);
    }

    ws.serializeAttachment({ playerId: id } satisfies Attachment);
    this.send(ws, { type: 'joined', you: { id, token, name, isHost: id === this.getMeta('hostId') } });
    this.broadcastLobby();
  }

  private removePlayer(id: string) {
    this.ctx.storage.sql.exec('DELETE FROM players WHERE id = ?', id);
    if (this.getMeta('hostId') === id) {
      // Pass the host role to the longest-standing player who is still connected, else the oldest player.
      const connected = this.connectedIds();
      const rest = this.players();
      const next = rest.find((p) => connected.has(p.id)) ?? rest[0];
      if (next) this.setMeta('hostId', next.id);
      else this.deleteMeta('hostId');
    }
  }

  /** Marks a closing socket as no longer belonging to a player, so presence updates immediately. */
  private detach(ws: WebSocket) {
    try {
      ws.serializeAttachment({} satisfies Attachment);
    } catch {
      /* already closed */
    }
  }

  async webSocketClose(ws: WebSocket, code: number) {
    const wasPlayer = !!this.attachment(ws).playerId;
    this.detach(ws);
    try {
      // 1005 and 1006 are reserved and cannot be sent in a close frame.
      ws.close(code === 1005 || code === 1006 ? 1000 : code, 'closing');
    } catch {
      /* already closed */
    }
    if (wasPlayer) this.broadcastLobby();
  }

  async webSocketError(ws: WebSocket) {
    const wasPlayer = !!this.attachment(ws).playerId;
    this.detach(ws);
    try {
      ws.close(1011, 'error');
    } catch {
      /* ignore */
    }
    if (wasPlayer) this.broadcastLobby();
  }

  async alarm() {
    const last = Number(this.getMeta('lastActive') ?? 0);
    const due = last + IDLE_MS;
    if (Date.now() >= due) {
      for (const ws of this.ctx.getWebSockets()) {
        try {
          ws.close(1000, 'room expired');
        } catch {
          /* ignore */
        }
      }
      await this.ctx.storage.deleteAll();
    } else {
      await this.ctx.storage.setAlarm(due);
    }
  }
}
