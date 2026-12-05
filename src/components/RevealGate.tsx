import type { Round } from '../lib/types';

interface Props {
  round: Round;
  onReveal: () => void;
}

/** Shown when a round ends, so the group can get ready (and start mirroring to a TV) before the reveal. */
export function RevealGate({ round, onReveal }: Props) {
  return (
    <main className="screen gate">
      <div className="gate-body">
        <p className="gate-turn">
          {round.playerCount} players{round.endedEarly ? ' (ended early)' : ''}
        </p>
        <h1>Round complete</h1>
        <p>Pass the device to the host. Start screen mirroring if you want the TV, then reveal.</p>
        <button className="btn primary big" onClick={onReveal}>
          Reveal
        </button>
      </div>
    </main>
  );
}
