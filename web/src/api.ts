import { lang, locale, t } from './i18n';

export type Surface = 'distributor' | 'corporate' | 'station' | 'employee';

const tokenKey = (s: Surface) => `bousol.token.${s}`;
const TERMINAL_KEY = 'bousol.terminalKey';
const TERMINAL_INFO = 'bousol.terminalInfo';
const DEVICE_KEY = 'bousol.deviceId';
// Hosted demo only: the data version this browser last saw, so whichever server instance answers next
// catches up first (see server/src/demo-persist.ts). Absent on a normal deployment.
const DEMO_VERSION = 'x-demo-version';
const DEMO_VERSION_KEY = 'bousol.demoVersion';

const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } },
  del: (k: string) => { try { localStorage.removeItem(k); } catch { /* storage unavailable */ } },
};

export const session = {
  token: (s: Surface) => store.get(tokenKey(s)),
  setToken: (s: Surface, t: string) => store.set(tokenKey(s), t),
  clear: (s: Surface) => store.del(tokenKey(s)),
  terminalKey: () => store.get(TERMINAL_KEY),
  terminalInfo: () => { const v = store.get(TERMINAL_INFO); return v ? JSON.parse(v) : null; },
  setTerminal: (key: string, info: unknown) => { store.set(TERMINAL_KEY, key); store.set(TERMINAL_INFO, JSON.stringify(info)); },
  clearTerminal: () => { store.del(TERMINAL_KEY); store.del(TERMINAL_INFO); },
  deviceId: () => {
    let id = store.get(DEVICE_KEY);
    if (!id) { id = crypto.randomUUID(); store.set(DEVICE_KEY, id); }
    return id;
  },
};

export const SIGNED_OUT_EVENT = 'bousol:signed-out';
/** The server refused this Android build as too old (426): the app shows its update screen. */
export const UPDATE_REQUIRED_EVENT = 'bousol:update-required';

// Back-office screens sign out after an hour without use (server/src/auth.ts). Screens refresh themselves every
// few seconds, so a request only counts as use when the person touched the page in the last minute; the others
// are sent as background requests, which keep the session alive no longer than the person does.
const ACTIVE_WINDOW_MS = 60_000;
let lastInteraction = Date.now();
if (typeof window !== 'undefined') {
  const touch = () => { lastInteraction = Date.now(); };
  for (const ev of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart']) window.addEventListener(ev, touch, { passive: true, capture: true });
}

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

export function api(surface: Surface) {
  async function request<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    // x-lang: the server answers error messages in the user's language.
    const headers: Record<string, string> = { 'x-device-id': session.deviceId(), 'x-lang': lang };
    const token = session.token(surface);
    if (token) headers.authorization = `Bearer ${token}`;
    const tk = session.terminalKey();
    if (surface === 'station' && tk) headers['x-terminal-key'] = tk;
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (Date.now() - lastInteraction > ACTIVE_WINDOW_MS) headers['x-background'] = '1';
    const seen = store.get(DEMO_VERSION_KEY);
    if (seen) headers[DEMO_VERSION] = seen;
    const res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const latest = res.headers.get(DEMO_VERSION);
    if (latest && latest !== seen) store.set(DEMO_VERSION_KEY, latest);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401 && data.error === 'unauthenticated') {
        session.clear(surface);
        // Let the app show the sign-in screen instead of leaving a screen whose buttons all fail.
        window.dispatchEvent(new CustomEvent(SIGNED_OUT_EVENT, { detail: surface }));
      }
      if (res.status === 426 && data.error === 'update_required') window.dispatchEvent(new CustomEvent(UPDATE_REQUIRED_EVENT));
      throw new ApiError(res.status, data.error ?? 'error', data.message ?? res.statusText);
    }
    return data as T;
  }
  return {
    get: <T = any>(path: string) => request<T>('GET', path),
    post: <T = any>(path: string, body: unknown = {}) => request<T>('POST', path, body),
  };
}

// ---- formatting
export const gal = (mgal: number | null | undefined, digits = 0) =>
  `${((mgal ?? 0) / 1000).toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: Math.max(digits, 1) })}`;
export const money = (minor: number | null | undefined, currency = 'HTG') =>
  `${((minor ?? 0) / 100).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;
/**
 * Display form of a stored enum value (fuel grade, status, role…): capitalised, then translated. Every value
 * the server can send has an entry in i18n/fr/common.ts.
 */
/** Fuels sold, in the order screens list them. */
export const FUELS = ['diesel', 'premium_diesel', 'gasoline'] as const;
export const cap = (s: string) => (s ? t(s[0].toUpperCase() + s.slice(1).replace(/_/g, ' ')) : s);
export const when = (iso: string | null | undefined) => {
  if (!iso) return '—';
  const d = new Date(iso.replace(' ', 'T') + (iso.includes('Z') ? '' : 'Z'));
  return d.toLocaleString(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};
export const date = (iso: string | null | undefined) =>
  iso ? new Date(iso.slice(0, 10) + 'T00:00:00').toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
