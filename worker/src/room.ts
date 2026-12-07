import { DurableObject } from 'cloudflare:workers';

/** Rooms are deleted after this long without activity. */
const IDLE_MS = 6 * 60 * 60 * 1000;
const MAX_MESSAGE_BYTES = 64 * 1024;

type Meta = 'created' | 'lastActive';

/**
 * One Durable Object per room. Milestone 1 only proves the plumbing:
 * creation, lookup, live WebSocket connections, and automatic expiry.
 * Lobby, claims and rounds arrive in later milestones.
 */
export class Room extends DurableObject {
  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    });
  }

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

  private markActive() {
    this.setMeta('lastActive', String(Date.now()));
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);

    if (url.pathname === '/init' && req.method === 'POST') {
      if (this.getMeta('created')) return new Response('exists', { status: 409 });
      this.setMeta('created', String(Date.now()));
      this.markActive();
      await this.ctx.storage.setAlarm(Date.now() + IDLE_MS);
      return new Response('ok', { status: 201 });
    }

    if (!this.getMeta('created')) return new Response('not found', { status: 404 });

    if (url.pathname === '/info') {
      return Response.json({
        createdAt: Number(this.getMeta('created')),
        connections: this.ctx.getWebSockets().length,
      });
    }

    if (url.pathname === '/ws' && req.headers.get('Upgrade') === 'websocket') {
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1]);
      this.markActive();
      pair[1].send(JSON.stringify({ type: 'hello' }));
      return new Response(null, { status: 101, webSocket: pair[0] });
    }

    return new Response('not found', { status: 404 });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    if (typeof message !== 'string' || message.length > MAX_MESSAGE_BYTES) {
      ws.close(1009, 'message not allowed');
      return;
    }
    let data: unknown;
    try {
      data = JSON.parse(message);
    } catch {
      ws.close(1003, 'bad json');
      return;
    }
    this.markActive();
    if (typeof data === 'object' && data !== null && (data as { type?: unknown }).type === 'ping') {
      ws.send(JSON.stringify({ type: 'pong' }));
    }
  }

  async webSocketClose(ws: WebSocket, code: number) {
    // 1005 and 1006 are reserved and cannot be sent in a close frame.
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, 'closing');
    } catch {
      /* already closed */
    }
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
