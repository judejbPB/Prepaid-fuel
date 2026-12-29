// Station settlement (distributor): what each station is owed for the fuel drivers redeemed there. Treasury
// prepares a settlement up to a date; fuelings under review are held back until they are cleared. A held
// fueling can be included on purpose with a note, and the approver sees it flagged. A second person approves,
// and treasury records the payment reference. Nothing here posts to the ledger.
import { useState } from 'react';
import { api, cap, date, money, when } from '../api';
import { Empty, Kpi, Modal, PageHead, useAction, useLoad, useMe } from '../ui';
import { t } from '../i18n';
import { haitiDay } from '../station-offline';

const d = api('distributor');

type Item = {
  id?: number; kind: 'sale' | 'reversal'; redemption_id: number; amount_minor: number; status: 'included' | 'held';
  hold_reason: string | null; hold_label: string | null; override: boolean | number; code: string; completed_at: string;
  employee_name: string | null; company_name: string | null; grade: string; offline: number;
};
type Totals = { gross_minor: number; reversals_minor: number; net_minor: number; sales_count: number; held_count: number; held_minor: number };
type Settlement = Totals & {
  id: number; station_id: number; station_name: string; period_end: string; status: 'prepared' | 'approved' | 'paid' | 'cancelled';
  override_note: string | null; overrides?: number;
  prepared_by: number; prepared_by_name: string; prepared_at: string;
  approved_by: number | null; approved_by_name: string | null; approved_at: string | null;
  paid_by_name: string | null; paid_at: string | null; payment_reference: string | null;
  cancelled_by_name?: string | null; cancel_reason: string | null; items?: Item[];
};
type OverviewRow = {
  station_id: number; station_name: string; station_status: string; unsettled_minor: number; unsettled_count: number;
  held_minor: number; held_count: number; prepared_id: number | null;
  last_settlement: { id: number; period_end: string; status: string; net_minor: number } | null;
};

const BADGE: Record<string, [string, string]> = {
  prepared: ['warn', t('Waiting for approval')],
  approved: ['info', t('Approved, not paid')],
  paid: ['ok', t('Paid')],
  cancelled: ['', t('Cancelled')],
};
const fuelings = (n: number) => (n === 1 ? t('1 fueling') : t('{n} fuelings', { n }));
const StatusBadge = ({ s }: { s: string }) => <span className={`badge ${BADGE[s]?.[0] ?? ''}`}>{BADGE[s]?.[1] ?? cap(s)}</span>;

export function SettlementPage() {
  const me = useMe();
  const overview = useLoad<OverviewRow[]>(() => d.get('/api/settlements/overview'), []);
  const list = useLoad<Settlement[]>(() => d.get('/api/settlements'), []);
  const [prepareFor, setPrepareFor] = useState<OverviewRow | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const reload = () => { overview.reload(); list.reload(); };
  const canPrepare = me.role === 'dist_treasury' || me.role === 'dist_admin';

  const rows = overview.data ?? [];
  const owed = rows.reduce((s, r) => s + r.unsettled_minor, 0);
  const held = rows.reduce((s, r) => s + r.held_minor, 0);
  const waiting = (list.data ?? []).filter((s) => s.status === 'prepared').length;
  const unpaid = (list.data ?? []).filter((s) => s.status === 'approved').reduce((s, x) => s + x.net_minor, 0);

  return (
    <>
      <PageHead eyebrow={t('Controls')} title={t('Station settlement')} />
      <p className="muted small" style={{ marginTop: -8 }}>
        {t('What each station is owed for fuel redeemed there. Fuelings with an open dispute or offline review, or on a shift not yet reconciled, are held back until they are cleared. A second person approves every settlement.')}
      </p>
      <div className="grid g4">
        <Kpi label={t('Ready to settle')} value={money(owed)} sub={t('up to today, all stations')} />
        <Kpi label={t('Held back')} value={money(held)} sub={t('under review')} bad={held > 0} />
        <Kpi label={t('Waiting for approval')} value={waiting} />
        <Kpi label={t('Approved, not paid')} value={money(unpaid)} />
      </div>

      <div className="card white table-wrap">
        <h3>{t('By station')}</h3>
        <table>
          <thead><tr><th>{t('Station')}</th><th className="r">{t('Ready to settle')}</th><th className="r">{t('Held back')}</th><th>{t('Last settlement')}</th><th></th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.station_id}>
                <td><b>{r.station_name}</b></td>
                <td className="r num">{money(r.unsettled_minor)}<div className="small muted">{fuelings(r.unsettled_count)}</div></td>
                <td className="r num">{r.held_count ? <>{money(r.held_minor)}<div className="small muted">{fuelings(r.held_count)}</div></> : '—'}</td>
                <td className="small">{r.last_settlement ? <>{t('Up to {date}', { date: date(r.last_settlement.period_end) })} · <StatusBadge s={r.last_settlement.status} /></> : t('Never settled')}</td>
                <td className="r">
                  {r.prepared_id
                    ? <button className="sm secondary" onClick={() => setOpen(r.prepared_id)}>{t('Open settlement')}</button>
                    : canPrepare && (r.unsettled_count > 0 || r.held_count > 0) && <button className="sm" onClick={() => setPrepareFor(r)}>{t('Prepare')}</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {overview.data && !rows.length && <Empty>{t('No stations yet.')}</Empty>}
      </div>

      <div className="card white table-wrap">
        <h3>{t('Settlements')}</h3>
        <table>
          <thead><tr><th>#</th><th>{t('Station')}</th><th>{t('Up to')}</th><th className="r">{t('Net owed')}</th><th>{t('Status')}</th><th>{t('Prepared by')}</th><th></th></tr></thead>
          <tbody>
            {(list.data ?? []).map((s) => (
              <tr key={s.id} data-testid={`settlement-${s.id}`}>
                <td className="mono">{s.id}</td>
                <td>{s.station_name}</td>
                <td>{date(s.period_end)}</td>
                <td className="r num"><b>{money(s.net_minor)}</b><div className="small muted">{fuelings(s.sales_count)}</div></td>
                <td><StatusBadge s={s.status} />{!!s.overrides && <div style={{ marginTop: 4 }}><span className="badge bad">{t('{n} override(s)', { n: s.overrides })}</span></div>}</td>
                <td className="small">{s.prepared_by_name}<div className="muted">{when(s.prepared_at)}</div></td>
                <td className="r"><button className="sm secondary" onClick={() => setOpen(s.id)}>{t('Details')}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.data && !list.data.length && <Empty>{t('No settlements yet.')}</Empty>}
      </div>

      {prepareFor && <PrepareModal station={prepareFor} onClose={() => setPrepareFor(null)} onDone={(id) => { setPrepareFor(null); reload(); setOpen(id); }} />}
      {open && <SettlementModal id={open} onClose={() => setOpen(null)} onChanged={reload} />}
    </>
  );
}

function ItemsTable({ items, pick }: { items: Item[]; pick?: { chosen: number[]; toggle: (id: number) => void } }) {
  if (!items.length) return <Empty>{t('Nothing in this period.')}</Empty>;
  return (
    <div className="table-wrap" style={{ maxHeight: 320, overflowY: 'auto' }}>
      <table>
        <thead><tr>{pick && <th></th>}<th>{t('Fueling')}</th><th>{t('Driver')}</th><th className="r">{t('Amount')}</th><th>{t('Status')}</th></tr></thead>
        <tbody>
          {items.map((i, n) => {
            const held = i.status === 'held';
            const canPick = pick && i.kind === 'sale' && (held || i.override);
            return (
              <tr key={`${i.kind}-${i.redemption_id}-${n}`} style={held && !(pick?.chosen.includes(i.redemption_id)) ? { opacity: 0.7 } : undefined}>
                {pick && <td>{canPick && <input type="checkbox" aria-label={t('Include anyway')} checked={pick.chosen.includes(i.redemption_id)} onChange={() => pick.toggle(i.redemption_id)} />}</td>}
                <td className="mono small">{i.code}{!!i.offline && <span className="badge" style={{ marginLeft: 4 }}>{t('Offline')}</span>}<div className="muted">{when(i.completed_at)}</div></td>
                <td className="small">{i.employee_name ?? '—'}<div className="muted">{i.company_name}</div></td>
                <td className="r num">{i.kind === 'reversal' ? <span title={t('Refund')}>{money(i.amount_minor)}</span> : money(i.amount_minor)}
                  {i.kind === 'reversal' && <div className="small muted">{t('Refund')}</div>}</td>
                <td className="small">
                  {i.override ? <span className="badge bad">{t('Override')}</span> : held ? <span className="badge warn">{t('Held')}</span> : <span className="badge ok">{t('Included')}</span>}
                  {i.hold_label && <div className="muted">{t(i.hold_label)}</div>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function PrepareModal({ station, onClose, onDone }: { station: OverviewRow; onClose: () => void; onDone: (id: number) => void }) {
  const [periodEnd, setPeriodEnd] = useState(haitiDay());
  const preview = useLoad<Totals & { items: Item[] }>(
    () => d.get(`/api/settlements/preview?stationId=${station.station_id}&periodEnd=${periodEnd}`), [periodEnd],
  );
  const [chosen, setChosen] = useState<number[]>([]);
  const [note, setNote] = useState('');
  const { busy, run } = useAction();
  const toggle = (id: number) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));
  const items = preview.data?.items ?? [];
  const extra = items.filter((i) => chosen.includes(i.redemption_id)).reduce((s, i) => s + i.amount_minor, 0);
  const net = (preview.data?.net_minor ?? 0) + extra;
  const save = async () => {
    const s = await run<Settlement>(
      () => d.post('/api/settlements', { stationId: station.station_id, periodEnd, overrides: chosen, overrideNote: chosen.length ? note.trim() : undefined }),
      t('Settlement prepared. Another person must approve it.'),
    );
    if (s) onDone(s.id);
  };
  return (
    <Modal title={t('Prepare settlement · {name}', { name: station.station_name })} onClose={onClose}>
      <div className="stack">
        <label>{t('Fuelings up to and including')}<input type="date" value={periodEnd} max={haitiDay()} onChange={(e) => { setPeriodEnd(e.target.value); setChosen([]); }} /></label>
        {preview.data && (
          <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
            <div><div className="small muted">{t('Net owed')}</div><b className="num" data-testid="settlement-net">{money(net)}</b></div>
            <div><div className="small muted">{t('Refunds deducted')}</div><span className="num">{money(preview.data.reversals_minor)}</span></div>
            <div><div className="small muted">{t('Held back')}</div><span className="num">{fuelings(preview.data.held_count - chosen.length)}</span></div>
          </div>
        )}
        <ItemsTable items={items} pick={{ chosen, toggle }} />
        {items.some((i) => i.status === 'held') && (
          <p className="small muted">{t('Held fuelings wait for the next settlement once cleared. Tick one only to include it anyway: you must say why, and the approver sees it flagged.')}</p>
        )}
        {chosen.length > 0 && (
          <label>{t('Why are held fuelings included?')}<input value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('For example: manager recounted the till, variance explained')} /></label>
        )}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="secondary" onClick={onClose}>{t('Cancel')}</button>
          <button disabled={busy || !preview.data || (chosen.length > 0 && note.trim().length < 5) || !items.some((i) => i.status === 'included' || chosen.includes(i.redemption_id))} onClick={save}>
            {t('Prepare settlement')}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function SettlementModal({ id, onClose, onChanged }: { id: number; onClose: () => void; onChanged: () => void }) {
  const me = useMe();
  const s = useLoad<Settlement>(() => d.get(`/api/settlements/${id}`), [id]);
  const [reference, setReference] = useState('');
  const [reason, setReason] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const { busy, run } = useAction();
  const act = async (path: string, payload: object | undefined, ok: string) => {
    if (await run(() => d.post(`/api/settlements/${id}/${path}`, payload), ok)) { s.reload(); onChanged(); setCancelling(false); }
  };
  if (!s.data) return null;
  const x = s.data;
  const approver = me.role === 'dist_approver' || me.role === 'dist_admin';
  const treasury = me.role === 'dist_treasury' || me.role === 'dist_admin';
  const included = (x.items ?? []).filter((i) => i.status === 'included');
  const held = (x.items ?? []).filter((i) => i.status === 'held');
  return (
    <Modal title={t('Settlement #{id} · {name}', { id: x.id, name: x.station_name })} onClose={onClose}>
      <div className="stack">
        <div className="row" style={{ gap: 16, flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <div><div className="small muted">{t('Up to')}</div>{date(x.period_end)}</div>
          <div><div className="small muted">{t('Fuel sold')}</div><span className="num">{money(x.gross_minor)}</span></div>
          <div><div className="small muted">{t('Refunds deducted')}</div><span className="num">{money(x.reversals_minor)}</span></div>
          <div><div className="small muted">{t('Net owed')}</div><b className="num">{money(x.net_minor)}</b></div>
          <div><StatusBadge s={x.status} /></div>
        </div>
        <div className="small">
          <div>{t('Prepared by {name}, {time}', { name: x.prepared_by_name, time: when(x.prepared_at) })}</div>
          {x.approved_by_name && <div>{t('Approved by {name}, {time}', { name: x.approved_by_name, time: when(x.approved_at) })}</div>}
          {x.paid_by_name && <div>{t('Paid by {name}, {time} · reference {ref}', { name: x.paid_by_name, time: when(x.paid_at), ref: x.payment_reference ?? '' })}</div>}
          {x.cancel_reason && <div>{t('Cancelled by {name}: {reason}', { name: x.cancelled_by_name ?? '', reason: x.cancel_reason })}</div>}
        </div>
        {x.override_note && (
          <div className="card" style={{ borderColor: 'var(--bad, #c33)' }}>
            <b>{t('Held fuelings included on purpose')}</b>
            <div className="small">{x.override_note}</div>
          </div>
        )}
        <h3>{t('Included')}</h3>
        <ItemsTable items={included} />
        {held.length > 0 && <><h3>{t('Held back for a later settlement')}</h3><ItemsTable items={held} /></>}

        {x.status === 'prepared' && approver && x.prepared_by !== me.userId && (
          <p className="small muted">{t('Approving confirms the station is owed {amount}. Treasury then records the payment.', { amount: money(x.net_minor) })}</p>
        )}
        {x.status === 'prepared' && x.prepared_by === me.userId && (
          <p className="small muted">{t('You prepared this settlement, so another person must approve it.')}</p>
        )}
        {x.status === 'approved' && treasury && x.approved_by !== me.userId && (
          <label>{t('Payment reference (bank transfer or cheque)')}<input value={reference} onChange={(e) => setReference(e.target.value)} /></label>
        )}
        {cancelling && <label>{t('Reason')}<input value={reason} onChange={(e) => setReason(e.target.value)} /></label>}
        <div className="row" style={{ justifyContent: 'flex-end', flexWrap: 'wrap', gap: 6 }}>
          {(x.status === 'prepared' || x.status === 'approved') && (
            cancelling
              ? <button className="danger" disabled={busy || reason.trim().length < 3} onClick={() => act('cancel', { reason: reason.trim() }, t('Settlement cancelled'))}>{t('Cancel settlement')}</button>
              : <button className="secondary" onClick={() => setCancelling(true)}>{t('Cancel settlement')}</button>
          )}
          {x.status === 'prepared' && approver && x.prepared_by !== me.userId && (
            <button disabled={busy} onClick={() => act('approve', undefined, t('Settlement approved'))}>{t('Approve')}</button>
          )}
          {x.status === 'approved' && treasury && x.approved_by !== me.userId && (
            <button disabled={busy || reference.trim().length < 3} onClick={() => act('pay', { reference: reference.trim() }, t('Payment recorded'))}>{t('Record payment')}</button>
          )}
        </div>
      </div>
    </Modal>
  );
}
