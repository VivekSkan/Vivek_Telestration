// Usage: node test/stress.mjs [baseUrl]
// 19 bots in one room run 6 rounds at once, racing to claim turns. Checks that every round
// ends correctly: alternating pages, ending on a guess, nobody playing twice, no unexpected errors.
const B = (process.argv[2] ?? 'http://127.0.0.1:8788').replace(/\/$/, '');
const W = B.replace(/^http/, 'ws');
let failed = false;
const ok = (name, cond, extra = '') => {
  if (!cond) failed = true;
  console.log((cond ? 'PASS' : 'FAIL') + ' ' + name + (extra ? ' ' + extra : ''));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const squiggle = () => [{ pts: Array.from({ length: 8 }, (_, i) => [0.1 + i / 12, 0.5 + (i % 2) * 0.1, i * 40]) }];
const PLAYERS = 19;
const ROUNDS = 6;
const t0 = Date.now();

const { code, hostKey } = await (await fetch(B + '/api/rooms', { method: 'POST' })).json();
const errors = [];
const ALLOWED = new Set(['already_claimed', 'round_not_found', 'already_taken_part', 'already_busy', 'draw_first']);
const bots = [];
const results = new Map(); // roundId -> pages (collected by each round host)
let passes = 0;
let turnsPlayed = 0;

function makeBot(i) {
  const bot = { i, name: `Bot${i + 1}`, busy: false, lobby: null, started: false, fetched: new Set(), cancelled: 0 };
  const ws = new WebSocket(`${W}/api/rooms/${code}/ws`);
  bot.ws = ws;
  bot.send = (m) => ws.readyState === 1 && ws.send(JSON.stringify(m));
  bot.joined = new Promise((res) => {
    ws.onopen = () => bot.send({ type: 'join', name: bot.name, ...(i === 0 ? { hostKey } : {}) });
    ws.onmessage = async (e) => {
      const m = JSON.parse(e.data);
      switch (m.type) {
        case 'joined': bot.me = m.you; res(); break;
        case 'lobby': bot.lobby = m; act(bot); break;
        case 'turn': {
          bot.busy = true;
          bot.inTurn = true;
          const t = m.turn;
          if (t.phase === 'review') {
            if (Math.random() < 0.08) { passes++; bot.send({ type: 'pass' }); }
            else bot.send({ type: 'ready' });
          } else {
            await sleep(10 + Math.random() * 60);
            bot.send({ type: 'submit', strokes: squiggle() });
          }
          break;
        }
        case 'turn_ended':
          bot.busy = false;
          bot.inTurn = false;
          if (m.reason === 'submitted') turnsPlayed++;
          act(bot);
          break;
        case 'round_ended':
          if (m.reason === 'cancelled') bot.cancelled++;
          break;
        case 'round_pages': results.set(m.roundId, m.pages); break;
        case 'error':
          if (!ALLOWED.has(m.code)) errors.push(`${bot.name}: ${m.code} ${m.message}`);
          break;
      }
    };
  });
  return bot;
}

/** What a bot does whenever it learns something new. */
function act(bot) {
  const l = bot.lobby;
  if (!l) return;
  for (const r of l.rounds) {
    if (r.mine && r.status === 'finished' && !bot.fetched.has(r.id)) {
      bot.fetched.add(r.id);
      bot.send({ type: 'get_round', roundId: r.id });
    }
  }
  if (bot.busy) return;
  const open = l.rounds.filter((r) => r.claimable);
  if (open.length) {
    bot.busy = true; // set until the server answers with a turn or an error
    bot.send({ type: 'claim', roundId: open[Math.floor(Math.random() * open.length)].id });
    setTimeout(() => { if (bot.busy && !bot.inTurn) bot.busy = false; }, 1500);
  }
}

for (let i = 0; i < PLAYERS; i++) bots.push(makeBot(i));
await Promise.all(bots.map((b) => b.joined));
ok(`${PLAYERS} bots joined`, bots.every((b) => b.me));

// First five bots each start a round and write a phrase.
for (let i = 0; i < ROUNDS; i++) {
  await sleep(150);
  bots[i].busy = true;
  bots[i].send({ type: 'start_round' });
}

// A seventh round must be refused: 19 players allow at most 6 at once.
{
  const extra = bots[ROUNDS];
  let refused = null;
  const orig = extra.ws.onmessage;
  extra.ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'error' && m.code === 'cannot_start') refused = m;
    else orig(e);
  };
  extra.send({ type: 'start_round' });
  await sleep(400);
  extra.ws.onmessage = orig;
  ok('a seventh round is refused', refused !== null, refused?.message);
}

// Wait until every round has resolved (finished, or cancelled with the host's notice).
const deadline = Date.now() + 90_000;
const host = bots[0];
while (Date.now() < deadline) {
  const finished = bots.slice(0, ROUNDS).reduce((n, b) => n + (b.lobby?.rounds.filter((r) => r.mine && r.status === 'finished').length ?? 0), 0);
  const cancelled = bots.reduce((n, b) => n + b.cancelled, 0);
  const active = host.lobby?.rounds.filter((r) => r.status === 'active').length ?? 0;
  if (finished + cancelled >= ROUNDS && active === 0 && results.size >= finished) break;
  await sleep(250);
}
await sleep(500);

const finishedRounds = [...results.entries()];
const cancelled = bots.reduce((n, b) => n + b.cancelled, 0);
ok('every round resolved', finishedRounds.length + cancelled === ROUNDS, `${finishedRounds.length} finished, ${cancelled} cancelled`);
ok('no unexpected server errors', errors.length === 0, errors.slice(0, 3).join(' | '));

let alternating = true, endsOnGuess = true, uniquePlayers = true, odd = true, maxPages = 0;
for (const [, pages] of finishedRounds) {
  maxPages = Math.max(maxPages, pages.length);
  if (!pages.every((p, i) => p.type === (i === 0 ? 'phrase' : i % 2 === 1 ? 'drawing' : 'guess'))) alternating = false;
  if (pages[pages.length - 1].type !== 'guess') endsOnGuess = false;
  if (new Set(pages.map((p) => p.name)).size !== pages.length) uniquePlayers = false;
  if (pages.length % 2 !== 1) odd = false;
}
ok('pages alternate phrase, drawing, guess, ...', alternating);
ok('every finished round ends on a guess', endsOnGuess);
ok('nobody appears twice in the same round', uniquePlayers);
ok('every finished round has an odd number of pages', odd, `longest: ${maxPages} pages`);
const health = await fetch(B + '/api/health');
ok('server still healthy afterwards', health.status === 200);
console.log(`info: ${turnsPlayed} turns played, ${passes} passes, ${((Date.now() - t0) / 1000).toFixed(1)}s`);
bots.forEach((b) => { try { b.ws.close(); } catch {} });
process.exit(failed ? 1 : 0);
