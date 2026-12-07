import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { Gate } from './components/Gate';
import { Home } from './components/Home';
import { NameStep } from './components/NameStep';
import { ReadyStep } from './components/ReadyStep';
import { Reveal } from './components/Reveal';
import { RevealGate } from './components/RevealGate';
import { Turn, type Submission } from './components/Turn';
import { OnlineApp } from './online/OnlineApp';
import { useObjectUrl, useWakeLock } from './lib/hooks';
import { loadPrefs, savePrefs } from './lib/prefs';
import { strokesToBlob } from './lib/render';
import { activityFor, canEndRound } from './lib/rules';
import { store } from './lib/store';
import type { Contribution, ContribType, Game, Prefs, Round } from './lib/types';

type Screen =
  | { k: 'loading' }
  | { k: 'home' }
  | { k: 'gate' }
  | { k: 'name' }
  | { k: 'ready'; name: string }
  | { k: 'active'; name: string }
  | { k: 'saving' }
  | { k: 'error'; msg: string }
  | { k: 'revealGate' }
  | { k: 'online'; code?: string }
  | { k: 'reveal' };

export default function App() {
  const [screen, setScreen] = useState<Screen>({ k: 'loading' });
  const [prefs, setPrefsState] = useState<Prefs>(loadPrefs);
  const [game, setGame] = useState<Game | null>(null);
  const [rounds, setRounds] = useState<Round[]>([]);
  const [turnTypes, setTurnTypes] = useState<ContribType[]>([]);
  const [names, setNames] = useState<string[]>([]);
  const [refBlob, setRefBlob] = useState<Blob | null>(null);
  const [revealData, setRevealData] = useState<{ round: Round; pages: Contribution[] } | null>(null);
  const refUrl = useObjectUrl(refBlob);

  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW();

  const active = useMemo(() => rounds.find((r) => r.status === 'active') ?? null, [rounds]);

  useWakeLock(screen.k !== 'home' && screen.k !== 'loading');

  const setPrefs = (p: Prefs) => {
    setPrefsState(p);
    savePrefs(p);
  };

  // gate = true shows the "Round complete" hand-off screen first; false opens the reveal directly.
  const openReveal = useCallback(async (roundId: string, gate = false) => {
    const [pages, g] = await Promise.all([store.listContributions(roundId), store.currentGame()]);
    const round = g ? (await store.listRounds(g.id)).find((r) => r.id === roundId) : undefined;
    if (!round || pages.length === 0) {
      setScreen({ k: 'home' });
      return;
    }
    setRevealData({ round, pages });
    if (gate) {
      await store.setMeta('revealGateRoundId', roundId);
      setScreen({ k: 'revealGate' });
    } else {
      await store.setMeta('revealGateRoundId', null);
      await store.setMeta('revealRoundId', roundId);
      setScreen({ k: 'reveal' });
    }
  }, []);

  // A join link (#join=12345) opens online play, unless a pass-and-play round is in progress.
  const toHome = () => {
    const m = location.hash.match(/^#join=(\d{5})$/);
    setScreen(m ? { k: 'online', code: m[1] } : { k: 'home' });
  };

  // Boot: restore the game. Any turn that was mid-flight is discarded and we return to the gate.
  useEffect(() => {
    (async () => {
      try {
        await store.purgeOld();
        const g = await store.currentGame();
        if (!g) return toHome();
        setGame(g);
        const rs = await store.listRounds(g.id);
        setRounds(rs);
        const act = rs.find((r) => r.status === 'active');
        if (act) {
          const cs = await store.listContributions(act.id);
          setTurnTypes(cs.map((c) => c.type));
          return setScreen({ k: 'gate' });
        }
        const gateId = await store.getMeta<string | null>('revealGateRoundId');
        if (gateId && rs.some((r) => r.id === gateId && r.status === 'complete')) return openReveal(gateId, true);
        const revealId = await store.getMeta<string | null>('revealRoundId');
        if (revealId && rs.some((r) => r.id === revealId && r.status === 'complete')) return openReveal(revealId);
        toHome();
      } catch (e) {
        setScreen({ k: 'error', msg: 'Could not open saved games on this device.' });
        console.error(e);
      }
    })();
  }, [openReveal]);

  const startRound = async () => {
    let g = game;
    if (!g) {
      g = await store.createGame();
      setGame(g);
      navigator.storage?.persist?.().catch(() => {});
    }
    const r: Round = {
      id: crypto.randomUUID(),
      gameId: g.id,
      size: prefs.roundSize,
      status: 'active',
      endedEarly: false,
      playerCount: 0,
      createdAt: Date.now(),
    };
    await store.createRound(r);
    setRounds((rs) => [...rs, r]);
    setTurnTypes([]);
    setScreen({ k: 'gate' });
  };

  const toName = async () => {
    if (game) setNames(await store.namesInGame(game.id));
    setScreen({ k: 'name' });
  };

  const confirmName = async (name: string) => {
    if (!active) return;
    const idx = turnTypes.length;
    let blob: Blob | null = null;
    if (idx > 0) blob = (await store.getContribution(active.id, idx - 1))?.image ?? null;
    setRefBlob(blob);
    setScreen({ k: 'ready', name });
  };

  const submit = async (name: string, sub: Submission) => {
    if (!active || !game) return;
    setScreen({ k: 'saving' }); // clears the canvas and prompt from view immediately
    setRefBlob(null);
    try {
      const idx = turnTypes.length;
      const type = activityFor(idx);
      const c: Contribution = {
        id: crypto.randomUUID(),
        gameId: game.id,
        roundId: active.id,
        chainId: 'main',
        index: idx,
        type,
        participantName: name,
        image: await strokesToBlob(sub.strokes),
        strokes: sub.strokes,
        canvasSize: sub.canvasSize,
        startedAt: sub.startedAt,
        submittedAt: sub.submittedAt,
        submitReason: sub.reason,
      };
      const count = idx + 1;
      const finished = count >= active.size;
      const after: Round | undefined = finished ? { ...active, status: 'complete', playerCount: count } : undefined;
      await store.lockContribution(c, after);
      setTurnTypes((t) => [...t, type]);
      if (after) {
        setRounds((rs) => rs.map((r) => (r.id === after.id ? after : r)));
        await openReveal(after.id, true);
      } else {
        setScreen({ k: 'gate' });
      }
    } catch (e) {
      console.error(e);
      setScreen({ k: 'error', msg: 'That page could not be saved. Your turn was lost; pass the device and try again.' });
    }
  };

  const endEarly = async () => {
    if (!active || !canEndRound(turnTypes)) return;
    const done: Round = { ...active, status: 'complete', endedEarly: true, playerCount: turnTypes.length };
    await store.updateRound(done);
    setRounds((rs) => rs.map((r) => (r.id === done.id ? done : r)));
    await openReveal(done.id, true);
  };

  const discardRound = async () => {
    if (!active) return;
    await store.deleteRound(active.id);
    setRounds((rs) => rs.filter((r) => r.id !== active.id));
    setTurnTypes([]);
    setScreen({ k: 'home' });
  };

  const closeReveal = async () => {
    await store.setMeta('revealRoundId', null);
    setRevealData(null);
    setScreen({ k: 'home' });
  };

  const newGame = async () => {
    if (game) await store.deleteGame(game.id);
    await store.setMeta('revealRoundId', null);
    setGame(null);
    setRounds([]);
  };

  const update = () => updateServiceWorker(true);

  switch (screen.k) {
    case 'loading':
      return <main className="screen center">Loading&hellip;</main>;
    case 'saving':
      return <main className="screen center">Saving&hellip;</main>;
    case 'error':
      return (
        <main className="screen center">
          <h1>Something went wrong</h1>
          <p>{screen.msg}</p>
          <button className="btn primary big" onClick={() => setScreen(active ? { k: 'gate' } : { k: 'home' })}>
            Continue
          </button>
        </main>
      );
    case 'home':
      return (
        <Home
          prefs={prefs}
          rounds={rounds}
          hasGame={!!game}
          updateReady={needRefresh}
          onUpdate={update}
          onPrefs={setPrefs}
          onStart={startRound}
          onReveal={(id) => openReveal(id)}
          onNewGame={newGame}
          onOnline={() => setScreen({ k: 'online' })}
        />
      );
    case 'gate':
      return (
        <Gate
          turn={turnTypes.length + 1}
          size={active?.size ?? 0}
          canEnd={canEndRound(turnTypes)}
          updateReady={needRefresh}
          onUpdate={update}
          onReady={toName}
          onEnd={endEarly}
          onDiscard={discardRound}
        />
      );
    case 'name':
      return <NameStep previous={names} onConfirm={confirmName} />;
    case 'ready':
      return (
        <ReadyStep
          type={activityFor(turnTypes.length)}
          name={screen.name}
          prefs={prefs}
          refUrl={refUrl}
          reviewSecs={refBlob ? prefs.reviewSecs : null}
          onReady={() => setScreen({ k: 'active', name: screen.name })}
          onChangeName={() => setScreen({ k: 'name' })}
        />
      );
    case 'active':
      return (
        <Turn
          key={turnTypes.length}
          type={activityFor(turnTypes.length)}
          name={screen.name}
          prefs={prefs}
          refUrl={refUrl}
          onSubmit={(s) => submit(screen.name, s)}
        />
      );
    case 'online':
      return <OnlineApp initialCode={screen.code} onExit={() => setScreen({ k: 'home' })} />;
    case 'revealGate':
      return revealData ? <RevealGate round={revealData.round} onReveal={() => openReveal(revealData.round.id)} /> : null;
    case 'reveal':
      return revealData ? (
        <Reveal
          round={revealData.round}
          pages={revealData.pages}
          speed={prefs.replaySpeed}
          onSpeed={(s) => setPrefs({ ...prefs, replaySpeed: s })}
          onClose={closeReveal}
        />
      ) : null;
  }
}
