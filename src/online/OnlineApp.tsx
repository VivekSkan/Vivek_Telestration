import { useEffect, useRef, useState } from 'react';
import { Stepper } from '../components/Home';
import { Reveal } from '../components/Reveal';
import { loadPrefs, savePrefs } from '../lib/prefs';
import { strokesToBlob } from '../lib/render';
import type { Contribution, Round } from '../lib/types';
import { RoomClient, createRoom, roomExists, type ConnState } from './client';
import { OnlineTurn } from './OnlineTurn';
import { MAX_PLAYERS, type PlayerView, type RoundView, type ServerMsg, type Settings, type ShareLevel, type Stroke, type TurnInfo } from './protocol';
import { clearSession, loadName, loadSession, saveName, saveSession, type OnlineSession } from './session';

interface Props {
  /** Room code from a join link. */
  initialCode?: string;
  onExit: () => void;
}

type Stage = 'entry' | 'connecting' | 'lobby';
type Mode = 'create' | 'join';
type LobbyMsg = Extract<ServerMsg, { type: 'lobby' }>;

const END_TEXT: Record<string, string> = {
  everyone_played: 'Everyone has played. Your round is ready to reveal.',
  not_enough_players: 'Not enough players are left to continue, so your round has ended. It is ready to reveal.',
  host_ended: 'You ended your round. It is ready to reveal.',
};

const LEVELS: { id: ShareLevel; label: string }[] = [
  { id: 'me', label: 'Only me' },
  { id: 'players', label: 'Players in this round' },
  { id: 'lobby', label: 'Whole lobby' },
];
const RANK: Record<ShareLevel, number> = { me: 0, players: 1, lobby: 2 };

/** Who may watch a finished round. A reveal can be shared more widely, never taken back. */
function ShareChips({ round, onShare }: { round: RoundView; onShare: (level: ShareLevel) => void }) {
  return (
    <div className="share">
      <p className="share-label">Who can watch</p>
      <div className="chips">
        {LEVELS.map((l) => (
          <button
            key={l.id}
            className={`chip ${round.share === l.id ? 'on' : ''}`}
            aria-pressed={round.share === l.id}
            disabled={RANK[l.id] < RANK[round.share]}
            onClick={() => onShare(l.id)}
          >
            {l.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function roundStatus(r: RoundView): string {
  if (r.waiting === 'write') return `${r.hostName} is writing a phrase`;
  if (r.claimedBy) return `${r.claimedBy} is ${r.waiting === 'draw' ? 'drawing' : 'guessing'}`;
  return r.waiting === 'draw' ? 'Needs a drawing' : 'Needs a guess';
}

/** Online play: separate from the pass-and-play game, which it never touches. */
export function OnlineApp({ initialCode, onExit }: Props) {
  const [stage, setStage] = useState<Stage>('entry');
  const [mode, setMode] = useState<Mode>(initialCode ? 'join' : 'create');
  const [name, setName] = useState(loadName);
  const [code, setCode] = useState(initialCode ?? '');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [lobby, setLobby] = useState<LobbyMsg | null>(null);
  const [meId, setMeId] = useState<string | null>(null);
  const [roomCode, setRoomCode] = useState('');
  const [conn, setConn] = useState<ConnState>('connecting');
  const [copied, setCopied] = useState(false);
  const [localWatching, setLocalWatching] = useState<boolean | null>(null);
  const [turn, setTurn] = useState<{ info: TurnInfo; offset: number } | null>(null);
  const [confirmEnd, setConfirmEnd] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<PlayerView | null>(null);
  const [reveal, setReveal] = useState<{ round: Round; pages: Contribution[] } | null>(null);
  const [speed, setSpeed] = useState(() => loadPrefs().replaySpeed);

  const client = useRef<RoomClient | null>(null);
  const session = useRef<OnlineSession | null>(null);
  const lastUnseen = useRef(0);

  const stopClient = () => {
    client.current?.stop();
    client.current = null;
  };

  const backToEntry = (msg: string) => {
    stopClient();
    clearSession();
    session.current = null;
    setLobby(null);
    setTurn(null);
    setReveal(null);
    setMeId(null);
    setStage('entry');
    setBusy(false);
    setError(msg);
  };

  const openReveal = async (m: Extract<ServerMsg, { type: 'round_pages' }>) => {
    const pages: Contribution[] = await Promise.all(
      m.pages.map(async (p) => ({
        id: `${m.roundId}-${p.idx}`,
        gameId: 'online',
        roundId: m.roundId,
        chainId: 'main',
        index: p.idx,
        type: p.type,
        participantName: p.name,
        image: await strokesToBlob(p.strokes),
        strokes: p.strokes,
        canvasSize: { w: 1200, h: 900 },
        startedAt: 0,
        submittedAt: 0,
        submitReason: 'done' as const,
      })),
    );
    const round: Round = {
      id: m.roundId,
      gameId: 'online',
      size: pages.length,
      status: 'complete',
      endedEarly: m.reason === 'host_ended',
      playerCount: pages.length,
      createdAt: Date.now(),
    };
    setReveal({ round, pages });
  };

  const handle = (m: ServerMsg, displayName: string, roomCodeNow: string) => {
    switch (m.type) {
      case 'joined': {
        const s: OnlineSession = { code: roomCodeNow, playerId: m.you.id, token: m.you.token, name: m.you.name };
        session.current = s;
        saveSession(s);
        saveName(displayName);
        setMeId(m.you.id);
        setRoomCode(roomCodeNow);
        setStage('lobby');
        setBusy(false);
        setError('');
        break;
      }
      case 'lobby':
        setLobby(m);
        setLocalWatching(null);
        break;
      case 'turn':
        setTurn({ info: m.turn, offset: m.turn.serverNow - Date.now() });
        setError('');
        break;
      case 'turn_ended':
        setTurn(null);
        setNotice(m.message);
        break;
      case 'round_ended':
        if (m.reason === 'cancelled') setNotice('Your round was cancelled because it had no completed guess.');
        break;
      case 'notice':
        setNotice(m.message);
        break;
      case 'removed':
        backToEntry('The host removed you from the room.');
        break;
      case 'round_pages':
        void openReveal(m);
        break;
      case 'error':
        if (m.code === 'rejoin_failed' || m.code === 'room_not_found') {
          if (session.current) backToEntry('That room has ended, or you are no longer in it.');
          else setError(m.message);
        } else if (!session.current && (m.code === 'room_full' || m.code === 'bad_name')) backToEntry(m.message);
        else setError(m.message);
        break;
      default:
        break;
    }
  };

  const connect = (roomCodeNow: string, displayName: string, hostKey?: string) => {
    stopClient();
    setStage('connecting');
    const c = new RoomClient(
      roomCodeNow,
      () => {
        const s = session.current;
        return s ? { type: 'join', name: s.name, playerId: s.playerId, token: s.token } : { type: 'join', name: displayName, hostKey };
      },
      (m) => handle(m, displayName, roomCodeNow),
      setConn,
    );
    client.current = c;
    c.start();
  };

  // On open: use a join link if there is one, otherwise rejoin the room this phone was last in.
  useEffect(() => {
    if (initialCode) {
      history.replaceState(null, '', location.pathname + location.search);
      return;
    }
    const s = loadSession();
    if (s) {
      session.current = s;
      setRoomCode(s.code);
      connect(s.code, s.name);
    }
    return stopClient;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => stopClient, []);

  // Messages fade away on their own.
  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(''), 9000);
    return () => clearTimeout(id);
  }, [notice]);
  useEffect(() => {
    if (!error || stage !== 'lobby') return;
    const id = setTimeout(() => setError(''), 6000);
    return () => clearTimeout(id);
  }, [error, stage]);

  // A buzz when one of your rounds finishes.
  const unseen = lobby?.rounds.filter((r) => r.unseen).length ?? 0;
  useEffect(() => {
    if (unseen > lastUnseen.current) navigator.vibrate?.([120, 70, 120]);
    lastUnseen.current = unseen;
  }, [unseen]);

  const cleanName = name.trim().replace(/\s+/g, ' ');

  const submit = async () => {
    setError('');
    if (!cleanName) return setError('Enter your name.');
    if (mode === 'join' && !/^\d{5}$/.test(code)) return setError('Enter the 5-digit room code.');
    setBusy(true);
    saveName(cleanName);
    try {
      if (mode === 'create') {
        const room = await createRoom();
        connect(room.code, cleanName, room.hostKey);
      } else {
        const exists = await roomExists(code);
        if (exists === 'no') {
          setBusy(false);
          return setError('No room with that code. Check the digits and try again.');
        }
        if (exists === 'limited') {
          setBusy(false);
          return setError('Too many attempts. Wait a minute and try again.');
        }
        if (exists === 'unknown') {
          setBusy(false);
          return setError('Could not reach the game server. Check your connection.');
        }
        session.current = null;
        connect(code, cleanName);
      }
    } catch (e) {
      setBusy(false);
      setError(e instanceof Error && e.message === 'rate_limited' ? 'Too many attempts. Wait a minute and try again.' : 'Could not reach the game server. Check your connection.');
    }
  };

  const send = (m: Parameters<RoomClient['send']>[0]) => client.current?.send(m);

  const leave = () => {
    send({ type: 'leave' });
    setTimeout(() => backToEntry(''), 100);
  };

  const claim = (r: RoundView) => {
    setError('');
    send({ type: 'claim', roundId: r.id });
  };

  const showReveal = (r: RoundView) => {
    send({ type: 'ack_round', roundId: r.id });
    send({ type: 'get_round', roundId: r.id });
  };

  const share = (r: RoundView, level: ShareLevel) => send({ type: 'share_round', roundId: r.id, level });

  const watch = (r: RoundView) => send({ type: 'get_round', roundId: r.id });

  const changeSettings = (patch: Partial<Settings>) => {
    if (lobby) send({ type: 'set_settings', settings: { ...lobby.settings, ...patch } });
  };

  const players = lobby?.players ?? [];
  const me = players.find((p) => p.id === meId);
  const isRoomHost = !!meId && lobby?.hostId === meId;
  const link = `${location.origin}${import.meta.env.BASE_URL}#join=${roomCode}`;

  const shareInvite = async () => {
    try {
      if (navigator.share) await navigator.share({ title: 'Vivek_Telestrations', text: `Join my game with code ${roomCode}`, url: link });
      else {
        await navigator.clipboard.writeText(link);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }
    } catch {
      /* share cancelled */
    }
  };

  // ---------- screens ----------
  if (reveal) {
    return (
      <Reveal
        round={reveal.round}
        pages={reveal.pages}
        speed={speed}
        onSpeed={(s) => {
          setSpeed(s);
          savePrefs({ ...loadPrefs(), replaySpeed: s });
        }}
        onClose={() => setReveal(null)}
      />
    );
  }

  if (turn && stage === 'lobby') {
    return (
      <OnlineTurn
        key={`${turn.info.roundId}-${turn.info.phase}-${turn.info.deadline}`}
        turn={turn.info}
        offset={turn.offset}
        name={me?.name ?? session.current?.name ?? ''}
        connected={conn === 'open'}
        error={error}
        onReady={() => send({ type: 'ready' })}
        onPass={() => send({ type: 'pass' })}
        onSubmit={(strokes: Stroke[]) => send({ type: 'submit', strokes })}
        onCancelRound={() => send({ type: 'end_round', roundId: turn.info.roundId })}
      />
    );
  }

  if (stage === 'connecting') {
    return (
      <main className="screen center">
        <h1>{session.current ? 'Rejoining your room' : 'Joining'}&hellip;</h1>
        <p>{roomCode && `Room ${roomCode}`}</p>
        <button className="btn ghost" onClick={leave}>
          Cancel
        </button>
      </main>
    );
  }

  if (stage === 'lobby') {
    const mustDraw = (lobby?.rounds ?? []).some((r) => r.needsDrawFirst);
    const active = (lobby?.rounds ?? [])
      .filter((r) => r.status === 'active')
      // When a drawing is owed, show drawings first.
      .sort((a, b) => (mustDraw ? Number(b.waiting === 'draw') - Number(a.waiting === 'draw') : 0));
    const mine = (lobby?.rounds ?? []).filter((r) => r.mine);
    const finishedUnseen = mine.filter((r) => r.unseen);
    const sharedWithMe = (lobby?.rounds ?? []).filter((r) => r.status === 'finished' && !r.mine);
    const endTarget = confirmEnd ? lobby?.rounds.find((r) => r.id === confirmEnd) : undefined;

    return (
      <main className="screen online">
        {conn !== 'open' && <div className="conn-banner">Reconnecting&hellip;</div>}
        {notice && (
          <button className="notice-bar" onClick={() => setNotice('')}>
            {notice}
          </button>
        )}
        {finishedUnseen.map((r) => (
          <section key={r.id} className="card ready-card">
            <h2>Round finished</h2>
            <p>{END_TEXT[r.reason ?? 'host_ended']}</p>
            <button className="btn primary" onClick={() => showReveal(r)}>
              Reveal
            </button>
            <ShareChips round={r} onShare={(level) => share(r, level)} />
            <button className="link dark" onClick={() => send({ type: 'ack_round', roundId: r.id })}>
              Dismiss
            </button>
          </section>
        ))}

        <header className="online-head">
          <h1>Lobby</h1>
        </header>

        <section className="card code-card">
          <p className="code-label">Room code</p>
          <p className="code-big" aria-label={`Room code ${roomCode.split('').join(' ')}`}>
            {roomCode}
          </p>
          <button className="btn primary" onClick={shareInvite}>
            {copied ? 'Link copied' : 'Share invite'}
          </button>
        </section>

        <section className="card">
          <button className="btn primary big" disabled={!!lobby?.canStart} onClick={() => send({ type: 'start_round' })}>
            Start a round
          </button>
          {lobby?.canStart && <p className="seq">{lobby.canStart}</p>}
          {error && <p className="form-error">{error}</p>}
        </section>

        <section className="card">
          <h2>Open turns</h2>
          {lobby && (
            <p className="seq left">
              Rounds in play: {active.length} of {lobby.maxRounds} at a time
            </p>
          )}
          {active.length === 0 ? (
            <p className="seq">No rounds yet. Start one and write a phrase.</p>
          ) : (
            <ul className="round-list">
              {active.map((r) => (
                <li key={r.id}>
                  <div>
                    <strong>{r.hostName}'s round</strong>
                    <small>
                      {roundStatus(r)} &middot; {r.pages} {r.pages === 1 ? 'page' : 'pages'}
                    </small>
                  </div>
                  {r.claimable ? (
                    <button className="btn small claim" onClick={() => claim(r)}>
                      Claim
                    </button>
                  ) : r.needsDrawFirst ? (
                    <span className="badge busy">Take a drawing first</span>
                  ) : (
                    r.taken && !r.mine && <span className="badge off">You took part</span>
                  )}
                  {r.canEnd && !r.mine && (
                    <button className="btn small ghost-dark" onClick={() => setConfirmEnd(r.id)}>
                      End round
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        {mine.length > 0 && (
          <section className="card">
            <h2>Your rounds</h2>
            <ul className="round-list">
              {mine.map((r) => (
                <li key={r.id}>
                  <div>
                    <strong>{r.status === 'active' ? roundStatus(r) : 'Finished'}</strong>
                    <small>
                      {r.pages} {r.pages === 1 ? 'page' : 'pages'}
                    </small>
                  </div>
                  {r.status === 'active' ? (
                    <button className="btn small ghost-dark" onClick={() => setConfirmEnd(r.id)}>
                      End round
                    </button>
                  ) : (
                    <button className="btn small claim" onClick={() => showReveal(r)}>
                      Reveal
                    </button>
                  )}
                  {r.status === 'finished' && <ShareChips round={r} onShare={(level) => share(r, level)} />}
                </li>
              ))}
            </ul>
          </section>
        )}

        {sharedWithMe.length > 0 && (
          <section className="card">
            <h2>Shared reveals</h2>
            <ul className="round-list">
              {sharedWithMe.map((r) => (
                <li key={r.id}>
                  <div>
                    <strong>{r.hostName}'s round</strong>
                    <small>
                      {r.pages} {r.pages === 1 ? 'page' : 'pages'}
                    </small>
                  </div>
                  <button className="btn small claim" onClick={() => watch(r)}>
                    Watch
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="card">
          <h2>
            Players ({players.length} of {MAX_PLAYERS})
          </h2>
          <ul className="player-list">
            {players.map((p) => (
              <li key={p.id} className={p.connected ? '' : 'offline'}>
                <span className="pname">{p.name}</span>
                <span className="badges">
                  {p.id === meId && <span className="badge you">You</span>}
                  {p.isHost && <span className="badge host">Host</span>}
                  {p.busy && <span className="badge busy">Playing a turn</span>}
                  {p.watching && <span className="badge watch">Watching</span>}
                  {!p.connected && <span className="badge off">Offline</span>}
                  {isRoomHost && p.id !== meId && (
                    <button className="btn small ghost-dark" onClick={() => setConfirmRemove(p)}>
                      Remove
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>
          <label className="switch-row">
            <span>
              Just watching
              <small>You won't be counted as a player who can still take turns.</small>
            </span>
            <input
              type="checkbox"
              role="switch"
              checked={localWatching ?? me?.watching ?? false}
              onChange={(e) => {
                setLocalWatching(e.target.checked);
                send({ type: 'set_watching', watching: e.target.checked });
              }}
            />
          </label>
        </section>

        {isRoomHost && lobby && (
          <section className="card">
            <h2>Room settings (host)</h2>
            <Stepper label="Write" value={lobby.settings.writeSecs} unit="s" step={5} min={5} max={300} onChange={(v) => changeSettings({ writeSecs: v })} />
            <Stepper label="Draw" value={lobby.settings.drawSecs} unit="s" step={5} min={5} max={300} onChange={(v) => changeSettings({ drawSecs: v })} />
            <Stepper label="Guess" value={lobby.settings.guessSecs} unit="s" step={5} min={5} max={300} onChange={(v) => changeSettings({ guessSecs: v })} />
            <Stepper label="Review" value={lobby.settings.reviewSecs} unit="s" step={5} min={5} max={300} onChange={(v) => changeSettings({ reviewSecs: v })} />
            <Stepper label="Rounds at once" value={lobby.maxRounds} step={1} min={1} max={lobby.roundsCeiling} onChange={(v) => changeSettings({ roundsAtOnce: v })} />
            <p className="seq left">
              {lobby.settings.roundsAtOnce === null ? 'Rounds at once is automatic: about one per 2 players.' : 'Rounds at once is set by you.'}{' '}
              {lobby.settings.roundsAtOnce !== null && (
                <button className="link dark" onClick={() => changeSettings({ roundsAtOnce: null })}>
                  Use automatic
                </button>
              )}
            </p>
          </section>
        )}

        <button className="btn ghost" onClick={leave}>
          Leave room
        </button>

        {confirmRemove && (
          <div className="modal-back" role="dialog" aria-modal="true">
            <div className="modal">
              <h2>Remove {confirmRemove.name}?</h2>
              <p>They will leave the room, and any turn they are working on goes back to the other players.</p>
              <div className="modal-actions">
                <button className="btn ghost-dark" onClick={() => setConfirmRemove(null)}>
                  No, keep them
                </button>
                <button
                  className="btn danger"
                  onClick={() => {
                    send({ type: 'remove_player', playerId: confirmRemove.id });
                    setConfirmRemove(null);
                  }}
                >
                  Yes, remove
                </button>
              </div>
            </div>
          </div>
        )}

        {endTarget && (
          <div className="modal-back" role="dialog" aria-modal="true">
            <div className="modal">
              <h2>End this round now?</h2>
              <p>
                It finishes at its last completed guess, and anyone working on it is told. If it has no guess yet, it is cancelled.
              </p>
              <div className="modal-actions">
                <button className="btn ghost-dark" onClick={() => setConfirmEnd(null)}>
                  No, keep going
                </button>
                <button
                  className="btn danger"
                  onClick={() => {
                    send({ type: 'end_round', roundId: endTarget.id });
                    setConfirmEnd(null);
                  }}
                >
                  Yes, end round
                </button>
              </div>
            </div>
          </div>
        )}
      </main>
    );
  }

  return (
    <main className="screen online">
      <header className="online-head">
        <button className="link" onClick={onExit}>
          Back
        </button>
        <h1>Play online</h1>
      </header>

      <section className="card">
        <div className="chips">
          <button className={`chip ${mode === 'create' ? 'on' : ''}`} onClick={() => setMode('create')}>
            Create a room
          </button>
          <button className={`chip ${mode === 'join' ? 'on' : ''}`} onClick={() => setMode('join')}>
            Join a room
          </button>
        </div>

        {mode === 'join' && (
          <label className="field dark">
            <span>Room code</span>
            <input
              className="code-input"
              inputMode="numeric"
              pattern="[0-9]*"
              maxLength={5}
              autoComplete="off"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 5))}
            />
          </label>
        )}

        <label className="field dark">
          <span>Your name</span>
          <input
            maxLength={24}
            autoComplete="off"
            autoCapitalize="words"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && submit()}
          />
        </label>

        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button className="btn primary big" disabled={busy} onClick={submit}>
          {busy ? 'One moment\u2026' : mode === 'create' ? 'Create room' : 'Join room'}
        </button>
        {!navigator.onLine && <p className="seq">Online play needs an internet connection. Playing on one device works offline.</p>}
      </section>
    </main>
  );
}
