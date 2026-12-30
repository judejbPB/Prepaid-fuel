// Fuel prices (distributor): every company's price per gallon for each fuel, and changes that apply to many
// companies at once: a new price, or a change by a fixed amount that keeps each company's discount. A second
// person approves; the change applies at once or at a chosen time. Also the price notice every app shows.
import { useState } from 'react';
import { api, cap, FUELS, money, when, type Surface } from '../api';
import { Empty, Modal, PageHead, useAction, useLoad, useMe } from '../ui';
import { t } from '../i18n';

const d = api('distributor');

type Preview = { company_id: number; name: string; currency: string; before_minor: number; after_minor: number };
type Change = {
  id: number; grade: string; mode: 'set' | 'shift'; value_minor: number; company_ids: number[] | null; effective_at: string | null;
  note: string; preview: Preview[]; status: 'pending' | 'scheduled' | 'applied' | 'rejected' | 'cancelled';
  created_by: number; created_by_name: string; approved_by_name: string | null; applied_at: string | null; created_at: string; decision_note: string | null;
};

const STATUS: Record<Change['status'], [() => string, string]> = {
  pending: [() => t('Waiting for approval'), 'warn'],
  scheduled: [() => t('Scheduled'), 'info'],
  applied: [() => t('Applied'), 'good'],
  rejected: [() => t('Rejected'), 'bad'],
  cancelled: [() => t('Cancelled'), ''],
};
const signed = (minor: number) => `${minor > 0 ? '+' : '−'}${money(Math.abs(minor))}`;
const describe = (c: Pick<Change, 'mode' | 'value_minor' | 'grade'>) =>
  c.mode === 'set' ? t('{fuel} to {price}/gal', { fuel: cap(c.grade), price: money(c.value_minor) })
    : t('{fuel} {change}/gal', { fuel: cap(c.grade), change: signed(c.value_minor) });

export function PricesPage() {
  const me = useMe();
  const data = useLoad<{ companies: any[]; changes: Change[] }>(() => d.get('/api/prices'), []);
  const [proposing, setProposing] = useState(false);
  const { busy, run } = useAction();
  const decide = async (c: Change, approve: boolean) => {
    const note = approve ? undefined : prompt(t('Why reject this price change?')) ?? undefined;
    if (await run(() => d.post(`/api/prices/changes/${c.id}/decide`, { approve, note }), approve ? t('Price change approved') : t('Price change rejected'))) data.reload();
  };
  const cancel = async (c: Change) => { if (await run(() => d.post(`/api/prices/changes/${c.id}/cancel`, {}), t('Price change cancelled'))) data.reload(); };
  const admin = me.role === 'dist_admin';
  const canApprove = admin || me.role === 'dist_approver';
  return (
    <>
      <PageHead eyebrow={t('Network')} title={t('Fuel prices')}>
        {admin && <button onClick={() => setProposing(true)}>{t('Change a fuel price')}</button>}
      </PageHead>
      <p className="small muted" style={{ marginTop: -8 }}>
        {t('A price change applies to the companies you choose, once a second person approves it, at once or at the time you set. Drivers’ phones and station terminals pick up the new price at their next sync; fuelings already approved keep their price. Everyone sees a notice in their app.')}
      </p>
      <div className="card white mt">
        <h3 style={{ marginTop: 0 }}>{t('Current prices per gallon')}</h3>
        <div className="table-wrap">
          <table>
            <thead><tr><th>{t('Company')}</th>{FUELS.map((g) => <th key={g} className="r">{cap(g)}</th>)}</tr></thead>
            <tbody>
              {data.data?.companies.map((c) => (
                <tr key={c.id}>
                  <td><b>{c.name}</b>{c.status !== 'active' && <span className="small muted"> · {t('frozen')}</span>}</td>
                  {FUELS.map((g) => <td key={g} className="r num">{c.prices[g] ? money(c.prices[g].price_minor, c.prices[g].currency) : '—'}
                    {c.prices[g] && <div className="small muted">{t('since {date}', { date: when(c.prices[g].created_at) })}</div>}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <div className="card white mt">
        <h3 style={{ marginTop: 0 }}>{t('Price changes')}</h3>
        {!data.data?.changes.length && <Empty>{t('No price changes yet.')}</Empty>}
        <div className="stack">
          {data.data?.changes.map((c) => (
            <div key={c.id} className="card" style={{ padding: 12 }} data-testid={`price-change-${c.id}`}>
              <div className="row between" style={{ flexWrap: 'wrap', gap: 8 }}>
                <div><b>{describe(c)}</b> · {c.company_ids ? t('{n} companies', { n: c.preview.length }) : t('all companies')}
                  <div className="small muted">
                    {c.status === 'applied' ? t('Applied {when}', { when: when(c.applied_at) })
                      : c.effective_at ? t('Starts {when}', { when: when(c.effective_at) }) : t('Applies as soon as it is approved')}
                    {' · '}{t('Proposed by {name}', { name: c.created_by_name })}{c.approved_by_name ? ' · ' + t('decided by {name}', { name: c.approved_by_name }) : ''}
                  </div>
                  <div className="small">{c.note}{c.decision_note ? ` · ${c.decision_note}` : ''}</div>
                </div>
                <span className={`badge ${STATUS[c.status][1]}`}>{STATUS[c.status][0]()}</span>
              </div>
              <div className="small mt">{c.preview.map((p) => `${p.name} ${money(p.before_minor, p.currency)} → ${money(p.after_minor, p.currency)}`).join(' · ')}</div>
              {(c.status === 'pending' || c.status === 'scheduled') && (
                <div className="row mt" style={{ gap: 8, justifyContent: 'flex-end' }}>
                  {admin && <button className="sm ghost" disabled={busy} onClick={() => cancel(c)}>{t('Cancel')}</button>}
                  {c.status === 'pending' && canApprove && c.created_by !== me.userId && <>
                    <button className="sm secondary" disabled={busy} onClick={() => decide(c, false)}>{t('Reject')}</button>
                    <button className="sm" disabled={busy} onClick={() => decide(c, true)}>{t('Approve')}</button>
                  </>}
                  {c.status === 'pending' && c.created_by === me.userId && <span className="small muted">{t('Another person must approve it.')}</span>}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
      {proposing && data.data && <ProposeModal companies={data.data.companies} onClose={() => setProposing(false)} onDone={() => { setProposing(false); data.reload(); }} />}
    </>
  );
}

function ProposeModal({ companies, onClose, onDone }: { companies: any[]; onClose: () => void; onDone: () => void }) {
  const [grade, setGrade] = useState<string>('diesel');
  const [mode, setMode] = useState<'set' | 'shift'>('set');
  const [value, setValue] = useState('');
  const [all, setAll] = useState(true);
  const [picked, setPicked] = useState<number[]>([]);
  const [later, setLater] = useState(false);
  const [at, setAt] = useState('');
  const [note, setNote] = useState('');
  const { busy, run } = useAction();
  const n = Number(value);
  const withFuel = companies.filter((c) => c.prices[grade]);
  const scope = all ? withFuel : withFuel.filter((c) => picked.includes(c.id));
  const after = (c: any) => (mode === 'set' ? Math.round(n * 100) : c.prices[grade].price_minor + Math.round(n * 100));
  const invalid = !value || !Number.isFinite(n) || n === 0 || (mode === 'set' && n <= 0) || scope.some((c) => after(c) <= 0)
    || !scope.length || note.trim().length < 3 || (later && !at);
  const save = async () => {
    const out = await run(() => d.post('/api/prices/changes', {
      grade, mode, value: n, companyIds: all ? null : picked, effectiveAt: later && at ? new Date(at).toISOString() : null, note,
    }), t('Price change sent for approval'));
    if (out) onDone();
  };
  return (
    <Modal title={t('Change a fuel price')} onClose={onClose}>
      <div className="stack">
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <label style={{ flex: '1 1 140px' }}>{t('Fuel')}<select value={grade} onChange={(e) => setGrade(e.target.value)}>{FUELS.map((g) => <option key={g} value={g}>{cap(g)}</option>)}</select></label>
          <label style={{ flex: '1 1 200px' }}>{t('Change')}
            <select value={mode} onChange={(e) => setMode(e.target.value as 'set' | 'shift')}>
              <option value="set">{t('Set a new price per gallon')}</option>
              <option value="shift">{t('Raise or lower (keeps discounts)')}</option>
            </select>
          </label>
          <label style={{ flex: '1 1 120px' }}>{mode === 'set' ? t('New price (HTG/gal)') : t('Change (HTG/gal, − to lower)')}
            <input type="number" step="0.01" value={value} onChange={(e) => setValue(e.target.value)} placeholder={mode === 'set' ? '690' : '-15'} /></label>
        </div>
        <label className="row" style={{ flexDirection: 'row', gap: 6 }}>
          <input type="checkbox" style={{ width: 'auto' }} checked={all} onChange={(e) => setAll(e.target.checked)} /> {t('Every company with a {fuel} price', { fuel: cap(grade) })}
        </label>
        {!all && (
          <div className="stack" style={{ gap: 4, maxHeight: 160, overflowY: 'auto', paddingLeft: 4 }}>
            {withFuel.map((c) => (
              <label key={c.id} className="row" style={{ flexDirection: 'row', gap: 6 }}>
                <input type="checkbox" style={{ width: 'auto' }} checked={picked.includes(c.id)}
                  onChange={() => setPicked(picked.includes(c.id) ? picked.filter((x) => x !== c.id) : [...picked, c.id])} /> {c.name}
              </label>
            ))}
          </div>
        )}
        <label className="row" style={{ flexDirection: 'row', gap: 6 }}>
          <input type="checkbox" style={{ width: 'auto' }} checked={later} onChange={(e) => setLater(e.target.checked)} /> {t('Start at a set date and time')}
        </label>
        {later && <label>{t('Starts (your local time)')}<input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} /></label>}
        <label>{t('Reason')}<input value={note} placeholder={t('e.g. official price from Monday 6:00')} onChange={(e) => setNote(e.target.value)} /></label>
        {value && Number.isFinite(n) && n !== 0 && scope.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead><tr><th>{t('Company')}</th><th className="r">{t('Now')}</th><th className="r">{t('After')}</th></tr></thead>
              <tbody>{scope.map((c) => <tr key={c.id}><td>{c.name}</td><td className="r num">{money(c.prices[grade].price_minor)}</td>
                <td className={`r num ${after(c) <= 0 ? 'bad' : ''}`}><b>{money(after(c))}</b></td></tr>)}</tbody>
            </table>
          </div>
        )}
        <p className="small muted">{t('A second distributor person approves before anything changes.')}</p>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="secondary" onClick={onClose}>{t('Cancel')}</button>
          <button disabled={busy || invalid} onClick={save}>{t('Send for approval')}</button>
        </div>
      </div>
    </Modal>
  );
}

type Notice = { id: number; grade: string; status: 'scheduled' | 'applied'; effective_at: string | null; mode: 'set' | 'shift'; value_minor: number; note: string; before_minor?: number; after_minor?: number; currency?: string };

/** Upcoming and recent fuel price changes, for every app (drivers and companies see their own prices). */
export function PriceNotices({ surface }: { surface: Surface }) {
  const notices = useLoad<Notice[]>(() => api(surface).get('/api/price-notices'), [], 5 * 60_000);
  const list = notices.data ?? [];
  if (!list.length) return null;
  return (
    <div className="stack" style={{ gap: 6, marginBottom: 12 }} data-testid="price-notices">
      {list.map((n) => {
        const what = n.before_minor != null
          ? t('{fuel}: {before} → {after} per gallon', { fuel: cap(n.grade), before: money(n.before_minor, n.currency), after: money(n.after_minor!, n.currency) })
          : describe(n);
        return (
          <div key={n.id} className={`banner small ${n.status === 'applied' ? 'ok' : ''}`} style={{ display: 'block' }}>
            <b>{n.status === 'scheduled' ? t('Fuel price change {when}', { when: when(n.effective_at) }) : t('New fuel price since {when}', { when: when(n.effective_at) })}</b>
            {' · '}{what}
          </div>
        );
      })}
    </div>
  );
}
