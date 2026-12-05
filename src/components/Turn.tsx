import { useEffect, useRef, useState } from 'react';
import { DrawingCanvas, type CanvasHandle } from './DrawingCanvas';
import { useCountdown } from '../lib/hooks';
import { INSTRUCTION, LABEL, secsFor } from '../lib/rules';
import { LOGICAL_H, LOGICAL_W } from '../lib/render';
import type { ContribType, Prefs, Stroke } from '../lib/types';

export interface Submission {
  strokes: Stroke[];
  startedAt: number;
  submittedAt: number;
  reason: 'done' | 'timeout';
  canvasSize: { w: number; h: number };
}

interface Props {
  type: ContribType;
  name: string;
  prefs: Prefs;
  refUrl: string | null;
  onSubmit: (s: Submission) => void;
}

export function Turn({ type, name, prefs, refUrl, onSubmit }: Props) {
  const secs = secsFor(type, prefs);
  const canvas = useRef<CanvasHandle>(null);
  const startedAt = useRef(Date.now());
  const [deadline, setDeadline] = useState(() => Date.now() + secs * 1000);
  const [notice, setNotice] = useState('');
  const [count, setCount] = useState(0);
  const [zoom, setZoom] = useState(false);
  const locked = useRef(false);

  const submit = (reason: 'done' | 'timeout') => {
    if (locked.current) return;
    const strokes = canvas.current?.getStrokes() ?? [];
    if (strokes.length === 0) {
      // Blank pages are never saved: restart the timer at full length.
      canvas.current?.resetClock();
      startedAt.current = Date.now();
      setDeadline(Date.now() + secs * 1000);
      setNotice(reason === 'timeout' ? 'Time ran out with nothing on the page. Timer restarted.' : 'Add something first. Timer restarted.');
      return;
    }
    locked.current = true;
    onSubmit({
      strokes,
      startedAt: startedAt.current,
      submittedAt: Date.now(),
      reason,
      canvasSize: { w: LOGICAL_W, h: LOGICAL_H },
    });
  };

  const remaining = useCountdown(deadline, () => submit('timeout'));
  const secsLeft = Math.ceil(remaining / 1000);
  const urgent = secsLeft <= 5;

  useEffect(() => {
    if (urgent && secsLeft > 0) navigator.vibrate?.(25);
  }, [urgent, secsLeft]);

  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(''), 2500);
    return () => clearTimeout(id);
  }, [notice]);

  return (
    <main className={`turn ${refUrl ? 'has-ref' : 'no-ref'}`}>
      <header className="turn-bar">
        <div className="turn-who">
          <strong>{name}</strong>
          <span>{LABEL[type]}</span>
        </div>
        <div className="turn-hint">{INSTRUCTION[type]}</div>
        <div className={`timer ${urgent ? 'urgent' : ''}`} aria-live="off">
          {secsLeft}
        </div>
      </header>

      {refUrl && (
        <button className="ref-panel" onClick={() => setZoom(true)} aria-label="Enlarge the page to work from">
          <img src={refUrl} alt="The page to work from" draggable={false} />
          <span className="zoom-tag">Tap to enlarge</span>
        </button>
      )}

      <section className="stage">
        <DrawingCanvas ref={canvas} onCountChange={setCount} />
        {notice && <div className="toast">{notice}</div>}
      </section>

      <footer className="tools">
        <button className="btn ghost" onClick={() => canvas.current?.undo()} disabled={count === 0}>
          Undo
        </button>
        <button className="btn ghost" onClick={() => canvas.current?.clear()} disabled={count === 0}>
          Clear
        </button>
        <button className="btn go" onClick={() => submit('done')}>
          Done
        </button>
      </footer>

      {zoom && refUrl && (
        <div className="modal-back lightbox" role="dialog" aria-modal="true" onClick={() => setZoom(false)}>
          <img src={refUrl} alt="The page to work from, enlarged" draggable={false} />
        </div>
      )}
    </main>
  );
}
