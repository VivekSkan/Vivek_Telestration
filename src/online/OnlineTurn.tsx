import { useEffect, useMemo, useRef, useState } from 'react';
import { DrawingCanvas, type CanvasHandle } from '../components/DrawingCanvas';
import { useCountdown, useObjectUrl } from '../lib/hooks';
import { strokesToBlob } from '../lib/render';
import type { Stroke, TurnInfo } from './protocol';

const INSTRUCTION = {
  write: 'Write a phrase with your finger',
  draw: 'Draw what you see',
  guess: 'Write what you think this drawing shows',
} as const;
const LABEL = { write: 'Phrase', draw: 'Drawing', guess: 'Guess' } as const;

interface Props {
  turn: TurnInfo;
  /** Server clock minus this phone's clock, in ms. */
  offset: number;
  name: string;
  connected: boolean;
  error: string;
  onReady: () => void;
  onPass: () => void;
  onSubmit: (strokes: Stroke[]) => void;
  onCancelRound: () => void;
}

/** Keeps messages small: coordinates to 4 decimals, times as whole milliseconds. */
function compact(strokes: Stroke[]): Stroke[] {
  return strokes.map((s) => ({ pts: s.pts.map(([x, y, t]) => [Math.round(x * 1e4) / 1e4, Math.round(y * 1e4) / 1e4, Math.round(t)] as [number, number, number]) }));
}

/** One claimed turn: review the page, then write or draw until the server's deadline. */
export function OnlineTurn({ turn, offset, name, connected, error, onReady, onPass, onSubmit, onCancelRound }: Props) {
  const deadline = useMemo(() => turn.deadline - offset, [turn.deadline, offset]);
  const [promptBlob, setPromptBlob] = useState<Blob | null>(null);
  const refUrl = useObjectUrl(promptBlob);
  const canvas = useRef<CanvasHandle>(null);
  const sent = useRef(false);
  const [sending, setSending] = useState(false);
  const [count, setCount] = useState(0);
  const [zoom, setZoom] = useState(false);
  const [confirm, setConfirm] = useState<'pass' | 'cancel' | null>(null);
  const [toast, setToast] = useState(turn.notice ?? '');

  useEffect(() => {
    let alive = true;
    if (turn.prompt) void strokesToBlob(turn.prompt).then((b) => alive && setPromptBlob(b));
    return () => {
      alive = false;
    };
  }, [turn.roundId, turn.prompt]);

  // A failed send unlocks the page so the player can try again.
  useEffect(() => {
    if (!error) return;
    sent.current = false;
    setSending(false);
    setToast(error);
  }, [error]);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(''), 3500);
    return () => clearTimeout(id);
  }, [toast]);

  const submit = () => {
    if (sent.current) return;
    if (!connected) {
      setToast('No connection yet. Reconnecting\u2026');
      return;
    }
    sent.current = true;
    const strokes = canvas.current?.getStrokes() ?? [];
    setSending(true);
    onSubmit(compact(strokes));
  };

  const remaining = useCountdown(deadline, () => {
    if (turn.phase === 'work') submit();
  });
  const secsLeft = Math.ceil(remaining / 1000);
  const urgent = secsLeft <= 5;

  useEffect(() => {
    if (turn.phase === 'work' && urgent && secsLeft > 0) navigator.vibrate?.(25);
  }, [turn.phase, urgent, secsLeft]);

  if (sending) return <main className="screen center">Sending&hellip;</main>;

  const modal = confirm && (
    <div className="modal-back" role="dialog" aria-modal="true">
      <div className="modal">
        {confirm === 'pass' ? (
          <>
            <h2>Pass on this turn?</h2>
            <p>It goes back to the other players, and you won't be able to take another turn in this round.</p>
          </>
        ) : (
          <>
            <h2>Cancel this round?</h2>
            <p>The round will be removed.</p>
          </>
        )}
        <div className="modal-actions">
          <button className="btn ghost-dark" onClick={() => setConfirm(null)}>
            No, keep going
          </button>
          <button
            className="btn danger"
            onClick={() => {
              const c = confirm;
              setConfirm(null);
              if (c === 'pass') onPass();
              else onCancelRound();
            }}
          >
            {confirm === 'pass' ? 'Yes, pass' : 'Yes, cancel'}
          </button>
        </div>
      </div>
    </div>
  );

  if (turn.phase === 'review') {
    return (
      <main className="screen ready-step">
        <p className="ready-name">{name}</p>
        <h1>{INSTRUCTION[turn.kind]}</h1>
        <div className="ready-ref">{refUrl ? <img src={refUrl} alt="The page to work from" draggable={false} /> : <p>Loading the page&hellip;</p>}</div>
        <p className="ready-meta">
          {LABEL[turn.kind]} &middot; {turn.workSecs} seconds, starting when you tap Ready
        </p>
        <p className={`review-count ${secsLeft <= 5 ? 'urgent' : ''}`}>Starts automatically in {secsLeft}s</p>
        {!connected && <p className="form-error">Reconnecting&hellip;</p>}
        <button className="btn primary big" onClick={onReady}>
          Ready
        </button>
        <button className="btn ghost" onClick={() => setConfirm('pass')}>
          Pass on this turn
        </button>
        {modal}
      </main>
    );
  }

  return (
    <main className={`turn ${refUrl ? 'has-ref' : 'no-ref'}`}>
      <header className="turn-bar">
        <div className="turn-who">
          <strong>{name}</strong>
          <span>{LABEL[turn.kind]}</span>
        </div>
        <div className="turn-hint">{INSTRUCTION[turn.kind]}</div>
        <div className={`timer ${urgent ? 'urgent' : ''}`}>{secsLeft}</div>
      </header>

      {refUrl && (
        <button className="ref-panel" onClick={() => setZoom(true)} aria-label="Enlarge the page to work from">
          <img src={refUrl} alt="The page to work from" draggable={false} />
          <span className="zoom-tag">Tap to enlarge</span>
        </button>
      )}

      <section className="stage">
        <DrawingCanvas ref={canvas} onCountChange={setCount} />
        {toast && <div className="toast">{toast}</div>}
        {!connected && <div className="toast">Reconnecting&hellip;</div>}
      </section>

      <footer className="tools">
        <button className="btn ghost" onClick={() => canvas.current?.undo()} disabled={count === 0}>
          Undo
        </button>
        <button className="btn ghost" onClick={() => canvas.current?.clear()} disabled={count === 0}>
          Clear
        </button>
        {turn.kind === 'write' && (
          <button className="btn ghost" onClick={() => setConfirm('cancel')}>
            Cancel
          </button>
        )}
        <button className="btn go" onClick={submit}>
          Done
        </button>
      </footer>

      {zoom && refUrl && (
        <div className="modal-back lightbox" role="dialog" aria-modal="true" onClick={() => setZoom(false)}>
          <img src={refUrl} alt="The page to work from, enlarged" draggable={false} />
        </div>
      )}
      {modal}
    </main>
  );
}
