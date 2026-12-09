import { API_BASE, WS_BASE } from './config';
import type { ClientMsg, ServerMsg } from './protocol';

export type ConnState = 'connecting' | 'open' | 'reconnecting';

export async function createRoom(): Promise<{ code: string; hostKey: string }> {
  const res = await fetch(`${API_BASE}/api/rooms`, { method: 'POST' });
  if (res.status === 429) throw new Error('rate_limited');
  if (!res.ok) throw new Error('failed');
  return (await res.json()) as { code: string; hostKey: string };
}

/** 'unknown' means the server could not be reached; 'limited' means too many lookups from this phone. */
export async function roomExists(code: string): Promise<'yes' | 'no' | 'unknown' | 'limited'> {
  try {
    const res = await fetch(`${API_BASE}/api/rooms/${code}`);
    if (res.status === 200) return 'yes';
    if (res.status === 404) return 'no';
    if (res.status === 429) return 'limited';
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

/** A WebSocket connection to one room that reconnects by itself and re-sends the join message each time. */
export class RoomClient {
  private ws: WebSocket | null = null;
  private stopped = false;
  private attempt = 0;
  private retry?: ReturnType<typeof setTimeout>;
  private pingTimer?: ReturnType<typeof setInterval>;
  private pongTimer?: ReturnType<typeof setTimeout>;

  constructor(
    private code: string,
    private joinMsg: () => ClientMsg,
    private onMessage: (m: ServerMsg) => void,
    private onState: (s: ConnState) => void,
  ) {}

  start() {
    document.addEventListener('visibilitychange', this.wake);
    window.addEventListener('online', this.wake);
    this.open();
  }

  private wake = () => {
    if (this.stopped || document.visibilityState !== 'visible') return;
    if (!this.ws || this.ws.readyState > 1) {
      clearTimeout(this.retry);
      this.open();
    }
  };

  private open() {
    this.onState(this.attempt === 0 ? 'connecting' : 'reconnecting');
    const ws = new WebSocket(`${WS_BASE}/api/rooms/${this.code}/ws`);
    this.ws = ws;
    ws.onopen = () => {
      this.attempt = 0;
      ws.send(JSON.stringify(this.joinMsg()));
      this.startPing();
    };
    ws.onmessage = (e) => {
      let m: ServerMsg;
      try {
        m = JSON.parse(e.data as string) as ServerMsg;
      } catch {
        return;
      }
      if (m.type === 'pong') {
        clearTimeout(this.pongTimer);
        return;
      }
      if (m.type === 'joined') this.onState('open');
      this.onMessage(m);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.stopPing();
      if (!this.stopped) void this.scheduleReconnect();
    };
    ws.onerror = () => {};
  }

  private async scheduleReconnect() {
    this.onState('reconnecting');
    this.attempt++;
    if (this.attempt >= 2 && (await roomExists(this.code)) === 'no') {
      this.stop();
      this.onMessage({ type: 'error', code: 'room_not_found', message: 'This room has ended.' });
      return;
    }
    if (this.stopped) return;
    const delay = Math.min(10000, 500 * 2 ** Math.min(this.attempt, 5));
    this.retry = setTimeout(() => {
      if (!this.stopped) this.open();
    }, delay);
  }

  send(m: ClientMsg) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }

  private startPing() {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      this.send({ type: 'ping' });
      clearTimeout(this.pongTimer);
      this.pongTimer = setTimeout(() => {
        try {
          this.ws?.close();
        } catch {
          /* ignore */
        }
      }, 10000);
    }, 25000);
  }

  private stopPing() {
    clearInterval(this.pingTimer);
    clearTimeout(this.pongTimer);
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.retry);
    this.stopPing();
    document.removeEventListener('visibilitychange', this.wake);
    window.removeEventListener('online', this.wake);
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
  }
}
