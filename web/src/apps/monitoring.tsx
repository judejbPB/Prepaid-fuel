// Console monitoring (distributor): every fueling with its integrity checks, each station terminal's health
// (last contact, sales still queued offline, its offline pack), the drivers' phones, and a receipt check.
// Read-only; the server returns issues as codes and numbers, worded here.
import { Fragment, useState } from 'react';
import { api, cap, gal, money, when } from '../api';
import { Empty, Kpi, PageHead, Status, useAction, useLoad } from '../ui';
import { t } from '../i18n';
import { haitiDay } from '../station-offline';

const d = api('distributor');

type Check = { code: string; [k: string]: any };
type Tx = {
  id: number; code: string; status: string; grade: string; pump: number; offline: number; vehicle_plate: string | null; vehicle_desc?: string | null;
  approved_minor: number | null; charged_minor: number | null; dispensed_mgal: number | null; price_minor: number | null; currency: string | null;
  created_at: string; approved_at: string | null; completed_at: string | null; synced_at: string | null;
  station_name: string; company_name: string | null; employee_name: string | null; attendant_name: string; terminal_label: string;
  open_disputes: number; settlement_status: string | null; phone_approved: boolean; checks: Check[]; mismatch: boolean;
};
type TxPage = { total: number; completed: number; charged_minor: number; offline: number; mismatches: number; attention: number; rows: Tx[]; truncated: boolean };

/** One sentence per check, in the viewer's language. */
export function checkText(c: Check): string {
  switch (c.code) {
    case 'no_ledger': return t('No ledger entry for this fueling');
    case 'ledger_differs': return t('Ledger shows {ledger}, receipt shows {charged}', { ledger: money(c.ledger_minor), charged: money(c.charged_minor) });
    case 'price_math': return t('Gallons × price is {expected}, receipt shows {charged}', { expected: money(c.expected_minor), charged: money(c.charged_minor) });
    case 'over_approved': return t('Charged {charged}, driver approved {approved}', { charged: money(c.charged_minor), approved: money(c.approved_minor) });
    case 'no_phone_approval': return t('No phone approval on record');
    case 'stuck': return t('Approved {n} min ago and never completed', { n: c.minutes });
    case 'late_sync': return t('Offline sale synced {n} h after it happened', { n: c.hours });
    default: return c.code;
  }
}

function terminalIssue(i: Check): string {
  switch (i.code) {
    case 'frozen': return t('Frozen');
    case 'never_seen': return t('Never connected');
    case 'silent': return i.shift_open ? t('No contact for {n} min, shift open', { n: i.minutes }) : t('No contact for {n} min', { n: i.minutes });
    case 'queued': return i.oldest_hours ? t('{n} offline sale(s) not synced ({amount}), oldest {h} h', { n: i.count, amount: money(i.minor), h: i.oldest_hours })
      : t('{n} offline sale(s) not synced ({amount})', { n: i.count, amount: money(i.minor) });
    case 'pack_expired': return t('Offline pack expired {n} h ago', { n: i.hours });
    case 'rejected_sales': return t('{n} offline sale(s) rejected this week', { n: i.count });
    default: return i.code;
  }
}

function phoneIssue(i: Check): string {
  switch (i.code) {
    case 'no_phone': return t('No phone set up');
    case 'changed_often': return t('Phone changed {n} times in 30 days', { n: i.count });
    case 'pin_locked': return t('Locked after wrong PINs');
    case 'not_used': return i.days ? t('Not used for {n} days', { n: i.days }) : t('Never used since set-up');
    default: return i.code;
  }
}

const HEALTH: Record<string, [string, string]> = { ok: ['ok', t('Healthy')], warn: ['warn', t('Check')], bad: ['bad', t('Act now')] };

export function MonitoringPage() {
  const [tab, setTab] = useState<'tx' | 'terminals' | 'phones' | 'receipt'>('tx');
  const s = useLoad<any>(() => d.get('/api/monitor/summary'), [], 60_000);
  const k = s.data;
  return (
    <>
      <PageHead eyebrow={t('Controls')} title={t('Monitoring')} />
      {k && (
        <div className="grid g4">
          <Kpi label={t('Fuelings today')} value={k.today.count} sub={`${money(k.today.charged_minor)} · ${t('{n} offline', { n: k.today.offline })}`} />
          <Kpi label={t('Record mismatches')} value={k.mismatches_30d} sub={t('last 30 days · {n} to check', { n: k.attention_30d })} bad={k.mismatches_30d > 0} />
          <Kpi label={t('Terminals needing action')} value={k.terminals.bad} sub={t('{n} to check · {q} sales queued offline', { n: k.terminals.warn, q: k.terminals.queued })} bad={k.terminals.bad > 0} />
          <Kpi label={t('Drivers without a phone')} value={k.phones.without} sub={t('{n} phones flagged', { n: k.phones.flagged })} />
        </div>
      )}
      <div className="seg" style={{ margin: '12px 0', maxWidth: 720 }} role="tablist">
        {([['tx', t('Transactions')], ['terminals', t('Terminals')], ['phones', t('Driver phones')], ['receipt', t('Check a receipt')]] as const).map(([key, label]) => (
          <button key={key} role="tab" aria-selected={tab === key} className={tab === key ? 'on' : ''} onClick={() => setTab(key)}>{label}</button>
        ))}
      </div>
      {tab === 'tx' && <Transactions />}
      {tab === 'terminals' && <Terminals />}
      {tab === 'phones' && <Phones />}
      {tab === 'receipt' && <ReceiptCheck />}
    </>
  );
}

function Transactions() {
  const today = haitiDay();
  const [f, setF] = useState({ from: haitiDay(new Date(Date.now() - 6 * 86_400_000)), to: today, status: '', offline: '', flagged: '', q: '', stationId: '' });
  const stations = useLoad<any[]>(() => d.get('/api/stations'), []);
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v !== '') as [string, string][]).toString();
  const page = useLoad<TxPage>(() => d.get(`/api/monitor/transactions?${qs}`), [qs], 30_000);
  const [open, setOpen] = useState<number | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const p = page.data;
  return (
    <div className="card white table-wrap">
      <div className="row" style={{ flexWrap: 'wrap', gap: 8, marginBottom: 12, alignItems: 'flex-end' }}>
        <label style={{ flex: '0 1 150px' }}>{t('From')}<input type="date" value={f.from} max={today} onChange={set('from')} /></label>
        <label style={{ flex: '0 1 150px' }}>{t('To')}<input type="date" value={f.to} max={today} onChange={set('to')} /></label>
        <label style={{ flex: '0 1 170px' }}>{t('Station')}
          <select value={f.stationId} onChange={set('stationId')}><option value="">{t('All stations')}</option>
            {(stations.data ?? []).map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}</select></label>
        <label style={{ flex: '0 1 150px' }}>{t('Status')}
          <select value={f.status} onChange={set('status')}><option value="">{t('Any')}</option>
            {['completed', 'approved', 'pending', 'cancelled', 'expired'].map((x) => <option key={x} value={x}>{cap(x)}</option>)}</select></label>
        <label style={{ flex: '0 1 140px' }}>{t('Mode')}
          <select value={f.offline} onChange={set('offline')}><option value="">{t('Any')}</option><option value="false">{t('Online')}</option><option value="true">{t('Offline')}</option></select></label>
        <label style={{ flex: '0 1 170px' }}>{t('Checks')}
          <select value={f.flagged} onChange={set('flagged')}><option value="">{t('All fuelings')}</option><option value="mismatch">{t('Mismatches only')}</option><option value="attention">{t('Anything to check')}</option></select></label>
        <label style={{ flex: '1 1 200px' }}>{t('Search')}<input placeholder={t('Code, driver, plate or company')} value={f.q} onChange={set('q')} /></label>
      </div>
      {p && (
        <p className="small muted" data-testid="tx-summary">
          {t('{n} fuelings · {done} completed · {amount} · {off} offline', { n: p.total, done: p.completed, amount: money(p.charged_minor), off: p.offline })}
          {p.mismatches > 0 && <> · <b className="bad">{t('{n} mismatch(es)', { n: p.mismatches })}</b></>}
          {p.attention > 0 && <> · {t('{n} to check', { n: p.attention })}</>}
          {p.truncated && <> · {t('showing the latest 500')}</>}
        </p>
      )}
      <table>
        <thead><tr><th>{t('When')}</th><th>{t('Code')}</th><th>{t('Station')}</th><th>{t('Driver')}</th><th className="r">{t('Amount')}</th><th>{t('Status')}</th><th>{t('Checks')}</th></tr></thead>
        <tbody>
          {(p?.rows ?? []).map((r) => (
            <Fragment key={r.id}>
              <tr data-testid={`tx-${r.code}`} onClick={() => setOpen(open === r.id ? null : r.id)} style={{ cursor: 'pointer' }}>
                <td className="small">{when(r.completed_at ?? r.created_at)}</td>
                <td className="mono small">{r.code}{!!r.offline && <div><span className="badge">{t('Offline')}</span></div>}</td>
                <td className="small">{r.station_name}<div className="muted">{t('Pump {n}', { n: r.pump })} · {r.attendant_name}</div></td>
                <td className="small">{r.employee_name ?? '—'}<div className="muted">{r.company_name}{r.vehicle_plate ? ` · ${r.vehicle_plate}` : ''}</div></td>
                <td className="r num">{money(r.charged_minor ?? r.approved_minor, r.currency ?? 'HTG')}{r.dispensed_mgal != null && <div className="small muted">{gal(r.dispensed_mgal, 2)} gal {cap(r.grade)}</div>}</td>
                <td><Status s={r.status} />{r.open_disputes > 0 && <div style={{ marginTop: 4 }}><span className="badge warn">{t('Disputed')}</span></div>}
                  {(r.settlement_status === 'approved' || r.settlement_status === 'paid') && <div style={{ marginTop: 4 }}><span className="badge ok">{t('Reconciled')}</span></div>}</td>
                <td className="small">{r.checks.length === 0 ? <span className="badge ok">{t('OK')}</span>
                  : <span className={`badge ${r.mismatch ? 'bad' : 'warn'}`}>{r.mismatch ? t('Mismatch') : t('Check')}</span>}</td>
              </tr>
              {open === r.id && (
                <tr><td colSpan={7} style={{ background: 'var(--card)' }}>
                  <div className="small stack" style={{ gap: 4 }}>
                    {r.checks.map((c, i) => <div key={i} className={r.mismatch ? 'bad' : ''}>• {checkText(c)}</div>)}
                    <div className="muted">
                      {t('Requested {time}', { time: when(r.created_at) })}
                      {r.approved_at && <> · {t('Approved on the phone {time}', { time: when(r.approved_at) })}</>}
                      {r.synced_at && <> · {t('Synced {time}', { time: when(r.synced_at) })}</>}
                      {' · '}{r.terminal_label}{r.price_minor ? ` · ${money(r.price_minor, r.currency ?? 'HTG')}/gal` : ''}
                      {' · '}{r.phone_approved ? t('Signed by the driver’s phone') : t('No phone signature')}
                    </div>
                  </div>
                </td></tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
      {p && !p.rows.length && <Empty>{t('No fuelings match.')}</Empty>}
    </div>
  );
}

function Terminals() {
  const list = useLoad<any[]>(() => d.get('/api/monitor/terminals'), [], 30_000);
  return (
    <div className="card white table-wrap">
      <p className="small muted">{t('Terminals report every minute while online. One that goes quiet during a shift, or with sales still saved offline, needs a call to the station.')}</p>
      <table>
        <thead><tr><th>{t('Station')}</th><th>{t('Health')}</th><th>{t('Last contact')}</th><th>{t('Shift')}</th><th>{t('Offline pack')}</th><th>{t('Last sync')}</th></tr></thead>
        <tbody>
          {(list.data ?? []).map((tm) => (
            <tr key={tm.id} data-testid={`terminal-${tm.id}`}>
              <td><b>{tm.station_name}</b><div className="small muted">{tm.label}{!tm.activated && ` · ${t('not activated')}`}</div></td>
              <td><span className={`badge ${HEALTH[tm.health][0]}`}>{HEALTH[tm.health][1]}</span>
                {tm.issues.map((i: Check, n: number) => <div key={n} className="small" style={{ marginTop: 4 }}>{terminalIssue(i)}</div>)}</td>
              <td className="small">{tm.heartbeat_at ? when(tm.heartbeat_at) : '—'}</td>
              <td className="small">{tm.shift_id ? <>{tm.attendant_name}<div className="muted">{t('since {time}', { time: when(tm.shift_opened_at) })}</div></> : t('No shift open')}</td>
              <td className="small">{tm.pack_valid_until ? t('valid until {time}', { time: when(tm.pack_valid_until) }) : '—'}</td>
              <td className="small">{when(tm.last_sync_at)}<div className="muted">{t('{n} offline sales this week', { n: tm.offline_7d })}</div></td>
            </tr>
          ))}
        </tbody>
      </table>
      {list.data && !list.data.length && <Empty>{t('No terminals yet.')}</Empty>}
    </div>
  );
}

function Phones() {
  const list = useLoad<any[]>(() => d.get('/api/monitor/phones'), []);
  const [only, setOnly] = useState(true);
  const rows = (list.data ?? []).filter((p) => !only || p.issues.length);
  return (
    <div className="card white table-wrap">
      <label className="row small" style={{ gap: 6, marginBottom: 8 }}>
        <input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} style={{ width: 'auto' }} />{t('Only drivers needing a look')}
      </label>
      <p className="small muted">{t('Each phone holds its own signing key. A phone changed several times in a month can mean a shared or stolen wallet: the company approver can reset it from the employee list.')}</p>
      <table>
        <thead><tr><th>{t('Driver')}</th><th>{t('Phone')}</th><th>{t('Last approval')}</th><th className="r">{t('Approvals (30 days)')}</th><th>{t('Last opened the app')}</th><th>{t('Checks')}</th></tr></thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.employee_id}>
              <td><b>{p.name}</b><div className="small muted">{p.company_name} · {p.phone}</div></td>
              <td className="small">{p.has_phone ? t('Set up {time}', { time: when(p.enrolled_at) }) : '—'}{p.revoked_total > 0 && <div className="muted">{t('{n} earlier phone(s)', { n: p.revoked_total })}</div>}</td>
              <td className="small">{when(p.last_approval_at)}</td>
              <td className="r num">{p.approvals_30d}</td>
              <td className="small">{when(p.last_open_at)}</td>
              <td className="small">{p.issues.length === 0 ? <span className="badge ok">{t('OK')}</span>
                : p.issues.map((i: Check, n: number) => <div key={n}><span className={`badge ${i.code === 'changed_often' || i.code === 'pin_locked' ? 'bad' : 'warn'}`}>{phoneIssue(i)}</span></div>)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {list.data && !rows.length && <Empty>{only ? t('Every driver’s phone looks fine.') : t('No drivers yet.')}</Empty>}
    </div>
  );
}

function ReceiptCheck() {
  const [code, setCode] = useState('');
  const [amount, setAmount] = useState('');
  const [gallons, setGallons] = useState('');
  const [out, setOut] = useState<any>(null);
  const { busy, run } = useAction();
  const num = (v: string) => (v.trim() === '' ? undefined : Number(v.replace(',', '.')));
  const check = async () => {
    const res = await run(() => d.post('/api/monitor/receipt-check', { code: code.trim(), amount: num(amount), gallons: num(gallons) }));
    if (res) setOut(res);
  };
  const r = out?.redemption as Tx | undefined;
  return (
    <div className="card white" style={{ maxWidth: 720 }}>
      <p className="small muted">{t('Compare a receipt someone shows you (the driver’s phone, a station slip, a photo) with the record. Enter the receipt code, and the amount and gallons printed on it if you have them.')}</p>
      <div className="row" style={{ flexWrap: 'wrap', gap: 8, alignItems: 'flex-end' }}>
        <label style={{ flex: '1 1 200px' }}>{t('Receipt code')}<input className="mono" value={code} onChange={(e) => setCode(e.target.value)} /></label>
        <label style={{ flex: '0 1 150px' }}>{t('Amount shown (HTG)')}<input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
        <label style={{ flex: '0 1 130px' }}>{t('Gallons shown')}<input inputMode="decimal" value={gallons} onChange={(e) => setGallons(e.target.value)} /></label>
        <button disabled={busy || code.trim().length < 4} onClick={check}>{t('Check')}</button>
      </div>
      {out && !out.found && (
        <div className="banner" style={{ marginTop: 12 }} data-testid="receipt-verdict">
          <b>{t('No fueling with code {code}.', { code: out.code })}</b> {t('This receipt is not on record. Treat it as not genuine until the station explains it.')}
        </div>
      )}
      {out?.found && r && (
        <div className="stack" style={{ marginTop: 12 }}>
          <div data-testid="receipt-verdict">
            {out.verdict === 'match' && <span className="badge ok">{t('Matches the record')}</span>}
            {out.verdict === 'mismatch' && <span className="badge bad">{t('Does not match the record')}</span>}
            {out.verdict === 'not_completed' && <span className="badge warn">{t('This fueling was not completed')}</span>}
          </div>
          {out.compare.map((c: any) => (
            <div key={c.field} className={`small ${c.match ? '' : 'bad'}`}>
              {c.field === 'amount'
                ? t('Amount: receipt shows {shown}, record shows {recorded}', { shown: money(c.shown), recorded: c.recorded == null ? '—' : money(c.recorded) })
                : t('Gallons: receipt shows {shown}, record shows {recorded}', { shown: gal(c.shown, 2), recorded: c.recorded == null ? '—' : gal(c.recorded, 2) })}
              {' '}{c.match ? '✓' : '✗'}
            </div>
          ))}
          {r.checks.map((c, i) => <div key={i} className="small bad">• {checkText(c)}</div>)}
          <div className="kv"><span>{t('Station')}</span><b>{r.station_name} · {t('Pump {n}', { n: r.pump })}</b></div>
          <div className="kv"><span>{t('Driver')}</span><b>{r.employee_name ?? '—'} · {r.company_name}{r.vehicle_plate ? ` · ${r.vehicle_plate}` : ''}</b></div>
          {r.vehicle_desc && <div className="kv"><span>{t('Vehicle')}</span><b>{r.vehicle_desc}</b></div>}
          <div className="kv"><span>{t('Fuel')}</span><b>{r.dispensed_mgal != null ? `${gal(r.dispensed_mgal, 2)} gal ` : ''}{cap(r.grade)}{r.price_minor ? ` · ${money(r.price_minor)}/gal` : ''}</b></div>
          <div className="kv"><span>{t('Amount')}</span><b>{money(r.charged_minor ?? r.approved_minor)}</b></div>
          <div className="kv"><span>{t('When')}</span><b>{when(r.completed_at ?? r.created_at)}{r.offline ? ` · ${t('Offline')}` : ''}</b></div>
          <div className="kv"><span>{t('Attendant')}</span><b>{r.attendant_name}</b></div>
          <div className="kv"><span>{t('Phone approval')}</span><b>{r.phone_approved ? t('Signed by the driver’s phone') : t('No phone signature')}</b></div>
          <div className="kv"><span>{t('Station record')}</span><b>{r.settlement_status === 'approved' || r.settlement_status === 'paid' ? t('Reconciled') : t('Recorded, not reconciled yet')}</b></div>
        </div>
      )}
    </div>
  );
}
