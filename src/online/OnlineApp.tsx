import { useEffect, useRef, useState } from 'react';
import { RoomClient, createRoom, roomExists, type ConnState } from './client';
import { MAX_PLAYERS, type PlayerView, type ServerMsg } from './protocol';
import { clearSession, loadName, loadSession, saveName, saveSession, type OnlineSession } from './session';

interface Props {
  /** Room code from a join link. */
  initialCode?: string;
  onExit: () => void;
}

type Stage = 'entry' | 'connecting' | 'lobby';
type Mode = 'create' | 'join';

/** Online play: separate from the pass-and-play game, which it never touches. */
export function OnlineApp({ initialCode, onExit }: Props) {
  const [stage, setStage] = useState<Stage>('entry');
  const [mode, setMode] = useState<Mode>(initialCode ? 'join' : 'create');
  const [name, setName] = useState(loadName);
  const [code, setCode] = useState(initialCode ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [players, setPlayers] = useState<PlayerView[]>([]);
  const [hostId, setHostId] = useState<string | null>(null);
  const [meId, setMeId] = useState<string | null>(null);
  const [roomCode, setRoomCode] = useState('');
  const [conn, setConn] = useState<ConnState>('connecting');
  const [copied, setCopied] = useState(false);
  const [localWatching, setLocalWatching] = useState<boolean | null>(null);

  const client = useRef<RoomClient | null>(null);
  const session = useRef<OnlineSession | null>(null);

  const stopClient = () => {
    client.current?.stop();
    client.current = null;
  };

  const backToEntry = (msg: string) => {
    stopClient();
    clearSession();
    session.current = null;
    setPlayers([]);
    setMeId(null);
    setStage('entry');
    setBusy(false);
    setError(msg);
  };

  const handle = (m: ServerMsg, displayName: string, roomCodeNow: string) => {
    if (m.type === 'joined') {
      const s: OnlineSession = { code: roomCodeNow, playerId: m.you.id, token: m.you.token, name: m.you.name };
      session.current = s;
      saveSession(s);
      saveName(displayName);
      setMeId(m.you.id);
      setRoomCode(roomCodeNow);
      setStage('lobby');
      setBusy(false);
      setError('');
    } else if (m.type === 'lobby') {
      setPlayers(m.players);
      setHostId(m.hostId);
      setLocalWatching(null);
    } else if (m.type === 'error') {
      if (m.code === 'rejoin_failed' || m.code === 'room_not_found') backToEntry('That room has ended, or you are no longer in it.');
      else if (m.code === 'room_full' || m.code === 'bad_name') backToEntry(m.message);
      else setError(m.message);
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
        if (exists === 'unknown') {
          setBusy(false);
          return setError('Could not reach the game server. Check your connection.');
        }
        session.current = null;
        connect(code, cleanName);
      }
    } catch {
      setBusy(false);
      setError('Could not reach the game server. Check your connection.');
    }
  };

  const leave = () => {
    client.current?.send({ type: 'leave' });
    setTimeout(() => backToEntry(''), 100);
  };

  const me = players.find((p) => p.id === meId);
  const link = `${location.origin}${import.meta.env.BASE_URL}#join=${roomCode}`;

  const share = async () => {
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
    const order = [...players];
    return (
      <main className="screen online">
        {conn !== 'open' && <div className="conn-banner">Reconnecting&hellip;</div>}
        <header className="online-head">
          <h1>Lobby</h1>
        </header>

        <section className="card code-card">
          <p className="code-label">Room code</p>
          <p className="code-big" aria-label={`Room code ${roomCode.split('').join(' ')}`}>
            {roomCode}
          </p>
          <button className="btn primary" onClick={share}>
            {copied ? 'Link copied' : 'Share invite'}
          </button>
        </section>

        <section className="card">
          <h2>
            Players ({players.length} of {MAX_PLAYERS})
          </h2>
          <ul className="player-list">
            {order.map((p) => (
              <li key={p.id} className={p.connected ? '' : 'offline'}>
                <span className="pname">{p.name}</span>
                <span className="badges">
                  {p.id === meId && <span className="badge you">You</span>}
                  {p.id === hostId && <span className="badge host">Host</span>}
                  {p.watching && <span className="badge watch">Watching</span>}
                  {!p.connected && <span className="badge off">Offline</span>}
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
                client.current?.send({ type: 'set_watching', watching: e.target.checked });
              }}
            />
          </label>
        </section>

        <p className="seq">Starting rounds arrives in the next update.</p>
        {error && <p className="form-error">{error}</p>}
        <button className="btn ghost" onClick={leave}>
          Leave room
        </button>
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

