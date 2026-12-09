import { DurableObject } from 'cloudflare:workers';

/** A tiny fixed-window rate limiter. One instance per (scope, client address). */
export class Limiter extends DurableObject {
  async hit(limit: number, windowMs: number): Promise<{ ok: boolean; retryAfterMs: number }> {
    const now = Date.now();
    const sql = this.ctx.storage.sql;
    sql.exec('CREATE TABLE IF NOT EXISTS w (id INTEGER PRIMARY KEY CHECK (id = 1), start INTEGER NOT NULL, count INTEGER NOT NULL)');
    const row = sql.exec('SELECT start, count FROM w WHERE id = 1').toArray()[0] as { start: number; count: number } | undefined;
    let start = row?.start ?? now;
    let count = row?.count ?? 0;
    if (!row || now - start >= windowMs) {
      start = now;
      count = 0;
    }
    count++;
    sql.exec('INSERT INTO w (id, start, count) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET start = excluded.start, count = excluded.count', start, count);
    await this.ctx.storage.setAlarm(start + windowMs + 1000);
    return { ok: count <= limit, retryAfterMs: Math.max(0, start + windowMs - now) };
  }

  async alarm() {
    await this.ctx.storage.deleteAll();
  }
}
