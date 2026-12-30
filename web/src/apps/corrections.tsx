// Fuel corrections: the vehicle could not take all the fuel. The attendant enters what actually went in; the
// station manager authorizes it on the terminal (their own login and password) or later from the manager view.
import { useState } from 'react';
import { api, cap, gal, money, when } from '../api';
import { t } from '../i18n';
import { Empty, Modal, Status, useAction, useLoad } from '../ui';

const s = api('station');

/** True when this fueling can still be corrected from the terminal. */
export const correctable = (r: any) =>
  r.status === 'completed' && !r.correction && r.completed_at
  && Date.now() - Date.parse(String(r.completed_at).replace(' ', 'T') + 'Z') < 24 * 3_600_000;

/** Badge on a fueling that has a correction. */
export function CorrectionBadge({ c }: { c: any }) {
  if (!c) return null;
  return c.status === 'applied'
    ? <span className="badge info" style={{ marginRight: 6 }} title={c.reason}>{t('Corrected · {amount} back', { amount: money(c.refund_minor) })}</span>
    : <span className="badge warn" style={{ marginRight: 6 }} title={c.reason}>{t('Correction waiting for manager')}</span>;
}

export function CorrectionModal({ r, onClose, onDone }: { r: any; onClose: () => void; onDone: () => void }) {
  const [gallons, setGallons] = useState('');
  const [reason, setReason] = useState('');
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const { busy, run } = useAction();
  const g = Number(gallons);
  const recorded = r.dispensed_mgal / 1000;
  const okGallons = gallons !== '' && Number.isFinite(g) && g >= 0 && g < recorded;
  const keep = okGallons ? (g === 0 ? 0 : Math.min(r.charged_minor, Math.round((g * r.price_minor)))) : null;
  const back = keep != null ? r.charged_minor - keep : null;
  const ready = okGallons && reason.trim().length >= 3;
  const send = async (withManager: boolean) => {
    const out = await run(() => s.post(`/api/redemptions/${r.id}/correction`, {
      gallons: g, reason, supervisor: withManager ? { login, password } : null,
    }), withManager ? t('Correction approved: money returned to the driver') : t('Correction sent to the manager'));
    if (out) onDone();
  };
  return (
    <Modal title={t('Vehicle could not take all the fuel')} onClose={onClose}>
      <div className="stack">
        <p className="small">{t('Fueling {code} · pump {pump} · {fuel} · {gallons} gal recorded · {amount} charged to {name}', {
          code: r.code, pump: r.pump, fuel: cap(r.grade), gallons: gal(r.dispensed_mgal, 2), amount: money(r.charged_minor), name: r.employee_name ?? '—',
        })}</p>
        <label>{t('Gallons that actually went in')}
          <input type="number" step="0.01" min="0" value={gallons} onChange={(e) => setGallons(e.target.value)} placeholder="0" data-testid="corr-gallons" /></label>
        <label>{t('What happened')}
          <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t('e.g. tank full, the pump cut off at 18 gallons')} data-testid="corr-reason" /></label>
        {back != null && back > 0 && <div className="banner ok"><span className="grow small">{t('{amount} goes back to the driver’s wallet. The station is paid for {gallons} gal.', { amount: money(back), gallons: g.toFixed(2) })}</span></div>}
        <div className="card" style={{ padding: 12 }}>
          <b className="small">{t('Station manager authorizes now')}</b>
          <p className="small muted" style={{ margin: '4px 0 8px' }}>{t('The manager types their own login and password on this terminal.')}</p>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <label style={{ flex: '1 1 160px' }}>{t('Manager login')}<input autoComplete="off" value={login} onChange={(e) => setLogin(e.target.value)} data-testid="corr-login" /></label>
            <label style={{ flex: '1 1 160px' }}>{t('Password')}<input type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} data-testid="corr-password" /></label>
          </div>
        </div>
        <div className="row" style={{ justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <button className="secondary" onClick={onClose}>{t('Cancel')}</button>
          <button className="secondary" disabled={busy || !ready} onClick={() => send(false)}>{t('Send to the manager to approve later')}</button>
          <button disabled={busy || !ready || !login || !password} onClick={() => send(true)} data-testid="corr-authorize">{t('Authorize and give back')}</button>
        </div>
      </div>
    </Modal>
  );
}

/** Station manager: corrections waiting for approval, and the latest decided. */
export function CorrectionsPanel() {
  const list = useLoad(() => s.get('/api/corrections'), [], 15000);
  const { busy, run } = useAction();
  const decide = async (c: any, approve: boolean) => {
    const note = approve ? '' : prompt(t('Why reject this correction?')) ?? '';
    if (!approve && !note.trim()) return;
    if (await run(() => s.post(`/api/corrections/${c.id}/decide`, { approve, note }), approve ? t('Correction approved: money returned to the driver') : t('Correction rejected'))) list.reload();
  };
  const rows = list.data ?? [];
  return (
    <div className="card white" data-testid="corrections">
      <h2>{t('Fuel corrections')}</h2>
      <p className="small muted">{t('When a vehicle could not take all the fuel, the attendant asks for a correction and you approve it. The difference goes back to the driver and is taken off what the station is paid.')}</p>
      {!rows.length && <Empty>{t('No corrections.')}</Empty>}
      {rows.slice(0, 12).map((c: any) => (
        <div key={c.id} className="row between" style={{ padding: '8px 0', borderTop: '1px solid var(--line)', alignItems: 'flex-start', gap: 8 }}>
          <div className="grow small">
            <b>{c.code}</b> · {cap(c.grade)} · {t('{before} → {after} gal', { before: gal(c.mgal_before, 2), after: gal(c.mgal_after, 2) })} · <b>{t('{amount} back', { amount: money(c.refund_minor) })}</b>
            <div className="muted">{c.employee_name ?? '—'} · {c.company_name ?? ''} · {when(c.created_at)} · {t('asked by {name}', { name: c.requested_by_name ?? '—' })}{c.decided_by_name ? ` · ${t('decided by {name}', { name: c.decided_by_name })}` : ''}</div>
            <div>{c.reason}{c.decision_note ? ` — ${c.decision_note}` : ''}</div>
          </div>
          {c.status === 'pending'
            ? <div className="row" style={{ gap: 6 }}>
                <button className="sm secondary" disabled={busy} onClick={() => decide(c, false)}>{t('Reject')}</button>
                <button className="sm" disabled={busy} onClick={() => decide(c, true)}>{t('Approve')}</button>
              </div>
            : <Status s={c.status} />}
        </div>
      ))}
    </div>
  );
}
