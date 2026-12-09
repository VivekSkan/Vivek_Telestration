// Usage: node test/hardening.mjs <mainUrl> <rateLimitedUrl> <expiryUrl>
//  main:         MIN_SECS=1 HOST_AWAY_SECS=2 NUDGE_SECS=2 DISABLE_RATE_LIMIT=1
//  rateLimited:  default rate limits switched on
//  expiry:       IDLE_SECS=3 DISABLE_RATE_LIMIT=1
const [MAIN, LIMITED, EXPIRY] = [process.argv[2] ?? 'http://127.0.0.1:8788', process.argv[3] ?? 'http://127.0.0.1:8789', process.argv[4] ?? 'http://127.0.0.1:8790'];
let failed = false;
const ok = (name, cond, extra = '') => {
  if (!cond) failed = true;
  console.log((cond ? 'PASS' : 'FAIL') + ' ' + name + (extra ? ' ' + extra : ''));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const squiggle = (n = 6) => [{ pts: Array.from({ length: n }, (_, i) => [0.1 + i / 12, 0.5 + (i % 2) * 0.1, i * 40]) }];

function connect(base, code) {
  const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/api/rooms/${code}/ws`);
  const c = { ws, log: [], cursor: 0, closed: false, closeCode: null };
  ws.onmessage = (e) => c.log.push(JSON.parse(e.data));
  ws.addEventListener('close', (e) => { c.closed = true; c.closeCode = e.code; });
  c.opened = new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws error')); });
  c.send = (m) => ws.send(JSON.stringify(m));
  c.next = async (pred, ms = 4000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const i = c.log.findIndex((m, idx) => idx >= c.cursor && pred(m));
      if (i >= 0) { c.cursor = i + 1; return c.log[i]; }
      await sleep(20);
    }
    return null;
  };
  c.flush = () => (c.cursor = c.log.length);
  c.lobby = () => [...c.log].reverse().find((m) => m.type === 'lobby');
  c.state = async (pred, ms = 4000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { const l = c.lobby(); if (l && pred(l)) return l; await sleep(20); }
    return null;
  };
  return c;
}
async function newRoom(base, names) {
  const { code, hostKey } = await (await fetch(base + '/api/rooms', { method: 'POST' })).json();
  const cs = [];
  for (let i = 0; i < names.length; i++) {
    const c = connect(base, code);
    await c.opened;
    c.send({ type: 'join', name: names[i], ...(i === 0 ? { hostKey } : {}) });
    c.me = (await c.next((m) => m.type === 'joined')).you;
    cs.push(c);
  }
  await cs[0].state((l) => l.players.length === names.length);
  cs.code = code;
  return cs;
}
const closeAll = (cs) => cs.forEach((c) => { try { c.ws.close(); } catch {} });
async function startAndWrite(host) {
  host.flush();
  host.send({ type: 'start_round' });
  const t = await host.next((m) => m.type === 'turn');
  host.send({ type: 'submit', strokes: squiggle() });
  await host.next((m) => m.type === 'turn_ended');
  return t.turn.roundId;
}

// ------------------------------------------------------------ nudge for unclaimed turns
{
  const r = await newRoom(MAIN, ['Ana', 'Ben', 'Cy', 'Dee']);
  const A = r[0];
  await startAndWrite(A);
  A.flush();
  const nudge = await A.next((m) => m.type === 'notice' && m.message.includes('Nobody has picked up'), 6000);
  ok('round host is nudged when nobody claims the next turn', !!nudge);
  A.flush();
  const again = await A.next((m) => m.type === 'notice' && m.message.includes('Nobody has picked up'), 3000);
  ok('the nudge is sent only once', again === null);
  closeAll(r);
}

// ------------------------------------------------------------ round host away: room host may end the round
{
  const r = await newRoom(MAIN, ['Ana', 'Ben', 'Cy', 'Dee']);
  const [A, Bn] = r;
  const id = await startAndWrite(Bn);
  const before = await A.state((l) => l.rounds.some((x) => x.id === id));
  ok('room host cannot end someone else\'s round at first', before.rounds.find((x) => x.id === id).canEnd === false);
  Bn.ws.close();
  A.flush();
  A.send({ type: 'end_round', roundId: id });
  ok('ending is refused while the round host is only briefly gone', (await A.next((m) => m.type === 'error'))?.code === 'forbidden');
  const after = await A.state((l) => l.rounds.find((x) => x.id === id)?.canEnd === true, 7000);
  ok('after the away limit the room host may end the round', !!after);
  A.flush();
  A.send({ type: 'end_round', roundId: id });
  const ended = await A.next((m) => m.type === 'round_ended' || m.type === 'error');
  ok('and can end it', ended?.type === 'round_ended' || (await A.state((l) => !l.rounds.some((x) => x.id === id && x.status === 'active'))) !== null, JSON.stringify(ended));
  closeAll(r);
}

// ------------------------------------------------------------ room host away: role passes on
{
  const r = await newRoom(MAIN, ['Ana', 'Ben', 'Cy']);
  const [A, Bn, C] = r;
  A.ws.close();
  const moved = await Bn.state((l) => l.hostId === Bn.me.id, 8000);
  ok('room host role passes to a connected player after the away limit', !!moved);
  Bn.flush();
  Bn.send({ type: 'set_settings', settings: { writeSecs: 20, drawSecs: 20, guessSecs: 20, reviewSecs: 20 } });
  ok('the new host can change timers', (await C.state((l) => l.settings.writeSecs === 20)) !== null);
  closeAll(r);
}

// ------------------------------------------------------------ removing players
{
  const r = await newRoom(MAIN, ['Ana', 'Ben', 'Cy', 'Dee']);
  const [A, Bn, C, D] = r;
  const id = await startAndWrite(Bn);
  C.flush();
  C.send({ type: 'claim', roundId: id });
  await C.next((m) => m.type === 'turn');
  D.flush();
  D.send({ type: 'remove_player', playerId: A.me.id });
  ok('only the room host can remove players', (await D.next((m) => m.type === 'error'))?.code === 'forbidden');
  A.flush();
  A.send({ type: 'remove_player', playerId: A.me.id });
  ok('the host cannot remove themselves', (await A.next((m) => m.type === 'error'))?.code === 'bad_player');
  A.send({ type: 'remove_player', playerId: C.me.id });
  const removedMsg = await C.next((m) => m.type === 'removed');
  ok('removed player is told', !!removedMsg);
  const lobby = await A.state((l) => !l.players.some((p) => p.name === 'Cy'));
  ok('player disappears from the lobby', !!lobby);
  ok('their claimed turn went back to the pool', (await D.state((l) => l.rounds.find((x) => x.id === id)?.claimable === true)) !== null);
  const back = connect(MAIN, r.code);
  await back.opened;
  back.send({ type: 'join', name: 'x', playerId: C.me.id, token: C.me.token });
  ok('a removed player cannot rejoin with the old token', (await back.next((m) => m.type === 'error'))?.code === 'rejoin_failed');
  closeAll([...r, back]);
}

// ------------------------------------------------------------ flood control
{
  const r = await newRoom(MAIN, ['Ana']);
  const A = r[0];
  for (let i = 0; i < 60; i++) A.send({ type: 'ping' });
  await sleep(600);
  ok('a connection flooding messages is cut off', A.closed === true && A.closeCode === 1008, String(A.closeCode));
}

// ------------------------------------------------------------ rate limits
{
  const codes = [];
  for (let i = 0; i < 10; i++) codes.push((await fetch(LIMITED + '/api/rooms', { method: 'POST' })).status);
  const eleventh = await fetch(LIMITED + '/api/rooms', { method: 'POST' });
  const body = await eleventh.json();
  ok('10 rooms can be created in a window', codes.every((c) => c === 201), codes.join());
  ok('the 11th is refused with a retry time', eleventh.status === 429 && body.error === 'rate_limited' && body.retryAfterMs > 0 && eleventh.headers.get('retry-after') !== null);
  let limited = 0;
  for (let i = 0; i < 130; i++) if ((await fetch(`${LIMITED}/api/rooms/00000`)).status === 429) limited++;
  ok('bulk code guessing is cut off', limited >= 5, `${limited} refused of 130`);
  const health = await fetch(LIMITED + '/api/health');
  ok('health check is not rate limited', health.status === 200);
}

// ------------------------------------------------------------ expiry
{
  const quiet = await newRoom(EXPIRY, ['Ana']);
  const busy = await newRoom(EXPIRY, ['Bo']);
  const t0 = Date.now();
  const keepAlive = setInterval(() => { try { busy[0].send({ type: 'ping' }); } catch {} }, 1000);
  await sleep(6500);
  clearInterval(keepAlive);
  const gone = await fetch(`${EXPIRY}/api/rooms/${quiet.code}`);
  const alive = await fetch(`${EXPIRY}/api/rooms/${busy.code}`);
  ok('an idle room is deleted and its phones disconnected', gone.status === 404 && quiet[0].closed === true, `${gone.status} after ${Date.now() - t0}ms`);
  ok('an active room is kept', alive.status === 200);
  const rejoin = connect(EXPIRY, quiet.code);
  const refused = await new Promise((res) => { rejoin.ws.onopen = () => res(false); rejoin.ws.onerror = () => res(true); rejoin.ws.onclose = () => res(true); setTimeout(() => res(true), 3000); });
  ok('nobody can reconnect to an expired room', refused);
  closeAll([...quiet, ...busy]);
}

process.exit(failed ? 1 : 0);
