// Station manager: dashboard first, with drill-downs to today's fuelings (by fuel or company), shifts and each fueling.
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, cap, gal, money, when, FUELS } from '../api';
import { t } from '../i18n';
import { Empty, Kpi, PageHead, Status, useLoad, useMe } from '../ui';
import { CorrectionBadge, CorrectionsPanel } from './corrections';
import { ExceptionsPanel } from './shared';
import { ReportsAssistant } from './assistant';
import { SalesCharts } from './sales-charts';

const s = api('station');

/** What a fueling finally counts for, after an applied correction (fuel that did not go in). */
const net = (r: any) => {
  const applied = r.correction?.status === 'applied';
  return { minor: (r.charged_minor ?? 0) - (applied ? r.correction.refund_minor ?? 0 : 0), mgal: applied ? r.correction.mgal_after : r.dispensed_mgal ?? 0 };
};

/** Share of the current month already gone (local time), to read "% of target" fairly. */
const monthGone = () => {
  const n = new Date();
  return Math.round(((n.getDate() - 1 + n.getHours() / 24) / new Date(n.getFullYear(), n.getMonth() + 1, 0).getDate()) * 100);
};

/** Counts waiting on the manager, by page, for the menu badges. */
export const managerBadges = (stationId: number) => async (): Promise<Record<string, number>> => {
  const a = (await s.get(`/api/stations/${stationId}/overview`)).attention;
  return { '/station/shifts': a.shifts };
};

export function ManagerDashboard({ data, shifts }: { data: any; shifts: any[] | undefined }) {
  const me = useMe();
  const navigate = useNavigate();
  if (!data) return null;
  const d = data.today;
  const a = data.attention;
  const todo = ([
    [a.corrections, t('fuel correction(s) to approve'), '#corrections'],
    [a.shifts, t('closed shift(s) not yet reconciled by Bandari'), '/station/shifts?status=review'],
    [a.exceptions, t('open exception(s)'), '#exceptions'],
    [a.terminals, t('station terminal(s) not reporting'), '#terminal'],
  ] as [number, string, string][]).filter(([n]) => n > 0);
  const go = (to: string) => (to.startsWith('#') ? document.getElementById(to.slice(1))?.scrollIntoView({ behavior: 'smooth' }) : navigate(to));
  return (
    <>
      <PageHead eyebrow={t('Station manager · {station}', { station: me.station?.name ?? '' })} title={t('Today at your station')} />
      <div className="grid g4">
        <Kpi to={`/station/fuelings?day=${d.day}`} label={t('Sales today')} value={money(d.minor)} sub={t('{n} fueling(s)', { n: d.count })} />
        {data.month.target_mgal
          ? <Kpi to="/station/performance" label={t('This month vs target')} value={`${Math.round((data.month.mgal / data.month.target_mgal) * 100)} %`}
              sub={t('{done} of {target} gal · {expected} % of the month gone', { done: gal(data.month.mgal, 0), target: gal(data.month.target_mgal, 0), expected: monthGone() })} />
          : <Kpi to={`/station/fuelings?day=${d.day}`} label={t('Gallons today')} value={`${gal(d.mgal, 1)} gal`} sub={t('paid from ALFA wallets')} />}
        <Kpi to="/station/shifts" label={t('Open shifts')} value={a.open_shifts} sub={t('on the terminal now')} />
        <Kpi to="/station/shifts?status=review" label={t('Awaiting Bandari')} value={a.shifts} sub={t('closed shifts not yet reconciled')} />
      </div>
      <div className="card white mt attention" data-testid="attention">
        <h2>{t('Needs attention')}</h2>
        {todo.length === 0 ? <p className="muted small">{t('Nothing is waiting on you.')}</p> : todo.map(([n, label, to]) => (
          <a key={label} href={to} onClick={(e) => { e.preventDefault(); go(to); }}><span className="n num">{n}</span><span className="grow">{label}</span><span className="muted">›</span></a>
        ))}
      </div>
      <SalesCharts surface="station" drill={{
        open: (f, x) => `/station/fuelings?${new URLSearchParams({ ...(f.grade ? { grade: f.grade } : {}), ...(f.companyId ? { companyId: String(f.companyId) } : {}), ...(x.days === 1 ? { day: x.to } : {}) })}`,
        point: (key, x, f) => `/station/fuelings?${new URLSearchParams({ day: x.by === 'hour' ? x.to : key, ...(f.grade ? { grade: f.grade } : {}), ...(f.companyId ? { companyId: String(f.companyId) } : {}) })}`,
      }} />
      <div className="grid g2 mt">
        <div className="card white" id="terminal">
          <h2>{t('Terminal')}</h2>
          {data.terminal ? <p>{data.terminal.label} <Status s={data.terminal.status} /> {data.terminal.activated ? <span className="small muted">· {t('device activated')}</span> : <span className="small muted">· {t('awaiting activation')}</span>}</p> : <Empty>{t('No terminal registered.')}</Empty>}
          <div className="row between mt"><h2>{t('Recent shifts')}</h2><Link to="/station/shifts" className="small">{t('All →')}</Link></div>
          <ShiftRows shifts={shifts?.slice(0, 6)} />
        </div>
        <div id="exceptions"><ExceptionsPanel surface="station" /></div>
      </div>
      <div className="mt" id="corrections"><CorrectionsPanel /></div>
      <div className="card white mt table-wrap">
        <div className="row between"><h2>{t('Recent redemptions')}</h2><Link to="/station/fuelings" className="small">{t('All →')}</Link></div>
        <FuelingRows rows={data.redemptions.slice(0, 10)} />
      </div>
      <div className="mt"><ReportsAssistant surface="station" embedded /></div>
    </>
  );
}

function ShiftRows({ shifts }: { shifts: any[] | undefined }) {
  const navigate = useNavigate();
  if (!shifts?.length) return <Empty>{t('No shifts yet.')}</Empty>;
  return (
    <table><tbody>
      {shifts.map((sh) => (
        <tr key={sh.id} className="drill" onClick={() => navigate(`/station/shifts/${sh.id}`)} data-testid="shift-row">
          <td>#{sh.id}</td><td>{sh.attendant_name}</td><td className="small">{when(sh.opened_at)}</td>
          <td className="r num small">{sh.variance_minor != null ? t('{amount} · {gallons} gal var.', { amount: money(sh.variance_minor), gallons: gal(sh.variance_mgal, 1) }) : ''}</td>
          <td className="r"><Status s={sh.status} /></td>
        </tr>
      ))}
    </tbody></table>
  );
}

function FuelingRows({ rows }: { rows: any[] }) {
  const navigate = useNavigate();
  if (!rows.length) return <Empty>{t('No fuelings match.')}</Empty>;
  return (
    <table>
      <thead><tr><th>{t('When')}</th><th>{t('Pump')}</th><th>{t('Fuel')}</th><th className="r">{t('Amount')}</th><th className="r">{t('Gallons')}</th><th>{t('Employee')}</th><th>{t('Company')}</th><th>{t('Status')}</th></tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id} className="drill" onClick={() => navigate(`/station/fuelings/${r.id}`)} data-testid="fueling-row">
            <td className="small">{when(r.created_at)}</td><td>{r.pump}</td><td>{cap(r.grade)}</td>
            <td className="r num">{r.charged_minor != null ? money(net(r).minor) : '—'}</td><td className="r num">{r.dispensed_mgal != null ? gal(net(r).mgal, 2) : '—'}</td>
            <td>{r.employee_name ?? '—'}</td><td>{r.company_name ?? '—'}</td><td><Status s={r.status} /> <CorrectionBadge c={r.correction} /></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Completed fuelings, filtered by day, fuel and company from the link (?day=&grade=&companyId=). */
export function FuelingsPage() {
  const me = useMe();
  const [params, setParams] = useSearchParams();
  const q = params.toString();
  const { data } = useLoad(() => s.get(`/api/stations/${me.stationId}/fuelings${q ? `?${q}` : ''}`), [q], 30000);
  const companies = useLoad(() => s.get(`/api/stations/${me.stationId}/fuelings`), []);
  const set = (k: string, v: string) => { const p = new URLSearchParams(params); if (v) p.set(k, v); else p.delete(k); setParams(p, { replace: true }); };
  const names = new Map<number, string>();
  for (const r of companies.data ?? []) if (r.company_id) names.set(r.company_id, r.company_name);
  const totals = (data ?? []).reduce((acc: any, r: any) => { const n = net(r); return { minor: acc.minor + n.minor, mgal: acc.mgal + n.mgal }; }, { minor: 0, mgal: 0 });
  return (
    <>
      <PageHead eyebrow={t('Activity')} title={t('Fuelings')} />
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        <input type="date" aria-label={t('Day')} value={params.get('day') ?? ''} onChange={(e) => set('day', e.target.value)} style={{ width: 'auto' }} data-testid="f-day" />
        <select aria-label={t('Fuel')} value={params.get('grade') ?? ''} onChange={(e) => set('grade', e.target.value)} style={{ width: 'auto' }} data-testid="f-grade">
          <option value="">{t('All fuels')}</option>
          {FUELS.map((g) => <option key={g} value={g}>{cap(g)}</option>)}
        </select>
        <select aria-label={t('Company')} value={params.get('companyId') ?? ''} onChange={(e) => set('companyId', e.target.value)} style={{ width: 'auto' }} data-testid="f-company">
          <option value="">{t('All companies')}</option>
          {[...names].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        {q && <button className="ghost sm" onClick={() => setParams({}, { replace: true })}>{t('Clear filters')}</button>}
      </div>
      {data && <p className="small muted" data-testid="f-total">{t('{n} fueling(s) · {amount} · {gallons} gal', { n: data.length, amount: money(totals.minor), gallons: gal(totals.mgal, 1) })}</p>}
      <div className="card white table-wrap">{data && <FuelingRows rows={data} />}</div>
    </>
  );
}

export function FuelingDetail() {
  const { id } = useParams();
  const { data: r } = useLoad(() => s.get(`/api/redemptions/${id}`), [id]);
  if (!r) return null;
  const n = net(r);
  return (
    <>
      <p className="small"><Link to="/station/fuelings">← {t('Fuelings')}</Link></p>
      <PageHead eyebrow={t('Fueling #{id}', { id: r.id })} title={`${cap(r.grade)} · ${r.charged_minor != null ? money(n.minor) : '—'}`} />
      <div className="grid g2">
        <div className="card white">
          <div className="kv"><span>{t('Status')}</span><span><Status s={r.status} /> <CorrectionBadge c={r.correction} /></span></div>
          <div className="kv"><span>{t('When')}</span><b>{when(r.completed_at ?? r.created_at)}</b></div>
          <div className="kv"><span>{t('Pump')}</span><b>{r.pump}</b></div>
          <div className="kv"><span>{t('Gallons')}</span><b className="num">{r.dispensed_mgal != null ? gal(n.mgal, 2) : '—'}</b></div>
          {r.price_minor != null && <div className="kv"><span>{t('Price')}</span><b className="num">{t('{price}/gal', { price: money(r.price_minor) })}</b></div>}
          <div className="kv"><span>{t('Amount')}</span><b className="num">{r.charged_minor != null ? money(n.minor) : '—'}</b></div>
          {r.settlement_status && <div className="kv"><span>{t('Settlement')}</span><Status s={r.settlement_status} /></div>}
        </div>
        <div className="card white">
          <div className="kv"><span>{t('Employee')}</span><b>{r.employee_name ?? '—'}</b></div>
          <div className="kv"><span>{t('Company')}</span><b>{r.company_name ?? '—'}</b></div>
          <div className="kv"><span>{t('Shift')}</span><Link to={`/station/shifts/${r.shift_id}`}>#{r.shift_id} ›</Link></div>
          {r.correction && (
            <div className="banner small mt">
              {t('Correction: {gallons} gal actually delivered, {amount} returned to the driver. Reason: {reason}', { gallons: gal(r.correction.mgal_after, 2), amount: money(r.correction.refund_minor ?? 0), reason: r.correction.reason })}
            </div>
          )}
        </div>
      </div>
    </>
  );
}

/** All shifts at the station; ?status=review shows the closed ones Bandari has not reconciled yet. */
export function ShiftsPage({ shifts }: { shifts: any[] | undefined }) {
  const [params, setParams] = useSearchParams();
  const review = params.get('status') === 'review';
  const list = (shifts ?? []).filter((sh) => !review || sh.status === 'closed' || sh.status === 'held');
  return (
    <>
      <PageHead eyebrow={t('Activity')} title={t('Shifts')} />
      <div className="row" style={{ gap: 8, marginBottom: 12 }}>
        <button className={review ? 'secondary sm' : 'sm'} onClick={() => setParams({}, { replace: true })}>{t('All shifts')}</button>
        <button className={review ? 'sm' : 'secondary sm'} onClick={() => setParams({ status: 'review' }, { replace: true })}>{t('Awaiting Bandari')}</button>
      </div>
      <div className="card white table-wrap"><ShiftRows shifts={list} /></div>
    </>
  );
}

export function ShiftDetail() {
  const { id } = useParams();
  const { data: sh } = useLoad(() => s.get(`/api/shifts/${id}`), [id], 15000);
  if (!sh) return null;
  const grades = FUELS.filter((g) => sh.digital.gallons[g] || sh.pump?.[g] || sh.pos?.[g]);
  return (
    <>
      <p className="small"><Link to="/station/shifts">← {t('Shifts')}</Link></p>
      <PageHead eyebrow={t('Shift #{id} · {attendant}', { id: sh.id, attendant: sh.attendant_name })} title={`${when(sh.opened_at)}${sh.closed_at ? ` → ${when(sh.closed_at)}` : ''}`}>
        <Status s={sh.status} />
      </PageHead>
      <div className="card white table-wrap">
        <h2>{t('Totals by fuel')}</h2>
        {grades.length === 0 ? <Empty>{t('No fuelings in this shift.')}</Empty> : (
          <table>
            <thead><tr><th>{t('Fuel')}</th><th className="r">{t('ALFA gallons')}</th><th className="r">{t('Pump meter')}</th><th className="r">{t('ALFA amount')}</th><th className="r">{t('POS')}</th></tr></thead>
            <tbody>
              {grades.map((g) => {
                const dg = sh.digital.gallons[g] ?? 0; const da = sh.digital.amounts[g] ?? 0;
                const off = (x: number | undefined, y: number) => x != null && x !== y;
                return (
                  <tr key={g}><td>{cap(g)}</td>
                    <td className="r num">{gal(dg, 2)}</td>
                    <td className={`r num ${off(sh.pump?.[g], dg) ? 'bad' : ''}`}>{sh.pump ? gal(sh.pump[g] ?? 0, 2) : '—'}</td>
                    <td className="r num">{money(da)}</td>
                    <td className={`r num ${off(sh.pos?.[g], da) ? 'bad' : ''}`}>{sh.pos ? money(sh.pos[g] ?? 0) : '—'}</td></tr>
                );
              })}
            </tbody>
          </table>
        )}
        {sh.variance_minor != null && <p className="small muted">{t('Variance: {amount} · {gallons} gal', { amount: money(sh.variance_minor), gallons: gal(sh.variance_mgal, 2) })}{sh.manager_note ? ` · ${sh.manager_note}` : ''}</p>}
        {sh.status === 'open' && <p className="small muted">{t('Shift still open: totals update as fuelings complete.')}</p>}
      </div>
      <div className="card white mt table-wrap">
        <h2>{t('Fuelings in this shift')}</h2>
        <FuelingRows rows={sh.redemptions} />
      </div>
    </>
  );
}
