import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { PriceNotices } from './apps/prices';
import { Inbox } from './apps/notifications';
import { TerminalAlerts } from './apps/terminal-alerts';
import { api, ApiError, cap, session, SIGNED_OUT_EVENT, type Surface } from './api';
import { t } from './i18n';
import { LangToggle } from './i18n/LangToggle';
import { CodeStep, TWO_STEP_ROLES, TwoStepRequired, TwoStepSettings } from './two-step';
import { FeedbackModal } from './feedback';

// ---------------------------------------------------------------- data hooks

export function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = [], pollMs?: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const reload = useCallback(async () => {
    try {
      setData(await fnRef.current());
      setError(null);
    } catch (e: any) {
      setError(e.message);
    }
  }, []);
  useEffect(() => {
    reload();
    if (!pollMs) return;
    const t = setInterval(reload, pollMs);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { data, error, reload };
}

// ---------------------------------------------------------------- toast

const ToastCtx = createContext<{ ok: (m: string) => void; err: (e: unknown) => void }>({ ok: () => {}, err: () => {} });
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [msg, setMsg] = useState<{ text: string; err: boolean } | null>(null);
  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(null), 4000);
    return () => clearTimeout(t);
  }, [msg]);
  const value = {
    ok: (text: string) => setMsg({ text, err: false }),
    err: (e: unknown) => setMsg({ text: e instanceof Error ? e.message : String(e), err: true }),
  };
  return (
    <ToastCtx.Provider value={value}>
      {children}
      {msg && <div className={`toast ${msg.err ? 'err' : ''}`} role="status">{msg.text}</div>}
    </ToastCtx.Provider>
  );
}

/** Wraps an async action with toast feedback and a busy flag. */
export function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = async <T,>(fn: () => Promise<T>, success?: string): Promise<T | undefined> => {
    setBusy(true);
    try {
      const out = await fn();
      if (success) toast.ok(success);
      return out;
    } catch (e) {
      toast.err(e);
      return undefined;
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}

// ---------------------------------------------------------------- building blocks

/** A headline figure; with `to`, the whole card opens the page behind it. */
export const Kpi = ({ label, value, sub, bad, to }: { label: string; value: ReactNode; sub?: ReactNode; bad?: boolean; to?: string }) => {
  const body = (
    <>
      <div className="label">{label}{to && <span className="drill" aria-hidden>›</span>}</div>
      <div className={`value num ${bad ? 'bad' : ''}`}>{value}</div>
      {sub && <div className="sub">{sub}</div>}
    </>
  );
  return to ? <Link to={to} className="card kpi link" data-testid="kpi-link">{body}</Link> : <div className="card kpi">{body}</div>;
};

const STATUS: Record<string, [string, string]> = {
  awaiting_bank: ['warn', t('Awaiting bank')],
  matched: ['ok', t('Matched')],
  approved: ['ok', t('Approved')],
  rejected: ['bad', t('Rejected')],
  draft: ['info', t('Draft')],
  pending_approval: ['warn', t('Needs approver')],
  posted: ['ok', t('Posted')],
  ready: ['ok', t('Ready')],
  held: ['warn', t('Held for review')],
  open: ['warn', t('Open')],
  proposed: ['info', t('Awaiting decision')],
  resolved: ['ok', t('Resolved')],
  closed: ['ok', t('Closed')],
  accepted: ['ok', t('Accepted')],
  pending: ['warn', t('Waiting for employee')],
  completed: ['ok', t('Redeemed')],
  cancelled: ['', t('Cancelled')],
  expired: ['', t('Expired')],
  active: ['ok', t('Active')],
  paused: ['warn', t('Paused')],
  frozen: ['bad', t('Frozen')],
  inactive: ['', t('Inactive')],
  withdrawn: ['', t('Withdrawn')],
  ended: ['', t('Ended')],
};
export const Status = ({ s }: { s: string }) => {
  const [cls, label] = STATUS[s] ?? ['', cap(s)];
  return <span className={`badge ${cls}`}>{label}</span>;
};

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className={wide ? 'modal wide' : 'modal'} onClick={(e) => e.stopPropagation()} role="dialog" aria-label={title}>
        <div className="row between"><h2>{title}</h2><button className="ghost" onClick={onClose} aria-label={t('Close')}>✕</button></div>
        {children}
      </div>
    </div>
  );
}

export const Empty = ({ children }: { children: ReactNode }) => <p className="muted small" style={{ padding: '8px 0' }}>{children}</p>;

// ---------------------------------------------------------------- auth

export interface Me {
  userId: number;
  name: string;
  role: string;
  companyId: number | null;
  stationId: number | null;
  employeeId: number | null;
  terminalId: number | null;
  company: { id: number; name: string; status: string; require_plate?: number } | null;
  station: { id: number; name: string; status: string } | null;
  /** Two-step sign-in is required for this account and not set up yet. */
  twoStepSetup?: boolean;
  /** Signed in with a temporary password from an administrator: must choose their own first. */
  mustChangePassword?: boolean;
}

const MeCtx = createContext<Me | null>(null);
export const useMe = () => useContext(MeCtx)!;

const SURFACE_ROLES: Record<Surface, string[]> = {
  distributor: ['dist_admin', 'dist_treasury', 'dist_approver'],
  corporate: ['co_preparer', 'co_approver'],
  station: ['st_attendant', 'st_manager'],
  employee: ['employee'],
};

const meKey = (s: Surface) => `bousol.me.${s}`;
const readMe = (s: Surface): Me | null => { try { return JSON.parse(localStorage.getItem(meKey(s)) ?? 'null'); } catch { return null; } };
const writeMe = (s: Surface, m: Me | null) => { try { m ? localStorage.setItem(meKey(s), JSON.stringify(m)) : localStorage.removeItem(meKey(s)); } catch { /* ignore */ } };

/**
 * Requires a signed-in user of the surface. With `offlineOk`, a network failure falls back to the
 * last signed-in profile so the app keeps working without a connection (the session is re-checked
 * when the network returns).
 */
export function Authed({ surface, children, loginExtra, offlineOk, onLoginError }: {
  surface: Surface; children: ReactNode; loginExtra?: ReactNode; offlineOk?: boolean; onLoginError?: (e: ApiError) => void;
}) {
  const [me, setMe] = useState<Me | null>(null);
  const [checked, setChecked] = useState(false);
  const [expired, setExpired] = useState(false);
  const load = useCallback(async () => {
    if (!session.token(surface)) { setMe(null); setChecked(true); return; }
    try {
      const m = await api(surface).get<Me>('/api/me');
      if (!SURFACE_ROLES[surface].includes(m.role)) { session.clear(surface); setMe(null); }
      else { setMe(m); if (offlineOk) writeMe(surface, m); }
    } catch (err) {
      const offline = !(err instanceof ApiError);
      if (offlineOk && offline && readMe(surface)) setMe(readMe(surface));
      else { setMe(null); if (offlineOk) writeMe(surface, null); }
    }
    setChecked(true);
  }, [surface, offlineOk]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const onSignedOut = (e: Event) => {
      if ((e as CustomEvent).detail !== surface) return;
      if (offlineOk) writeMe(surface, null);
      setMe(null);
      setExpired(true);
    };
    window.addEventListener(SIGNED_OUT_EVENT, onSignedOut);
    return () => window.removeEventListener(SIGNED_OUT_EVENT, onSignedOut);
  }, [surface, offlineOk]);
  if (!checked) return null;
  if (!me) {
    const notice = expired ? <div className="banner">{t('Your session ended. Sign in again to continue.')}</div> : null;
    return <Login surface={surface} onDone={() => { setExpired(false); load(); }} extra={<>{notice}{loginExtra}</>} onError={onLoginError} />;
  }
  const signOut = async () => { try { await api(surface).post('/api/auth/logout'); } catch { /* already out */ } session.clear(surface); setMe(null); };
  if (me.mustChangePassword) {
    return (
      <div className="login-wrap">
        <div className="login-card">
          <h1>{t('Choose your own password')}</h1>
          <p className="small muted">{t('You signed in with a temporary password from an administrator. Choose one only you know before you continue.')}</p>
          <PasswordForm surface={surface} currentLabel={t('Temporary password')} onDone={load} />
          <button className="ghost sm" onClick={signOut}>{t('Sign out')}</button>
        </div>
      </div>
    );
  }
  if (me.twoStepSetup) return <TwoStepRequired surface={surface} onDone={load} onSignOut={signOut} />;
  return <MeCtx.Provider value={me}>{children}</MeCtx.Provider>;
}

const SURFACE_TITLE: Record<Surface, string> = {
  distributor: t('Distributor control center'),
  corporate: t('Corporate client portal'),
  station: t('Station app'),
  employee: t('Employee fuel wallet'),
};

function Login({ surface, onDone, extra, onError }: { surface: Surface; onDone: () => void; extra?: ReactNode; onError?: (e: ApiError) => void }) {
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [ticket, setTicket] = useState<string | null>(null);
  const { busy, run } = useAction();
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await run(() => api(surface).post('/api/auth/login', { login, password }).catch((err) => {
      if (err instanceof ApiError) onError?.(err);
      throw err;
    }));
    if (!res) return;
    if (res.twoStep === 'code') { setTicket(res.ticket); return; }
    finish(res);
  };
  const finish = (res: any) => {
    if (res.usedRecoveryCode) alert(t('You signed in with a recovery code. It will not work again. If you lost your phone, set up two-step sign-in again from the menu, or ask an administrator.'));
    if (!SURFACE_ROLES[surface].includes(res.actor.role)) {
      alert(t('That account can’t use the {app}.', { app: SURFACE_TITLE[surface] }));
      return;
    }
    session.setToken(surface, res.token);
    onDone();
  };
  if (ticket) {
    return (
      <div className="login-wrap">
        <div className="login-card">
          <div className="row between"><BrandLogo large /><LangToggle /></div>
          <CodeStep surface={surface} ticket={ticket} onDone={finish} onBack={() => { setTicket(null); setPassword(''); }} />
        </div>
      </div>
    );
  }
  return (
    <div className="login-wrap">
      <form className="login-card" onSubmit={submit}>
        <div className="row between"><BrandLogo large /><LangToggle /></div>
        <div className="eyebrow">{t('ALFA Prepaid fuel · powered by BOUSOL')}</div>
        <h1>{SURFACE_TITLE[surface]}</h1>
        {extra}
        <label>{surface === 'employee' ? t('Phone number') : t('Login')}
          <input value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="username" required
            inputMode={surface === 'employee' ? 'tel' : undefined} />
        </label>
        <label>{t('Password')}
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
        </label>
        <button disabled={busy}>{t('Sign in')}</button>
        <a href="/" className="small muted">{t('← All apps')}</a>
      </form>
    </div>
  );
}

export function useLogout(surface: Surface) {
  const navigate = useNavigate();
  return async () => {
    try { await api(surface).post('/api/auth/logout'); } catch { /* already signed out */ }
    session.clear(surface);
    navigate('/');
  };
}

const ROLE_LABEL: Record<string, string> = {
  dist_admin: t('Administrator'), dist_treasury: t('Treasury'), dist_approver: t('Approver'),
  co_preparer: t('Preparer'), co_approver: t('Approver'), st_manager: t('Station manager'), st_attendant: t('Attendant'), employee: t('Employee'),
};
export const roleLabel = (r: string) => ROLE_LABEL[r] ?? cap(r);

/** A menu entry: one page, or a group of pages shown as tabs inside the page. */
export type NavItem = [string, string] | { label: string; items: [string, string][] };

const matches = (path: string, to: string, root: string) => (to === root ? path === to || path === to + '/' : path === to || path.startsWith(to + '/'));

/** `badges` loads counts keyed by page path (polled); a group shows the sum of its pages. */
export function Shell({ surface, nav, children, badges: loadBadges }: { surface: Surface; nav: NavItem[]; children: ReactNode; badges?: () => Promise<Record<string, number>> }) {
  const me = useMe();
  const badges = useLoad<Record<string, number>>(loadBadges ?? (async () => ({})), [], loadBadges ? 30000 : undefined).data ?? {};
  const { pathname } = useLocation();
  const root = (Array.isArray(nav[0]) ? nav[0][0] : nav[0].items[0][0]);
  const groupOf = (n: NavItem) => (Array.isArray(n) ? [n] : n.items);
  const active = nav.find((n) => groupOf(n).some(([to]) => matches(pathname, to, root)));
  const tabs = active && !Array.isArray(active) ? active.items : null;
  const count = (n: NavItem) => groupOf(n).reduce((sum, [to]) => sum + (badges[to] ?? 0), 0);
  const logout = useLogout(surface);
  const [changing, setChanging] = useState(false);
  const [twoStep, setTwoStep] = useState(false);
  const [feedback, setFeedback] = useState(false);
  return (
    <div className="shell">
      {feedback && <FeedbackModal surface={surface} onClose={() => setFeedback(false)} />}
      {changing && <ChangePassword surface={surface} onClose={() => setChanging(false)} />}
      {twoStep && <TwoStepSettings surface={surface} onClose={() => setTwoStep(false)} />}
      <nav className="side">
        <div className="brand"><BrandLogo /></div>
        <div className="surface">{SURFACE_TITLE[surface]}</div>
        {nav.map((n) => {
          const [to, label] = Array.isArray(n) ? n : [n.items[0][0], n.label];
          const c = count(n);
          return (
            <NavLink key={label} to={to} className={n === active ? 'active' : ''} end data-testid="nav-group">
              <span className="grow">{label}</span>{c > 0 && <span className="count">{c}</span>}
            </NavLink>
          );
        })}
        <div className="spacer" />
        <div className="who">
          <b>{me.name}</b>
          {roleLabel(me.role)}{me.company ? ` · ${me.company.name}` : ''}{me.station ? ` · ${me.station.name}` : ''}
          <div><button className="ghost sm" style={{ color: 'var(--accent-on-dark)', paddingLeft: 0 }} onClick={() => setChanging(true)}>{t('Change my password')}</button></div>
          {TWO_STEP_ROLES.includes(me.role) && <div><button className="ghost sm" style={{ color: 'var(--accent-on-dark)', paddingLeft: 0 }} onClick={() => setTwoStep(true)}>{t('Two-step sign-in')}</button></div>}
          <div><button className="ghost sm" style={{ color: 'var(--accent-on-dark)', paddingLeft: 0 }} onClick={() => setFeedback(true)}>{t('Give feedback')}</button></div>
          <div><button className="ghost sm" style={{ color: 'var(--accent-on-dark)', paddingLeft: 0 }} onClick={logout}>{t('Sign out')}</button></div>
          <div style={{ marginTop: 8 }}><LangToggle dark /></div>
        </div>
      </nav>
      <main className="main">{(surface === 'distributor' || surface === 'station') && <TerminalAlerts surface={surface} />}<Inbox surface={surface} /><PriceNotices surface={surface} />
        {tabs && (
          <nav className="tabs" data-testid="tabs">
            {tabs.map(([to, label]) => (
              <NavLink key={to} to={to} end>{label}{(badges[to] ?? 0) > 0 && <span className="count">{badges[to]}</span>}</NavLink>
            ))}
          </nav>
        )}
        {children}</main>
    </div>
  );
}

/** The signed-in user changes their password; their other signed-in devices are signed out. */
function ChangePassword({ surface, onClose }: { surface: Surface; onClose: () => void }) {
  return (
    <Modal title={t('Change my password')} onClose={onClose}>
      <PasswordForm surface={surface} currentLabel={t('Current password')} onDone={onClose} onCancel={onClose} />
    </Modal>
  );
}

function PasswordForm({ surface, currentLabel, onDone, onCancel }: { surface: Surface; currentLabel: string; onDone: () => void; onCancel?: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const { busy, run } = useAction();
  const mismatch = again !== '' && next !== again;
  const save = async () => {
    if (await run(() => api(surface).post('/api/auth/password', { current, next }), t('Password changed. Your other devices have been signed out.'))) onDone();
  };
  return (
    <>
      <p className="small muted">{t('At least 10 characters. A short sentence is easy to remember and hard to guess. Do not reuse your login.')}</p>
      <div className="stack">
        <label>{currentLabel}<input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} /></label>
        <label>{t('New password')}<input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} /></label>
        <label>{t('New password again')}<input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} /></label>
        {mismatch && <div className="small" style={{ color: 'var(--bad)' }}>{t('The two new passwords do not match.')}</div>}
      </div>
      <div className="row mt" style={{ justifyContent: 'flex-end' }}>
        {onCancel && <button className="secondary" onClick={onCancel}>{t('Cancel')}</button>}
        <button disabled={busy || !current || !next || next !== again} onClick={save}>{t('Change password')}</button>
      </div>
    </>
  );
}

/** ALFA (Bandari Haiti) logo on a white chip, so it reads on navy and on light backgrounds. */
export const BrandLogo = ({ large }: { large?: boolean }) => (
  <span className={`brand-logo${large ? ' lg' : ''}`}><img src="/alfa-logo.png" alt="ALFA · Bandari Haiti" /></span>
);

export const PageHead = ({ eyebrow, title, children }: { eyebrow: string; title: string; children?: ReactNode }) => (
  <div className="page-head">
    <div><div className="eyebrow">{eyebrow}</div><h1>{title}</h1></div>
    {children && <div className="row">{children}</div>}
  </div>
);
