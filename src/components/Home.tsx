import { useState } from 'react';
import { MAX_ROUND, MIN_ROUND, SPEEDS, sequenceText } from '../lib/rules';
import { dismissInstallHint, installHintDismissed } from '../lib/prefs';
import type { Prefs, Round } from '../lib/types';

interface Props {
  prefs: Prefs;
  rounds: Round[];
  hasGame: boolean;
  updateReady: boolean;
  onUpdate: () => void;
  onPrefs: (p: Prefs) => void;
  onStart: () => void;
  onReveal: (roundId: string) => void;
  onNewGame: () => void;
  onOnline: () => void;
}

const isStandalone = () =>
  window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

export function Stepper({
  label,
  value,
  unit,
  onChange,
  step,
  min,
  max,
}: {
  label: string;
  value: number;
  unit?: string;
  onChange: (v: number) => void;
  step: number;
  min: number;
  max: number;
}) {
  return (
    <div className="stepper-row">
      <span>{label}</span>
      <div className="stepper">
        <button aria-label={`Decrease ${label}`} disabled={value <= min} onClick={() => onChange(Math.max(min, value - step))}>
          &minus;
        </button>
        <output>
          {value}
          {unit}
        </output>
        <button aria-label={`Increase ${label}`} disabled={value >= max} onClick={() => onChange(Math.min(max, value + step))}>
          +
        </button>
      </div>
    </div>
  );
}

export function Home({ prefs, rounds, hasGame, updateReady, onUpdate, onPrefs, onStart, onReveal, onNewGame, onOnline }: Props) {
  const [showSettings, setShowSettings] = useState(false);
  const [confirmNew, setConfirmNew] = useState(false);
  const [hint, setHint] = useState(() => !isStandalone() && !installHintDismissed());
  const set = (patch: Partial<Prefs>) => onPrefs({ ...prefs, ...patch });
  const done = rounds.filter((r) => r.status === 'complete');

  return (
    <main className="screen home">
      {updateReady && (
        <button className="update-bar" onClick={onUpdate}>
          A new version is ready. Tap to update.
        </button>
      )}
      <header className="brand">
        <img src={`${import.meta.env.BASE_URL}icons/icon-192.png`} alt="" width={84} height={84} />
        <h1>Vivek_Telestrations</h1>
        <p>Write, draw, guess, then watch it fall apart.</p>
      </header>

      <section className="card online-card">
        <div>
          <h2>Play online</h2>
          <p>Everyone joins from their own phone with a room code.</p>
        </div>
        <button className="btn primary" onClick={onOnline}>
          Play online
        </button>
      </section>

      <section className="card">
        <h2>Play on one device</h2>
        <p className="card-sub">Pass one device around.</p>
        <Stepper
          label="Players this round"
          value={prefs.roundSize}
          step={2}
          min={MIN_ROUND}
          max={MAX_ROUND}
          onChange={(v) => set({ roundSize: v })}
        />
        <p className="seq">{sequenceText(Math.min(prefs.roundSize, 9))}{prefs.roundSize > 9 ? ' \u2026' : ''}</p>
        <button className="btn primary big" onClick={onStart}>
          {hasGame ? 'Start another round' : 'Start game'}
        </button>
      </section>

      {done.length > 0 && (
        <section className="card">
          <h2>Rounds in this game</h2>
          <ul className="rounds">
            {done.map((r, i) => (
              <li key={r.id}>
                <span>
                  Round {i + 1}: {r.playerCount} players{r.endedEarly ? ' (ended early)' : ''}
                </span>
                <button className="btn small" onClick={() => onReveal(r.id)}>
                  Reveal
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="home-actions">
        <button className="btn ghost" onClick={() => setShowSettings((s) => !s)}>
          {showSettings ? 'Hide settings' : 'Settings'}
        </button>
        {hasGame && (
          <button className="btn ghost" onClick={() => setConfirmNew(true)}>
            New game
          </button>
        )}
      </div>

      {showSettings && (
        <section className="card">
          <h2>Timers</h2>
          <Stepper label="Write" value={prefs.writeSecs} unit="s" step={5} min={5} max={300} onChange={(v) => set({ writeSecs: v })} />
          <Stepper label="Draw" value={prefs.drawSecs} unit="s" step={5} min={5} max={300} onChange={(v) => set({ drawSecs: v })} />
          <Stepper label="Guess" value={prefs.guessSecs} unit="s" step={5} min={5} max={300} onChange={(v) => set({ guessSecs: v })} />
          <Stepper label="Review" value={prefs.reviewSecs} unit="s" step={5} min={5} max={300} onChange={(v) => set({ reviewSecs: v })} />
          <p className="seq">Review is how long a player can study the previous page before their turn starts on its own.</p>
          <h2>Reveal replay speed</h2>
          <div className="chips">
            {SPEEDS.map((s) => (
              <button key={s} className={`chip ${prefs.replaySpeed === s ? 'on' : ''}`} onClick={() => set({ replaySpeed: s })}>
                {s}x
              </button>
            ))}
          </div>
        </section>
      )}

      {hint && (
        <aside className="hint">
          <p>
            {isIos()
              ? 'For full-screen play, tap Share in Safari, then Add to Home Screen.'
              : 'For full-screen play, open the browser menu and choose Install app or Add to Home screen.'}
          </p>
          <button
            className="link"
            onClick={() => {
              dismissInstallHint();
              setHint(false);
            }}
          >
            Got it
          </button>
        </aside>
      )}

      {confirmNew && (
        <div className="modal-back" role="dialog" aria-modal="true">
          <div className="modal">
            <h2>Delete this game?</h2>
            <p>All rounds and drawings in the current game will be removed from this device.</p>
            <div className="modal-actions">
              <button className="btn ghost-dark" onClick={() => setConfirmNew(false)}>
                Keep it
              </button>
              <button
                className="btn danger"
                onClick={() => {
                  setConfirmNew(false);
                  onNewGame();
                }}
              >
                Delete game
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
