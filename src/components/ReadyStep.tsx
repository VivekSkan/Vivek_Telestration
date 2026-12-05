import { useRef, useState } from 'react';
import { useCountdown } from '../lib/hooks';
import { INSTRUCTION, LABEL, secsFor } from '../lib/rules';
import type { ContribType, Prefs } from '../lib/types';

interface Props {
  type: ContribType;
  name: string;
  prefs: Prefs;
  refUrl: string | null;
  /** Seconds the player may study the previous page before the turn starts automatically. null = no limit (turn 1). */
  reviewSecs: number | null;
  onReady: () => void;
  onChangeName: () => void;
}

export function ReadyStep({ type, name, prefs, refUrl, reviewSecs, onReady, onChangeName }: Props) {
  const [deadline] = useState(() => (reviewSecs ? Date.now() + reviewSecs * 1000 : null));
  const started = useRef(false);
  const start = () => {
    if (started.current) return;
    started.current = true;
    onReady();
  };
  const remaining = useCountdown(deadline, start);
  const left = Math.ceil(remaining / 1000);

  return (
    <main className="screen ready-step">
      <p className="ready-name">
        {name} <button className="link" onClick={onChangeName}>Not you?</button>
      </p>
      <h1>{INSTRUCTION[type]}</h1>
      {refUrl && (
        <div className="ready-ref">
          <img src={refUrl} alt="The page to work from" draggable={false} />
        </div>
      )}
      <p className="ready-meta">
        {LABEL[type]} &middot; {secsFor(type, prefs)} seconds, starting when you tap Ready
      </p>
      {deadline !== null && (
        <p className={`review-count ${left <= 5 ? 'urgent' : ''}`}>Starts automatically in {left}s</p>
      )}
      <button className="btn primary big" onClick={start}>
        Ready
      </button>
    </main>
  );
}
