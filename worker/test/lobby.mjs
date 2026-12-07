// Usage: node test/lobby.mjs [baseUrl]
// Exercises the room protocol: joining, host key, presence, watching, rejoin, leave, host transfer, capacity.
const B = (process.argv[2] ?? 'http://127.0.0.1:8787').replace(/\/$/, '');
const W = B.replace(/^http/, 'ws');
let failed = false;
const ok = (name, cond, extra = '') => {
  if (!cond) failed = true;
  console.log((cond ? 'PASS' : 'FAIL') + ' ' + name + (extra ? ' ' + extra : ''));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function connect(code) {
  const ws = new WebSocket(`${W}/api/rooms/${code}/ws`);
  const log = [];
  ws.onmessage = (e) => log.push(JSON.parse(e.data));
  const c = {
    ws,
    log,
    send: (m) => ws.send(JSON.stringify(m)),
    opened: new Promise((res, rej) => {
      ws.onopen = res;
      ws.onerror = () => rej(new Error('ws error'));
    }),
    async waitFor(pred, ms = 4000) {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        const m = [...log].reverse().find(pred);
        if (m) return m;
        await sleep(25);
      }
      return null;
    },
    lobby: () => [...log].reverse().find((m) => m.type === 'lobby'),
    closed: false,
  };
  ws.addEventListener('close', () => (c.closed = true));
  return c;
}
async function join(code, name, extra = {}) {
  const c = connect(code);
  await c.opened;
  c.send({ type: 'join', name, ...extra });
  c.joined = await c.waitFor((m) => m.type === 'joined' || m.type === 'error');
  return c;
}

const created = await (await fetch(B + '/api/rooms', { method: 'POST' })).json();
const { code, hostKey } = created;
ok('create returns code and hostKey', /^\d{5}$/.test(code) && typeof hostKey === 'string' && hostKey.length >= 16);

// Host joins
const a = await join(code, 'Ana', { hostKey });
ok('creator becomes host', a.joined.type === 'joined' && a.joined.you.isHost === true);
ok('joined includes id and token', !!a.joined.you.id && !!a.joined.you.token);

// Second player
const b = await join(code, 'Ben');
ok('second player is not host', b.joined.you.isHost === false);
await sleep(200);
ok('host sees both players live', a.lobby().players.length === 2, a.lobby().players.map((p) => p.name).join(','));

// Name clash (case-insensitive)
const c = await join(code, 'ben');
ok('duplicate name gets a number', c.joined.you.name === 'ben 2', c.joined.you.name);

// Wrong host key cannot take over
const d = await join(code, 'Dee', { hostKey: 'not-the-key' });
ok('wrong host key does not give host', d.joined.you.isHost === false);

// Watching toggle
b.send({ type: 'set_watching', watching: true });
const seen = await a.waitFor((m) => m.type === 'lobby' && m.players.find((p) => p.name === 'Ben')?.watching === true);
ok('watching change reaches everyone', !!seen);

// Presence: Ben disconnects
b.ws.close();
const offline = await a.waitFor((m) => m.type === 'lobby' && m.players.find((p) => p.name === 'Ben')?.connected === false);
ok('disconnect shows as offline', !!offline);

// Rejoin with token keeps identity and watching state
const b2 = connect(code);
await b2.opened;
b2.send({ type: 'join', name: 'ignored', playerId: b.joined.you.id, token: b.joined.you.token });
const rj = await b2.waitFor((m) => m.type === 'joined' || m.type === 'error');
ok('rejoin works with token', rj.type === 'joined' && rj.you.id === b.joined.you.id && rj.you.name === 'Ben');
const back = await a.waitFor((m) => m.type === 'lobby' && m.players.find((p) => p.name === 'Ben')?.connected === true);
ok('rejoin shows online and keeps watching', !!back && back.players.find((p) => p.name === 'Ben').watching === true);

// Bad token
const bad = connect(code);
await bad.opened;
bad.send({ type: 'join', name: 'x', playerId: b.joined.you.id, token: 'wrong' });
const be = await bad.waitFor((m) => m.type === 'error');
ok('rejoin with wrong token fails', be?.code === 'rejoin_failed');

// Validation
const e1 = connect(code);
await e1.opened;
e1.send({ type: 'join', name: '   ' });
ok('empty name rejected', (await e1.waitFor((m) => m.type === 'error'))?.code === 'bad_name');
e1.send({ type: 'set_watching', watching: true });
ok('actions before joining rejected', (await e1.waitFor((m) => m.type === 'error' && m.code === 'not_joined')) !== null);
const long = connect(code);
await long.opened;
long.ws.send('x'.repeat(5000));
await sleep(500);
ok('oversized message closes the socket', long.closed === true);

// Host leaves: host role passes to a connected player
a.send({ type: 'leave' });
const left = await a.waitFor((m) => m.type === 'left');
ok('leave is acknowledged', !!left);
const transfer = await b2.waitFor((m) => m.type === 'lobby' && !m.players.some((p) => p.name === 'Ana'));
ok('host leaves, role passes on', !!transfer && transfer.hostId !== null && transfer.players.find((p) => p.id === transfer.hostId)?.connected === true, transfer?.players.find((p) => p.isHost)?.name);

// Capacity: 19 players max
const code2 = (await (await fetch(B + '/api/rooms', { method: 'POST' })).json()).code;
const many = [];
for (let i = 1; i <= 19; i++) many.push(await join(code2, `P${i}`));
ok('19 players can join', many.every((m) => m.joined.type === 'joined'));
const twenty = await join(code2, 'P20');
ok('20th player refused', twenty.joined.type === 'error' && twenty.joined.code === 'room_full');
const info = await (await fetch(`${B}/api/rooms/${code2}`)).json();
ok('room info counts players', info.players === 19, JSON.stringify(info));

for (const x of [a, b2, c, d, bad, e1, long, twenty, ...many]) try { x.ws.close(); } catch {}
process.exit(failed ? 1 : 0);
