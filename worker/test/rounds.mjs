// Usage: node test/rounds.mjs [baseUrl]
// The server must run with MIN_SECS=1 (wrangler dev --var MIN_SECS:1) so timer tests are quick.
const B = (process.argv[2] ?? 'http://127.0.0.1:8787').replace(/\/$/, '');
const W = B.replace(/^http/, 'ws');
let failed = false;
const ok = (name, cond, extra = '') => {
  if (!cond) failed = true;
  console.log((cond ? 'PASS' : 'FAIL') + ' ' + name + (extra ? ' ' + extra : ''));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const squiggle = (n = 6) => [{ pts: Array.from({ length: n }, (_, i) => [0.1 + i / 12, 0.5 + (i % 2) * 0.1, i * 40]) }];

function connect(code) {
  const ws = new WebSocket(`${W}/api/rooms/${code}/ws`);
  const c = { ws, log: [], cursor: 0 };
  ws.onmessage = (e) => c.log.push(JSON.parse(e.data));
  c.opened = new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = () => rej(new Error('ws error'));
  });
  c.send = (m) => ws.send(JSON.stringify(m));
  /** Next event of a kind after the cursor. */
  c.next = async (pred, ms = 4000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const i = c.log.findIndex((m, idx) => idx >= c.cursor && pred(m));
      if (i >= 0) {
        c.cursor = i + 1;
        return c.log[i];
      }
      await sleep(20);
    }
    return null;
  };
  c.flush = () => (c.cursor = c.log.length);
  c.lobby = () => [...c.log].reverse().find((m) => m.type === 'lobby');
  /** Waits until the latest lobby state satisfies pred. */
  c.state = async (pred, ms = 4000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const l = c.lobby();
      if (l && pred(l)) return l;
      await sleep(20);
    }
    return null;
  };
  return c;
}

async function newRoom(names, settings) {
  const { code, hostKey } = await (await fetch(B + '/api/rooms', { method: 'POST' })).json();
  const cs = [];
  for (let i = 0; i < names.length; i++) {
    const c = connect(code);
    await c.opened;
    c.send({ type: 'join', name: names[i], ...(i === 0 ? { hostKey } : {}) });
    c.me = (await c.next((m) => m.type === 'joined')).you;
    cs.push(c);
  }
  await cs[0].state((l) => l.players.length === names.length);
  if (settings) {
    cs[0].send({ type: 'set_settings', settings });
    await cs[0].state((l) => l.settings.writeSecs === settings.writeSecs);
  }
  cs.code = code;
  return cs;
}
const roundOf = (c, id) => c.lobby().rounds.find((r) => r.id === id);
const closeAll = (cs) => cs.forEach((c) => { try { c.ws.close(); } catch {} });

/** Starts a round for `host` and submits the opening phrase. Returns the round id. */
async function startAndWrite(host) {
  host.flush();
  host.send({ type: 'start_round' });
  const t = await host.next((m) => m.type === 'turn');
  host.send({ type: 'submit', strokes: squiggle() });
  await host.next((m) => m.type === 'turn_ended');
  return t.turn.roundId;
}

// ---------------------------------------------------------------- settings and start rules
{
  const two = await newRoom(['A', 'B']);
  two[0].flush();
  two[0].send({ type: 'start_round' });
  const e = await two[0].next((m) => m.type === 'error');
  ok('cannot start a round with fewer than 3 players', e?.code === 'cannot_start', e?.message);
  ok('lobby explains why start is blocked', typeof two[0].lobby().canStart === 'string');
  closeAll(two);
}
{
  const r = await newRoom(['Ana', 'Ben', 'Cy']);
  r[1].flush();
  r[1].send({ type: 'set_settings', settings: { writeSecs: 20, drawSecs: 20, guessSecs: 20, reviewSecs: 20 } });
  ok('only the room host can change timers', (await r[1].next((m) => m.type === 'error'))?.code === 'forbidden');
  r[0].flush();
  r[0].send({ type: 'set_settings', settings: { writeSecs: 0, drawSecs: 20, guessSecs: 20, reviewSecs: 20 } });
  ok('timer below the minimum is refused', (await r[0].next((m) => m.type === 'error'))?.code === 'bad_settings');
  r[0].send({ type: 'set_settings', settings: { writeSecs: 25, drawSecs: 35, guessSecs: 22, reviewSecs: 18 } });
  const l = await r[2].state((l) => l.settings.drawSecs === 35);
  ok('timer change reaches everyone', !!l && l.settings.reviewSecs === 18);
  closeAll(r);
}

// ---------------------------------------------------------------- a full round, with a claim race and a pass
{
  const r = await newRoom(['Ana', 'Ben', 'Cy', 'Dee']);
  const [A, Bn, C, D] = r;
  A.flush();
  A.send({ type: 'start_round' });
  const t0 = await A.next((m) => m.type === 'turn');
  ok('starting a round opens a write turn', t0.turn.kind === 'write' && t0.turn.phase === 'work' && t0.turn.prompt === null);
  ok('server deadline matches the write timer', Math.abs(t0.turn.deadline - t0.turn.serverNow - 30000) < 500);
  const roundId = t0.turn.roundId;
  ok('lobby shows the round while the host writes', (await Bn.state((l) => l.rounds.length === 1))?.rounds[0].claimedBy === 'Ana');
  ok('a second round cannot start while holding a turn', (A.flush(), A.send({ type: 'start_round' }), (await A.next((m) => m.type === 'error'))?.code === 'cannot_start'));

  // Blank page: restarts once, then cancels the round
  A.flush();
  A.send({ type: 'submit', strokes: [] });
  const again = await A.next((m) => m.type === 'turn');
  ok('first blank page restarts the timer', again.turn.notice?.includes('restarted'));
  A.send({ type: 'submit', strokes: [] });
  const gone = await A.next((m) => m.type === 'round_ended');
  ok('second blank opening phrase cancels the round', gone.reason === 'cancelled' && (await Bn.state((l) => l.rounds.length === 0)) !== null);

  // Real round
  const id2 = await startAndWrite(A);
  const view = await Bn.state((l) => l.rounds[0]?.pages === 1 && l.rounds[0]?.claimedBy === null);
  ok('after the phrase the round waits for a drawing', view.rounds[0].waiting === 'draw' && view.rounds[0].claimable === true);
  ok('the writer cannot claim their own round', (await A.state((l) => l.rounds[0]?.pages === 1)).rounds[0].claimable === false);
  ok('open turn never includes page content', !JSON.stringify(view).includes('"pts"'));

  // Race: two players claim at once, exactly one wins
  Bn.flush(); C.flush();
  Bn.send({ type: 'claim', roundId: id2 });
  C.send({ type: 'claim', roundId: id2 });
  await sleep(500);
  const bt = Bn.log.slice(Bn.cursor).find((m) => m.type === 'turn');
  const ct = C.log.slice(C.cursor).find((m) => m.type === 'turn');
  const be = Bn.log.slice(Bn.cursor).find((m) => m.type === 'error');
  const ce = C.log.slice(C.cursor).find((m) => m.type === 'error');
  ok('claim race has exactly one winner', (!!bt !== !!ct) && (!!be !== !!ce) && (be?.code ?? ce?.code) === 'already_claimed');
  const [W1, L1] = bt ? [Bn, C] : [C, Bn];
  const w1t = (bt ?? ct).turn;
  ok('winner gets a review phase with only the previous page', w1t.kind === 'draw' && w1t.phase === 'review' && JSON.stringify(w1t.prompt) === JSON.stringify(squiggle().map((s) => ({ pts: s.pts.map(([x, y, t]) => [x, y, t]) }))));

  // Winner passes: cannot take another turn in that round, others can
  W1.flush();
  W1.send({ type: 'pass' });
  const passed = await W1.next((m) => m.type === 'turn_ended');
  ok('passing returns the turn to the pool', passed.reason === 'passed');
  const afterPass = await L1.state((l) => l.rounds[0]?.claimedBy === null && l.rounds[0]?.claimable === true);
  ok('loser can now claim; passer cannot', !!afterPass && (await W1.state((l) => l.rounds[0]?.taken === true)).rounds[0].claimable === false);
  W1.flush();
  W1.send({ type: 'claim', roundId: id2 });
  ok('passer cannot claim the same round again', (await W1.next((m) => m.type === 'error'))?.code === 'already_taken_part');

  // Loser draws
  L1.flush();
  L1.send({ type: 'claim', roundId: id2 });
  await L1.next((m) => m.type === 'turn' && m.turn.phase === 'review');
  L1.send({ type: 'ready' });
  const work = await L1.next((m) => m.type === 'turn' && m.turn.phase === 'work');
  ok('Ready starts the work timer', work.turn.kind === 'draw' && Math.abs(work.turn.deadline - work.turn.serverNow - 40000) < 500);
  L1.send({ type: 'submit', strokes: [{ pts: [[2, 'x', 1]] }] });
  ok('invalid strokes are refused', (await L1.next((m) => m.type === 'error'))?.code === 'bad_strokes');
  L1.send({ type: 'submit', strokes: squiggle(8) });
  await L1.next((m) => m.type === 'turn_ended' && m.reason === 'submitted');
  const guessView = await D.state((l) => l.rounds[0]?.pages === 2 && l.rounds[0]?.waiting === 'guess');
  ok('after the drawing the round waits for a guess', !!guessView && guessView.rounds[0].claimable === true);

  // Dee guesses: now everyone has taken part, so the round ends by itself
  D.flush(); A.flush();
  D.send({ type: 'claim', roundId: id2 });
  const dt = await D.next((m) => m.type === 'turn');
  ok('guess turn shows the drawing', dt.turn.kind === 'guess' && dt.turn.prompt.length === 1);
  D.send({ type: 'ready' });
  await D.next((m) => m.type === 'turn' && m.turn.phase === 'work');
  D.send({ type: 'submit', strokes: squiggle(9) });
  const ended = await A.next((m) => m.type === 'round_ended');
  ok('round ends when everyone has taken part, host notified', ended.reason === 'everyone_played' && ended.pages === 3);
  ok('host sees the finished round as unseen', (await A.state((l) => l.rounds[0]?.status === 'finished')).rounds[0].unseen === true);

  // Reveal permissions
  A.flush(); Bn.flush();
  A.send({ type: 'get_round', roundId: id2 });
  const pagesMsg = await A.next((m) => m.type === 'round_pages');
  ok('host gets all pages in order, ending on a guess', pagesMsg.pages.map((p) => p.type).join() === 'phrase,drawing,guess' && pagesMsg.pages[0].name === 'Ana');
  Bn.send({ type: 'get_round', roundId: id2 });
  ok('other players cannot read an unshared round', (await Bn.next((m) => m.type === 'error'))?.code === 'forbidden');
  A.send({ type: 'ack_round', roundId: id2 });
  ok('host acknowledging clears the unseen flag', (await A.state((l) => l.rounds[0]?.unseen !== true)) !== null);

  // Sharing: only me -> players in this round -> whole lobby; never narrower
  ok('unshared round is invisible to others', L1.lobby().rounds.every((x) => x.id !== id2));
  L1.flush();
  L1.send({ type: 'share_round', roundId: id2, level: 'lobby' });
  ok('only the round host can share', (await L1.next((m) => m.type === 'error'))?.code === 'forbidden');
  A.flush();
  A.send({ type: 'share_round', roundId: id2, level: 'players' });
  const seenByDrawer = await L1.state((l) => l.rounds.some((x) => x.id === id2 && x.status === 'finished'));
  ok('sharing with players shows it to people who contributed', !!seenByDrawer && seenByDrawer.rounds[0].mine === false);
  ok('a player who only passed cannot see it yet', W1.lobby().rounds.every((x) => x.id !== id2));
  W1.flush();
  W1.send({ type: 'get_round', roundId: id2 });
  ok('and cannot read it', (await W1.next((m) => m.type === 'error'))?.code === 'forbidden');
  L1.flush();
  L1.send({ type: 'get_round', roundId: id2 });
  const lpages = await L1.next((m) => m.type === 'round_pages');
  ok('a contributor can read the shared round', lpages?.pages.length === 3);
  A.send({ type: 'share_round', roundId: id2, level: 'lobby' });
  ok('sharing with the lobby shows it to everyone', (await W1.state((l) => l.rounds.some((x) => x.id === id2))) !== null);
  W1.flush();
  W1.send({ type: 'get_round', roundId: id2 });
  ok('then the passer can read it too', (await W1.next((m) => m.type === 'round_pages'))?.pages.length === 3);
  A.flush();
  A.send({ type: 'share_round', roundId: id2, level: 'me' });
  ok('a reveal cannot be taken back', (await A.next((m) => m.type === 'error'))?.code === 'cannot_narrow');
  closeAll(r);
}

// ---------------------------------------------------------------- end rules
{
  // Not enough players left: 4 players, after the guess only one player remains (needs two)
  const r = await newRoom(['Ana', 'Ben', 'Cy', 'Dee']);
  const [A, Bn, C] = r;
  const id = await startAndWrite(A);
  for (const [c, kind] of [[Bn, 'draw'], [C, 'guess']]) {
    c.flush();
    c.send({ type: 'claim', roundId: id });
    await c.next((m) => m.type === 'turn');
    c.send({ type: 'ready' });
    await c.next((m) => m.type === 'turn' && m.turn.phase === 'work');
    c.send({ type: 'submit', strokes: squiggle() });
    await c.next((m) => m.type === 'turn_ended');
  }
  A.flush();
  const ended = (await A.state((l) => l.rounds[0]?.status === 'finished'))?.rounds[0];
  ok('round ends when fewer than two players can still take part', ended?.reason === 'not_enough_players' && ended.pages === 3, JSON.stringify(ended?.reason));
  closeAll(r);
}
{
  // Trailing unguessed drawing is dropped
  const r = await newRoom(['Ana', 'Ben', 'Cy', 'Dee', 'Eve']);
  const [A, Bn, C, D, E] = r;
  const id = await startAndWrite(A);
  for (const c of [Bn, C, D]) {
    c.flush();
    c.send({ type: 'claim', roundId: id });
    await c.next((m) => m.type === 'turn');
    c.send({ type: 'ready' });
    await c.next((m) => m.type === 'turn' && m.turn.phase === 'work');
    c.send({ type: 'submit', strokes: squiggle() });
    await c.next((m) => m.type === 'turn_ended');
    if (c === C) await E.state((l) => l.rounds[0]?.pages === 3);
  }
  D.flush();
  E.send({ type: 'set_watching', watching: true });
  const notice = await D.next((m) => m.type === 'notice');
  ok('author of an unguessed drawing is told', notice?.message.includes('not guessed'));
  A.flush();
  A.send({ type: 'get_round', roundId: id });
  const pg = await A.next((m) => m.type === 'round_pages');
  ok('round finalizes at the last guess and drops the trailing drawing', pg.pages.length === 3 && pg.pages[2].type === 'guess');
  closeAll(r);
}
{
  // Host ends the round at any time: mid-claim with no guess cancels; with a guess finalizes
  const r = await newRoom(['Ana', 'Ben', 'Cy', 'Dee', 'Eve']);
  const [A, Bn, C, D] = r;
  const id = await startAndWrite(A);
  Bn.flush();
  Bn.send({ type: 'claim', roundId: id });
  await Bn.next((m) => m.type === 'turn');
  C.flush();
  C.send({ type: 'end_round', roundId: id });
  ok('only the round host can end a round', (await C.next((m) => m.type === 'error'))?.code === 'forbidden');
  A.flush();
  A.send({ type: 'end_round', roundId: id });
  const bt = await Bn.next((m) => m.type === 'turn_ended');
  const cancelled = await A.next((m) => m.type === 'round_ended');
  ok('ending a round with no guess cancels it and frees the claimer', bt.reason === 'round_ended' && cancelled.reason === 'cancelled');

  const id2 = await startAndWrite(A);
  for (const c of [Bn, C]) {
    c.flush();
    c.send({ type: 'claim', roundId: id2 });
    await c.next((m) => m.type === 'turn');
    c.send({ type: 'ready' });
    await c.next((m) => m.type === 'turn' && m.turn.phase === 'work');
    c.send({ type: 'submit', strokes: squiggle() });
    await c.next((m) => m.type === 'turn_ended');
  }
  D.flush();
  D.send({ type: 'claim', roundId: id2 });
  await D.next((m) => m.type === 'turn');
  A.flush();
  A.send({ type: 'end_round', roundId: id2 });
  const dt = await D.next((m) => m.type === 'turn_ended');
  const fin = await A.next((m) => m.type === 'round_ended');
  ok('host can end a round mid-claim; it finishes at the last guess', dt.reason === 'round_ended' && fin.reason === 'host_ended' && fin.pages === 3);
  closeAll(r);
}

// ---------------------------------------------------------------- active-round cap by room size, and the host's setting
{
  const names = (n) => Array.from({ length: n }, (_, i) => `P${i + 1}`);
  const small = await newRoom(names(3));
  ok('a 3-player room allows 1 active round', small[0].lobby().maxRounds === 1);
  await startAndWrite(small[0]);
  small[1].flush();
  small[1].send({ type: 'start_round' });
  const e1 = await small[1].next((m) => m.type === 'error');
  ok('a second round is refused in a 3-player room', e1?.code === 'cannot_start' && e1.message.includes('1 active round'), e1?.message);
  closeAll(small);

  const mid = await newRoom(names(5));
  ok('a 5-player room allows 2 active rounds (one per 2 players)', mid[0].lobby().maxRounds === 2 && mid[0].lobby().roundsCeiling === 6);
  await startAndWrite(mid[0]);
  await startAndWrite(mid[1]);
  mid[2].flush();
  mid[2].send({ type: 'start_round' });
  ok('a third round is refused with 5 players', (await mid[2].next((m) => m.type === 'error'))?.code === 'cannot_start');
  // The room host can raise it, lower it, or go back to automatic
  const base = mid[0].lobby().settings;
  mid[0].flush();
  mid[0].send({ type: 'set_settings', settings: { ...base, roundsAtOnce: 3 } });
  ok('the host can raise the limit', (await mid[2].state((l) => l.maxRounds === 3)) !== null);
  mid[0].send({ type: 'set_settings', settings: { ...base, roundsAtOnce: 7 } });
  ok('a limit above the maximum is refused', (await mid[0].next((m) => m.type === 'error'))?.code === 'bad_settings');
  mid[0].send({ type: 'set_settings', settings: { ...base, roundsAtOnce: 0 } });
  ok('a limit below 1 is refused', (await mid[0].next((m) => m.type === 'error'))?.code === 'bad_settings');
  mid[3].flush();
  mid[3].send({ type: 'set_settings', settings: { ...base, roundsAtOnce: 1 } });
  ok('only the room host can change the limit', (await mid[3].next((m) => m.type === 'error'))?.code === 'forbidden');
  await startAndWrite(mid[2]);
  ok('a third round can start once the limit is raised', mid[2].lobby().rounds.filter((r) => r.status === 'active').length === 3);
  mid[0].send({ type: 'set_settings', settings: { ...base, roundsAtOnce: null } });
  ok('the host can go back to automatic', (await mid[3].state((l) => l.maxRounds === 2 && l.settings.roundsAtOnce === null)) !== null);
  closeAll(mid);

  const big = await newRoom(names(19));
  ok('a 19-player room allows at most 6 active rounds', big[0].lobby().maxRounds === 6);
  for (let i = 0; i < 6; i++) await startAndWrite(big[i]);
  big[6].flush();
  big[6].send({ type: 'start_round' });
  const e7 = await big[6].next((m) => m.type === 'error');
  ok('a seventh round is refused even with 19 players', e7?.code === 'cannot_start' && e7.message.includes('6 active rounds'), e7?.message);
  closeAll(big);
}

// ---------------------------------------------------------------- alternation: after writing, take an open drawing first
{
  const r = await newRoom(Array.from({ length: 9 }, (_, i) => `P${i + 1}`));
  const [A, , C, D, E] = r;
  const draw = async (c, id) => {
    c.flush();
    c.send({ type: 'claim', roundId: id });
    await c.next((m) => m.type === 'turn');
    c.send({ type: 'ready' });
    await c.next((m) => m.type === 'turn' && m.turn.phase === 'work');
    c.send({ type: 'submit', strokes: squiggle() });
    await c.next((m) => m.type === 'turn_ended');
  };
  ok('a 9-player room allows 4 active rounds', A.lobby().maxRounds === 4);
  const r1 = await startAndWrite(A);
  const r2 = await startAndWrite(C);
  const l1 = await A.state((l) => l.rounds.length === 2 && l.canStart !== null);
  ok('after writing, an open drawing blocks starting another round', l1.canStart.includes('drawing is waiting'), l1.canStart);
  await draw(D, r2);
  const l2 = await A.state((l) => l.rounds.find((x) => x.id === r2)?.waiting === 'guess');
  ok('with no drawing open to them, the writer is free again (no deadlock)', l2.canStart === null && l2.rounds.find((x) => x.id === r2).claimable === true);
  const r3 = await startAndWrite(E);
  const l3 = await A.state((l) => l.rounds.find((x) => x.id === r3));
  const row2 = l3.rounds.find((x) => x.id === r2);
  const row3 = l3.rounds.find((x) => x.id === r3);
  ok('a guess is blocked while a drawing is open', row2.claimable === false && row2.needsDrawFirst === true);
  ok('the open drawing can be claimed', row3.claimable === true);
  A.flush();
  A.send({ type: 'claim', roundId: r2 });
  ok('claiming the blocked guess is refused', (await A.next((m) => m.type === 'error'))?.code === 'draw_first');
  await draw(A, r3);
  const l4 = await A.state((l) => l.rounds.find((x) => x.id === r2)?.claimable === true);
  ok('after drawing, writing-type turns open up again', !!l4);
  A.flush();
  A.send({ type: 'claim', roundId: r2 });
  ok('and the guess can now be claimed', (await A.next((m) => m.type === 'turn'))?.turn.kind === 'guess');
  ok('someone who last drew is never blocked', (await D.state((l) => l.rounds.find((x) => x.id === r1) !== undefined)) !== null);
  closeAll(r);
}

// ---------------------------------------------------------------- rejoin and watching
{
  const r = await newRoom(['Ana', 'Ben', 'Cy', 'Dee', 'Eve']);
  const A = r[0];
  await startAndWrite(A);
  const Bn = r[1];
  const open = (await Bn.state((l) => l.rounds.some((x) => x.claimable))).rounds.find((x) => x.claimable);
  Bn.flush();
  Bn.send({ type: 'claim', roundId: open.id });
  await Bn.next((m) => m.type === 'turn');
  Bn.ws.close();
  const Bn2 = connect(r.code);
  await Bn2.opened;
  Bn2.send({ type: 'join', name: 'x', playerId: Bn.me.id, token: Bn.me.token });
  const resumed = await Bn2.next((m) => m.type === 'turn');
  ok('rejoining mid-turn resumes the same turn', resumed?.turn.roundId === open.id && resumed.turn.phase === 'review');
  // Watching clears when claiming
  const C = r[2];
  C.send({ type: 'set_watching', watching: true });
  await C.state((l) => l.players.find((p) => p.name === 'Cy')?.watching === true);
  Bn2.send({ type: 'pass' });
  await Bn2.next((m) => m.type === 'turn_ended');
  C.flush();
  C.send({ type: 'claim', roundId: open.id });
  await C.next((m) => m.type === 'turn');
  ok('claiming a turn clears Just watching', (await C.state((l) => l.players.find((p) => p.name === 'Cy')?.watching === false)) !== null);
  closeAll([...r, Bn2]);
}

// ---------------------------------------------------------------- timers (server clock)
{
  const r = await newRoom(['Ana', 'Ben', 'Cy', 'Dee'], { writeSecs: 5, drawSecs: 1, guessSecs: 1, reviewSecs: 1 });
  const [A, Bn] = r;
  const id = await startAndWrite(A);
  Bn.flush();
  Bn.send({ type: 'claim', roundId: id });
  const review = await Bn.next((m) => m.type === 'turn');
  ok('review phase uses the review timer', review.turn.phase === 'review' && Math.abs(review.turn.deadline - review.turn.serverNow - 1000) < 400);
  const work = await Bn.next((m) => m.type === 'turn' && m.turn.phase === 'work', 3000);
  ok('review ends by itself and starts the work timer', work?.turn.kind === 'draw');
  const t0 = Date.now();
  const timedOut = await Bn.next((m) => m.type === 'turn_ended', 8000);
  ok('no submission by the deadline returns the turn to the pool', timedOut?.reason === 'timeout' && Date.now() - t0 >= 4000, `${Date.now() - t0}ms`);
  const back = await A.state((l) => l.rounds[0]?.claimedBy === null && l.rounds[0]?.waiting === 'draw');
  ok('timed-out player cannot retake the turn', !!back && (await Bn.state((l) => l.rounds[0]?.taken === true)).rounds[0].claimable === false);
  closeAll(r);
}

process.exit(failed ? 1 : 0);
