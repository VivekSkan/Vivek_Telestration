export interface OnlineSession {
  code: string;
  playerId: string;
  token: string;
  name: string;
}

const SESSION_KEY = 'vt_online_session';
const NAME_KEY = 'vt_online_name';

export function loadSession(): OnlineSession | null {
  try {
    const s = JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null');
    if (s && typeof s.code === 'string' && typeof s.playerId === 'string' && typeof s.token === 'string' && typeof s.name === 'string') return s;
  } catch {
    /* ignore */
  }
  return null;
}

export function saveSession(s: OnlineSession) {
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify(s));
  } catch {
    /* storage unavailable: online play still works until the page closes */
  }
}

export function clearSession() {
  try {
    localStorage.removeItem(SESSION_KEY);
  } catch {
    /* ignore */
  }
}

export const loadName = (): string => {
  try {
    return localStorage.getItem(NAME_KEY) ?? '';
  } catch {
    return '';
  }
};

export const saveName = (n: string) => {
  try {
    localStorage.setItem(NAME_KEY, n);
  } catch {
    /* ignore */
  }
};
