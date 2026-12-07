// Usage: node test/smoke.mjs [baseUrl]
// Default base URL is the local dev server on port 8787.
const B = (process.argv[2] ?? 'http://127.0.0.1:8787').replace(/\/$/, '');
const W = B.replace(/^http/, 'ws');
const ORIGIN = 'https://vivekskan.github.io';

let failed = false;
const ok = (name, cond, extra = '') => {
  if (!cond) failed = true;
  console.log((cond ? 'PASS' : 'FAIL') + ' ' + name + (extra ? ' ' + extra : ''));
};
const j = async (r) => ({ s: r.status, b: await r.json().catch(() => null), h: r.headers });

let r = await j(await fetch(B + '/api/health'));
ok('health', r.s === 200 && r.b?.ok === true, JSON.stringify(r.b));

r = await j(await fetch(B + '/api/rooms', { method: 'POST', headers: { Origin: ORIGIN } }));
ok('create room', r.s === 201 && /^\d{5}$/.test(r.b?.code), JSON.stringify(r.b));
ok('CORS header for allowed origin', r.h.get('access-control-allow-origin') === ORIGIN);
const code = r.b.code;

r = await j(await fetch(`${B}/api/rooms/${code}`, { headers: { Origin: ORIGIN } }));
ok('room info', r.s === 200 && r.b.code === code && typeof r.b.createdAt === 'number', JSON.stringify(r.b));

r = await j(await fetch(`${B}/api/rooms/00000`));
ok('unknown room is 404', r.s === 404, String(r.s));

r = await j(await fetch(B + '/api/rooms', { method: 'POST', headers: { Origin: 'https://evil.example' } }));
ok('other origin refused', r.s === 403, String(r.s));

r = await fetch(B + '/api/rooms', {
  method: 'OPTIONS',
  headers: { Origin: ORIGIN, 'Access-Control-Request-Method': 'POST' },
});
ok('preflight', r.status === 204 && r.headers.get('access-control-allow-methods')?.includes('POST'));

r = await j(await fetch(`${B}/api/rooms/abc`));
ok('bad code is 404', r.s === 404);

const codes = new Set();
for (let i = 0; i < 25; i++) {
  const x = await j(await fetch(B + '/api/rooms', { method: 'POST' }));
  codes.add(x.b.code);
}
ok('25 rooms, unique codes', codes.size === 25);

const msgs = [];
const ws = new WebSocket(`${W}/api/rooms/${code}/ws`);
await new Promise((res, rej) => {
  ws.onopen = res;
  ws.onerror = () => rej(new Error('ws error'));
  setTimeout(() => rej(new Error('ws timeout')), 8000);
});
ws.onmessage = (e) => msgs.push(JSON.parse(e.data));
ws.send(JSON.stringify({ type: 'ping' }));
await new Promise((r) => setTimeout(r, 800));
ok('websocket hello + pong', msgs.some((m) => m.type === 'hello') && msgs.some((m) => m.type === 'pong'), JSON.stringify(msgs));
r = await j(await fetch(`${B}/api/rooms/${code}`));
ok('connection counted', r.b.connections === 1, JSON.stringify(r.b));
ws.close();

const ws2 = new WebSocket(`${W}/api/rooms/00000/ws`);
const rejected = await new Promise((res) => {
  ws2.onopen = () => res(false);
  ws2.onerror = () => res(true);
  ws2.onclose = () => res(true);
  setTimeout(() => res(true), 4000);
});
ok('websocket to unknown room refused', rejected);

process.exit(failed ? 1 : 0);
