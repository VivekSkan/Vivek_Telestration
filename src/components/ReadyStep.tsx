import { INSTRUCTION, LABEL, secsFor } from '../lib/rules';
import type { ContribType, Prefs } from '../lib/types';

interface Props {
  type: ContribType;
  name: string;
  prefs: Prefs;
  refUrl: string | null;
  onReady: () => void;
  onChangeName: () => void;
}

export function ReadyStep({ type, name, prefs, refUrl, onReady, onChangeName }: Props) {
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
      <button className="btn primary big" onClick={onReady}>
        Ready
      </button>
    </main>
  );
}
