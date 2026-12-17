// Offline limits (distributor): how much a station terminal may approve while it has no connection, set by
// Bandari to its risk tolerance. Network limits, per-station overrides, and the changes waiting for a second
// person. Lowering applies at once; raising waits for someone else to approve.
import { useState } from 'react';
import { api, money, when } from '../api';
import { Empty, Modal, PageHead, useAction, useLoad, useMe, useToast } from '../ui';
import { t } from '../i18n';

const d = api('distributor');

type Limits = { enabled: boolean; per_sale_minor: number; per_driver_minor: number; per_driver_sales: number; terminal_minor: number; pack_hours: number };
type Field = keyof Limits;
type Values = Partial<Record<Field, number | boolean | null>>;
type Change = {
  id: number; scope: string; station_id: number | null; station_name: string | null; before: Values; after: Values; raises_risk: boolean;
  status: 'pending' | 'applied' | 'rejected' | 'cancelled'; reason: string; proposed_by: number; proposed_by_name: string; proposed_at: string;
  decided_by_name: string | null; decided_at: string | null; decision_note: string | null;
};
type Overview = {
  network: Limits; bounds: Record<string, number>;
  stations: { station_id: number; station_name: string; station_status: string; overrides: Values; effective: Limits }[];
  changes: Change[];
};

const LABEL: Record<Field, () => string> = {
  enabled: () => t('Offline mode'),
  per_sale_minor: () => t('Most per offline sale'),
  per_driver_minor: () => t('Most per driver between syncs'),
  per_driver_sales: () => t('Offline sales per driver between syncs'),
  terminal_minor: () => t('Most per terminal between syncs'),
  pack_hours: () => t('Offline pack valid for'),
};
/** Short column headings for the station table. */
const SHORT: Record<Field, () => string> = {
  enabled: () => t('Offline'), per_sale_minor: () => t('Per sale'), per_driver_minor: () => t('Per driver'),
  per_driver_sales: () => t('Sales per driver'), terminal_minor: () => t('Per terminal'), pack_hours: () => t('Pack valid'),
};
const FIELDS: Field[] = ['enabled', 'per_sale_minor', 'per_driver_minor', 'per_driver_sales', 'terminal_minor', 'pack_hours'];
const MONEY: Field[] = ['per_sale_minor', 'per_driver_minor', 'terminal_minor'];

const show = (f: Field, v: number | boolean | null | undefined) => {
  if (v === null || v === undefined) return t('As the network');
  if (f === 'enabled') return v ? t('On') : t('Off');
  if (f === 'pack_hours') return t('{n} h', { n: v as number });
  if (f === 'per_driver_sales') return String(v);
  return money(v as number);
};

export function OfflineLimitsPage() {
  const me = useMe();
  const o = useLoad<Overview>(() => d.get('/api/offline-limits'), []);
  const [edit, setEdit] = useState<null | { stationId: number | null; name: string }>(null);
  const { busy, run } = useAction();
  const canSet = me.role === 'dist_admin' || me.role === 'dist_approver';
  if (!o.data) return <PageHead eyebrow={t('Controls')} title={t('Offline limits')} />;
  const { network, stations, changes } = o.data;
  const pending = changes.filter((c) => c.status === 'pending');
  const pendingFor = (stationId: number | null) => pending.find((c) => c.station_id === stationId);
  const decide = async (c: Change, approve: boolean) => {
    const note = approve ? undefined : prompt(t('Why reject it?')) ?? undefined;
    if (!approve && note === undefined) return;
    if (await run(() => d.post(`/api/offline-limits/changes/${c.id}/decide`, { approve, note }), approve ? t('New limits apply now') : t('Change rejected'))) o.reload();
  };
  const withdraw = async (c: Change) => {
    if (await run(() => d.post(`/api/offline-limits/changes/${c.id}/cancel`), t('Change withdrawn'))) o.reload();
  };

  return (
    <>
      <PageHead eyebrow={t('Controls')} title={t('Offline limits')} />
      <p className="muted small" style={{ marginTop: -8 }}>
        {t('How much a station terminal may approve while it has no connection. Set these to Bandari’s risk tolerance. Lowering a limit applies at once; raising one waits for a second person. Terminals pick up new limits within a minute of being online; sales they sync are checked against the limits they sold with.')}
      </p>

      {pending.length > 0 && (
        <div className="card white" data-testid="pending-changes">
          <h3>{t('Waiting for a second person')}</h3>
          {pending.map((c) => (
            <div key={c.id} className="row between" style={{ flexWrap: 'wrap', gap: 8, padding: '8px 0', borderTop: '1px solid var(--line)' }}>
              <div className="small">
                <b>{c.station_name ?? t('Network')}</b> · {t('proposed by {name}, {time}', { name: c.proposed_by_name, time: when(c.proposed_at) })}
                <ChangeLines c={c} />
                <div className="muted">{t('Reason: {reason}', { reason: c.reason })}</div>
              </div>
              <div className="row" style={{ gap: 6 }}>
                {c.proposed_by === me.userId
                  ? <><span className="small muted">{t('Another person must approve this')}</span><button className="sm secondary" disabled={busy} onClick={() => withdraw(c)}>{t('Withdraw')}</button></>
                  : canSet && <><button className="sm secondary" disabled={busy} onClick={() => decide(c, false)}>{t('Reject')}</button><button className="sm" disabled={busy} onClick={() => decide(c, true)}>{t('Approve')}</button></>}
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="card white">
        <div className="row between"><h3>{t('Network limits')}</h3>
          {canSet && <button className="sm" disabled={!!pendingFor(null)} onClick={() => setEdit({ stationId: null, name: t('Network') })}>{t('Edit limits')}</button>}</div>
        <div className="grid g3" style={{ marginTop: 8 }}>
          {FIELDS.map((f) => (
            <div key={f} className="kv" style={{ display: 'block' }}><div className="small muted">{LABEL[f]()}</div><b data-testid={`net-${f}`}>{show(f, network[f])}</b></div>
          ))}
        </div>
      </div>

      <div className="card white table-wrap">
        <h3>{t('By station')}</h3>
        <p className="small muted">{t('A station uses the network limits unless it has its own. Give a station with a poor connection more room, or turn offline off for one under review.')}</p>
        <table>
          <thead><tr><th>{t('Station')}</th>{FIELDS.map((f) => <th key={f} className={f === 'enabled' ? '' : 'r'} title={LABEL[f]()}>{SHORT[f]()}</th>)}<th></th></tr></thead>
          <tbody>
            {stations.map((s) => (
              <tr key={s.station_id} data-testid={`limits-${s.station_id}`}>
                <td><b>{s.station_name}</b></td>
                {FIELDS.map((f) => {
                  const own = s.overrides[f] != null;
                  return <td key={f} className={`small ${f === 'enabled' ? '' : 'r num'}`} style={own ? { fontWeight: 700 } : { color: 'var(--muted)' }}>
                    {f === 'enabled' ? <span className={`badge ${s.effective.enabled ? 'ok' : 'bad'}`}>{show(f, s.effective.enabled)}</span> : show(f, s.effective[f])}
                    {own && <div className="small muted" style={{ fontWeight: 400 }}>{t('own')}</div>}
                  </td>;
                })}
                <td className="r">{pendingFor(s.station_id) ? <span className="badge warn">{t('Awaiting approval')}</span>
                  : canSet && <button className="sm secondary" onClick={() => setEdit({ stationId: s.station_id, name: s.station_name })}>{t('Edit limits')}</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!stations.length && <Empty>{t('No stations yet.')}</Empty>}
      </div>

      <div className="card white">
        <h3>{t('Changes')}</h3>
        {changes.filter((c) => c.status !== 'pending').map((c) => (
          <div key={c.id} className="small" style={{ padding: '6px 0', borderTop: '1px solid var(--line)' }}>
            <b>{c.station_name ?? t('Network')}</b> · <StatusText c={c} /> · {when(c.decided_at ?? c.proposed_at)}
            <ChangeLines c={c} />
            <div className="muted">{t('Reason: {reason}', { reason: c.reason })}{c.decision_note ? ` · ${c.decision_note}` : ''}</div>
          </div>
        ))}
        {!changes.some((c) => c.status !== 'pending') && <Empty>{t('No changes yet.')}</Empty>}
      </div>

      {edit && <EditModal o={o.data} stationId={edit.stationId} name={edit.name} onClose={() => setEdit(null)} onDone={() => { setEdit(null); o.reload(); }} />}
    </>
  );
}

function StatusText({ c }: { c: Change }) {
  if (c.status === 'applied') {
    return c.raises_risk
      ? <span>{t('raised by {a}, approved by {b}', { a: c.proposed_by_name, b: c.decided_by_name ?? '' })}</span>
      : <span>{t('lowered by {name}', { name: c.proposed_by_name })}</span>;
  }
  if (c.status === 'rejected') return <span className="bad">{t('rejected by {name}', { name: c.decided_by_name ?? '' })}</span>;
  return <span className="muted">{t('withdrawn by {name}', { name: c.proposed_by_name })}</span>;
}

function ChangeLines({ c }: { c: Change }) {
  return (
    <div>
      {FIELDS.filter((f) => c.before[f] !== c.after[f]).map((f) => (
        <div key={f}>{LABEL[f]()}: {show(f, c.before[f])} → <b>{show(f, c.after[f])}</b></div>
      ))}
    </div>
  );
}

function EditModal({ o, stationId, name, onClose, onDone }: { o: Overview; stationId: number | null; name: string; onClose: () => void; onDone: () => void }) {
  const current: Values = stationId ? o.stations.find((s) => s.station_id === stationId)!.overrides : o.network;
  const toInput = (f: Field, v: number | boolean | null | undefined) =>
    v == null ? '' : f === 'enabled' ? (v ? 'on' : 'off') : MONEY.includes(f) ? String((v as number) / 100) : String(v);
  const [form, setForm] = useState<Record<Field, string>>(() => Object.fromEntries(FIELDS.map((f) => [f, toInput(f, current[f])])) as Record<Field, string>);
  const [reason, setReason] = useState('');
  const { busy, run } = useAction();
  const toast = useToast();
  const net = o.network;
  const keyOf: Record<Field, string> = { enabled: 'enabled', per_sale_minor: 'perSale', per_driver_minor: 'perDriver', per_driver_sales: 'perDriverSales', terminal_minor: 'terminal', pack_hours: 'packHours' };
  const save = async () => {
    const values: Record<string, unknown> = {};
    for (const f of FIELDS) {
      if (form[f] === toInput(f, current[f])) continue;
      const raw = form[f].trim();
      values[keyOf[f]] = raw === '' ? null : f === 'enabled' ? raw === 'on' : Number(raw.replace(',', '.'));
    }
    const res = await run<Change>(() => d.post('/api/offline-limits/changes', { stationId, values, reason: reason.trim() }));
    if (res) {
      // The server decides: lower applies now, higher waits.
      toast.ok(res.status === 'applied' ? t('New limits apply now') : t('Sent to a second person for approval'));
      onDone();
    }
  };
  return (
    <Modal title={t('Offline limits · {name}', { name })} onClose={onClose}>
      <div className="stack">
        {stationId && <p className="small muted">{t('Leave a field empty to use the network limit.')}</p>}
        <label>{LABEL.enabled()}
          <select value={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.value })}>
            {stationId && <option value="">{t('As the network')} ({show('enabled', net.enabled)})</option>}
            <option value="on">{t('On')}</option><option value="off">{t('Off')}</option>
          </select></label>
        {FIELDS.filter((f) => f !== 'enabled').map((f) => (
          <label key={f}>{LABEL[f]()}{MONEY.includes(f) ? ' (HTG)' : f === 'pack_hours' ? ` (${t('hours')})` : ''}
            <input inputMode="decimal" value={form[f]} placeholder={stationId ? `${t('As the network')}: ${show(f, net[f])}` : ''}
              onChange={(e) => setForm({ ...form, [f]: e.target.value })} /></label>
        ))}
        <label>{t('Why are the limits changing?')}<input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t('For example: pilot review, fraud at this station, poor connection')} /></label>
        <p className="small muted">{t('Lower limits apply as soon as you save. Higher limits, or turning offline back on, wait for another person to approve.')}</p>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="secondary" onClick={onClose}>{t('Cancel')}</button>
          <button disabled={busy || reason.trim().length < 5} onClick={save}>{t('Save')}</button>
        </div>
      </div>
    </Modal>
  );
}
