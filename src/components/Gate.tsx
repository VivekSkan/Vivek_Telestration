import { useRef, useState } from 'react';

interface Props {
  turn: number; // 1-based
  size: number;
  canEnd: boolean;
  updateReady: boolean;
  onUpdate: () => void;
  onReady: () => void;
  onEnd: () => void;
  onDiscard: () => void;
}

const HOLD_MS = 1500;

/** The handoff gate: shows no page content, only the pass-the-device message. */
export function Gate({ turn, size, canEnd, updateReady, onUpdate, onReady, onEnd, onDiscard }: Props) {
  const [confirm, setConfirm] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  const startHold = () => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setConfirm(true), HOLD_MS);
  };
  const cancelHold = () => window.clearTimeout(timer.current);

  return (
    <main className="screen gate">
      {updateReady && (
        <button className="update-bar" onClick={onUpdate}>
          A new version is ready. Tap to update.
        </button>
      )}
      <div className="gate-body">
        <p className="gate-turn">
          Turn {turn} of {size}
        </p>
        <h1>Pass the device to the next player</h1>
        <button className="btn primary big" onClick={onReady}>
          I'm ready
        </button>
      </div>

      {/* Hidden long-press control: unlabeled on purpose so it is not tapped by accident. */}
      <div
        className="secret"
        onPointerDown={startHold}
        onPointerUp={cancelHold}
        onPointerLeave={cancelHold}
        onPointerCancel={cancelHold}
        onContextMenu={(e) => e.preventDefault()}
      />

      {confirm && (
        <div className="modal-back" role="dialog" aria-modal="true">
          <div className="modal">
            {canEnd ? (
              <>
                <h2>End the round now?</h2>
                <p>The round finishes on the last guess and opens the reveal.</p>
              </>
            ) : (
              <>
                <h2>Discard this round?</h2>
                <p>Nothing from this round will be kept.</p>
              </>
            )}
            <div className="modal-actions">
              <button className="btn ghost-dark" onClick={() => setConfirm(false)}>
                No, keep playing
              </button>
              <button
                className="btn danger"
                onClick={() => {
                  setConfirm(false);
                  canEnd ? onEnd() : onDiscard();
                }}
              >
                {canEnd ? 'Yes, end round' : 'Yes, discard'}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
