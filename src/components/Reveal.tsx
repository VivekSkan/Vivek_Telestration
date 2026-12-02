import { useCallback, useEffect, useMemo, useState } from 'react';
import { ReplayCanvas } from './ReplayCanvas';
import { useObjectUrl } from '../lib/hooks';
import { LABEL, SPEEDS } from '../lib/rules';
import type { Contribution, Round } from '../lib/types';

interface Props {
  round: Round;
  pages: Contribution[];
  speed: number;
  onSpeed: (s: number) => void;
  onClose: () => void;
}

function Thumb({ blob, alt }: { blob: Blob; alt: string }) {
  const url = useObjectUrl(blob);
  return url ? <img src={url} alt={alt} draggable={false} /> : null;
}

const canFullscreen = () => !!document.fullscreenEnabled;

export function Reveal({ round, pages, speed, onSpeed, onClose }: Props) {
  const n = pages.length;
  const [idx, setIdx] = useState(0); // idx === n is the closing summary
  const [auto, setAuto] = useState(true);
  const [runKey, setRunKey] = useState(0);
  const [skipKey, setSkipKey] = useState(0);
  const [animDone, setAnimDone] = useState(false);
  const page = idx < n ? pages[idx] : null;
  const strokes = useMemo(() => page?.strokes ?? [], [page]);

  // While paused, browsing shows each page finished; pass { play: true } to animate (and resume).
  const go = useCallback(
    (to: number, opts?: { play?: boolean }) => {
      setIdx(Math.min(n, Math.max(0, to)));
      setAnimDone(false);
      setRunKey((k) => k + 1);
      if (opts?.play) setAuto(true);
      else if (!auto) setSkipKey((k) => k + 1);
    },
    [n, auto],
  );

  // Autoplay: after a page finishes animating, hold briefly then advance.
  useEffect(() => {
    if (!auto || !animDone || idx >= n) return;
    const hold = page && page.type === 'drawing' ? 1500 : 2500;
    const id = setTimeout(() => go(idx + 1), hold);
    return () => clearTimeout(id);
  }, [auto, animDone, idx, n, page, go]);

  useEffect(() => {
    if (idx >= n) setAuto(false);
  }, [idx, n]);

  const toggleFullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen?.().catch(() => {});
  };

  const first = pages[0];
  const last = pages[n - 1];

  return (
    <main className="reveal">
      <header className="reveal-head">
        {page ? (
          <>
            <div className="reveal-who">
              <strong>{page.participantName}</strong>
              <span>{LABEL[page.type]}</span>
            </div>
            <div className="reveal-pos">
              {idx + 1} of {n}
            </div>
          </>
        ) : (
          <div className="reveal-who">
            <strong>Start to finish</strong>
          </div>
        )}
      </header>
      {round.endedEarly && <p className="early-note">This round ended early at {round.playerCount} players.</p>}

      <section className="reveal-stage">
        {page ? (
          <ReplayCanvas
            strokes={strokes}
            speed={speed}
            paused={!auto}
            runKey={runKey}
            skipKey={skipKey}
            onDone={() => setAnimDone(true)}
          />
        ) : (
          <div className="summary">
            <figure>
              <Thumb blob={first.image} alt="The starting phrase" />
              <figcaption>
                <strong>{first.participantName}</strong> wrote
              </figcaption>
            </figure>
            <figure>
              <Thumb blob={last.image} alt="The final guess" />
              <figcaption>
                <strong>{last.participantName}</strong> guessed
              </figcaption>
            </figure>
          </div>
        )}
      </section>

      <footer className="reveal-tools">
        <button className="btn ghost" onClick={() => go(idx - 1)} disabled={idx === 0}>
          Back
        </button>
        {page && (
          <button className="btn ghost" onClick={() => setAuto((a) => !a)}>
            {auto ? 'Pause' : 'Play'}
          </button>
        )}
        <button className="btn ghost" onClick={() => go(idx + 1)} disabled={idx >= n}>
          Next
        </button>
        {page && (
          <>
            <button className="btn ghost" onClick={() => go(idx, { play: true })}>
              Replay
            </button>
            <button className="btn ghost" onClick={() => setSkipKey((k) => k + 1)} disabled={animDone}>
              Skip
            </button>
          </>
        )}
        {!page && (
          <button
            className="btn ghost"
            onClick={() => go(0, { play: true })}
          >
            Watch again
          </button>
        )}
        <select aria-label="Replay speed" value={speed} onChange={(e) => onSpeed(Number(e.target.value))}>
          {SPEEDS.map((s) => (
            <option key={s} value={s}>
              {s}x
            </option>
          ))}
        </select>
        {canFullscreen() && (
          <button className="btn ghost" onClick={toggleFullscreen}>
            Fullscreen
          </button>
        )}
        <button className="btn primary" onClick={onClose}>
          Close
        </button>
      </footer>
    </main>
  );
}
