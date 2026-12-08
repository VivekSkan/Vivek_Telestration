import { Room } from './room';

export { Room };

export interface Env {
  ROOMS: DurableObjectNamespace<Room>;
  ALLOWED_ORIGINS: string;
  MIN_SECS?: string;
}

const CODE_RE = /^\d{5}$/;

function allowedOrigins(env: Env): string[] {
  return env.ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean);
}

/** Browsers always send Origin on cross-site calls and WebSocket handshakes. Requests with a different origin are refused. */
function originOk(req: Request, env: Env): boolean {
  const origin = req.headers.get('Origin');
  return origin === null || allowedOrigins(env).includes(origin);
}

function corsHeaders(req: Request, env: Env): Record<string, string> {
  const origin = req.headers.get('Origin');
  const h: Record<string, string> = { vary: 'Origin' };
  if (origin && allowedOrigins(env).includes(origin)) {
    h['access-control-allow-origin'] = origin;
    h['access-control-allow-methods'] = 'GET,POST,OPTIONS';
    h['access-control-allow-headers'] = 'content-type';
    h['access-control-max-age'] = '86400';
  }
  return h;
}

function json(req: Request, env: Env, data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...corsHeaders(req, env) },
  });
}

function randomHex(bytes: number): string {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function randomCode(): string {
  const n = new Uint32Array(1);
  crypto.getRandomValues(n);
  return String(n[0] % 100000).padStart(5, '0');
}

const roomStub = (env: Env, code: string) => env.ROOMS.get(env.ROOMS.idFromName(code));

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);

    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(req, env) });
    }
    if (!originOk(req, env)) return json(req, env, { error: 'origin_not_allowed' }, 403);

    if (url.pathname === '/api/health' && req.method === 'GET') {
      return json(req, env, { ok: true, service: 'vivek-telestrations', time: Date.now() });
    }

    // Create a room and return its 5-digit code.
    if (url.pathname === '/api/rooms' && req.method === 'POST') {
      for (let attempt = 0; attempt < 10; attempt++) {
        const code = randomCode();
        const hostKey = randomHex(16);
        const res = await roomStub(env, code).fetch('https://room/init', {
          method: 'POST',
          body: JSON.stringify({ hostKey }),
        });
        if (res.status === 201) return json(req, env, { code, hostKey }, 201);
        if (res.status !== 409) break;
      }
      return json(req, env, { error: 'could_not_create_room' }, 503);
    }

    const m = url.pathname.match(/^\/api\/rooms\/(\d{5})(\/ws)?$/);
    if (m && CODE_RE.test(m[1])) {
      const code = m[1];
      if (!m[2] && req.method === 'GET') {
        const res = await roomStub(env, code).fetch('https://room/info');
        if (res.status === 404) return json(req, env, { error: 'room_not_found' }, 404);
        return json(req, env, { code, ...(await res.json<object>()) });
      }
      if (m[2] && req.headers.get('Upgrade') === 'websocket') {
        return roomStub(env, code).fetch(new Request('https://room/ws', req));
      }
    }

    return json(req, env, { error: 'not_found' }, 404);
  },
} satisfies ExportedHandler<Env>;
