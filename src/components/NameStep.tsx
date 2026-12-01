import { useState } from 'react';

interface Props {
  previous: string[];
  onConfirm: (name: string) => void;
}

export function NameStep({ previous, onConfirm }: Props) {
  const [name, setName] = useState('');
  const clean = name.trim().replace(/\s+/g, ' ').slice(0, 24);

  return (
    <main className="screen name-step">
      <h1>Who's playing?</h1>
      {previous.length > 0 && (
        <div className="chips" role="list">
          {previous.map((n) => (
            <button key={n} role="listitem" className="chip" onClick={() => onConfirm(n)}>
              {n}
            </button>
          ))}
        </div>
      )}
      <label className="field">
        <span>{previous.length ? 'Or enter a new name' : 'Enter your name'}</span>
        <input
          value={name}
          maxLength={24}
          autoComplete="off"
          autoCapitalize="words"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && clean && onConfirm(clean)}
        />
      </label>
      <button className="btn primary big" disabled={!clean} onClick={() => onConfirm(clean)}>
        Continue
      </button>
    </main>
  );
}
