// Pilot review (distributor): the printable results page brought to the contract meeting, the before/after
// comparison with the voucher programme, the ratings, and the inbox of feedback from drivers and staff.
import { useState } from 'react';
import { api, gal, money, when } from '../api';
import { HBars } from '../charts';
import { Stars } from '../feedback';
import { locale, t } from '../i18n';
import { Empty, Kpi, Modal, PageHead, roleLabel, useAction, useLoad, useMe } from '../ui';

const d = api('distributor');

type Baseline = { vouchersPerMonth?: number | null; problemsPerMonth?: number | null; reconciliationHoursPerMonth?: number | null; minutesPerFueling?: number | null; note?: string | null };
type Settings = { name: string | null; startDate: string | null; endDate: string | null; companyId: number | null; baseline: Baseline };
type Group = 'driver' | 'attendant' | 'manager' | 'company' | 'distributor';
type Results = {
  period: { from: string; to: string; days: number };
  company: { id: number; name: string } | null;
  settings: Settings;
  fuelings: { requests: number; completed: number; notCompleted: number; amountMinor: number; mgal: number; drivers: number; stations: number; offline: number; offlineShare: number | null; medianApprovalSeconds: number | null; perMonth: number };
  weekly: { week: string; fuelings: number }[];
  disputes: { raised: number; settled: number; open: number; medianHoursToSettle: number | null; perMonth: number; perHundredFuelings: number | null };
  shifts: { closed: number; held: number; checkedAutomatically: number };
  adoption: { enrolled: number; walletsSetUp: number; fueledAtLeastOnce: number };
  feedback: { count: number; average: number | null; distribution: number[]; byGroup: Record<Group, { count: number; average: number | null }>; comments: { group: Group; rating: number; comment: string; created_at: string }[] };
};

const GROUP: Record<Group, () => string> = {
  driver: () => t('Drivers'), attendant: () => t('Attendants'), manager: () => t('Station managers'),
  company: () => t('Client company staff'), distributor: () => t('Distributor staff'),
};
const nf = (n: number, digits = 0) => n.toLocaleString(locale, { maximumFractionDigits: digits, minimumFractionDigits: 0 });
const pct = (x: number | null) => (x == null ? '—' : `${nf(x * 100, 1)} %`);
const dayLabel = (day: string) => new Date(day + 'T12:00:00Z').toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const ratings = (n: number) => (n === 1 ? t('1 rating') : t('{n} ratings', { n }));
const duration = (s: number | null) => (s == null ? '—' : s < 90 ? t('{n} s', { n: nf(s) }) : t('{n} min', { n: nf(s / 60, 1) }));

export function PilotResultsPage() {
  const me = useMe();
  const [query, setQuery] = useState<{ from?: string; to?: string; companyId?: string }>({});
  const [draft, setDraft] = useState<{ from: string; to: string; companyId: string } | null>(null);
  const [editing, setEditing] = useState(false);
  const qs = new URLSearchParams(Object.entries(query).filter(([, v]) => v) as [string, string][]).toString();
  const { data: r, reload } = useLoad<Results>(() => d.get(`/api/pilot/results${qs ? `?${qs}` : ''}`), [qs]);
  const companies = useLoad<{ id: number; name: string }[]>(() => d.get('/api/companies'), []);
  const form = draft ?? (r ? { from: r.period.from, to: r.period.to, companyId: r.company ? String(r.company.id) : 'all' } : null);

  return (
    <div className="results-print">
      {editing && r && <SettingsModal settings={r.settings} companies={companies.data ?? []} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); setQuery({}); setDraft(null); reload(); }} />}
      <PageHead eyebrow={t('Pilot review')} title={r?.settings.name || t('Pilot results')}>
        <div className="row no-print">
          {me.role === 'dist_admin' && <button className="secondary" onClick={() => setEditing(true)}>{t('Pilot settings')}</button>}
          <button onClick={() => window.print()}>{t('Print or save as PDF')}</button>
        </div>
      </PageHead>
      {r && <p className="muted" style={{ marginTop: -8 }}>
        {t('{from} to {to} ({days} days)', { from: dayLabel(r.period.from), to: dayLabel(r.period.to), days: r.period.days })}
        {' · '}{r.company ? r.company.name : t('All client companies')}
      </p>}

      {form && (
        <div className="card white row no-print" style={{ flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}>
          <label>{t('From')}<input type="date" value={form.from} onChange={(e) => setDraft({ ...form, from: e.target.value })} /></label>
          <label>{t('To')}<input type="date" value={form.to} onChange={(e) => setDraft({ ...form, to: e.target.value })} /></label>
          <label>{t('Client company')}
            <select value={form.companyId} onChange={(e) => setDraft({ ...form, companyId: e.target.value })}>
              <option value="all">{t('All client companies')}</option>
              {companies.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <button disabled={!draft} onClick={() => draft && setQuery({ ...draft })}>{t('Show')}</button>
          {(qs || draft) && <button className="ghost" onClick={() => { setQuery({}); setDraft(null); }}>{t('Back to the pilot period')}</button>}
        </div>
      )}

      {!r ? <Empty>{t('Loading…')}</Empty> : <ResultsBody r={r} />}
      {r && <Inbox />}
    </div>
  );
}

function ResultsBody({ r }: { r: Results }) {
  const f = r.fuelings;
  return (
    <>
      <h2 className="mt">{t('At the pump')}</h2>
      <div className="grid g4">
        <Kpi label={t('Fuelings completed')} value={nf(f.completed)} sub={t('{n} requests · {m} not completed', { n: nf(f.requests), m: nf(f.notCompleted) })} />
        <Kpi label={t('Fuel paid from wallets')} value={money(f.amountMinor)} sub={t('{n} gal', { n: gal(f.mgal, 0) })} />
        <Kpi label={t('Median time to approve')} value={duration(f.medianApprovalSeconds)} sub={t('from request to driver approval')} />
        <Kpi label={t('Approved offline')} value={pct(f.offlineShare)} sub={t('{n} fuelings without a connection', { n: nf(f.offline) })} />
      </div>
      <div className="grid g4 mt">
        <Kpi label={t('Disputes per 100 fuelings')} value={f.completed ? nf(r.disputes.perHundredFuelings ?? 0, 1) : '—'} sub={t('{raised} raised · {settled} settled · {open} open', { raised: r.disputes.raised, settled: r.disputes.settled, open: r.disputes.open })} bad={r.disputes.open > 0} />
        <Kpi label={t('Median time to settle a dispute')} value={r.disputes.medianHoursToSettle == null ? '—' : t('{n} h', { n: nf(r.disputes.medianHoursToSettle, 1) })} />
        <Kpi label={t('Shifts checked automatically')} value={nf(r.shifts.checkedAutomatically)} sub={t('{n} held for a difference', { n: r.shifts.held })} />
        <Kpi label={t('Wallets set up')} value={`${nf(r.adoption.walletsSetUp)} / ${nf(r.adoption.enrolled)}`} sub={t('{n} drivers fueled at least once · {s} stations used', { n: r.adoption.fueledAtLeastOnce, s: f.stations })} />
      </div>

      <Compare r={r} />

      <div className="grid g2 mt">
        <div className="card white">
          <h2>{t('Fuelings per week')}</h2>
          <HBars rows={r.weekly.map((w) => ({ name: t('Week of {date}', { date: dayLabel(w.week) }), value: w.fuelings, lines: [] }))}
            format={(v) => nf(v)} empty={t('No fuelings in this period.')} />
        </div>
        <Satisfaction fb={r.feedback} />
      </div>

      <div className="card white mt">
        <h2>{t('What people said')}</h2>
        {r.feedback.comments.length === 0 ? <Empty>{t('No comments yet.')}</Empty> : (
          <div className="stack">
            {r.feedback.comments.map((c, i) => (
              <div key={i} style={{ borderBottom: '1px solid var(--line)', paddingBottom: 8 }}>
                <div className="row" style={{ gap: 8 }}><Stars value={c.rating} size={14} /><span className="small muted">{GROUP[c.group]()} · {when(c.created_at)}</span></div>
                <div>“{c.comment}”</div>
              </div>
            ))}
          </div>
        )}
        <p className="small muted mt">{t('Comments are shown without names.')}</p>
      </div>
    </>
  );
}

/** Before ALFA (the voucher programme, figures the distributor enters) next to the pilot, per month. */
function Compare({ r }: { r: Results }) {
  const b = r.settings.baseline ?? {};
  const has = [b.vouchersPerMonth, b.problemsPerMonth, b.reconciliationHoursPerMonth, b.minutesPerFueling].some((v) => v != null);
  const alfaPumpMin = r.fuelings.medianApprovalSeconds == null ? null : r.fuelings.medianApprovalSeconds / 60;
  const verdict = (before: number | null | undefined, after: number | null) =>
    before == null || after == null ? '' : after < before ? 'better' : after > before ? 'worse' : '';
  const rows: { label: string; before: string; after: string; cls: string }[] = [
    { label: t('Fuelings per month'), before: b.vouchersPerMonth == null ? '—' : nf(b.vouchersPerMonth), after: nf(r.fuelings.perMonth, 1), cls: '' },
    { label: t('Problems per month (vouchers lost, stolen or disputed / ALFA disputes)'), before: b.problemsPerMonth == null ? '—' : nf(b.problemsPerMonth, 1), after: nf(r.disputes.perMonth, 1), cls: verdict(b.problemsPerMonth, r.disputes.perMonth) },
    { label: t('Time at the pump for the payment step'), before: b.minutesPerFueling == null ? '—' : t('{n} min', { n: nf(b.minutesPerFueling, 1) }), after: alfaPumpMin == null ? '—' : duration(r.fuelings.medianApprovalSeconds), cls: verdict(b.minutesPerFueling, alfaPumpMin) },
    { label: t('Reconciliation work per month'), before: b.reconciliationHoursPerMonth == null ? '—' : t('{n} h', { n: nf(b.reconciliationHoursPerMonth, 1) }), after: t('{n} shifts checked automatically, {h} held for review', { n: nf(r.shifts.checkedAutomatically * 30 / Math.max(1, r.period.days), 1), h: nf(r.shifts.held * 30 / Math.max(1, r.period.days), 1) }), cls: '' },
  ];
  return (
    <div className="card white mt">
      <h2>{t('Before and after ALFA')}</h2>
      {!has && <div className="banner">{t('Enter the voucher programme’s figures under Pilot settings to compare them with the pilot.')}</div>}
      <div className="table-wrap">
        <table className="compare">
          <thead><tr><th>{t('Per month')}</th><th className="r">{t('Vouchers (before)')}</th><th className="r">{t('ALFA pilot')}</th></tr></thead>
          <tbody>
            {rows.map((row) => <tr key={row.label}><td>{row.label}</td><td className="r num">{row.before}</td><td className={`r num ${row.cls}`}>{row.after}</td></tr>)}
          </tbody>
        </table>
      </div>
      <p className="small muted mt">{t('Pilot figures are scaled to 30 days. Time at the pump for ALFA is the median time from the attendant’s request to the driver’s approval.')}{b.note ? ` ${t('Source of the voucher figures: {note}', { note: b.note })}` : ''}</p>
    </div>
  );
}

function Satisfaction({ fb }: { fb: Results['feedback'] }) {
  const max = Math.max(1, ...fb.distribution);
  return (
    <div className="card white">
      <h2>{t('Satisfaction')}</h2>
      {fb.count === 0 ? <Empty>{t('No ratings yet. Drivers rate fuelings on their receipt; attendants rate their shift when they close it; everyone can use Give feedback.')}</Empty> : (
        <>
          <div className="row" style={{ gap: 12 }}>
            <div style={{ fontSize: 34, fontWeight: 700 }} className="num">{nf(fb.average ?? 0, 1)}</div>
            <div><Stars value={Math.round(fb.average ?? 0)} size={20} /><div className="small muted">{ratings(fb.count)}</div></div>
          </div>
          <div className="stack mt" style={{ gap: 4 }}>
            {[5, 4, 3, 2, 1].map((n) => (
              <div key={n} className="dist-bar"><span>{n} ★</span><div className="track"><div className="fill" style={{ width: `${(fb.distribution[n - 1] / max) * 100}%` }} /></div><span className="r num">{fb.distribution[n - 1]}</span></div>
            ))}
          </div>
          <table className="mt rate-groups"><tbody>
            {(Object.keys(GROUP) as Group[]).filter((g) => fb.byGroup[g]?.count).map((g) => (
              <tr key={g}><td>{GROUP[g]()}</td><td className="r num">{nf(fb.byGroup[g].average ?? 0, 1)} ★</td><td className="r small muted">{ratings(fb.byGroup[g].count)}</td></tr>
            ))}
          </tbody></table>
        </>
      )}
    </div>
  );
}

/** Every rating with the person's name, newest first, for the distributor to read and follow up. */
function Inbox() {
  const [all, setAll] = useState(false);
  const list = useLoad<any[]>(() => d.get(`/api/feedback${all ? '' : '?status=new'}`), [all]);
  const { run } = useAction();
  const CONTEXT: Record<string, () => string> = { fueling: () => t('Fueling'), shift: () => t('Shift'), general: () => t('General') };
  return (
    <div className="card white mt no-print">
      <div className="row between">
        <h2 style={{ margin: 0 }}>{t('Feedback inbox')}</h2>
        <label className="small" style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 6, margin: 0 }}><input type="checkbox" style={{ width: 'auto' }} checked={all} onChange={(e) => setAll(e.target.checked)} />{t('Show read feedback too')}</label>
      </div>
      {!list.data?.length ? <Empty>{all ? t('No feedback yet.') : t('No new feedback.')}</Empty> : (
        <div className="table-wrap mt">
          <table>
            <thead><tr><th>{t('When')}</th><th>{t('From')}</th><th>{t('About')}</th><th>{t('Rating')}</th><th>{t('Comment')}</th><th /></tr></thead>
            <tbody>
              {list.data.map((f) => (
                <tr key={f.id}>
                  <td className="small">{when(f.created_at)}</td>
                  <td>{f.user_name}<div className="small muted">{roleLabel(f.role)}{f.company_name ? ` · ${f.company_name}` : ''}{f.station_name ? ` · ${f.station_name}` : ''}</div></td>
                  <td className="small">{CONTEXT[f.context]?.() ?? f.context}</td>
                  <td><Stars value={f.rating} size={14} /></td>
                  <td style={{ whiteSpace: 'normal', maxWidth: 360 }}>{f.comment ?? <span className="muted">—</span>}</td>
                  <td className="r">{f.status === 'new' ? <button className="sm secondary" onClick={async () => { if (await run(() => d.post(`/api/feedback/${f.id}/read`))) list.reload(); }}>{t('Mark read')}</button> : <span className="badge">{t('Read')}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function SettingsModal({ settings, companies, onClose, onSaved }: { settings: Settings; companies: { id: number; name: string }[]; onClose: () => void; onSaved: () => void }) {
  const b = settings.baseline ?? {};
  const s = (v: number | null | undefined) => (v == null ? '' : String(v));
  const [f, setF] = useState({
    name: settings.name ?? '', startDate: settings.startDate ?? '', endDate: settings.endDate ?? '', companyId: settings.companyId ? String(settings.companyId) : '',
    vouchersPerMonth: s(b.vouchersPerMonth), problemsPerMonth: s(b.problemsPerMonth), reconciliationHoursPerMonth: s(b.reconciliationHoursPerMonth), minutesPerFueling: s(b.minutesPerFueling), note: b.note ?? '',
  });
  const { busy, run } = useAction();
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const num = (v: string) => (v.trim() === '' ? null : Number(v.replace(',', '.')));
  const save = async () => {
    const body = {
      name: f.name.trim() || null, startDate: f.startDate || null, endDate: f.endDate || null, companyId: f.companyId ? Number(f.companyId) : null,
      baseline: { vouchersPerMonth: num(f.vouchersPerMonth), problemsPerMonth: num(f.problemsPerMonth), reconciliationHoursPerMonth: num(f.reconciliationHoursPerMonth), minutesPerFueling: num(f.minutesPerFueling), note: f.note.trim() || null },
    };
    if (await run(() => d.post('/api/pilot/settings', body), t('Pilot settings saved'))) onSaved();
  };
  return (
    <Modal title={t('Pilot settings')} onClose={onClose} wide>
      <div className="grid g2">
        <div className="stack">
          <label>{t('Pilot name')}<input value={f.name} onChange={set('name')} placeholder={t('e.g. Bandari staff pilot')} /></label>
          <div className="row" style={{ gap: 12 }}>
            <label className="grow">{t('Start')}<input type="date" value={f.startDate} onChange={set('startDate')} /></label>
            <label className="grow">{t('End')}<input type="date" value={f.endDate} onChange={set('endDate')} /></label>
          </div>
          <label>{t('Pilot client company')}
            <select value={f.companyId} onChange={set('companyId')}>
              <option value="">{t('All client companies')}</option>
              {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
        </div>
        <div className="stack">
          <div className="small"><b>{t('Before ALFA: the voucher programme, per month')}</b></div>
          <label>{t('Vouchers used')}<input inputMode="decimal" value={f.vouchersPerMonth} onChange={set('vouchersPerMonth')} /></label>
          <label>{t('Vouchers lost, stolen or disputed')}<input inputMode="decimal" value={f.problemsPerMonth} onChange={set('problemsPerMonth')} /></label>
          <label>{t('Staff hours spent reconciling')}<input inputMode="decimal" value={f.reconciliationHoursPerMonth} onChange={set('reconciliationHoursPerMonth')} /></label>
          <label>{t('Minutes per voucher fueling at the pump')}<input inputMode="decimal" value={f.minutesPerFueling} onChange={set('minutesPerFueling')} /></label>
          <label>{t('Where these figures come from')}<input value={f.note} onChange={set('note')} placeholder={t('e.g. 2026 voucher register, finance team')} /></label>
        </div>
      </div>
      <div className="row mt" style={{ justifyContent: 'flex-end' }}>
        <button className="secondary" onClick={onClose}>{t('Cancel')}</button>
        <button disabled={busy} onClick={save}>{t('Save')}</button>
      </div>
    </Modal>
  );
}
